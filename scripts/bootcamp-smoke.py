"""Integration smoke test. Use a disposable, migrated, local *_test database."""

from concurrent.futures import ThreadPoolExecutor
import os
import secrets
from urllib.parse import urlsplit

import psycopg
import requests

database = os.environ["DATABASE_URL"]
origin = os.environ["BOOTCAMP_TEST_ORIGIN"]
for url in [database, origin]:
    if urlsplit(url).hostname not in {"localhost", "127.0.0.1"}:
        raise RuntimeError("Local tests only")
if not urlsplit(database).path.endswith("_test"):
    raise RuntimeError("Use an isolated *_test database")

conn = psycopg.connect(database, autocommit=True)
sql = conn.execute
suffix = secrets.token_hex(4)
gid = sql(
    """insert into guilds(slug,name,kind,invite_code)
    values(%s,'Spring training','icpc_bootcamp',%s) returning id""",
    (suffix, suffix),
).fetchone()[0]
users = []
cookies = []
for i in range(7):
    handle = "test_" + suffix + str(i)
    uid = sql(
        """insert into users(display_name,cf_handle,github_login)
        values(%s,%s,%s) returning id""",
        (["Luna", "Tao", "Yuki", "Max", "Ray", "Ali", "Pat"][i], handle, handle),
    ).fetchone()[0]
    sql(
        """insert into guild_memberships(guild_id,user_id,role,joined_at)
        values(%s,%s,%s,now()-interval '10 days')""",
        (gid, uid, "leader" if not i else "member"),
    )
    token = secrets.token_urlsafe()
    sql(
        "insert into sessions(token,user_id,expires_at) values(%s,%s,now()+interval '1 hour')",
        (token, uid),
    )
    users.append(uid)
    cookies.append({"cpt_session": token})
sql(
    """insert into problem_catalog(external_id,title,url,contest_id,rating,tags)
   select %s||n, 'Practice '||n, 'https://codeforces.com/problemset/problem/'||n||'/A',n,
     1000+n*5,array[(array['dp','graphs','math'])[n%%3+1]] from generate_series(1,180) n""",
    (suffix,),
)


def api(i, action=None, status=200, **values):
    response = requests.request(
        "POST" if action else "GET",
        origin + "/api/guild/bootcamp",
        params={"guild": gid, "round": values.get("round")},
        json=dict(action=action, **values) if action else None,
        cookies=cookies[i],
        timeout=12,
    )
    assert response.status_code == status, (i, action, response.status_code, response.text[:250])
    return response.json()


for captain, name in [(0, "Byte Club"), (3, "Moonshots")]:
    api(captain, "create", name=name)
    for friend in [captain + 1, captain + 2]:
        api(captain, "invite", user=users[friend])
    api(captain, "invite", user=users[6], status=409)
    assert not api(6)["invitations"]
    invitation = api(captain + 1)["invitations"][0]["id"]
    api(6, "accept", id=invitation, status=409)
    with ThreadPoolExecutor(max_workers=2) as pool:
        responses = list(
            pool.map(
                lambda _: (
                    requests.post(
                        origin + "/api/guild/bootcamp",
                        params={"guild": gid},
                        json={"action": "accept", "id": invitation},
                        cookies=cookies[captain + 1],
                        timeout=10,
                    ).status_code
                ),
                range(2),
            )
        )
        assert sorted(responses) == [200, 409], responses
    api(captain + 2, "accept", id=api(captain + 2)["invitations"][0]["id"])
