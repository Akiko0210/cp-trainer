"""The shared look at Codeforces (worker/arena.py): what it saves, what it skips, how it
covers a gap, and when it touches the database.

    DATABASE_URL='postgresql://…/name_test' PYTHONPATH=worker \\
      worker/.venv/bin/python -m unittest worker/test_look.py

Codeforces is a stand-in throughout. Only SaveTests needs the database: a disposable,
migrated, local *_test one.
"""

import asyncio
import time
from datetime import datetime, timedelta, timezone
from unittest import IsolatedAsyncioTestCase, skipUnless
from unittest.mock import AsyncMock, patch
from uuid import uuid4

import httpx

import arena
import cf_api
import db
import sync
from test_bootcamp import Base, isolated

NOW = 1_800_000_000


def sub(sid, handles="ann", verdict="OK", at=None, problem=None):
    members = [{"handle": h} for h in handles.split()]
    s = {
        "id": sid,
        "creationTimeSeconds": at if at is not None else NOW + sid,
        "problem": problem or {"contestId": 1, "index": "A", "name": "P"},
        "author": {"members": members, "participantType": "PRACTICE"},
        "programmingLanguage": "C++",
    }
    # Codeforces leaves the field out until judging starts.
    return s if verdict is None else s | {"verdict": verdict}


class Codeforces:
    """problemset.recentStatus answers `recent`; user.status answers from `people`."""

    def __init__(self, recent=(), people=None):
        self.recent, self.people, self.calls = list(recent), people or {}, []

    async def call(self, method, handle=None, **_):
        self.calls.append(handle or "list")
        answer = self.recent if handle is None else self.people.get(handle, [])
        if isinstance(answer, Exception):
            raise answer
        return list(answer)


class LookBase(IsolatedAsyncioTestCase):
    def setUp(self):
        self.cf = Codeforces()
        for target in (
            patch.object(arena, "_memory", arena.Memory()),
            patch.object(arena, "_first", set()),
            patch.object(sync, "refit_due", set()),
            patch.object(cf_api, "call", self.cf.call),
            patch.object(cf_api, "last_refused", None),
        ):
            target.start()
            self.addCleanup(target.stop)

    def roster(self, *players):
        return arena.Roster(live=True, racing=True, players=[arena.Player(*p) for p in players])

    async def look(self, roster, recent=None):
        """One look, then say it was saved. Returns {user: [(submission, verdict)]}."""
        if recent is not None:
            self.cf.recent = recent
        self.cf.calls.clear()
        news = await arena._look(roster)
        for uid, subs in news.items():
            for s in subs:
                arena._remember(uid, s)
        return {u: [(s["id"], s.get("verdict")) for s in subs] for u, subs in news.items()}


