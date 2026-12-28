"""The worker's half of Bootcamp: whom it watches, the weekly draw, and who may submit to Kattis.

    DATABASE_URL='postgresql://…/name_test' PYTHONPATH=worker \\
      worker/.venv/bin/python -m unittest worker/test_bootcamp.py

Needs a disposable, migrated, local *_test database with no live duels or contests. The scoring
rules are SQL and are covered by `pnpm test:bootcamp`. Nothing here touches a judge.
"""

import asyncio
import os
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase, skipUnless
from unittest.mock import AsyncMock, patch
from urllib.parse import urlsplit
from uuid import uuid4

from cryptography.fernet import Fernet
from fastapi import HTTPException

import arena
import db
import kattis

url = urlsplit(db.DATABASE_URL)
isolated = url.hostname in ("127.0.0.1", "localhost") and url.path.endswith("_test")


class Base(TestCase):
    def setUp(self):
        self.conn = db.connect().__enter__()
        self.addCleanup(self.conn.close)
        # Rounds left by an earlier run would keep the arena awake.
        self.sql("update camp_rounds set cancelled=true,repeat_weekly=false")

    def sql(self, text, *args):
        cur = self.conn.execute(text, args)
        rows = cur.fetchall() if cur.description else []
        self.conn.commit()
        return rows

    def guild(self):
        return self.sql(
            """insert into guilds(slug,name,invite_code,kind)
            values(%s,'Worker test',%s,'icpc_bootcamp') returning id""",
            str(uuid4()),
            str(uuid4()),
        )[0]["id"]

    def member(self, gid):
        handle = "w_" + uuid4().hex[:12]
        uid = self.sql("insert into users(cf_handle) values(%s) returning id", handle)[0]["id"]
        self.sql("""insert into guild_memberships(guild_id,user_id,joined_at)
            values(%s,%s,now()-interval '30 days')""", gid, uid)
        return uid

    def round(self, gid, uid, mode="solo", judge="cf", starts="-10 minutes", ends="1 hour", **extra):
        return self.sql(
            """insert into camp_rounds(guild_id,title,mode,judge,starts,ends,created_by,topics,repeat_weekly)
            values(%s,'Test',%s,%s,now()+%s::interval,now()+%s::interval,%s,%s,%s) returning id""",
            gid, mode, judge, starts, ends, uid, extra.get("topics", []), extra.get("repeat", False),
        )[0]["id"]

    def enter(self, rid, *uids):
        entry = self.sql("insert into camp_entries(round_id,name) values(%s,'E') returning id", rid)[0]["id"]
        for uid in uids:
            self.sql(
                """insert into camp_players(round_id,entry_id,user_id,handle,name)
                select %s,%s,id,cf_handle,'P' from users where id=%s""",
                rid, entry, uid,
            )
        return entry


