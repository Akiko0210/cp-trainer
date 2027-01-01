"""End-to-end checks for the Codeforces sync page loop.

No pytest — the worker has no test dependency and this is a script like the rest
of them. Point it at a scratch database and run it:

    DATABASE_URL='postgresql://…/scratch' uv run python test_sync.py

It creates its own tables' worth of rows under a throwaway handle, stubs
`cf_api.call` so nothing touches Codeforces, and drops what it made on the way
out. Exits non-zero on the first failed assertion.

What it is guarding, in order of how expensive each was to learn:

  * **Statements per page.** The whole point of batching. A page costs three
    statements regardless of size; the old loop cost about four *per
    submission*, which at 86ms per round trip to a hosted Postgres made a first
    sync take 20 minutes and get killed by the 15-minute Actions cap.
  * **The newest-first trap.** Codeforces returns submissions newest-first, so
    a cursor advanced mid-walk points at the newest id in the account and the
    next run stops immediately, never fetching the older pages. A killed walk
    must leave the cursor where it was, and must still keep its committed rows.
  * **Idempotency and the verdict upsert.** Re-running a sync is how every retry
    works, and TESTING -> OK has to land on the existing row rather than a new
    one.
  * **Repeated problems in one page.** `on conflict do update` refuses to touch
    the same row twice in one statement, and a page of submissions names the
    same problem over and over. The same rule applies to a repeated submission
    id, where it also decides *which* copy survives — the last, as the per-row
    upserts did, so a TESTING followed by an OK does not store TESTING.
"""

import asyncio
import logging
import os
import sys

import cf_api
import db
import seed_cf
import sync

logging.basicConfig(level=logging.WARNING, format="%(asctime)s %(message)s")

HANDLE = "__test_sync_handle__"
FAILURES: list[str] = []


# --- assertions -------------------------------------------------------------


def check(label: str, got, want) -> None:
    if got == want:
        print(f"  ok   {label}: {got}")
    else:
        print(f"  FAIL {label}: got {got!r}, want {want!r}")
        FAILURES.append(label)


def check_true(label: str, cond: bool) -> None:
    check(label, bool(cond), True)


# --- a fake Codeforces account ----------------------------------------------

# The fixture scopes its catalog assertions to one contest id, so that id must
# be one Codeforces cannot issue. It used to be 1700 — a real contest, whose
# six problems and eighteen cf_tag links are in any seeded catalog. The suite
# passed against a bare schema and failed five checks against a database that
# had been seeded, which is the one an operator is most likely to point it at.
CONTEST_ID = 999_000_001

# Two problems, so a page names the same problem more than once — that is the
# case that breaks a naive multi-row `on conflict do update`.
PROBLEMS = {
    "A": {
        "contestId": CONTEST_ID,
        "index": "A",
        "name": "Alpha",
        "rating": 800,
        "tags": ["greedy", "math"],
    },
    "B": {
        "contestId": CONTEST_ID,
        "index": "B",
        "name": "Beta",
        "rating": 1200,
        "tags": ["dp"],
    },
}


def account(n: int, verdicts: dict[int, str] | None = None) -> list[dict]:
    """`n` submissions, newest first, as user.status returns them."""
    verdicts = verdicts or {}
    subs = []
    for i in range(n, 0, -1):
        key = "A" if i % 2 else "B"
        subs.append(
            {
                "id": 1000 + i,
                "problem": PROBLEMS[key],
                "verdict": verdicts.get(1000 + i, "OK" if i % 3 else "WRONG_ANSWER"),
                "programmingLanguage": "GNU C++20",
                "creationTimeSeconds": 1_700_000_000 + i * 60,
                "timeConsumedMillis": 30 + i,
                "memoryConsumedBytes": 1024 * i,
                "author": {"participantType": "PRACTICE"},
            }
        )
    return subs