class LookTests(LookBase):
    async def test_one_question_for_everyone(self):
        crowd = self.roster(*[(i, f"p{i}", NOW + 1) for i in range(500)])
        got = await self.look(crowd, [sub(1, "p7"), sub(2, "nobody"), sub(3, "P400")])
        self.assertEqual(got, {7: [(1, "OK")], 400: [(3, "OK")]}, "handles ignore case")
        self.assertEqual(self.cf.calls, ["list"])

    async def test_a_submission_is_saved_once_per_verdict(self):
        ann = self.roster((1, "ann", NOW))
        old = sub(0, "zed", at=NOW)
        steps = [(None, "new"), (None, None), ("TESTING", "new"), ("TESTING", None),
                 ("WRONG_ANSWER", "new"), ("WRONG_ANSWER", None), ("OK", "new")]
        for verdict, expected in steps:
            got = await self.look(ann, [sub(5, verdict=verdict), old])
            self.assertEqual(got, {1: [(5, verdict)]} if expected else {}, verdict)

    async def test_two_players_can_share_a_submission(self):
        both = self.roster((1, "ann", NOW), (2, "bob", NOW))
        got = await self.look(both, [sub(5, "ann bob"), sub(0, "zed")])
        self.assertEqual(got, {1: [(5, "OK")], 2: [(5, "OK")]})

    async def test_someone_added_later_gets_what_is_on_the_list(self):
        recent = [sub(5, "ann bob"), sub(0, "zed")]
        await self.look(self.roster((1, "ann", NOW)), recent)
        got = await self.look(self.roster((1, "ann", NOW), (2, "bob", NOW + 4)), recent)
        self.assertEqual(got, {2: [(5, "OK")]})

    async def test_after_a_restart_the_list_is_read_again(self):
        ann, recent = self.roster((1, "ann", NOW)), [sub(5), sub(0, "zed")]
        await self.look(ann, recent)
        with patch.object(arena, "_memory", arena.Memory()):
            self.assertEqual(await self.look(ann, recent), {1: [(5, "OK")]})

    async def test_what_left_the_list_is_forgotten(self):
        ann = self.roster((1, "ann", NOW))
        for sid in range(5, 5000, 500):
            await self.look(ann, [sub(sid + i) for i in range(10)] + [sub(0, "zed")])
        self.assertEqual(len(arena._memory.saved), 10)

    async def test_an_empty_answer_changes_nothing(self):
        self.assertEqual(await self.look(self.roster((1, "ann", NOW)), []), {})