print("Two full teams, invite privacy, concurrent acceptance and capacity passed")
sql("update camp_seats set joined_at=now()-interval '1 day' where guild_id=%s", (gid,))
start = sql("select now()+interval '1 day'").fetchone()[0].isoformat()
api(1, "schedule", status=409)
for mode in ["sprint", "marathon", "icpc", "solo"]:
    rid = api(
        0,
        "schedule",
        mode=mode,
        start=start,
        name="Winter " + mode,
        topics=["dp", "graphs", "math"],
        repeat=True,
        count=8,
    )["selected"]
    assert not api(2, round=rid)["problems"]
    # Sprints register. Everything else is entered by submitting.
    for captain in [0, 3]:
        api(captain, "register", id=rid, status=200 if mode == "sprint" else 409)
        api(captain, "register", id=rid, status=409)
    api(1, "register", id=rid, status=409)
    sql(
        """update camp_rounds set starts=now()-interval '45 minutes',
        ends=now()-interval '45 minutes'+(ends-starts) where id=%s""",
        (rid,),
    )
    api(6, "register", id=rid, status=409)
    if mode == "marathon":
        for _ in range(2):
            sql("select camp_schedule_next(%s)", (gid,))
        assert (
            sql(
                """select count(*) from camp_problems p join camp_rounds r on p.round_id=r.id
            where r.previous=%s""",
                (rid,),
            ).fetchone()[0]
            == 60
        )
    board = api(0, round=rid)
    problems = board["problems"]
    assert len(problems) == (60 if mode == "marathon" else 8)
    if mode == "marathon":
        group = [p["id"] for p in problems[:20]]
        api(1, "assign", id=rid, name="Topic review", due=start, problems=group, status=409)
        api(0, "assign", id=rid, name="Topic review", due=start, problems=group)
        assert api(1, round=rid)["assignments"][0]["problems"] == group

    def attempt(i, pos, minute, verdict="OK"):
        sql(
            """insert into submissions(user_id,problem_id,submitted_at,verdict,external_submission_id)
            select %s,%s,starts+%s*interval '1 minute',%s,nextval('submissions_id_seq')
            from camp_rounds where id=%s""",
            (users[i], problems[pos]["id"], minute, verdict, rid),
        )

    listed = {s["name"] for s in api(0, round=rid)["scores"] if s["round_id"] == rid}
    assert listed == ({"Byte Club", "Moonshots"} if mode == "sprint" else set()), listed
    attempt(6, 0, 1)
    attempt(0, 0, 4, "WRONG_ANSWER")
    attempt(0, 0, 8, "WRONG_ANSWER")
    attempt(0, 0, 10, "COMPILATION_ERROR")
    attempt(0, 0, 37)
    attempt(3, 0, 11)
    attempt(1, 0, 40)
    if mode == "marathon":
        attempt(2, 20, 25)
        attempt(1, 40, 29)
    board = api(0, round=rid)
    ours = next(s for s in board["scores"] if s["mine"] and s["round_id"] == rid)
    assert ours["solves"] == (3 if mode == "marathon" else 1), ours
    assert ours["firsts"] == (2 if mode == "marathon" else 0), ours
    assert ours["place"] == {"marathon": 1, "solo": 4}.get(mode, 2), ours
    if mode == "sprint":
        attempt(0, 1, 15)
        attempt(3, 1, 15)
        # The earlier submission ID wins a same-second tie, making both teams first.
        tied = sql("select firsts,place from camp_scores where round_id=%s", (rid,)).fetchall()
        assert tied == [(1, 1), (1, 1)], tied
        sql(
            "update submissions set verdict='WRONG_ANSWER' where problem_id=%s and user_id=%s",
            (problems[1]["id"], users[0]),
        )
        assert sql(
            "select firsts from camp_scores where round_id=%s and id=%s", (rid, ours["id"])
        ).fetchone() == (0,)
    if mode in ("icpc", "solo"):
        assert ours["penalty"] == 77
    print(mode, "passed", ours)
    if mode != "marathon":
        sql("update camp_rounds set ends=now()-interval '1 minute' where id=%s", (rid,))
        attempt(0, 2, 45)
        assert api(0, round=rid)["runs"][-1]["upsolve"]
api(0, "promote", user=users[6], reason="Coaching")
assert api(6)["history"][0]["action"] == "promote"
assert not api(1)["history"]
api(0, "demote", user=users[6], reason="Done")
# A different bootcamp must not inherit teams, invites or scores.
other = sql(
    """insert into guilds(slug,name,kind,invite_code) values(%s,'Other','icpc_bootcamp',%s)
          returning id""",
    (suffix + "b", suffix + "b"),
).fetchone()[0]
endpoint = origin + "/api/guild/bootcamp?guild=" + str(other)
assert requests.get(endpoint, cookies=cookies[1], timeout=10).status_code == 404
sql("insert into guild_memberships(guild_id,user_id) values(%s,%s)", (other, users[1]))
separate = requests.get(endpoint, cookies=cookies[1], timeout=10).json()
assert not separate["teams"] and not separate["scores"]
assert requests.post(
    endpoint, cookies=cookies[1], json={"action": "create", "name": "Byte Club"}, timeout=10
).ok
api(3, "leave")
assert next(m for m in api(4)["members"] if m["id"] == users[4])["captain"]
assert sql("select count(*) from camp_players where user_id=%s", (users[3],)).fetchone()[0] == 4
print("Bootcamp smoke test passed for guild", gid)