class FakeCF:
    """Stands in for cf_api.call. `fail_on_page` raises to simulate a kill;
    `on_page` runs before each user.status page is returned, to interleave
    concurrent database activity (an unbind) with the walk."""

    def __init__(
        self,
        subs: list[dict],
        fail_on_page: int | None = None,
        on_page=None,
    ):
        self.subs = subs
        self.fail_on_page = fail_on_page
        self.on_page = on_page
        self.status_calls = 0

    async def call(self, method: str, **params):
        if method == "user.info":
            return [{"rating": 1500, "maxRating": 1600, "rank": "specialist"}]
        if method != "user.status":
            raise AssertionError(f"unexpected CF method {method}")
        self.status_calls += 1
        if self.on_page:
            self.on_page(self.status_calls)
        if self.fail_on_page == self.status_calls:
            raise RuntimeError("simulated kill mid-walk")
        start, count = params["from"], params["count"]
        return self.subs[start - 1 : start - 1 + count]


def install(fake: FakeCF) -> FakeCF:
    cf_api.call = fake.call
    return fake


# --- statement counting -----------------------------------------------------


class CountingCursor:
    """Forwards to a real cursor, counting execute() calls. `box` lets several
    cursors share one tally."""

    def __init__(self, inner, box=None):
        self._inner = inner
        self._box = [0] if box is None else box

    @property
    def n(self) -> int:
        return self._box[0]

    def execute(self, *a, **kw):
        self._box[0] += 1
        return self._inner.execute(*a, **kw)

    def __getattr__(self, name):
        return getattr(self._inner, name)

    def __enter__(self):
        self._inner.__enter__()
        return self

    def __exit__(self, *a):
        return self._inner.__exit__(*a)


# --- fixtures ---------------------------------------------------------------


def setup(conn) -> int:
    """A throwaway user, plus the topics the CF tag mapping needs."""
    with conn.cursor() as cur:
        cur.execute(
            "delete from submissions where user_id in"
            " (select id from users where cf_handle = %s)",
            (HANDLE,),
        )
        cur.execute(
            "delete from sync_state where user_id in"
            " (select id from users where cf_handle = %s)",
            (HANDLE,),
        )
        cur.execute(
            "delete from topic_mastery where user_id in"
            " (select id from users where cf_handle = %s)",
            (HANDLE,),
        )
        cur.execute("delete from users where cf_handle = %s", (HANDLE,))
        cur.execute(
            "insert into users (cf_handle, display_name) values (%s, %s) returning id",
            (HANDLE, "sync test"),
        )
        user_id = cur.fetchone()["id"]

    conn.commit()
    seed_cf._cache = None  # the tag->topic map is cached per process
    return user_id


def teardown(conn, user_id: int) -> None:
    with conn.cursor() as cur:
        cur.execute("delete from submissions where user_id = %s", (user_id,))
        cur.execute("delete from topic_mastery where user_id = %s", (user_id,))
        cur.execute("delete from sync_state where user_id = %s", (user_id,))
        cur.execute("delete from users where id = %s", (user_id,))
        cur.execute(
            "delete from problem_topics where problem_id in"
            " (select id from problem_catalog where contest_id = %s)",
            (CONTEST_ID,),
        )
        cur.execute("delete from problem_catalog where contest_id = %s", (CONTEST_ID,))
    conn.commit()


def counts(conn, user_id: int) -> dict:
    with conn.cursor() as cur:
        cur.execute(
            "select count(*) as n from submissions where user_id = %s", (user_id,)
        )
        subs = cur.fetchone()["n"]
        cur.execute(
            "select last_synced_submission_id as c, status from sync_state"
            " where user_id = %s and source = 'cf_api'",
            (user_id,),
        )
        row = cur.fetchone() or {}
        cur.execute(
            "select count(*) as n from problem_catalog where contest_id = %s",
            (CONTEST_ID,),
        )
        probs = cur.fetchone()["n"]
        cur.execute(
            "select count(*) as n from problem_topics pt"
            " join problem_catalog p on p.id = pt.problem_id"
            " where p.contest_id = %s and pt.origin = 'cf_tag'",
            (CONTEST_ID,),
        )
        links = cur.fetchone()["n"]
    return {
        "submissions": subs,
        "cursor": row.get("c"),
        "status": row.get("status"),
        "problems": probs,
        "links": links,
    }


