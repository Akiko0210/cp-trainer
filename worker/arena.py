"""Fast solve detection for the arena: duels (classic and bullet), team duels,
guild contests, battles, and Bootcamp's Codeforces rounds.

The scheduler mirrors everyone every 30 minutes, which is uselessly slow for
"whoever solves it first wins". While something is being raced, this loop asks
Codeforces ONE question over and over: the last 1,000 submissions on the whole
site (problemset.recentStatus). Our players are picked out of that list here.
So a race costs the same with 2 players or 500, and adding players never makes
anyone wait longer.

A look goes out every ARENA_POLL_SECONDS, measured start to start. The default
is the gap cf_api.py keeps anyway, so nothing can go faster. That lock is first
come, first served, which makes a look and the regular sync take turns.

What a look has already saved is remembered as (user, submission) -> verdict,
and only for as long as the submission is on the list. A new submission or a
changed verdict (judging -> OK) is written; everything else costs nothing. A
restart forgets it all and writes the list again, which the upsert makes free
of consequence.

The list can have a hole in it: the worker was down, or a huge contest pushed
more than 1,000 submissions through between two looks. A racer whose time since
the last look isn't covered is asked about directly, once. One person per look,
so that looks keep going out.

When Codeforces judges slowly, a submission can leave the list before it has a
verdict. Its author is then asked about directly once a minute until it has
one. What is still unjudged is read back from the database with the roster, so
a restart doesn't forget it. After a day the regular sync takes over.

Dormancy is the design constraint, not an optimisation: a scale-to-zero
database bills on "is anything connected". So no connection is held between
looks. The database is used to load who is racing (at the start, on a poke, and
when a start or a bell is due) and to save something new. While somebody has
the app open their live stream keeps it awake anyway, so only then is the
roster also refreshed every minute. The loop has three states:

  * live     — something is being raced: look, save if there is news, repeat.
  * dormant  — nothing is being raced, but something is scheduled: sleep until
               the next moment the clock matters (a start, a bell) or until the
               app pokes (someone queued, a battle was created, cancelled or
               started early).
  * parked   — nothing at all: the task ends; the next poke restarts it.

A marathon lasts a week, so it is live only while somebody in its guild has the
app open. Coming back to the app pokes the loop, and names who came back: if
they were away longer than the list reaches, they are asked about directly.
Everyone else's solves arrive with the regular mirror.

The Next app POSTs /arena/poke on every one of those events; a worker restart
recovers because app.py pokes once at boot.

Submissions are written through sync.write_page — the same batched, idempotent
upsert the mirror uses — and NEVER touch sync_state: the cursor only advances
on a complete walk (see sync._persist_cursor), and a look at the newest
submissions is exactly the incomplete walk that rule exists for.

Every decision is SQL. Winners are read off the judge's own clock
(submitted_at, tie-broken by CF submission id), never off when this loop
happened to fetch; the clock-driven transitions live in arena_sweep() in the
schema, shared with the app's lazy per-request sweep; and matchmaking is one
statement, run only here — serve.py guarantees a single process, so there is
exactly one matchmaker.
"""

import asyncio
import logging
import os
import time
from dataclasses import dataclass, field
from datetime import datetime, timezone

import broadcast
import cf_api
import db
import sync
from seed_cf import tag_topic_ids

log = logging.getLogger("arena")

