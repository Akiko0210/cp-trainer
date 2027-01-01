"""Codeforces sync pipeline (handoff §5): passive full-history mirror.

Per run:
  1. Refresh the user's rating/rank from user.info.
  2. Pull new submissions since sync_state.last_synced_submission_id
     (full paginated history on first run); upsert problems + submissions.
     Older ones that had no result yet are checked again on the same pages.
  3. Reconcile: attach submissions to attempts by (problem, time window) and
     derive time_to_first_submit_s / debug_time_s from judge timestamps —
     the judge wins on facts it records.
  4. Recompute topic mastery for the user.

Steps 3–4 are skipped when provably nothing changed since the last clean run
(no new submissions, rating unchanged, no timed attempt ended, rows younger
than MASTERY_REFRESH_HOURS). Most scheduler passes find nothing, and the
refit was the bulk of each pass's database write load.
"""

import asyncio
import logging
import time
from datetime import datetime, timezone

import psycopg

import cf_api
import db
import mastery
from seed_cf import tag_topic_ids

log = logging.getLogger("sync")

# (user, handle) -> the time up to which nothing of theirs is missing from the
# mirror, by Codeforces' clock. Only complete walks count. Lost on a restart,
# at the cost of asking about everyone once. See refresh_members.
_complete_to: dict[tuple[int, str], float] = {}
# How far this machine's clock may run ahead of Codeforces'.
CLOCK_SLACK_S = 60

# A submission Codeforces hasn't judged: no verdict yet, or this one.
UNJUDGED = (None, "TESTING")
# An unjudged submission this old that Codeforces doesn't list is gone for good.
# Younger, the two lists it appears on may simply not agree yet.
GONE_AFTER_S = 3600

# Users whose late verdicts the arena saved. Those sit behind the cursor, so
# nothing else would tell the next sync to refit their mastery.
refit_due: set[int] = set()

PAGE_SIZE = 2000

# Postgres binds at most 65535 parameters per statement. Every batch below is
# split to stay under it, so PAGE_SIZE can be raised later without anyone
# tripping over a limit they didn't know was there.
MAX_BIND_PARAMS = 60000

# How stale the mastery rows may grow before a pass with no new data refits
# them anyway. The refit is not free of time even when its inputs are
# unchanged — `score`'s freshness factor decays with the clock — but its
# half-life is 90 days, so daily is indistinguishable from continuous. What
# the daily floor buys: the scheduler's every-idle-pass refit was ~400 row
# writes per user (each one firing the standings pg_notify) against a database
# that bills for being awake.
MASTERY_REFRESH_HOURS = 24


def _refit_needed(cur, user_id: int) -> bool:
    """Whether the mastery rows are behind their inputs despite no new
    submissions: a timed attempt finished since the last refit (the Kattis/ICPC
    path — the timer is the only solve signal there, no submission ever
    arrives), the rows have aged past the daily freshness floor, or they were
    never computed at all."""
    cur.execute(
        """
        with m as (select max(computed_at) as computed
                     from topic_mastery where user_id = %(uid)s),
             a as (select max(ended_at) as attempted
                     from attempts where user_id = %(uid)s)
        select (m.computed is null
                or m.computed < now() - make_interval(hours => %(hours)s)
                or a.attempted > m.computed) as needed
        from m, a
        """,
        {"uid": user_id, "hours": MASTERY_REFRESH_HOURS},
    )
    return bool(cur.fetchone()["needed"])