# --- the tests --------------------------------------------------------------


def test_statements_per_page(conn, user_id: int) -> None:
    """Three statements per page, whatever the page size. This is the fix."""
    print("\nstatements per page")
    topic_ids = seed_cf.tag_topic_ids(conn)
    for size in (1, 10, 500):
        with conn.cursor() as inner:
            cur = CountingCursor(inner)
            sync.write_page(cur, user_id, account(size), topic_ids)
            check(f"{size:>3} submissions -> statements", cur.n, 3)
        conn.rollback()
    # The old loop was ~4 per submission; 500 rows would have been ~2,000
    # statements, which at 86ms per round trip is nearly three minutes.


async def test_first_sync(conn, user_id: int) -> dict:
    """A full first sync, paginated, from an empty cursor."""
    print("\nfirst sync (5 submissions, 2 per page)")
    fake = install(FakeCF(account(5)))
    result = await sync.sync_user(conn, user_id)
    c = counts(conn, user_id)
    check("new_submissions", result["new_submissions"], 5)
    check("submissions stored", c["submissions"], 5)
    check("problems stored", c["problems"], 2)
    check("cf_tag links", c["links"], 3)  # greedy+math on A, dp on B
    check("cursor at newest id", c["cursor"], 1005)
    check("status", c["status"], "ok")
    # 5 submissions at 2 per page: pages of 2, 2, 1 — the short page ends it.
    check("CF status calls", fake.status_calls, 3)
    return c


async def test_idempotent(conn, user_id: int, before: dict) -> None:
    """Re-running changes nothing. Every retry depends on this."""
    print("\nre-run is a no-op")
    install(FakeCF(account(5)))
    result = await sync.sync_user(conn, user_id)
    check("new_submissions", result["new_submissions"], 0)
    check("counts unchanged", counts(conn, user_id), before)


async def test_verdict_upsert(conn, user_id: int) -> None:
    """TESTING -> OK lands on the existing row, not a new one."""
    print("\nverdict update on re-sync")
    with conn.cursor() as cur:
        cur.execute(
            "update submissions set verdict = 'TESTING'"
            " where user_id = %s and external_submission_id = 1003",
            (user_id,),
        )
        cur.execute(
            "update sync_state set last_synced_submission_id = 0"
            " where user_id = %s and source = 'cf_api'",
            (user_id,),
        )
    conn.commit()

    # CF now reports OK for that submission — the exact TESTING -> OK case the
    # upsert's update branch exists for.
    install(FakeCF(account(5, verdicts={1003: "OK"})))
    await sync.sync_user(conn, user_id)

    with conn.cursor() as cur:
        cur.execute(
            "select verdict from submissions"
            " where user_id = %s and external_submission_id = 1003",
            (user_id,),
        )
        verdict = cur.fetchone()["verdict"]
    check("verdict corrected", verdict, "OK")
    check("no duplicate row", counts(conn, user_id)["submissions"], 5)


def test_duplicate_id_in_page(conn, user_id: int) -> None:
    """One page naming the same id twice keeps the *last* one.

    `on conflict do update` refuses two hits on one target in a single
    statement, so the page has to be deduped before it is written — and which
    copy survives is not arbitrary. The per-row upserts this batching replaced
    executed in order, so the last write won; keeping the first instead would
    pin a stale TESTING over the OK that followed it.
    """
    print("\nsame id twice in one page")
    topic_ids = seed_cf.tag_topic_ids(conn)
    page = account(1)
    dup = dict(page[0], verdict="TESTING")
    with conn.cursor() as cur:
        # TESTING first, then OK — the order CF would report them in.
        sync.write_page(cur, user_id, [dup, dict(page[0], verdict="OK")], topic_ids)
        cur.execute(
            "select verdict from submissions"
            " where user_id = %s and external_submission_id = %s",
            (user_id, page[0]["id"]),
        )
        check("last occurrence wins", cur.fetchone()["verdict"], "OK")
    conn.rollback()