POLL_INTERVAL_S = float(os.environ.get("ARENA_POLL_SECONDS", "2.2"))
# After Codeforces refuses a call for coming too fast, look this often for a while.
SLOW_INTERVAL_S = 4.0
SLOW_FOR_S = 300
# The most Codeforces gives in one answer. A smaller list is no faster.
LIST_SIZE = 1000
# When one person is asked about directly.
PAGE_SIZE = 100
# How stale the roster may get while somebody has the app open.
ROSTER_S = 60
RETRY_S = 5.0
MAX_RETRY_S = 60.0
# How often one person is asked about while a verdict is missing from the list.
ASK_AGAIN_S = 60
# A dormant loop re-evaluates at least this often, in case a poke was lost
# (the worker was restarting while a battle was being created).
MAX_PARK_S = 6 * 3600
# After a weekly draw fails (Codeforces is down, the topic ran dry).
WEEKLY_RETRY_S = 3600
_task: asyncio.Task | None = None
# guild -> its weekly draw in progress, or waiting to be tried again.
_weekly: dict[int, asyncio.Task] = {}
# Set by poke(); the loop waits on it — dormant until the next clock event,
# live between looks — so a queue click or a "check now" is acted on now.
_wake = asyncio.Event()
# People a poke named. Asked about directly if the list doesn't reach back to
# the last time they were covered.
_first: set[int] = set()


@dataclass
class Player:
    id: int
    handle: str
    # When what they're in began, as Codeforces counts time. None for someone
    # who isn't racing the clock (a marathon) and is asked about only by name.
    since: float | None


@dataclass
class Roster:
    """What the database said last time: is anything being raced, by whom, and
    when is the next moment the clock matters."""

    live: bool = False
    # Something other than a marathon is on, so it goes on with nobody watching.
    racing: bool = False
    next_wake: datetime | None = None
    players: list[Player] = field(default_factory=list)
    # The players' submissions from the last day that have no verdict yet, as
    # (user, submission) -> what is saved. The next look takes them over.
    unjudged: dict[tuple[int, int], str | None] = field(default_factory=dict)
    # Guilds whose weekly marathon has started and has no next round yet.
    weekly: list[int] = field(default_factory=list)


@dataclass
class Memory:
    """What earlier looks established. Lost on a restart, at no cost but work."""

    # (user, submission) -> the verdict last saved.
    saved: dict[tuple[int, int], str | None] = field(default_factory=dict)
    # (user, handle) -> the time up to which nothing of theirs can be missing.
    covered: dict[tuple[int, str], float] = field(default_factory=dict)
    # Left the list unjudged -> when its author was last asked about.
    unjudged: dict[tuple[int, int], float] = field(default_factory=dict)


_memory = Memory()


def poke(first: int | None = None) -> bool:
    """Ensure the loop is running and make it re-evaluate now — a dormant
    loop wakes, a live one skips the rest of its sleep. `first` is a user who
    wants to be sure nothing of theirs is missing. Returns True if this call
    started the loop."""
    global _task
    if first is not None:
        _first.add(int(first))
    _wake.set()
    if _task is None or _task.done():
        _task = asyncio.create_task(_loop())
        return True
    return False


def shutdown() -> None:
    global _task
    if _task is not None:
        _task.cancel()
        _task = None
    for task in _weekly.values():
        task.cancel()


async def _loop() -> None:
    log.info("arena loop up")
    roster: Roster | None = None  # None: ask the database before anything else
    loaded = 0.0
    retry = RETRY_S
    while True:
        try:
            if roster is None or _due(roster, loaded):
                # Cleared before the read, so a poke that lands during it is not
                # lost: the waits below return immediately and we go again.
                _wake.clear()
                roster = await asyncio.to_thread(_load, _viewers())
                loaded = time.monotonic()
                _start_weekly(roster.weekly)
            if not roster.live:
                if roster.next_wake is None and not _wake.is_set():
                    log.info("arena idle — loop parked, database may sleep")
                    return
                await _doze(roster.next_wake)
                roster = None
                continue

            began = time.monotonic()
            news = await _look(roster)
            if news:
                roster = await asyncio.to_thread(_save, roster, news, _viewers())
                loaded = time.monotonic()
                # Only now: a write that failed is found again by the next look.
                for uid, subs in news.items():
                    for s in subs:
                        _remember(uid, s)
            retry = RETRY_S
            # Interruptible: a poke ends it. The CF lock still meters every
            # call, so a hammered poke can't make this any faster.
            await _wait(began + _interval() - time.monotonic())
        except asyncio.CancelledError:
            raise
        except Exception:
            # Dying here would leave a duel that looks live and never resolves.
            log.exception("arena pass failed; trying again in %.0fs", retry)
            await _wait(retry)
            retry = min(retry * 2, MAX_RETRY_S)
            roster = None