class GapTests(LookBase):
    async def test_a_race_older_than_the_list_is_checked_directly_once(self):
        self.cf.people = {"ann": [sub(3)]}
        ann = self.roster((1, "ann", NOW))
        self.assertEqual(await self.look(ann, [sub(100, "zed")]), {1: [(3, "OK")]})
        self.assertEqual(self.cf.calls, ["list", "ann"])
        await self.look(ann, [sub(101, "zed"), sub(100, "zed")])
        self.assertEqual(self.cf.calls, ["list"])

    async def test_more_than_the_list_holds_went_by_between_two_looks(self):
        ann = self.roster((1, "ann", NOW))
        await self.look(ann, [sub(10, "zed"), sub(0, "zed")])
        await self.look(ann, [sub(900, "zed"), sub(500, "zed")])
        self.assertEqual(self.cf.calls, ["list", "ann"])

    async def test_a_race_that_just_began_needs_no_direct_check(self):
        await self.look(self.roster((1, "ann", NOW + 50)), [sub(60, "zed"), sub(40, "zed")])
        self.assertEqual(self.cf.calls, ["list"])

    async def test_in_a_marathon_only_whoever_came_back_is_checked(self):
        guild = self.roster((1, "ann", None), (2, "bob", None))
        await self.look(guild, [sub(100, "zed")])
        self.assertEqual(self.cf.calls, ["list"])
        self.cf.people = {"ann": [sub(3)]}
        arena._first.add(1)
        self.assertEqual(await self.look(guild), {1: [(3, "OK")]})
        self.assertEqual(self.cf.calls, ["list", "ann"])
        self.assertEqual(arena._first, set())
        arena._first.add(1)
        await self.look(guild, [sub(101, "zed"), sub(100, "zed")])
        self.assertEqual(self.cf.calls, ["list"], "back within what the list covers")
        arena._first.add(1)
        await self.look(guild, [sub(900, "zed"), sub(800, "zed")])
        self.assertEqual(self.cf.calls, ["list", "ann"], "away for longer than that")

    async def test_a_verdict_that_came_after_the_submission_left_the_list(self):
        ann = self.roster((1, "ann", NOW))
        await self.look(ann, [sub(5, verdict="TESTING"), sub(0, "zed")])
        self.cf.people = {"ann": [sub(5, verdict="TESTING")]}
        later = [sub(9, "zed"), sub(6, "zed", at=NOW + 5)]
        self.assertEqual(await self.look(ann, later), {}, "still judging is not news")
        self.assertEqual(self.cf.calls, ["list", "ann"])
        self.cf.people = {"ann": [sub(5)]}
        self.assertEqual(await self.look(ann, later), {})
        self.assertEqual(self.cf.calls, ["list"], "asked about once a minute")
        self.a_minute_passes()
        self.assertEqual(await self.look(ann, later), {1: [(5, "OK")]})
        self.assertEqual(sync.refit_due, {1}, "the sync won't see it as new")
        self.a_minute_passes()
        await self.look(ann, later)
        self.assertEqual(self.cf.calls, ["list"])

    def a_minute_passes(self):
        for key in arena._memory.unjudged:
            arena._memory.unjudged[key] -= arena.ASK_AGAIN_S

    async def test_a_restart_remembers_what_is_still_being_judged(self):
        ann = self.roster((1, "ann", NOW + 50))
        ann.unjudged = {(1, 5): None}
        self.cf.people = {"ann": [sub(5)]}
        later = [sub(90, "zed"), sub(6, "zed")]
        self.assertEqual(await self.look(ann, later), {1: [(5, "OK")]})
        # On the list after all, or already known to be judged: nobody is asked.
        for on_list in ([sub(5, verdict="TESTING")], []):
            ann.unjudged = {(1, 5): "TESTING"}
            arena._memory.saved[(1, 5)] = "TESTING" if on_list else "OK"
            self.assertEqual(await self.look(ann, later + on_list), {})
            self.assertEqual(self.cf.calls, ["list"])

    async def test_one_codeforces_no_longer_lists_is_left_to_the_sync(self):
        ann = self.roster((1, "ann", NOW + 50))
        ann.unjudged = {(1, 5): None}
        later = [sub(90, "zed"), sub(6, "zed")]
        self.assertEqual(await self.look(ann, later), {})
        self.assertEqual(self.cf.calls, ["list", "ann"])
        self.a_minute_passes()
        await self.look(ann, later)
        self.assertEqual(self.cf.calls, ["list"])

    async def test_two_waiting_submissions_ask_about_their_author_once(self):
        ann = self.roster((1, "ann", NOW + 50))
        later = [sub(90, "zed"), sub(8, "zed")]
        self.cf.people = {"ann": [sub(5, verdict=None), sub(7, verdict=None)]}
        ann.unjudged = {(1, 5): None}
        await self.look(ann, later)
        ann.unjudged = {(1, 7): None}
        await self.look(ann, later)
        self.assertEqual(self.cf.calls, ["list"])

    async def test_stalled_judging_is_asked_about_one_person_at_a_time(self):
        crowd = self.roster(*[(i, f"p{i}", NOW) for i in range(5)])
        stuck = [sub(10 + i, f"p{i}", "TESTING") for i in range(5)]
        await self.look(crowd, stuck + [sub(0, "zed")])
        self.cf.people = {f"p{i}": [stuck[i]] for i in range(5)}
        later = [sub(30, "zed"), sub(20, "zed", at=NOW + 14)]
        for _ in range(30):
            asked = []
            for _ in range(7):
                await self.look(crowd, later)
                asked.append(self.cf.calls[1:])
            self.assertEqual(sorted(asked[:5]), [[f"p{i}"] for i in range(5)])
            self.assertEqual(asked[5:], [[], []], "then nobody for a minute")
            self.a_minute_passes()

    async def test_one_failing_handle_does_not_stall_the_rest(self):
        both = self.roster((1, "gone", NOW), (2, "bob", NOW))
        self.cf.people = {"gone": cf_api.CFError("handle not found"), "bob": [sub(3, "bob")]}
        with self.assertLogs(arena.log, "WARNING"):
            await self.look(both, [sub(100, "zed")])
        self.assertEqual(await self.look(both), {2: [(3, "OK")]})
        await self.look(both)
        self.assertEqual(self.cf.calls, ["list"], "a handle that doesn't exist isn't asked for twice")

    async def test_after_a_restart_looks_go_on_while_racers_are_checked(self):
        crowd = self.roster(*[(i, f"p{i}", NOW) for i in range(5)])
        self.cf.people = {f"p{i}": [sub(10 + i, f"p{i}")] for i in range(5)}
        arena._first.add(3)
        asked, got = [], []
        for n in range(6):
            got.append(await self.look(crowd, [sub(200 + n, "p4"), sub(100, "zed")]))
            asked += self.cf.calls
        people = [c for c in asked if c != "list"]
        self.assertEqual(people, ["p3", "p0", "p1", "p2", "p4"], "whoever asked goes first")
        self.assertEqual(asked.count("list"), 6)
        self.assertEqual(got[0], {3: [(13, "OK")], 4: [(200, "OK")]})

    async def test_a_hiccup_is_tried_again(self):
        ann = self.roster((1, "ann", NOW))
        self.cf.people = {"ann": httpx.ConnectError("down")}
        with self.assertLogs(arena.log, "ERROR"):
            await self.look(ann, [sub(100, "zed")])
        self.cf.people = {"ann": [sub(3)]}
        self.assertEqual(await self.look(ann), {1: [(3, "OK")]})


