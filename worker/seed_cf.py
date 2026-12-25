"""CF problemset ingest, and resolving Codeforces tags to topic ids.

The topics themselves, and which tag belongs to which, live in topics.py.
"""

import asyncio
import logging

import psycopg

import cf_api
import db
import topics

log = logging.getLogger("seed_cf")

_cache: dict[str, int] | None = None


def tag_topic_ids(conn: psycopg.Connection) -> dict[str, int]:
    """Codeforces tag -> topic id; cached per worker process.

    Creates (or converts) the topic tree first, so a sync can never run against
    an empty one and cache the emptiness. Commits.
    """
    global _cache
    if _cache is not None:
        return _cache
    topics.ensure(conn)
    with conn.cursor() as cur:
        cur.execute("select slug, id from topics where division = 'Topic'")
        by_slug = {r["slug"]: r["id"] for r in cur.fetchall()}
    _cache = {tag: by_slug[slug] for tag, slug in topics.TAG_TO_TOPIC.items()}
    return _cache


async def seed_problemset(conn: psycopg.Connection) -> int:
    """Ingest the full CF problemset into problem_catalog (+ cf_tag links)."""
    # Batched for the same reason sync.py's page loop is: ~14,000 problems, one
    # round trip each, is 67 minutes against a hosted Postgres and seconds when
    # the whole set goes in a handful of statements.
    from sync import external_id, link_cf_tags_batch, upsert_problems  # import cycle

    result = await cf_api.call("problemset.problems")
    problems = result["problems"]
    topic_ids = tag_topic_ids(conn)
    with conn.cursor() as cur:
        ids = upsert_problems(cur, problems)
        links = {
            (ids[key], topic_ids[tag])
            for prob in problems
            if (key := external_id(prob)) in ids
            for tag in prob.get("tags", [])
            if topic_ids.get(tag)
        }
        link_cf_tags_batch(cur, links)
    n = len(ids)
    conn.commit()
    log.info("problemset ingest: %s problems", n)
    return n


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO)
    with db.connect() as conn:
        asyncio.run(seed_problemset(conn))