def _remember(uid: int, s: dict) -> None:
    """A submission as it now is in the database."""
    key, verdict = (uid, s["id"]), s.get("verdict")
    if _memory.saved.get(key, verdict) in sync.UNJUDGED and verdict not in sync.UNJUDGED:
        sync.refit_due.add(uid)
    _memory.saved[key] = verdict


def _start_weekly(guilds: list[int]) -> None:
    for gid in guilds:
        if gid not in _weekly:
            _weekly[gid] = asyncio.create_task(_draw_weekly(gid))


async def _draw_weekly(gid: int) -> None:
    """Publish next week's marathon. On its own, because checking every member
    first can take a minute and a race in progress shouldn't wait for it."""
    try:
        await sync.refresh_members(gid)
        await asyncio.to_thread(_schedule_next, gid)
    except asyncio.CancelledError:
        raise
    except Exception:
        log.exception("Weekly draw failed for guild %s", gid)
        await asyncio.sleep(WEEKLY_RETRY_S)
    finally:
        _weekly.pop(gid, None)
    # Its start is a new moment to wake up for. After a failure, try again.
    poke()


def _schedule_next(gid: int) -> None:
    with db.connect() as conn:
        conn.execute("select camp_schedule_next(%s)", (gid,))
        conn.commit()


def _viewers() -> set[int]:
    return broadcast.broadcaster.viewers()


def _due(roster: Roster, loaded: float) -> bool:
    """Is it time to ask the database again who is racing?"""
    if _wake.is_set():
        return True
    if roster.next_wake is not None and datetime.now(timezone.utc) >= roster.next_wake:
        return True
    if _viewers():
        return time.monotonic() - loaded >= ROSTER_S
    # The last person watching a marathon left.
    return not roster.racing


def _interval() -> float:
    refused = cf_api.last_refused
    if refused is not None and time.monotonic() - refused < SLOW_FOR_S:
        return max(SLOW_INTERVAL_S, POLL_INTERVAL_S)
    return POLL_INTERVAL_S


async def _wait(seconds: float) -> None:
    if seconds <= 0:
        return
    try:
        await asyncio.wait_for(_wake.wait(), timeout=seconds)
    except TimeoutError:
        pass


async def _doze(until: datetime | None) -> None:
    if until is None:
        return
    # Never a tight loop: the sweep has just run, so a wake in the past means
    # clock skew, not work to do.
    seconds = (until - datetime.now(timezone.utc)).total_seconds()
    seconds = min(MAX_PARK_S, max(1.0, seconds))
    log.info(
        "arena dormant for %.0fs (until %s) — no connection held",
        seconds,
        until.isoformat(timespec="seconds"),
    )
    await _wait(seconds)