@skipUnless(isolated, "isolated DB only")
class WatchingTests(Base):
    def roster(self, *viewers):
        return arena._refresh(self.conn, set(viewers))

    def watched(self, *viewers):
        return {p.id for p in self.roster(*viewers).players}

    def test_the_guild_is_watched_during_an_open_round(self):
        gid = self.guild()
        entered, member = self.member(gid), self.member(gid)
        stranger = self.member(self.guild())
        for mode in ("solo", "icpc"):
            with self.subTest(mode):
                rid = self.round(gid, entered, mode)
                self.enter(rid, entered)
                roster = self.roster()
                self.assertTrue(roster.live and roster.racing)
                since = {p.id: p.since for p in roster.players}
                self.assertIsNotNone(since[entered], "a racer: never let a gap hide a submission")
                self.assertIsNone(since[member], "could enter by submitting")
                self.assertNotIn(stranger, since)
                self.sql("update camp_rounds set cancelled=true where id=%s", rid)
                self.assertFalse(self.roster().live)

    def test_only_registered_players_are_watched_in_a_sprint(self):
        gid = self.guild()
        player, spectator = self.member(gid), self.member(gid)
        self.enter(self.round(gid, player, "sprint"), player)
        self.assertEqual(self.watched(player, spectator), {player})

    def test_a_marathon_is_watched_only_while_the_guild_looks(self):
        gid = self.guild()
        player, viewer = self.member(gid), self.member(gid)
        stranger = self.member(self.guild())
        rid = self.round(gid, player, "marathon", ends="7 days")
        self.assertFalse(self.roster().live, "nobody has the app open")
        self.assertFalse(self.roster(stranger).live, "only another guild does")
        roster = self.roster(viewer)
        self.assertEqual((roster.live, roster.racing), (True, False))
        self.assertEqual({p.id: p.since for p in roster.players}, {player: None, viewer: None})
        self.assertTrue(arena.marathon_on(self.conn, viewer))
        self.assertFalse(arena.marathon_on(self.conn, stranger))
        elsewhere = self.guild()
        racer = self.member(elsewhere)
        race = self.round(elsewhere, racer, "solo")
        self.assertEqual(self.watched(), {racer}, "a race elsewhere doesn't change that")
        self.sql("update camp_rounds set cancelled=true where id=%s", race)
        for change in ("judge='kattis'", "judge='cf',starts=now()+interval '1 minute'",
                       "starts=now()-interval '8 days',ends=now()-interval '4 minutes'"):
            self.sql(f"update camp_rounds set {change} where id=%s", rid)
            self.assertFalse(self.roster(viewer).live, change)
            self.assertFalse(arena.marathon_on(self.conn, viewer), change)

    def test_what_is_not_live(self):
        gid = self.guild()
        for label, options in {
            "a Kattis round": {"judge": "kattis"},
            "before the start": {"starts": "1 minute"},
            "after the grace period": {"ends": "-4 minutes"},
        }.items():
            with self.subTest(label):
                uid = self.member(gid)
                self.enter(self.round(gid, uid, **options), uid)
                self.assertFalse(self.roster().live)

    def test_final_submissions_get_a_grace_period(self):
        gid = self.guild()
        uid = self.member(gid)
        rid = self.round(gid, uid, ends="-2 minutes")
        self.enter(rid, uid)
        roster = self.roster()
        self.assertIn(uid, {p.id for p in roster.players})
        ends = self.sql("select ends+interval '3 minutes' t from camp_rounds where id=%s", rid)[0]["t"]
        self.assertEqual(roster.next_wake, ends, "then it is time to ask again who is racing")

    def test_changed_handles_and_departed_members_are_dropped(self):
        gid = self.guild()
        renamed, left = self.member(gid), self.member(gid)
        self.enter(self.round(gid, renamed, "sprint"), renamed, left)
        self.sql("update users set cf_handle=%s where id=%s", uuid4().hex, renamed)
        self.sql("delete from guild_memberships where user_id=%s", left)
        self.assertEqual(self.watched(), set())

    def test_the_worker_wakes_for_the_next_round(self):
        gid = self.guild()
        rid = self.round(gid, self.member(gid), starts="30 minutes")
        starts = self.sql("select starts from camp_rounds where id=%s", rid)[0]["starts"]
        self.assertEqual(self.roster().next_wake, starts)


@skipUnless(isolated, "isolated DB only")
class WeeklyTests(Base):
    def marathon(self, problems):
        gid = self.guild()
        topics = [uuid4().hex[:12] for _ in range(3)]
        for tag in topics:
            self.sql(
                """insert into problem_catalog(external_id,title,url,contest_id,rating,tags)
                select %s||n,'P','https://x.test',1,1000+n,array[%s] from generate_series(1,%s) n""",
                tag, tag, problems,
            )
        return self.round(
            gid, self.member(gid), "marathon", ends="7 days", topics=topics, repeat=True
        )

    def test_one_guild_running_out_does_not_stop_the_others(self):
        # The exhausted guild has the lower id, so it is handled first.
        empty, ready = self.marathon(3), self.marathon(20)
        with self.assertLogs(arena.log, "ERROR") as logs:
            for _ in range(2):
                arena._refresh(self.conn, set())
                self.conn.commit()
        self.assertIn("Weekly draw failed", logs.output[0])
        count = "select count(*) n from camp_problems p join camp_rounds r on r.id=p.round_id where previous=%s"
        self.assertEqual(self.sql(count, ready)[0]["n"], 60)
        self.assertEqual(self.sql("select id from camp_rounds where previous=%s", empty), [])