class LoopTests(LookBase):
    """The loop itself, with the database replaced by counters."""

    def setUp(self):
        super().setUp()
        self.now = self.roster((1, "ann", NOW))
        self.loads, self.saves, self.watching = [], [], {1}
        self.cf.recent = [sub(0, "zed")]

        def load(viewers):
            self.loads.append(viewers)
            return self.now

        def save(_, news, __):
            self.saves.append(news)
            return self.now

        for target in (
            patch.object(arena, "_load", load),
            patch.object(arena, "_save", save),
            patch.object(arena, "_viewers", lambda: set(self.watching)),
            patch.object(arena, "_wake", asyncio.Event()),
            patch.object(arena, "POLL_INTERVAL_S", 0.01),
            patch.object(arena, "RETRY_S", 0.01),
        ):
            target.start()
            self.addCleanup(target.stop)

    async def run_for(self, seconds=0.15):
        task = asyncio.create_task(arena._loop())
        await asyncio.wait({task}, timeout=seconds)
        done = task.done()
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)
        return done

    async def test_the_database_is_left_alone_when_nothing_changed(self):
        self.assertFalse(await self.run_for())
        self.assertGreater(len(self.cf.calls), 5)
        self.assertEqual((len(self.loads), self.saves), (1, []))

    async def test_news_is_saved_once(self):
        self.cf.recent = [sub(5), sub(0, "zed")]
        await self.run_for()
        self.assertEqual([[s["id"] for s in n[1]] for n in self.saves], [[5]])

    async def test_a_failed_save_is_tried_again(self):
        self.cf.recent = [sub(5), sub(0, "zed")]
        real, tries = arena._save, []

        def flaky(*args):
            tries.append(1)
            if len(tries) == 1:
                raise OSError("database away")
            return real(*args)

        with patch.object(arena, "_save", flaky), self.assertLogs(arena.log, "ERROR"):
            self.assertFalse(await self.run_for())
        self.assertEqual((len(tries), len(self.saves)), (2, 1))

    async def test_a_poke_or_a_bell_asks_the_database_again(self):
        asyncio.get_running_loop().call_later(0.05, arena._wake.set)
        await self.run_for()
        self.assertEqual(len(self.loads), 2)
        self.loads.clear()
        soon = datetime.now(timezone.utc) + timedelta(seconds=0.05)
        self.now.next_wake = soon

        def load(_):
            self.loads.append(1)
            return self.now if len(self.loads) == 1 else self.roster((1, "ann", NOW))

        with patch.object(arena, "_load", load):
            await self.run_for()
        self.assertEqual(len(self.loads), 2)

    async def test_the_roster_is_refreshed_only_while_somebody_watches(self):
        with patch.object(arena, "ROSTER_S", 0.03):
            await self.run_for()
            self.assertGreater(len(self.loads), 2)
            self.loads.clear()
            self.watching = set()
            await self.run_for()
            self.assertEqual(len(self.loads), 1, "a race goes on without waking the database")

    async def test_a_marathon_stops_when_the_last_viewer_leaves(self):
        self.now.racing = False

        def load(viewers):
            return self.now if viewers else arena.Roster()

        with patch.object(arena, "_load", load):
            asyncio.get_running_loop().call_later(0.05, self.watching.clear)
            self.assertTrue(await self.run_for(0.5), "parked")
            self.assertGreater(len(self.cf.calls), 1)

    async def test_it_parks_when_nothing_is_on(self):
        self.now = arena.Roster()
        self.assertTrue(await self.run_for())
        self.assertEqual(self.cf.calls, [])

    async def test_it_survives_codeforces_being_down(self):
        self.cf.recent = httpx.ConnectError("down")
        with self.assertLogs(arena.log, "ERROR"):
            self.assertFalse(await self.run_for(0.05))