async def _look(roster: Roster) -> dict[int, list[dict]]:
    """Read the site's newest submissions. Returns what isn't saved yet, by user."""
    asked = _first.copy()
    recent = await cf_api.call("problemset.recentStatus", count=LIST_SIZE)
    if not recent:
        return {}
    oldest = min(s["creationTimeSeconds"] for s in recent)
    newest = max(s["creationTimeSeconds"] for s in recent)
    found: dict[int, list[dict]] = {p.id: [] for p in roster.players}
    by_handle: dict[str, list[int]] = {}
    for p in roster.players:
        by_handle.setdefault(p.handle.lower(), []).append(p.id)
    for s in recent:
        # Two of ours can share one submission: a Codeforces team.
        for m in (s.get("author") or {}).get("members", []):
            for uid in by_handle.get(m.get("handle", "").lower(), ()):
                found[uid].append(s)

    for key, verdict in roster.unjudged.items():
        _memory.saved.setdefault(key, verdict)
    roster.unjudged = {}

    listed = {(uid, s["id"]) for uid, subs in found.items() for s in subs}
    watched = set(found)
    for key in [k for k in _memory.saved if k not in listed]:
        if key[0] in watched and _memory.saved[key] in sync.UNJUDGED:
            _memory.unjudged.setdefault(key, float("-inf"))
        else:
            del _memory.saved[key]
            _memory.unjudged.pop(key, None)

    direct = []
    for p in roster.players:
        key = (p.id, p.handle.lower())
        upto = _memory.covered.get(key, p.since)
        if p.since is not None and upto is not None:
            # A racer who joined later than the last look has nothing older to find.
            upto = max(upto, p.since)
        if upto is not None and upto >= oldest:
            _memory.covered[key] = newest
        elif p.since is not None or p.id in asked:
            direct.append(p)
    # Whoever was asked about longest ago, if that is a minute or more.
    now = time.monotonic()
    last: dict[int, float] = {}
    for (uid, _), at in _memory.unjudged.items():
        last[uid] = max(at, last.get(uid, at))
    waiting = min(last, key=last.__getitem__, default=None)
    if waiting is not None and last[waiting] <= now - ASK_AGAIN_S:
        direct += [p for p in roster.players if p.id == waiting]
    direct.sort(key=lambda p: p.id not in asked)

    # One per look. A restart in the middle of a big contest leaves everybody to
    # ask about, and new submissions shouldn't wait for that.
    for p in direct[:1]:
        try:
            subs = await cf_api.call(
                "user.status", handle=p.handle, **{"from": 1, "count": PAGE_SIZE}
            )
        except cf_api.CFError as e:
            # No such handle: a renamed account. Asking again won't change that.
            log.warning("arena can't check %s: %s", p.handle, e)
            subs = []
        except Exception:
            # Codeforces hiccuped. Not covered, so the next look tries again.
            log.exception("arena check failed for %s", p.handle)
            continue
        found[p.id].extend(subs)
        _memory.covered[(p.id, p.handle.lower())] = newest
        direct.remove(p)
        for key in [k for k in _memory.unjudged if k[0] == p.id]:
            s = next((s for s in subs if s["id"] == key[1]), None)
            if s is not None and s.get("verdict") in sync.UNJUDGED:
                _memory.unjudged[key] = now
                continue
            del _memory.unjudged[key]
            if s is None:
                # Not among their newest, or gone. The regular sync finds out.
                del _memory.saved[key]
    # Whoever is still to be asked about keeps their place.
    _first.difference_update(asked - {p.id for p in direct})

    news = {
        uid: [
            s for s in subs
            if (uid, s["id"]) not in _memory.saved
            or _memory.saved[(uid, s["id"])] != s.get("verdict")
        ]
        for uid, subs in found.items()
    }
    return {uid: subs for uid, subs in news.items() if subs}


def _load(viewers: set[int]) -> Roster:
    with db.connect() as conn:
        return _refresh(conn, viewers)


def _save(roster: Roster, news: dict[int, list[dict]], viewers: set[int]) -> Roster:
    """Write what a look found, settle what it decided, and load what follows
    from that (the next match, a race that is over)."""
    with db.connect() as conn:
        topic_ids = tag_topic_ids(conn)
        with conn.cursor() as cur:
            for p in roster.players:
                # The roster can be a minute old. Unlinking a handle empties that
                # person's mirror, and this must not fill it again.
                if p.id in news and sync._still_bound(cur, p.id, p.handle):
                    sync.write_page(cur, p.id, news[p.id], topic_ids)
        conn.commit()
        _settle_duels(conn)
        _settle_bullet(conn)
        _settle_battles(conn)
        return _refresh(conn, viewers)