async def test_incremental(conn, user_id: int) -> None:
    """New submissions arrive; the walk stops at the first known id."""
    print("\nincremental sync")
    fake = install(FakeCF(account(7)))
    result = await sync.sync_user(conn, user_id)
    c = counts(conn, user_id)
    check("new_submissions", result["new_submissions"], 2)
    check("submissions stored", c["submissions"], 7)
    check("cursor advanced", c["cursor"], 1007)
    # Two new submissions at 2 per page: page one is all new, so it takes a
    # second page to meet a known id and learn the walk is done.
    check("stopped at the first known id", fake.status_calls, 2)


async def test_killed_walk_keeps_cursor(conn, user_id: int) -> None:
    """The newest-first trap: a walk killed mid-way must not move the cursor,
    and must keep the rows it already committed."""
    print("\nkilled mid-walk")
    with conn.cursor() as cur:
        cur.execute("delete from submissions where user_id = %s", (user_id,))
        cur.execute(
            "update sync_state set last_synced_submission_id = 0"
            " where user_id = %s and source = 'cf_api'",
            (user_id,),
        )
    conn.commit()

    install(FakeCF(account(5), fail_on_page=2))
    try:
        await sync.sync_user(conn, user_id)
        check("raised", "no exception", "RuntimeError")
    except RuntimeError:
        pass

    c = counts(conn, user_id)
    check("page 1 rows kept", c["submissions"], 2)
    check("cursor NOT advanced", c["cursor"], 0)
    check("status", c["status"], "error")

    # And the next run picks up the whole history rather than stopping at the
    # newest id — which is exactly what a mid-walk cursor would have caused.
    install(FakeCF(account(5)))
    await sync.sync_user(conn, user_id)
    c = counts(conn, user_id)
    check("recovered fully", c["submissions"], 5)
    check("cursor at newest id", c["cursor"], 1005)


async def test_cursor_survives_refit_failure(conn, user_id: int) -> None:
    """The cursor is written with the rows it covers, not after the mastery
    refit — so a run that dies in the refit keeps the work it committed."""
    print("\nkilled during the mastery refit")
    with conn.cursor() as cur:
        cur.execute("delete from submissions where user_id = %s", (user_id,))
        cur.execute(
            "update sync_state set last_synced_submission_id = 0"
            " where user_id = %s and source = 'cf_api'",
            (user_id,),
        )
    conn.commit()

    def boom(*a, **kw):
        raise RuntimeError("simulated kill during refit")

    real_recompute = sync.mastery.recompute_user
    sync.mastery.recompute_user = boom
    install(FakeCF(account(5)))
    try:
        await sync.sync_user(conn, user_id)
        check("raised", "no exception", "RuntimeError")
    except RuntimeError:
        pass
    finally:
        sync.mastery.recompute_user = real_recompute

    c = counts(conn, user_id)
    check("rows kept", c["submissions"], 5)
    check("cursor advanced anyway", c["cursor"], 1005)

    # So the retry is incremental rather than a full re-walk.
    fake = install(FakeCF(account(5)))
    result = await sync.sync_user(conn, user_id)
    check("retry re-reads nothing", result["new_submissions"], 0)
    check("retry reads one page", fake.status_calls, 1)


class ConnProxy:
    """Forwards to a real connection, handing out counting cursors."""

    def __init__(self, inner):
        self._inner = inner
        self._box = [0]

    @property
    def n(self) -> int:
        return self._box[0]

    def cursor(self, *a, **kw):
        return CountingCursor(self._inner.cursor(*a, **kw), self._box)

    def __getattr__(self, name):
        return getattr(self._inner, name)