class KattisInputTests(TestCase):
    def test_problem_urls(self):
        good = "https://open.kattis.com/problems/hello"
        self.assertEqual(kattis.problem_id_from_url(good), "hello")
        self.assertEqual(kattis.problem_id_from_url(" " + good + "/ "), "hello")
        for bad in (
            None, 7, "", "hello",
            "http://open.kattis.com/problems/hello",
            "https://open.kattis.com:8443/problems/hello",
            "https://open.kattis.com.evil.test/problems/hello",
            "https://open.kattis.com/problems/../users/me",
            "https://open.kattis.com/problems/--force",
            "https://open.kattis.com/users/someone",
        ):
            with self.subTest(bad):
                self.assertIsNone(kattis.problem_id_from_url(bad))

    def test_connection_files(self):
        with patch.dict(os.environ, {"KATTIS_CREDENTIAL_KEY": Fernet.generate_key().decode()}):
            for bad in (None, "", "not ini", "[user]\nusername=me", "[user]\nusername=\ntoken=t", "x" * 9000):
                with self.subTest(bad and bad[:20]), self.assertRaises(HTTPException) as caught:
                    kattis.read_config(bad)
                self.assertEqual(caught.exception.status_code, 400)
            sealed = kattis.seal(kattis.read_config("[user]\nusername=me\ntoken=hush"), 1, "v")
        self.assertNotIn(b"hush", sealed)