def _refresh(conn, viewers: set[int]) -> Roster:
    """Everything the clock decides, then who is racing now."""
    with conn.cursor() as cur:
        cur.execute("""
            select distinct r.guild_id from camp_rounds r where repeat_weekly
            and not cancelled and starts<=now()
            and not exists(select from camp_rounds n where n.previous=r.id)
        """)
        weekly = [row["guild_id"] for row in cur.fetchall()]
    conn.commit()
    _sweep(conn)
    # After the sweep: a battle that just went active has everyone queued.
    _matchmake(conn)
    # A bullet duel the app started but never opened round one for.
    _settle_bullet(conn)
    roster = _status(conn, viewers)
    roster.weekly = weekly
    if roster.live:
        roster.players = _players(conn, viewers)
        roster.unjudged = _unjudged(conn, roster.players)
    return roster


# Codeforces rounds in play, with a few minutes for the last verdicts. Anyone in
# the guild may enter one by submitting, except a sprint, which registers.
_ROUND_ON = """r.judge='cf' and not r.cancelled
    and now()>=r.starts and now()<r.ends+interval '3 minutes'"""
_WATCHED = """exists(select from guild_memberships v
    where v.guild_id=r.guild_id and v.user_id=any(%(viewers)s))"""


def _players(conn, viewers: set[int]) -> list[Player]:
    """Everyone whose submission could matter right now, with a handle to find."""
    with conn.cursor() as cur:
        cur.execute(
            f"""
            select u.id, u.cf_handle, extract(epoch from min(x.since))::float8 as since
              from (
                select unnest(array[challenger_id, opponent_id]) as uid, started_at as since
                  from duels where status = 'active'
                union all
                select tp.user_id, td.started_at from team_duel_players tp
                  join team_duels td on td.id = tp.duel_id and td.status = 'active'
                union all
                select gp.user_id, c.started_at from guild_contest_players gp
                  join guild_contests c on c.id = gp.contest_id and c.status = 'active'
                union all
                select unnest(array[a_id, b_id]), started_at
                  from battle_matches where status = 'active'
                union all
                select cp.user_id, r.starts from camp_players cp
                  join camp_rounds r on r.id = cp.round_id
                  join guild_memberships gm on gm.guild_id = r.guild_id and gm.user_id = cp.user_id
                  join users pu on pu.id = cp.user_id and lower(pu.cf_handle) = lower(cp.handle)
                 where r.mode <> 'marathon' and {_ROUND_ON}
                union all
                select gm.user_id, null from guild_memberships gm
                  join camp_rounds r on r.guild_id = gm.guild_id
                 where {_ROUND_ON} and (r.mode in ('icpc', 'solo')
                       or r.mode = 'marathon' and {_WATCHED})
              ) x
              join users u on u.id = x.uid
             where u.cf_handle is not null
             group by u.id, u.cf_handle order by u.id
            """,
            {"viewers": list(viewers)},
        )
        return [Player(r["id"], r["cf_handle"], r["since"]) for r in cur.fetchall()]


def _unjudged(conn, players: list[Player]) -> dict[tuple[int, int], str | None]:
    rows = conn.execute(
        """
        select user_id, external_submission_id as id, verdict from submissions
         where user_id = any(%s) and source = 'cf_api'
           and (verdict is null or verdict = 'TESTING')
           and submitted_at > now() - interval '1 day'
        """,
        ([p.id for p in players],),
    ).fetchall()
    return {(r["user_id"], r["id"]): r["verdict"] for r in rows}


def marathon_on(conn, user_id: int) -> bool:
    """Is there a live Codeforces marathon in one of this user's guilds?"""
    return conn.execute(
        f"""select 1 from camp_rounds r where r.mode='marathon' and {_ROUND_ON}
            and {_WATCHED} limit 1""",
        {"viewers": [user_id]},
    ).fetchone() is not None