async def test_refit_skipped_when_idle(conn, user_id: int) -> None:
    """A pass that finds nothing must not rewrite mastery — the refit was the
    bulk of every idle pass's write load, against a database billed on being
    awake. But "nothing" has to mean nothing: a timed attempt finishing (the
    only solve signal Kattis ever produces — no submission arrives) and rows
    aging past the daily freshness floor both still refit."""
    print("\nidle pass skips the mastery refit")
    calls = [0]
    real = sync.mastery.recompute_user

    def counting(c, uid):
        calls[0] += 1
        return real(c, uid)

    sync.mastery.recompute_user = counting
    install(FakeCF(account(5)))
    try:
        # Nothing new, previous run clean, rows fresh: skip.
        await sync.sync_user(conn, user_id)
        check("idle pass skips refit", calls[0], 0)

        # A timed attempt ended since the last refit: mastery input moved
        # even though the mirror didn't.
        with conn.cursor() as cur:
            cur.execute(
                """insert into attempts
                     (user_id, problem_id, started_at, ended_at, outcome,
                      debug_time_s)
                   select %s, id, now() - interval '10 minutes', now(), 'ac', 60
                   from problem_catalog where external_id = %s""",
                (user_id, f"{CONTEST_ID}A"),
            )
        conn.commit()
        await sync.sync_user(conn, user_id)
        check("ended attempt forces refit", calls[0], 1)

        # Rows past the daily floor refit too: freshness decays with the
        # clock even when no input changes.
        with conn.cursor() as cur:
            cur.execute(
                "update topic_mastery set computed_at = now() - interval '25 hours'"
                " where user_id = %s",
                (user_id,),
            )
        conn.commit()
        await sync.sync_user(conn, user_id)
        check("stale rows force refit", calls[0], 2)
    finally:
        sync.mastery.recompute_user = real
        with conn.cursor() as cur:
            cur.execute("delete from attempts where user_id = %s", (user_id,))
        conn.commit()


async def test_seed_problemset(conn) -> None:
    """The problemset seeder batches too — ~14,000 problems, one round trip
    each, is the 67 minutes DEPLOY.md used to budget for."""
    print("\nproblemset seed")
    problems = [
        PROBLEMS["A"],
        PROBLEMS["B"],
        PROBLEMS["A"],  # the set should not name one conflict target twice
        {"name": "acmsguru relic"},  # no contestId/index, no catalog key
    ]

    async def fake(method, **params):
        check("seed calls problemset.problems", method, "problemset.problems")
        return {"problems": problems}

    cf_api.call = fake
    proxy = ConnProxy(conn)
    n = await seed_cf.seed_problemset(proxy)

    check("problems ingested", n, 2)
    check_true("statements stay in single digits", proxy.n < 10)
    with conn.cursor() as cur:
        cur.execute(
            "select count(*) as n from problem_catalog where contest_id = %s",
            (CONTEST_ID,),
        )
        check("catalog rows", cur.fetchone()["n"], 2)
        cur.execute(
            "select count(*) as n from problem_topics pt"
            " join problem_catalog p on p.id = pt.problem_id"
            " where p.contest_id = %s and pt.origin = 'cf_tag'",
            (CONTEST_ID,),
        )
        check("cf_tag links", cur.fetchone()["n"], 3)


def test_seeder_helpers(conn, user_id: int) -> None:
    """seed_cf imports the single-problem forms; they must still work."""
    print("\nsingle-problem helpers (used by seed_cf)")
    topic_ids = seed_cf.tag_topic_ids(conn)
    with conn.cursor() as cur:
        pid = sync.upsert_problem(cur, PROBLEMS["A"])
        check_true("upsert_problem returns an id", isinstance(pid, int))
        sync.link_cf_tags(cur, pid, PROBLEMS["A"]["tags"], topic_ids)
        cur.execute(
            "select count(*) as n from problem_topics"
            " where problem_id = %s and origin = 'cf_tag'",
            (pid,),
        )
        check("links written", cur.fetchone()["n"], 2)
        # A problem with no contestId/index (the acmsguru archive) has no key.
        check("acmsguru problem skipped", sync.upsert_problem(cur, {"name": "x"}), None)
    conn.commit()