class PaceTests(IsolatedAsyncioTestCase):
    """The real cf_api.call, with the gap shortened and the network replaced."""

    def setUp(self):
        self.sent = []

    def network(self, answer):
        # A whole stand-in client: setting up a real one takes long enough to
        # delay the first request, which made the first gap look too short.
        class Client:
            def __init__(self, **_):
                pass

            async def __aenter__(self):
                return self

            async def __aexit__(self, *_):
                pass

            async def get(_, url, params=None):
                self.sent.append((time.monotonic(), url.rsplit("/", 1)[1]))
                return answer(len(self.sent))

        return patch.object(httpx, "AsyncClient", Client)

    @staticmethod
    def ok(_=0):
        return httpx.Response(200, json={"status": "OK", "result": [sub(0, "zed")]})

    async def test_looks_and_the_regular_sync_take_turns(self):
        async def sync_run():
            for _ in range(6):
                await cf_api.call("user.info", handles="x")

        roster = arena.Roster(live=True, racing=True, players=[arena.Player(1, "ann", NOW)])
        with (
            self.network(self.ok),
            patch.object(cf_api, "_lock", asyncio.Lock()),
            patch.object(cf_api, "MIN_INTERVAL_S", 0.1),
            # As if a request had just gone out, whichever tests ran before this one.
            patch.object(cf_api, "_last_call", time.monotonic()),
            patch.object(arena, "POLL_INTERVAL_S", 0.03),
            patch.object(arena, "_memory", arena.Memory()),
            patch.object(arena, "_wake", asyncio.Event()),
            patch.object(arena, "_load", lambda _: roster),
            patch.object(arena, "_viewers", lambda: {1}),
        ):
            loop = asyncio.create_task(arena._loop())
            await sync_run()
            loop.cancel()
            await asyncio.gather(loop, return_exceptions=True)
        gaps = [b[0] - a[0] for a, b in zip(self.sent, self.sent[1:])]
        # Sending starts just after the clock is read, later on a busy machine.
        self.assertGreater(min(gaps), 0.07, "never faster than the gap")
        order = [name for _, name in self.sent]
        # One between every two of the sync's six, bar the first if the loop starts late.
        self.assertGreaterEqual(order.count("problemset.recentStatus"), 4, order)
        for a, b in zip(order[2:], order[3:]):
            self.assertNotEqual(a, b, order)

    async def test_it_slows_down_after_a_refusal(self):
        refusals = (
            httpx.Response(429, request=httpx.Request("GET", cf_api.BASE)),
            httpx.Response(200, json={"status": "FAILED", "comment": "Call limit exceeded"}),
        )
        for refusal in refusals:
            with (
                self.subTest(refusal.status_code),
                self.network(lambda n: refusal if n == 1 else self.ok()),
                patch.object(cf_api, "_lock", asyncio.Lock()),
                patch.object(cf_api, "MIN_INTERVAL_S", 0),
                patch.object(cf_api, "last_refused", None),
                patch.object(cf_api.asyncio, "sleep", AsyncMock()),
            ):
                self.sent.clear()
                self.assertEqual(arena._interval(arena.Roster()), arena.POLL_INTERVAL_S)
                await cf_api.call("problemset.recentStatus")
                self.assertEqual(arena._interval(arena.Roster()), arena.SLOW_INTERVAL_S)
                cf_api.last_refused -= arena.SLOW_FOR_S + 1
                self.assertEqual(arena._interval(arena.Roster()), arena.POLL_INTERVAL_S)

    async def test_only_waiting_asks_each_person_once_a_minute(self):
        waiting = arena.Roster(live=True, racing=True, waiting=True)
        with patch.object(arena, "_memory", arena.Memory()):
            self.assertEqual(arena._interval(waiting), arena.ASK_AGAIN_S)
            arena._memory.unjudged = {(1, 10): 0.0, (1, 11): 0.0, (2, 12): 0.0}
            self.assertEqual(arena._interval(waiting), arena.ASK_AGAIN_S / 2)
            arena._memory.unjudged = {(u, u): 0.0 for u in range(100)}
            self.assertEqual(arena._interval(waiting), arena.SLOW_INTERVAL_S)