def _status(conn, viewers: set[int]) -> Roster:
    with conn.cursor() as cur:
        cur.execute(
            f"""
            select
              (exists (select 1 from duels where status = 'active')
                or exists (select 1 from team_duels where status = 'active')
                or exists (select 1 from guild_contests where status = 'active')
                or exists (select 1 from battle_matches where status = 'active')
                or exists (select from camp_rounds r where r.mode <> 'marathon' and {_ROUND_ON})
              ) as racing,
              exists (select from camp_rounds r
                       where r.mode = 'marathon' and {_ROUND_ON} and {_WATCHED}) as marathon,
              (select min(t) from (
                 select starts_at as t from battles where status = 'scheduled'
                 union all select ends_at from battles where status = 'active'
                 union all select starts from camp_rounds where not cancelled and starts > now()
              ) w) as wake,
              -- Bells that matter only to a loop that is running anyway.
              (select min(t) from (
                 select deadline_at as t from duels where status = 'active'
                 union all select deadline_at from team_duels where status = 'active'
                 union all select ends_at from guild_contests where status = 'active'
                 union all select deadline_at from battle_matches where status = 'active'
                 union all select r.ends + interval '3 minutes' from camp_rounds r where {_ROUND_ON}
              ) b) as bell
            """,
            {"viewers": list(viewers)},
        )
        row = cur.fetchone()
    live = bool(row["racing"] or row["marathon"])
    times = [t for t in (row["wake"], row["bell"] if live else None) if t is not None]
    return Roster(live=live, racing=bool(row["racing"]), next_wake=min(times, default=None))


def _sweep(conn) -> None:
    """Every clock-driven transition — arena_sweep() in the schema, shared
    with the app's lazy per-request sweep so the two can never disagree. It also
    settles team duels: the solves _save() has just written decide them here."""
    with conn.cursor() as cur:
        cur.execute("select arena_sweep(null::bigint)")
    conn.commit()


def _settle_duels(conn) -> None:
    """Declare classic duel winners from the mirror.

    The race is decided on the judge's own clock (submitted_at), tie-broken by
    CF submission id — never on when this loop happened to fetch, which would
    make the winner depend on polling order."""
    with conn.cursor() as cur:
        cur.execute(
            """
            update duels d set
              status = 'finished', finish_reason = 'solve',
              winner_id = w.user_id, winning_submitted_at = w.submitted_at,
              finished_at = now()
            from (
              select distinct on (d2.id)
                     d2.id, s.user_id, s.submitted_at
              from duels d2
              join submissions s on s.problem_id = d2.problem_id
                and s.user_id in (d2.challenger_id, d2.opponent_id)
                and s.verdict = 'OK'
                and s.submitted_at >= d2.started_at
                and s.submitted_at <= d2.deadline_at
              where d2.status = 'active' and d2.mode = 'classic'
              order by d2.id, s.submitted_at, s.external_submission_id
            ) w
            where d.id = w.id and d.status = 'active'
            """
        )
    conn.commit()


def _settle_bullet(conn) -> None:
    """Close the round in play on its first OK and open the next one.

    Same rule as classic: the judge's clock, tie-broken by submission id.
    Close and open commit together so nobody ever sees "round over, nothing to
    solve". bullet_open_round returns 0 when the catalog has nothing left for
    this pair, and the duel then ends on points."""
    with conn.cursor() as cur:
        cur.execute(
            """
            update duel_rounds r
               set winner_id = w.user_id, won_at = w.submitted_at, closed_at = now()
              from (
                select distinct on (r2.duel_id)
                       r2.duel_id, r2.round_no, s.user_id, s.submitted_at
                  from duel_rounds r2
                  join duels d on d.id = r2.duel_id
                   and d.status = 'active' and d.mode = 'bullet'
                  join submissions s on s.problem_id = r2.problem_id
                   and s.user_id in (d.challenger_id, d.opponent_id)
                   and s.verdict = 'OK'
                   and s.submitted_at >= r2.opened_at
                   and s.submitted_at <= d.deadline_at
                 where r2.closed_at is null
                 order by r2.duel_id, s.submitted_at, s.external_submission_id
              ) w
             where r.duel_id = w.duel_id and r.round_no = w.round_no
               and r.closed_at is null
            """
        )
        # Also the safety net for a duel the app activated but never got to
        # open round one for (it died between the two).
        cur.execute(
            """
            select d.id, bullet_open_round(d.id) as round_no
              from duels d
             where d.status = 'active' and d.mode = 'bullet' and d.deadline_at > now()
               and not exists (select 1 from duel_rounds r
                                where r.duel_id = d.id and r.closed_at is null)
            """
        )
        exhausted = [row["id"] for row in cur.fetchall() if row["round_no"] == 0]
        for did in exhausted:
            log.info("bullet duel %s: no unseen problem left — ending on points", did)
            cur.execute("select bullet_finish(%s)", (did,))
    conn.commit()