def _chunked(rows: list, params_per_row: int):
    """Split rows so one statement never exceeds the bind-parameter limit."""
    size = max(1, MAX_BIND_PARAMS // params_per_row)
    for i in range(0, len(rows), size):
        yield rows[i : i + size]


def external_id(prob: dict) -> str | None:
    """CF `problem` -> our catalog key, or None for problems that have none
    (the acmsguru archive carries no contestId/index)."""
    if "contestId" not in prob or "index" not in prob:
        return None
    return f"{prob['contestId']}{prob['index']}"


def upsert_problems(cur, probs: list[dict]) -> dict[str, int]:
    """Upsert CF `problem` objects in one statement per chunk.

    Returns {external_id: problem_id}. Against a hosted Postgres a round trip is
    ~86ms and 500 rows in one call cost the same as one row, so batching here is
    the difference between a 20-minute first sync and a few seconds.
    """
    rows: dict[str, tuple] = {}
    for prob in probs:
        key = external_id(prob)
        if key is None:
            continue
        # Dedupe within the statement: `on conflict do update` raises "cannot
        # affect row a second time" if one VALUES list names the same conflict
        # target twice, and a page of submissions repeats problems constantly.
        rows[key] = (
            key,
            prob["contestId"],
            prob.get("name", key),
            f"https://codeforces.com/contest/{prob['contestId']}/problem/{prob['index']}",
            prob.get("rating"),
            prob.get("tags", []),
        )

    ids: dict[str, int] = {}
    for chunk in _chunked(list(rows.values()), 6):
        values = ",".join(["('cf',%s,%s,%s,%s,%s,%s)"] * len(chunk))
        cur.execute(
            f"""
            insert into problem_catalog
              (source, external_id, contest_id, title, url, rating, tags)
            values {values}
            on conflict (source, external_id) do update set
              contest_id = coalesce(problem_catalog.contest_id, excluded.contest_id),
              rating = coalesce(problem_catalog.rating, excluded.rating),
              tags = case when problem_catalog.tags = '{{}}' then excluded.tags
                          else problem_catalog.tags end
            returning id, external_id
            """,
            [v for row in chunk for v in row],
        )
        # The conflict branch always fires, so every input row comes back.
        ids.update({r["external_id"]: r["id"] for r in cur.fetchall()})
    return ids


def link_cf_tags_batch(cur, pairs: set[tuple[int, int]]) -> None:
    """Insert (problem_id, topic_id) cf_tag links, one statement per chunk.

    Sorted so that two syncs touching the same problems take the row locks in
    the same order.
    """
    for chunk in _chunked(sorted(pairs), 2):
        values = ",".join(["(%s,%s,'cf_tag')"] * len(chunk))
        cur.execute(
            f"""
            insert into problem_topics (problem_id, topic_id, origin)
            values {values} on conflict do nothing
            """,
            [v for pair in chunk for v in pair],
        )


def upsert_problem(cur, prob: dict) -> int | None:
    """Single-problem form of upsert_problems; used by the problemset seeder."""
    return next(iter(upsert_problems(cur, [prob]).values()), None)


def link_cf_tags(cur, problem_id: int, tags: list[str], topic_ids: dict) -> None:
    """Link a problem to the topic of each of its CF tags."""
    pairs = {(problem_id, topic_ids[t]) for t in tags if topic_ids.get(t)}
    if pairs:
        link_cf_tags_batch(cur, pairs)


def write_page(cur, user_id: int, subs: list[dict], topic_ids: dict) -> None:
    """Write one page of submissions in three batched phases.

    Three statements per page (plus chunking) instead of ~4 per submission,
    which is what the page loop used to cost. Nothing about *what* is written
    changes — in particular the submissions insert is still an upsert, because
    verdicts genuinely change (TESTING -> OK) and a re-run must correct them.
    """
    problem_ids = upsert_problems(cur, [s.get("problem", {}) for s in subs])

    links: set[tuple[int, int]] = set()
    # Keyed by submission id for the same one-conflict-target-per-statement
    # rule as above — but keyed rather than skipped, so the *last* occurrence
    # wins. That is what the per-row upserts this replaced did, and it is the
    # direction that matters: a page naming one id as TESTING and then OK has
    # to store OK. Dropping the later row would pin the stale verdict until
    # some future run happened to touch it again.
    rows: dict[int, tuple] = {}
    for s in subs:
        prob = s.get("problem", {})
        problem_id = problem_ids.get(external_id(prob))
        if problem_id is not None:
            for tag in prob.get("tags", []):
                tid = topic_ids.get(tag)
                if tid:
                    links.add((problem_id, tid))
        rows[s["id"]] = (
            user_id,
            problem_id,
            s.get("verdict"),
            s.get("programmingLanguage"),
            s["creationTimeSeconds"],
            s.get("timeConsumedMillis"),
            s.get("memoryConsumedBytes"),
            (s.get("author") or {}).get("participantType"),
            s["id"],
        )

    link_cf_tags_batch(cur, links)

    for chunk in _chunked(list(rows.values()), 9):
        values = ",".join(
            ["(%s,%s,%s,%s,to_timestamp(%s),%s,%s,%s,'cf_api',%s)"] * len(chunk)
        )
        cur.execute(
            f"""
            insert into submissions
              (user_id, problem_id, verdict, language, submitted_at,
               time_ms, memory_bytes, participant_type, source,
               external_submission_id)
            values {values}
            on conflict (user_id, source, external_submission_id)
              do update set verdict = excluded.verdict,
                            time_ms = excluded.time_ms,
                            memory_bytes = excluded.memory_bytes,
                            participant_type = excluded.participant_type
            """,
            [v for row in chunk for v in row],
        )


def _unjudged(cur, user_id: int) -> dict[int, float]:
    """Submissions we hold without a result -> when they were sent."""
    cur.execute(
        """
        select external_submission_id as id, extract(epoch from submitted_at)::float8 as sent
          from submissions
         where user_id = %s and source = 'cf_api' and (verdict is null or verdict = 'TESTING')
        """,
        (user_id,),
    )
    return {r["id"]: r["sent"] for r in cur.fetchall()}


def _drop_unjudged(cur, user_id: int, ids: list[int]) -> None:
    """Forget submissions that will never get a result. Only ever unjudged ones."""
    cur.execute(
        """
        delete from submissions
         where user_id = %s and source = 'cf_api' and external_submission_id = any(%s)
           and (verdict is null or verdict = 'TESTING')
        """,
        (user_id, ids),
    )


def _still_bound(cur, user_id: int, handle: str) -> bool:
    """Is `handle` still the one this user is bound to?

    The walk races the app's unbind/rebind: the handle was read once at the
    start, pages commit one at a time, and a first sync can run for minutes.
    Unbinding purges the mirror — a walk still in flight would repopulate it
    with the old handle's rows, re-create sync_state, and (at the end) write
    rating fields back onto an account that just removed them. So every page
    re-checks the binding before it writes. Case-insensitive, because CF
    handles are and a re-link may change only the casing.
    """
    cur.execute("select cf_handle from users where id = %s", (user_id,))
    row = cur.fetchone()
    return bool(
        row and row["cf_handle"] and row["cf_handle"].lower() == handle.lower()
    )


def _persist_cursor(cur, user_id: int, last_synced: int) -> None:
    """Advance the resume point, in the same transaction as the rows it covers.

    Only ever called once a walk is complete, and that restriction is the whole
    subtlety. Codeforces returns submissions newest-first, so after page one
    `max_seen` is already the newest id in the account — persisting it mid-walk
    would make the next run stop at page one and never fetch the *older* pages,
    silently losing history. A walk is complete when it meets a submission we
    already hold, or runs off the end of the account.

    It lives here rather than after reconcile + the mastery refit (where it used
    to be) so that a run killed during the refit still records the submissions
    it had already committed.
    """
    cur.execute(
        """
        update sync_state set last_synced_submission_id = %s
        where user_id = %s and source = 'cf_api'
        """,
        (last_synced, user_id),
    )


async def sync_user(conn: psycopg.Connection, user_id: int, quick: bool = False) -> dict:
    """Mirror one user's CF history. quick=True fetches only the newest page
    (used by the solve view to catch a verdict right after submitting)."""
    with conn.cursor() as cur:
        cur.execute("select * from users where id = %s", (user_id,))
        user = cur.fetchone()
        if not user or not user["cf_handle"]:
            raise ValueError(f"user {user_id} has no cf_handle")
        handle = user["cf_handle"]

        # Whether the LAST run finished cleanly, read before this run stamps
        # 'running' over it. A run that died in the mastery refit left correct
        # submissions and wrong mastery rows; the retry must refit even though
        # it will find zero new submissions (see _refit_needed).
        cur.execute(
            "select status from sync_state where user_id = %s and source = 'cf_api'",
            (user_id,),
        )
        row = cur.fetchone()
        prev_ok = bool(row and row["status"] == "ok")

        cur.execute(
            """
            insert into sync_state (user_id, source, status, last_run_at)
            values (%s, 'cf_api', 'running', now())
            on conflict (user_id, source)
              do update set status = 'running', message = null, last_run_at = now()
            returning last_synced_submission_id
            """,
            (user_id,),
        )
        last_synced = cur.fetchone()["last_synced_submission_id"] or 0
    conn.commit()

    try:
        result = await _run(conn, user_id, handle, last_synced, quick, prev_ok)
        # last_synced_submission_id is not written here: _run persists it with
        # the rows it covers, so that work already committed survives a run that
        # dies later on (see _persist_cursor).
        with conn.cursor() as cur:
            cur.execute(
                """
                update sync_state set status = 'ok', message = null, last_run_at = now()
                where user_id = %s and source = 'cf_api'
                """,
                (user_id,),
            )
        conn.commit()
        return result
    except Exception as e:
        conn.rollback()
        with conn.cursor() as cur:
            if (
                isinstance(e, cf_api.CFError)
                and "not found" in str(e).lower()
                and _still_bound(cur, user_id, handle)
            ):
                # A renamed account: nobody can ask about these any more.
                old = time.time() - GONE_AFTER_S
                gone = [i for i, sent in _unjudged(cur, user_id).items() if sent < old]
                _drop_unjudged(cur, user_id, gone)
            cur.execute(
                """
                update sync_state set status = 'error', message = %s, last_run_at = now()
                where user_id = %s and source = 'cf_api'
                """,
                (str(e)[:500], user_id),
            )
        conn.commit()
        raise


async def _run(
    conn, user_id: int, handle: str, last_synced: int, quick: bool, prev_ok: bool
) -> dict:
    rating_changed = False
    if not quick:
        info = (await cf_api.call("user.info", handles=handle))[0]
        with conn.cursor() as cur:
            # The mastery anchor reads cf_rating, so a rating that moved with
            # no new submissions (rated results land hours after the contest's
            # submissions were mirrored) still forces a refit below.
            cur.execute("select cf_rating from users where id = %s", (user_id,))
            row = cur.fetchone()
            rating_changed = bool(row) and row["cf_rating"] != info.get("rating")
            cur.execute(
                """
                update users set cf_rating = %s, cf_max_rating = %s, cf_rank = %s
                where id = %s and lower(cf_handle) = lower(%s)
                """,
                (
                    info.get("rating"),
                    info.get("maxRating"),
                    info.get("rank"),
                    user_id,
                    handle,
                ),
            )
        conn.commit()

    topic_ids = tag_topic_ids(conn)

    with conn.cursor() as cur:
        unjudged = _unjudged(cur, user_id)
    conn.commit()

    asked_at = time.time()
    new_count = 0
    late_count = 0
    gone_count = 0
    max_seen = last_synced
    complete = False
    start = 1
    count = 50 if quick else PAGE_SIZE
    while True:
        subs = await cf_api.call(
            "user.status", handle=handle, **{"from": start, "count": count}
        )

        fresh = [s for s in subs if s["id"] > last_synced]
        reached_known = len(fresh) < len(subs)
        # Behind the cursor, but saved before it was judged. The newest page is
        # read anyway, and it reaches back 2,000 submissions.
        late = [
            s for s in subs
            if s["id"] <= last_synced and s["id"] in unjudged
            and s.get("verdict") not in UNJUDGED
        ]
        gone = []
        if subs:
            listed = {s["id"] for s in subs}
            oldest = min(listed) if len(subs) == count else 0
            gone = [
                i for i, sent in unjudged.items()
                if i >= oldest and i not in listed and sent < asked_at - GONE_AFTER_S
            ]
            # What is left is older than this page.
            unjudged = {i: sent for i, sent in unjudged.items() if i < oldest}

        # Met data we already hold, or ran off the end of the account: from here
        # down, everything is mirrored. Until one of those is true we hold only
        # a suffix from the newest submission, and the cursor must not move.
        complete = reached_known or len(subs) < count

        with conn.cursor() as cur:
            if not _still_bound(cur, user_id, handle):
                raise ValueError(f"{handle} was unlinked mid-sync; stopping")
            if fresh or late:
                write_page(cur, user_id, fresh + late, topic_ids)
                new_count += len(fresh)
                late_count += len(late)
                max_seen = max([max_seen, *(s["id"] for s in fresh)])
            if gone:
                _drop_unjudged(cur, user_id, gone)
                gone_count += len(gone)
            if complete and max_seen > last_synced:
                _persist_cursor(cur, user_id, max_seen)
        conn.commit()
        if complete:
            _complete_to[(user_id, handle.lower())] = asked_at - CLOCK_SLACK_S

        if complete or quick:
            # quick=true deliberately reads only the newest page, so it leaves
            # the walk incomplete and the cursor untouched unless it happened to
            # reach known data. The next full sync re-walks from the top.
            break
        start += count

    # Same race, other end: don't recompute mastery (or reconcile) from a
    # mirror that an unbind just purged.
    with conn.cursor() as cur:
        if not _still_bound(cur, user_id, handle):
            raise ValueError(f"{handle} was unlinked mid-sync; stopping")
        refit = (
            new_count > 0
            or late_count > 0
            or user_id in refit_due
            or rating_changed
            or not prev_ok
            or _refit_needed(cur, user_id)
        )

    if refit:
        reconcile_attempts(conn, user_id)
        topics_written = mastery.recompute_user(conn, user_id)
        refit_due.discard(user_id)
    else:
        topics_written = 0
    log.info(
        "sync user=%s new_submissions=%s late_results=%s topics=%s%s",
        user_id,
        new_count,
        late_count,
        topics_written,
        "" if refit else " (refit skipped, nothing changed)",
    )
    return {
        "new_submissions": new_count,
        "late_results": late_count,
        "gone": gone_count,
        "topics_recomputed": topics_written,
        # What the cursor actually reads now, not the newest id seen — an
        # incomplete walk leaves it where it was.
        "last_synced": max_seen if complete else last_synced,
    }


def reconcile_attempts(conn, user_id: int) -> None:
    """Reconciliation rule (§3): an attempt owns the submissions on its problem
    inside [started_at, ended_at]. Derive first-submit and debug time from judge
    timestamps; the user only ever supplied started_at and mistake tags."""
    with conn.cursor() as cur:
        cur.execute(
            """
            update attempts a set
              time_to_first_submit_s = extract(epoch from w.first_sub - a.started_at)::int,
              debug_time_s = case
                when w.first_ok is not null
                  then extract(epoch from w.first_ok - w.first_sub)::int
                when a.ended_at is not null
                  then extract(epoch from a.ended_at - w.first_sub)::int
                else null end
            from (
              select a2.id,
                min(s.submitted_at) as first_sub,
                min(s.submitted_at) filter (where s.verdict = 'OK') as first_ok
              from attempts a2
              join submissions s on s.user_id = a2.user_id
                and s.problem_id = a2.problem_id
                and s.submitted_at >= a2.started_at
                and s.submitted_at <= coalesce(a2.ended_at, now())
              where a2.user_id = %s
              group by a2.id
            ) w
            where a.id = w.id
            """,
            (user_id,),
        )
    conn.commit()


async def refresh_members(guild_id: int) -> None:
    """Bring every linked member's submissions up to now, before problems are
    drawn that none of them may have tried.

    One question covers most guilds: the last 1,000 submissions on the whole
    site. It reaches back about 20 minutes, so it is enough for anyone whose
    mirror was complete more recently than that. Everybody else is asked about
    directly, one request each. Like the arena, this never touches sync_state.
    """
    members = await asyncio.to_thread(_linked_members, guild_id)
    began = time.time()

    def complete_to(m) -> float:
        # No cursor: never fully mirrored, or purged since by an unlink.
        return _complete_to.get((m["id"], m["cf_handle"].lower()), 0) if m["cursor"] else 0

    direct = members
    if any(complete_to(m) > began - 3600 for m in members):
        recent = await cf_api.call("problemset.recentStatus", count=1000)
        oldest = min((s["creationTimeSeconds"] for s in recent), default=float("inf"))
        listed = [m for m in members if complete_to(m) >= oldest]
        direct = [m for m in members if complete_to(m) < oldest]
        found: dict[int, list[dict]] = {m["id"]: [] for m in listed}
        by_handle = {m["cf_handle"].lower(): m["id"] for m in listed}
        for s in recent:
            # Two members can share one submission: a Codeforces team.
            for author in (s.get("author") or {}).get("members", []):
                uid = by_handle.get(author.get("handle", "").lower())
                if uid is not None:
                    found[uid].append(s)
        await asyncio.to_thread(_write_found, [(m, found[m["id"]]) for m in listed if found[m["id"]]])
        for m in listed:
            _complete_to[(m["id"], m["cf_handle"].lower())] = began - CLOCK_SLACK_S

    for m in direct:
        try:
            await _catch_up(m)
        except cf_api.CFError as e:
            # A renamed account. Asking again won't change it, and one member
            # must not stop the whole guild from having rounds.
            if "not found" not in str(e).lower():
                raise
            log.warning("can't refresh %s: %s", m["cf_handle"], e)


async def _catch_up(m: dict) -> None:
    """Everything newer than the member's cursor, or all of it without one."""
    asked_at = time.time()
    start, count = 1, 200 if m["cursor"] else PAGE_SIZE
    while True:
        subs = await cf_api.call(
            "user.status", handle=m["cf_handle"], **{"from": start, "count": count}
        )
        if subs:
            await asyncio.to_thread(_write_found, [(m, subs)])
        if len(subs) < count or (m["cursor"] and subs[-1]["id"] <= m["cursor"]):
            break
        start += count
    _complete_to[(m["id"], m["cf_handle"].lower())] = asked_at - CLOCK_SLACK_S


def _linked_members(guild_id: int) -> list[dict]:
    with db.connect() as conn:
        return conn.execute(
            """
            select u.id, u.cf_handle, s.last_synced_submission_id as cursor
              from guild_memberships g join users u on u.id = g.user_id
              left join sync_state s on s.user_id = u.id and s.source = 'cf_api'
             where g.guild_id = %s and u.cf_handle is not null order by u.id
            """,
            (guild_id,),
        ).fetchall()


def _write_found(found: list[tuple[dict, list[dict]]]) -> None:
    if not found:
        return
    with db.connect() as conn:
        topic_ids = tag_topic_ids(conn)
        with conn.cursor() as cur:
            for m, subs in found:
                if _still_bound(cur, m["id"], m["cf_handle"]):
                    write_page(cur, m["id"], subs, topic_ids)
        conn.commit()