@skipUnless(isolated, "isolated DB only")
class SaveTests(Base):
    def problem(self, rid):
        contest = 990_000_000 + uuid4().int % 9_000_000
        pid = self.sql(
            """insert into problem_catalog(external_id,title,url,contest_id,rating)
            values(%s,'P','https://x.test',%s,1000) returning id""",
            f"{contest}A", contest,
        )[0]["id"]
        self.sql("insert into camp_problems values(%s,%s,1,'mixed')", rid, pid)
        return {"contestId": contest, "index": "A", "name": "P"}

    def save(self, uid, handle, *subs):
        roster = arena.Roster(live=True, players=[arena.Player(uid, handle, None)])
        return arena._save(roster, {uid: list(subs)}, set())

    def test_a_submission_reaches_the_round_and_its_verdict_follows(self):
        gid = self.guild()
        uid = self.member(gid)
        handle = self.sql("select cf_handle from users where id=%s", uid)[0]["cf_handle"]
        rid = self.round(gid, uid)
        problem, sid = self.problem(rid), uuid4().int % 10**12
        for verdict, stored in ((None, "TESTING"), ("WRONG_ANSWER",) * 2, ("OK", "OK"), ("OK", "OK")):
            self.save(uid, handle, sub(sid, handle, verdict, at=int(time.time()), problem=problem))
            rows = self.sql("select verdict from camp_attempts where round_id=%s", rid)
            self.assertEqual([r["verdict"] for r in rows], [stored])
        self.assertEqual(self.sql("select * from sync_state where user_id=%s", uid), [], "the cursor is the sync's")

    def test_the_roster_brings_back_what_is_still_being_judged(self):
        gid = self.guild()
        uid = self.member(gid)
        handle = self.sql("select cf_handle from users where id=%s", uid)[0]["cf_handle"]
        problem, now = self.problem(self.round(gid, uid)), int(time.time())
        ids = [uuid4().int % 10**12 for _ in range(4)]
        self.save(uid, handle,
                  sub(ids[0], handle, None, at=now, problem=problem),
                  sub(ids[1], handle, "TESTING", at=now, problem=problem),
                  sub(ids[2], handle, "OK", at=now, problem=problem),
                  sub(ids[3], handle, None, at=now - 90_000, problem=problem))
        with db.connect() as conn:
            got = arena._unjudged(conn, [arena.Player(uid, handle, None)])
        self.assertEqual(got, {(uid, ids[0]): None, (uid, ids[1]): "TESTING"})

    def test_an_unlinked_handle_is_not_written(self):
        gid = self.guild()
        uid = self.member(gid)
        handle = self.sql("select cf_handle from users where id=%s", uid)[0]["cf_handle"]
        problem = self.problem(self.round(gid, uid))
        self.sql("update users set cf_handle=null where id=%s", uid)
        self.save(uid, handle, sub(1, handle, at=int(time.time()), problem=problem))
        self.assertEqual(self.sql("select id from submissions where user_id=%s", uid), [])