@skipUnless(isolated, "isolated DB only")
class KattisRoundTests(Base):
    def setUp(self):
        super().setUp()
        self.gid = self.guild()
        self.uid = self.member(self.gid)
        self.slug = "p" + uuid4().hex[:12]
        self.pid = self.sql(
            """insert into problem_catalog(source,external_id,title,url,active)
            values('kattis',%s,'P','https://x.test',false) returning id""",
            self.slug,
        )[0]["id"]
        # The queue is shared, and each test judges the oldest job in it.
        self.sql("update kattis_jobs set state='done',source=null")
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        script = Path(tmp.name) / "client.py"
        script.write_text("")
        for p in (
            patch.dict(os.environ, {"KATTIS_CREDENTIAL_KEY": Fernet.generate_key().decode()}),
            patch.object(kattis, "script", script),
        ):
            p.start()
            self.addCleanup(p.stop)
        with patch.object(kattis, "check_login", return_value=True):
            self.call("connect", config="[user]\nusername=me\ntoken=t")

    def kattis_round(self, *players, **options):
        rid = self.round(self.gid, self.uid, judge="kattis", **options)
        self.sql("insert into camp_problems values(%s,%s,1,'archive')", rid, self.pid)
        self.entry = self.enter(rid, *players) if players else None
        return rid

    def call(self, action, **values):
        return kattis.handle({"user": self.uid, "action": action, **values})

    def submit(self, rid, code="int main(){}", slug=None):
        job = str(uuid4())
        address = "https://open.kattis.com/problems/" + (slug or self.slug)
        self.call("submit", job=job, url=address, round=rid, code=code)
        return job

    def refused(self, status, *args, **kwargs):
        with self.assertRaises(HTTPException) as caught:
            self.submit(*args, **kwargs)
        self.assertEqual(caught.exception.status_code, status)

    def judge(self, verdict, number):
        result = {"verdict": verdict, "submission_url": f"https://open.kattis.com/submissions/{number}"}
        with patch.object(kattis, "judge_submission", return_value=result):
            self.assertTrue(kattis.process())

    def solves(self):
        rows = self.sql("select solves from camp_scores where id=%s", self.entry)
        return rows[0]["solves"] if rows else 0  # Not listed before a first submission.

    def test_only_entrants_submit_and_only_while_open(self):
        for label, players, options in (
            ("a sprint nobody registered for", (), {"mode": "sprint"}),
            ("a team round without a team", (), {"mode": "icpc"}),
            ("not entered before the end", (), {"ends": "-1 minute"}),
            ("not started", (self.uid,), {"starts": "5 minutes"}),
            ("a week after the end", (self.uid,), {"starts": "-9 days", "ends": "-8 days"}),
        ):
            with self.subTest(label):
                self.refused(403, self.kattis_round(*players, **options))
        rid = self.kattis_round(self.uid)
        self.refused(403, rid, slug="another")
        self.sql("update camp_rounds set cancelled=true where id=%s", rid)
        self.refused(403, rid)

    def test_a_first_submission_enters_an_open_round(self):
        rid = self.kattis_round()
        listed = lambda: self.sql("select id,solves,penalty from camp_scores where round_id=%s", rid)
        self.assertEqual(kattis.event(self.conn, rid, self.uid, self.slug)["title"], "Test")
        self.conn.commit()
        self.submit(rid)
        self.assertEqual(listed(), [], "not before Kattis has it")
        self.judge("Wrong Answer", 9101)
        self.assertEqual([r["solves"] for r in listed()], [0])
        self.submit(rid)
        self.judge("Accepted", 9102)
        self.assertEqual([(r["solves"], r["penalty"]) for r in listed()], [(1, 30)])

    def test_a_team_enters_together(self):
        mates = [self.member(self.gid), self.member(self.gid)]
        team = self.sql("insert into camp_teams(guild_id,name) values(%s,'Trio') returning id", self.gid)[0]["id"]
        for seat, uid in enumerate([self.uid, *mates], 1):
            self.sql(
                "insert into camp_seats(guild_id,team_id,user_id,seat,joined_at) values(%s,%s,%s,%s,now()-interval '1 day')",
                self.gid, team, uid, seat,
            )
        self.refused(403, self.kattis_round(mode="sprint"))
        rid = self.kattis_round(mode="icpc")
        self.submit(rid)
        self.judge("Accepted", 9103)
        rows = self.sql("select name,team_id,solves from camp_scores where round_id=%s", rid)
        self.assertEqual([tuple(r.values()) for r in rows], [("Trio", team, 1)])
        self.assertEqual(len(self.sql("select user_id from camp_players where round_id=%s", rid)), 3)

    def test_code_limits_and_pending_jobs(self):
        rid = self.kattis_round(self.uid)
        for bad in ("", "  \n", None, "x" * 131073):
            self.refused(400, rid, code=bad)
        with self.assertRaises(HTTPException) as refused:
            self.call("submit", job=str(uuid4()), url="https://open.kattis.com/problems/" + self.slug,
                      code="x", language="Brainf")
        self.assertEqual(refused.exception.status_code, 400)
        self.submit(rid)
        self.refused(429, rid)
        # A second problem needn't wait for the first, but one person can't fill the queue.
        others = [str(uuid4()) for _ in range(3)]
        for slug in others:
            self.sql(
                """insert into problem_catalog(source,external_id,title,url,active)
                values('kattis',%s,'P','https://x.test',false)""",
                slug,
            )
        self.submit(None, slug=others[0])
        self.submit(None, slug=others[1])
        self.refused(429, None, slug=others[2])

    def test_language_reaches_kattis_and_the_record(self):
        job = str(uuid4())
        self.call("submit", job=job, url="https://open.kattis.com/problems/" + self.slug,
                  code="print(1)", language="Python 3")
        result = {"verdict": "Accepted", "submission_url": "https://open.kattis.com/submissions/901"}
        with patch.object(kattis, "judge_submission", return_value=result) as judge:
            kattis.process()
        self.assertEqual(judge.call_args.args[-1], "Python 3")
        self.assertEqual(self.call("status", job=job)["code"], "OK")
        row = self.sql("select language from submissions where user_id=%s", self.uid)[0]
        self.assertEqual(row["language"], "Python 3")

    def test_accepted_scores_and_practice_does_not(self):
        rid = self.kattis_round(self.uid)
        self.submit(None)
        self.judge("Accepted", 501)
        self.assertEqual(self.solves(), 0, "a submission outside the round stays outside")
        self.submit(rid)
        self.judge("Accepted", 502)
        self.assertEqual(self.solves(), 1)
        late = self.kattis_round(self.uid, starts="-2 hours", ends="-1 minute")
        self.submit(late)
        self.judge("Accepted", 503)
        self.assertEqual(self.solves(), 0, "after the end it is practice")
        self.assertEqual(
            len(self.sql("select user_id from camp_attempts where round_id=%s", late)), 1, "but it is recorded"
        )

    def test_an_unclear_result_never_scores(self):
        rid = self.kattis_round(self.uid)
        job = self.submit(rid)
        with patch.object(kattis, "judge_submission", return_value={"error": "Timed out"}):
            kattis.process()
        self.assertEqual(self.solves(), 0)
        self.assertEqual(self.call("status", job=job)["error"], "Timed out")

    def test_stale_jobs_expire_without_being_sent(self):
        rid = self.kattis_round(self.uid)
        job = self.submit(rid)
        self.sql("update kattis_jobs set created=now()-interval '11 minutes' where id=%s", job)
        with patch.object(kattis, "judge_submission") as judge:
            kattis.process()
        judge.assert_not_called()
        self.assertIn("expired", self.call("status", job=job)["error"])
        self.assertIsNone(self.sql("select source from kattis_jobs where id=%s", job)[0]["source"])