def _settle_battles(conn) -> None:
    """First OK in an active match wins it; battle_settle_match promotes the
    winner, frees both players, and applies the knockout rule."""
    with conn.cursor() as cur:
        cur.execute(
            """
            select battle_settle_match(w.id, 'solve', w.user_id, w.submitted_at)
              from (
                select distinct on (m.id) m.id, s.user_id, s.submitted_at
                  from battle_matches m
                  join submissions s on s.problem_id = m.problem_id
                   and s.user_id in (m.a_id, m.b_id)
                   and s.verdict = 'OK'
                   and s.submitted_at >= m.started_at
                   and s.submitted_at <= m.deadline_at
                 where m.status = 'active'
                 order by m.id, s.submitted_at, s.external_submission_id
              ) w
            """
        )
    conn.commit()


def _matchmake(conn) -> None:
    """Pair queued players, same tier only, in queue order — one statement.

    Consecutive queued players in a tier become a pair; an odd one out stays
    queued. Each pair gets a problem at the tier's rating that neither has
    touched and that no match in this battle has used (two matches sharing a
    problem would be two matches sharing answers). A pair with no such problem
    is left queued and marked, so the room can say why. The `state = 'queued'`
    guard on the final update is what makes "one active match per player"
    hold; the partial unique indexes on battle_matches catch anything else."""
    with conn.cursor() as cur:
        cur.execute(
            """
            with cand as (
              select p.battle_id, p.user_id, p.tier,
                     b.tier_base, b.tier_step, b.match_duration_s,
                     row_number() over (partition by p.battle_id, p.tier
                                        order by p.queued_at, p.user_id) as rn
                from battle_players p
                join battles b on b.id = p.battle_id and b.status = 'active'
                join users u on u.id = p.user_id and u.cf_handle is not null
               where p.state = 'queued'
            ),
            pairs as (
              select a.battle_id, a.tier, a.user_id as a_id, b.user_id as b_id,
                     a.match_duration_s,
                     least(3500, a.tier_base + (a.tier - 1) * a.tier_step) as target
                from cand a
                join cand b on b.battle_id = a.battle_id and b.tier = a.tier
                           and b.rn = a.rn + 1
               where mod(a.rn, 2) = 1
            ),
            picked as (
              select p.*,
                     arena_pick_problem(
                       array[p.a_id, p.b_id], p.target,
                       (select coalesce(array_agg(m.problem_id), '{}')
                          from battle_matches m where m.battle_id = p.battle_id)
                     ) as problem_id
                from pairs p
            ),
            ins as (
              insert into battle_matches
                (battle_id, tier, target_rating, a_id, b_id, problem_id, deadline_at)
              select distinct on (battle_id, problem_id)
                     battle_id, tier, target, a_id, b_id, problem_id,
                     now() + make_interval(secs => match_duration_s)
                from picked
               where problem_id is not null
              returning id, battle_id, a_id, b_id
            ),
            failed as (
              update battle_players p set pick_failed_at = now()
                from picked f
               where f.problem_id is null
                 and p.battle_id = f.battle_id and p.user_id in (f.a_id, f.b_id)
            )
            update battle_players p
               set state = 'matched', current_match_id = ins.id,
                   queued_at = null, pick_failed_at = null
              from ins
             where p.battle_id = ins.battle_id
               and p.user_id in (ins.a_id, ins.b_id)
               and p.state = 'queued'
            """
        )
        if cur.rowcount:
            log.info("matchmaker paired %d player(s)", cur.rowcount)
    conn.commit()
