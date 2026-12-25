"""Checks for the topic tree: fresh install, and conversion from usaco.guide.

    DATABASE_URL='postgresql://…/scratch' uv run python test_topics.py

A SCRATCH database only: it empties the topic tables and rebuilds them. Stubs
nothing because nothing here talks to Codeforces.
"""

import os
import sys

import db
import seed_cf
import topics

HANDLE = "__test_topics_handle__"
FAILURES: list[str] = []


def check(label: str, got, want) -> None:
    ok = got == want
    print(f"  {'ok  ' if ok else 'FAIL'} {label}: {got!r}" + ("" if ok else f", want {want!r}"))
    if not ok:
        FAILURES.append(label)


def scalar(cur, sql: str, args=()):
    cur.execute(sql, args)
    return next(iter(cur.fetchone().values()))


def cleanup(conn) -> None:
    with conn.cursor() as cur:
        cur.execute(
            "delete from topic_mastery where user_id in"
            " (select id from users where cf_handle = %s)",
            (HANDLE,),
        )
        cur.execute("delete from users where cf_handle = %s", (HANDLE,))
        cur.execute("delete from problem_catalog where external_id like 'topictest%%'")
        cur.execute("delete from topics")
    conn.commit()
    seed_cf._cache = None


def main() -> int:
    if not os.environ.get("DATABASE_URL"):
        print("DATABASE_URL is not set — point this at a scratch database")
        return 2
    with db.connect() as conn, conn.cursor() as cur:
        cleanup(conn)
        try:
            print("\nfresh database")
            ids = seed_cf.tag_topic_ids(conn)
            check("every tag resolves", set(ids), set(topics.TAG_TO_TOPIC))
            check("one topic per tag", len(set(ids.values())), len(ids))
            check("areas", scalar(cur, "select count(*) from topics where division = 'Category'"), 8)
            check(
                "every topic sits under its area",
                scalar(cur, """select count(*) from topics t join topics c
                               on c.id = t.parent_id and c.slug = t.category_slug
                               where t.division = 'Topic'"""),
                len(ids),
            )
            check("second run rewrites nothing", topics.ensure(conn), False)

            print("\nconverting a usaco.guide database")
            cleanup(conn)
            # The old shape: chapter -> module, one slug that survives (dsu),
            # one that doesn't, an area score, and a curated link that no tag
            # on the problem supports.
            cur.execute("insert into topics (slug, name, division) values ('ch-gold-x', 'X', 'Gold') returning id")
            chapter = cur.fetchone()["id"]
            cur.execute("insert into topics (slug, name, division) values ('cat-dp', 'Old', 'Category') returning id")
            area = cur.fetchone()["id"]
            old = {}
            for slug in ("dsu", "intro-dp"):
                cur.execute(
                    "insert into topics (slug, name, division, parent_id) values (%s, 'Old', 'Gold', %s) returning id",
                    (slug, chapter),
                )
                old[slug] = cur.fetchone()["id"]
            cur.execute(
                """insert into problem_catalog (source, external_id, title, url, tags)
                   values ('cf', 'topictest1', 't', 'u', '{dp,trees,*special}') returning id"""
            )
            problem = cur.fetchone()["id"]
            for topic in old.values():
                cur.execute("insert into problem_topics values (%s, %s, 'usaco_guide')", (problem, topic))
            cur.execute("insert into users (cf_handle, display_name) values (%s, 't') returning id", (HANDLE,))
            user = cur.fetchone()["id"]
            for topic in (area, old["intro-dp"]):
                cur.execute("insert into topic_mastery (user_id, topic_id, score) values (%s, %s, 50)", (user, topic))
            conn.commit()

            check("rewrites", topics.ensure(conn), True)
            check("old topics gone", scalar(cur, "select count(*) from topics where slug in ('ch-gold-x', 'intro-dp')"), 0)
            cur.execute(
                """select t.slug, pt.origin from problem_topics pt join topics t on t.id = pt.topic_id
                   where pt.problem_id = %s order by 1""",
                (problem,),
            )
            check("links come from tags alone", [tuple(r.values()) for r in cur.fetchall()],
                  [("dp", "cf_tag"), ("trees", "cf_tag")])
            check("area score survives", scalar(cur, "select score from topic_mastery where user_id = %s", (user,)), 50.0)
            import sync

            check("and is due a refit", sync._refit_needed(cur, user), True)
            check("second run rewrites nothing", topics.ensure(conn), False)
        finally:
            conn.rollback()
            cleanup(conn)

    print(f"\n{len(FAILURES)} FAILED" if FAILURES else "\nall checks passed")
    return 1 if FAILURES else 0


if __name__ == "__main__":
    sys.exit(main())
