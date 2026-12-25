"""The topic tree: 8 ICPC areas, and under them one topic per Codeforces tag.

Codeforces tags are the only topic source. The tree used to be usaco.guide's
118 modules with tags mapped onto them, which claimed a precision the data
didn't have: tags could only ever reach 26 of those modules, and every `dp`
problem, 800 or 3500, was filed under "Introduction to DP". A topic here means
exactly what its tag means; how hard a problem is comes from its rating.

Stored as: topics rows with slug 'cat-<area>' / division 'Category', and one
row per tag / division 'Topic' whose parent_id and category_slug both point at
its area. Colours live in the frontend (src/lib/taxonomy.ts).

`ensure()` runs the first time a worker process needs the tree, so there is no
seed step to forget, and a database still holding the usaco.guide tree is
converted by the first sync after a deploy. After changing only which topic a
tag maps to, run `uv run python topics.py` to rebuild the links.
"""

import logging
import re

import psycopg

log = logging.getLogger("topics")

CATEGORIES = [
    ("fundamentals", "Fundamentals"),
    ("data-structures", "Data Structures"),
    ("graphs", "Graphs"),
    ("dp", "Dynamic Programming"),
    ("math", "Math"),
    ("strings", "Strings"),
    ("geometry", "Geometry"),
    ("flow", "Flows & Matchings"),
]

# area -> [(Codeforces tag, display name)], in display order. Deliberately
# absent: '*special', 'schedules' and 'communication', which describe a
# contest's format or cover too few problems to estimate anything from.
CATEGORY_TAGS: dict[str, list[tuple[str, str]]] = {
    "fundamentals": [
        ("implementation", "Implementation"),
        ("brute force", "Brute Force"),
        ("greedy", "Greedy"),
        ("constructive algorithms", "Constructive Algorithms"),
        ("sortings", "Sorting"),
        ("binary search", "Binary Search"),
        ("ternary search", "Ternary Search"),
        ("two pointers", "Two Pointers"),
        ("bitmasks", "Bitmasks"),
        ("divide and conquer", "Divide and Conquer"),
        ("meet-in-the-middle", "Meet in the Middle"),
        ("interactive", "Interactive"),
    ],
    "data-structures": [("data structures", "Data Structures")],
    "graphs": [
        ("graphs", "Graphs"),
        ("dfs and similar", "DFS and Similar"),
        ("trees", "Trees"),
        ("dsu", "Disjoint Set Union"),
        ("shortest paths", "Shortest Paths"),
        ("2-sat", "2-SAT"),
    ],
    "dp": [("dp", "Dynamic Programming")],
    "math": [
        ("math", "Math"),
        ("number theory", "Number Theory"),
        ("combinatorics", "Combinatorics"),
        ("probabilities", "Probabilities"),
        ("games", "Games"),
        ("matrices", "Matrices"),
        ("chinese remainder theorem", "Chinese Remainder Theorem"),
        ("fft", "FFT"),
    ],
    "strings": [
        ("strings", "Strings"),
        ("hashing", "Hashing"),
        ("string suffix structures", "String Suffix Structures"),
        ("expression parsing", "Expression Parsing"),
    ],
    "geometry": [("geometry", "Geometry")],
    "flow": [("flows", "Flows"), ("graph matchings", "Graph Matchings")],
}


def slug_for(tag: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", tag.lower()).strip("-")


TAG_TO_TOPIC = {
    tag: slug_for(tag) for tags in CATEGORY_TAGS.values() for tag, _ in tags
}

# slug -> (name, division, ordering, category_slug)
_CATEGORY_ROWS = {
    f"cat-{slug}": (name, "Category", i, None)
    for i, (slug, name) in enumerate(CATEGORIES)
}
_TOPIC_ROWS = {
    slug_for(tag): (name, "Topic", i, f"cat-{area}")
    for area, tags in CATEGORY_TAGS.items()
    for i, (tag, name) in enumerate(tags)
}


def _current(cur) -> bool:
    """Does the stored tree already match the one above?"""
    cur.execute("select slug, name, division, ordering, category_slug from topics")
    stored = {
        r["slug"]: (r["name"], r["division"], r["ordering"], r["category_slug"])
        for r in cur.fetchall()
    }
    return stored == {**_CATEGORY_ROWS, **_TOPIC_ROWS}


def _upsert(cur, rows: dict[str, tuple]) -> None:
    values = ",".join(
        ["(%s,%s,%s,%s::int,%s::text,(select id from topics where slug = %s))"]
        * len(rows)
    )
    cur.execute(
        f"""
        insert into topics (slug, name, division, ordering, category_slug, parent_id)
        values {values}
        on conflict (slug) do update set
          name = excluded.name, division = excluded.division,
          ordering = excluded.ordering, category_slug = excluded.category_slug,
          parent_id = excluded.parent_id
        """,
        [v for slug, row in rows.items() for v in (slug, *row, row[3])],
    )


def ensure(conn: psycopg.Connection, force: bool = False) -> bool:
    """Make the stored tree match this file. One query when it already does.

    Links are rebuilt from the tags already in problem_catalog, so converting a
    database costs no Codeforces calls. Returns whether anything was rewritten.
    """
    with conn.cursor() as cur:
        if not force and _current(cur):
            conn.commit()
            return False
        # Two workers starting together must not both rewrite the tree.
        cur.execute("select pg_advisory_xact_lock(hashtext('cp-trainer:topics'))")
        if not force and _current(cur):
            conn.commit()
            return False

        _upsert(cur, _CATEGORY_ROWS)
        _upsert(cur, _TOPIC_ROWS)
        # Everything else is the old tree. Its links and mastery rows cascade.
        cur.execute(
            "delete from topics where slug <> all(%s)",
            ([*_CATEGORY_ROWS, *_TOPIC_ROWS],),
        )
        cur.execute("delete from problem_topics")
        cur.execute(
            """
            insert into problem_topics (problem_id, topic_id, origin)
            select distinct p.id, t.id, 'cf_tag'
            from problem_catalog p
            cross join lateral unnest(p.tags) as pt(tag)
            join unnest(%s::text[], %s::text[]) as m(tag, slug) on m.tag = pt.tag
            join topics t on t.slug = m.slug
            where p.source = 'cf'
            """,
            (list(TAG_TO_TOPIC), list(TAG_TO_TOPIC.values())),
        )
        links = cur.rowcount
        # The surviving area scores were fitted over the old links. Age them so
        # each user's next sync refits even with no new submissions; until then
        # the old score stays up, rather than the boards going blank.
        cur.execute("update topic_mastery set computed_at = 'epoch'")
    conn.commit()
    log.info("topic tree rewritten: %s topics, %s links", len(_TOPIC_ROWS), links)
    return True


if __name__ == "__main__":
    import db

    logging.basicConfig(level=logging.INFO)
    with db.connect() as conn:
        ensure(conn, force=True)