async def test_quick_leaves_cursor(conn, user_id: int) -> None:
    """quick=true reads only the newest page, so on a fresh account it must not
    claim the history behind it."""
    print("\nquick path on a fresh account")
    with conn.cursor() as cur:
        cur.execute("delete from submissions where user_id = %s", (user_id,))
        cur.execute(
            "update sync_state set last_synced_submission_id = 0"
            " where user_id = %s and source = 'cf_api'",
            (user_id,),
        )
    conn.commit()

    fake = install(FakeCF(account(120)))
    result = await sync.sync_user(conn, user_id, quick=True)
    c = counts(conn, user_id)
    check("read one page only", fake.status_calls, 1)
    check("stored the newest 50", c["submissions"], 50)
    check("cursor NOT advanced", c["cursor"], 0)
    check("new_submissions", result["new_submissions"], 50)

    # The full sync behind it still gets everything.
    install(FakeCF(account(120)))
    await sync.sync_user(conn, user_id)
    c = counts(conn, user_id)
    check("full sync backfills", c["submissions"], 120)
    check("cursor at newest id", c["cursor"], 1120)


async def test_late_results(conn, user_id: int) -> None:
    """A submission mirrored while it was being judged sits behind the cursor.
    Its result still has to arrive, and one Codeforces dropped has to go."""
    print("\nresults that come late")

    def account_now(verdict, drop=()):
        subs = [s for s in account(6) if s["id"] not in drop]
        for s in subs:
            if s["id"] in (1005, 1006):
                s["verdict"] = verdict
        return subs

    def stored() -> list:
        with conn.cursor() as cur:
            cur.execute(
                "select external_submission_id as id, verdict from submissions"
                " where user_id = %s and external_submission_id >= 1005 order by 1",
                (user_id,),
            )
            got = [(r["id"], r["verdict"]) for r in cur.fetchall()]
        conn.commit()
        return got

    async def run(subs, **kw):
        fake = install(FakeCF(subs))
        return await sync.sync_user(conn, user_id, **kw), fake.status_calls

    with conn.cursor() as cur:
        cur.execute("delete from submissions where user_id = %s", (user_id,))
        cur.execute(
            "update sync_state set last_synced_submission_id = 0"
            " where user_id = %s and source = 'cf_api'",
            (user_id,),
        )
    conn.commit()

    await run(account_now(None))
    check("saved unjudged", stored(), [(1005, None), (1006, None)])
    check("cursor moved past them", counts(conn, user_id)["cursor"], 1006)

    r, _ = await run(account_now("TESTING"))
    check("still judging: nothing to do", (r["late_results"], r["topics_recomputed"]), (0, 0))

    r, calls = await run(account_now("OK"))
    check("both results arrive", stored(), [(1005, "OK"), (1006, "OK")])
    check("counted as late, not new", (r["late_results"], r["new_submissions"]), (2, 0))
    check_true("mastery refitted", r["topics_recomputed"] > 0)
    check("no extra request", calls, 1)
    r, _ = await run(account_now("OK"))
    check("then idle again", (r["late_results"], r["topics_recomputed"]), (0, 0))

    def unjudge(age: str) -> None:
        with conn.cursor() as cur:
            cur.execute(
                "update submissions set verdict = null, submitted_at = now() - %s::interval"
                " where user_id = %s and external_submission_id in (1005, 1006)",
                (age, user_id),
            )
        conn.commit()

    unjudge("1 minute")
    await run(account_now("OK"), quick=True)
    check("the quick check gets them too", stored(), [(1005, "OK"), (1006, "OK")])

    unjudge("10 minutes")
    await run(account_now("OK", drop=(1005,)))
    check("missing but recent is kept", stored(), [(1005, None), (1006, "OK")])
    unjudge("2 hours")
    await run(account_now("OK", drop=(1005,)))
    check("missing for good is dropped", stored(), [(1006, "OK")])
    unjudge("2 hours")
    await run([])
    check("an empty answer drops nothing", stored(), [(1006, None)])

    async def renamed(method, **_):
        raise cf_api.CFError("handles: User with handle x not found")

    cf_api.call = renamed
    try:
        await sync.sync_user(conn, user_id)
    except cf_api.CFError:
        pass
    check("a renamed account stops waiting", stored(), [])
    check_true("and keeps its history", counts(conn, user_id)["submissions"] >= 4)

    # The arena saved a late result itself; only this tells the sync to refit.
    await run(account(6))
    sync.refit_due.add(user_id)
    r, _ = await run(account(6))
    check_true("refit after the arena's late result", r["topics_recomputed"] > 0)
    check("once", sync.refit_due, set())


async def test_unbind_mid_walk(conn, user_id: int) -> None:
    """Unbinding while a walk is in flight: the app purges the mirror, so the
    walk must stop rather than repopulate it with the old handle's rows or
    re-create sync_state (see sync._still_bound)."""
    print("\nunbound mid-walk")
    with conn.cursor() as cur:
        cur.execute("delete from submissions where user_id = %s", (user_id,))
        cur.execute(
            "update sync_state set last_synced_submission_id = 0"
            " where user_id = %s and source = 'cf_api'",
            (user_id,),
        )
    conn.commit()

    def unbind(page: int) -> None:
        # What the app's DELETE /api/user does, between page commits.
        if page != 2:
            return
        with conn.cursor() as cur:
            cur.execute(
                "delete from submissions where user_id = %s and source = 'cf_api'",
                (user_id,),
            )
            cur.execute("delete from topic_mastery where user_id = %s", (user_id,))
            cur.execute(
                "delete from sync_state where user_id = %s and source = 'cf_api'",
                (user_id,),
            )
            cur.execute(
                "update users set cf_handle = null, cf_rating = null,"
                " cf_max_rating = null, cf_rank = null where id = %s",
                (user_id,),
            )
        conn.commit()

    install(FakeCF(account(5), on_page=unbind))
    try:
        await sync.sync_user(conn, user_id)
        check("raised", "no exception", "ValueError")
    except ValueError:
        pass

    c = counts(conn, user_id)
    check("mirror stays purged", c["submissions"], 0)
    check("sync_state stays gone", c["status"], None)
    with conn.cursor() as cur:
        cur.execute(
            "select cf_handle, cf_rating from users where id = %s", (user_id,)
        )
        row = cur.fetchone()
    check("handle stays unbound", row["cf_handle"], None)
    check("rating not resurrected", row["cf_rating"], None)

    # Re-binding starts over: no cursor, so a full walk mirrors everything.
    with conn.cursor() as cur:
        cur.execute(
            "update users set cf_handle = %s where id = %s", (HANDLE, user_id)
        )
    conn.commit()
    install(FakeCF(account(5)))
    await sync.sync_user(conn, user_id)
    c = counts(conn, user_id)
    check("rebind mirrors fully", c["submissions"], 5)
    check("cursor at newest id", c["cursor"], 1005)


# --- runner -----------------------------------------------------------------


async def main() -> int:
    if not os.environ.get("DATABASE_URL"):
        print("DATABASE_URL is not set — point this at a scratch database")
        return 2

    # Small pages, so pagination is exercised without 2,000-row fixtures.
    sync.PAGE_SIZE = 2

    with db.connect() as conn:
        user_id = setup(conn)
        try:
            test_statements_per_page(conn, user_id)
            before = await test_first_sync(conn, user_id)
            await test_idempotent(conn, user_id, before)
            await test_verdict_upsert(conn, user_id)
            test_duplicate_id_in_page(conn, user_id)
            await test_incremental(conn, user_id)
            await test_killed_walk_keeps_cursor(conn, user_id)
            await test_cursor_survives_refit_failure(conn, user_id)
            await test_refit_skipped_when_idle(conn, user_id)
            await test_seed_problemset(conn)
            test_seeder_helpers(conn, user_id)
            await test_quick_leaves_cursor(conn, user_id)
            await test_late_results(conn, user_id)
            await test_unbind_mid_walk(conn, user_id)
        finally:
            teardown(conn, user_id)

    print()
    if FAILURES:
        print(f"{len(FAILURES)} FAILED: {', '.join(FAILURES)}")
        return 1
    print("all checks passed")
    return 0


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
