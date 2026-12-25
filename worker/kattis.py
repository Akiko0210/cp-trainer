"""Private worker endpoints. Only the authenticated web tier supplies owner IDs."""

import asyncio
import configparser
import json
import logging
import os
import uuid
import time
from functools import lru_cache
from pathlib import Path

import requests
from cryptography.fernet import Fernet, InvalidToken, MultiFernet
from fastapi import APIRouter, HTTPException, Request
from lxml import etree
from psycopg.types.json import Jsonb

import db
from kattis_client import KATTIS, extract_problem, judge_submission, problem_id_from_url

router = APIRouter()
pending = asyncio.Event()
script = Path(os.environ.get("KATTIS_SUBMIT_PY", "")).resolve()
log = logging.getLogger("kattis")
verdicts = {
    "Accepted": "OK",
    "Wrong Answer": "WRONG_ANSWER",
    "Time Limit Exceeded": "TIME_LIMIT_EXCEEDED",
    "Memory Limit Exceeded": "MEMORY_LIMIT_EXCEEDED",
    "Run Time Error": "RUNTIME_ERROR",
    "Runtime Error": "RUNTIME_ERROR",
    "Output Limit Exceeded": "OUTPUT_LIMIT_EXCEEDED",
    "Compile Error": "COMPILATION_ERROR",
    "Presentation Error": "PRESENTATION_ERROR",
}


def keys():
    return MultiFernet([Fernet(k.strip()) for k in os.environ["KATTIS_CREDENTIAL_KEY"].split(",")])


def enabled():
    try:
        return script.is_file() and bool(keys())
    except (KeyError, ValueError):
        return False


def config(text, uid, version):
    try:
        if not isinstance(text, str) or len(text.encode()) > 8192:
            raise ValueError
        ini = configparser.ConfigParser(interpolation=None)
        ini.read_string(text.strip().removeprefix("\ufeff"))
        account = {key: ini.get("user", key).strip() for key in ("username", "token")}
        if not all(account.values()):
            raise ValueError
    except (configparser.Error, ValueError):
        raise HTTPException(400, "Paste a .kattisrc with username and token.") from None
    return keys().encrypt(json.dumps(dict(owner=uid, version=str(version), **account)).encode())


@lru_cache(maxsize=64)
def read_problem(slug, hour):
    url = f"{KATTIS}/problems/{slug}"
    try:
        with requests.get(url, timeout=12, allow_redirects=False, stream=True) as page:
            if page.status_code != 200:
                raise HTTPException(502, f"Kattis returned HTTP {page.status_code}.")
            content = bytearray()
            for chunk in page.iter_content(65536):
                content.extend(chunk)
                if len(content) > 2_000_000:
                    raise ValueError
            problem = extract_problem(bytes(content), url)
    except (requests.RequestException, ValueError, etree.LxmlError):
        raise HTTPException(
            502, "Could not read this statement. Open the original problem."
        ) from None
    with db.connect() as conn:
        conn.execute(
            """insert into problem_catalog(source,external_id,title,url,active)
            values ('kattis',%s,%s,%s,false) on conflict(source,external_id) do nothing""",
            (slug, problem["title"], url),
        )
    return dict(url=url, **problem)


def event(conn, rid, uid, slug):
    row = conn.execute(
        """
        select r.title,r.starts,r.ends,clock_timestamp() as now from camp_rounds r
        join camp_problems cp on cp.round_id=r.id join problem_catalog pc on pc.id=cp.problem_id
        join camp_players p on p.round_id=r.id
        join guild_memberships m on m.guild_id=r.guild_id and m.user_id=p.user_id
        where r.id=%s and p.user_id=%s and pc.source='kattis' and pc.external_id=%s
        and not r.cancelled and r.judge='kattis' and r.starts<=now() and now()<r.ends+interval '7 days'
        for share of m,p,r
    """,
        (rid, uid, slug),
    ).fetchone()
    if not row:
        raise HTTPException(403, "You cannot submit this problem for this round.")
    return row


def handle(body):
    uid, action = body["user"], body.get("action")
    slug = problem_id_from_url(body.get("url"))
    rid = body.get("round")
    if rid is not None and (type(rid) is not int or not 0 < rid < 2**53):
        raise HTTPException(400, "Invalid round.")
    if action in ("load", "submit") and not slug:
        raise HTTPException(400, "Enter a valid Open Kattis problem URL.")
    if action == "load":
        problem = read_problem(slug, int(time.time() // 3600)).copy()
        if rid:
            with db.connect() as conn:
                problem["round"] = event(conn, rid, uid, slug)
        return problem
    with db.connect() as conn:
        if action in ("status", "submit"):
            try:
                job = uuid.UUID(str(body.get("job")))
            except ValueError:
                raise HTTPException(400, "Invalid submission ID.") from None
            saved = conn.execute(
                "select state,result from kattis_jobs where id=%s and user_id=%s", (job, uid)
            ).fetchone()
            if saved:
                return dict(state=saved["state"], **saved["result"])
            if action == "status":
                raise HTTPException(404, "No submission found.")
        conn.execute("select id from users where id=%s for update", (uid,))
        account = conn.execute(
            "select version,status from kattis_connections where user_id=%s", (uid,)
        ).fetchone()
        if action == "info":
            return {
                "connected": bool(account),
                "enabled": enabled(),
                "status": account and account["status"],
            }
        if action == "disconnect":
            conn.execute("delete from kattis_connections where user_id=%s", (uid,))
            return {"connected": False}
        if not enabled():
            raise HTTPException(503, "The Kattis judge is disabled on this worker.")
        if action == "connect":
            version = uuid.uuid4()
            conn.execute(
                """insert into kattis_connections(user_id,credentials,version) values(%s,%s,%s)
                on conflict(user_id) do update set credentials=excluded.credentials,version=excluded.version,status='Saved'""",
                (uid, config(body.get("config"), uid, version), version),
            )
            return {"connected": True}
        if action != "submit" or not account:
            raise HTTPException(400, "Connect a Kattis account first.")
        code = body.get("code")
        if not isinstance(code, str) or not code.strip() or len(code.encode()) > 131072:
            raise HTTPException(400, "Provide up to 128 KiB of C++ code.")
        if rid:
            event(conn, rid, uid, slug)
        problem = conn.execute(
            "select id from problem_catalog where source='kattis' and external_id=%s", (slug,)
        ).fetchone()
        if not problem:
            raise HTTPException(400, "Load a problem first.")
        # Serialize queue admission across workers. The lock is held only for this transaction.
        conn.execute("select pg_advisory_xact_lock(749302)")
        if conn.execute("select from kattis_jobs where id=%s", (job,)).fetchone():
            raise HTTPException(409, "Submission already received. Check its status.")
        if conn.execute(
            """select count(*)>=60 or count(*) filter(where user_id=%s)>0 as full
            from kattis_jobs where state in ('queued','judging')""",
            (uid,),
        ).fetchone()["full"]:
            raise HTTPException(429, "Another submission is pending or the queue is full.")
        source = keys().encrypt(json.dumps([uid, str(job), code]).encode())
        conn.execute(
            """insert into kattis_jobs(id,user_id,version,problem_id,round_id,source)
            values(%s,%s,%s,%s,%s,%s)""",
            (job, uid, account["version"], problem["id"], rid, source),
        )
        return {"state": "queued"}


@router.post("/kattis")
async def dispatch(request: Request):
    body = await request.json()
    try:
        result = await asyncio.to_thread(handle, body)
    except HTTPException:
        raise
    except Exception:
        # Never include bound parameters, source, or credentials in logs or HTTP errors.
        raise HTTPException(500, "Could not process Kattis request.") from None
    if body.get("action") == "submit":
        pending.set()
    return result


def finish(job, result):
    with db.connect() as conn:
        if not conn.execute(
            """update kattis_jobs set state='done',source=null,result=%s
            where id=%s and state='judging' returning id""",
            (Jsonb(result), job["id"]),
        ).fetchone():
            return
        verdict = verdicts.get(result.get("verdict"))
        if verdict or "rejected your credentials" in result.get("error", ""):
            conn.execute(
                "update kattis_connections set status=%s where user_id=%s and version=%s",
                ("Verified" if verdict else "Rejected", job["user_id"], job["version"]),
            )
        if not verdict:
            return
        external = int(result["submission_url"].split("/")[-1])
        uid, pid, rid = job["user_id"], job["problem_id"], job["round_id"]
        conn.execute(
            """insert into submissions(user_id,problem_id,submitted_at,source,
            external_submission_id,verdict,language) values(%s,%s,%s,'kattis_cli',%s,%s,'C++')
            on conflict do nothing""",
            (uid, pid, job["created"], external, verdict),
        )
        if rid:
            conn.execute(
                """insert into camp_attempts(round_id,entry_id,user_id,problem_id,
                external_id,sent,verdict)
                select r.id,p.entry_id,p.user_id,j.problem_id,%s,j.created,%s
                from kattis_jobs j join camp_rounds r on r.id=j.round_id
                join camp_players p on p.round_id=r.id and p.user_id=j.user_id
                where j.id=%s and j.created>=r.starts and j.created<r.ends+interval '7 days'
                and (j.created>=r.ends or now()<r.ends+interval '2 hours')
                on conflict do nothing""",
                (external, verdict, job["id"]),
            )


def process():
    with db.connect() as conn:
        conn.execute("""update kattis_jobs set source=null,state='done',
            result='{"error":"Queue expired or judging interrupted. Check Kattis before resubmitting."}'
            where (state='queued' and created<now()-interval '2 minutes')
               or (state='judging' and claimed<now()-interval '6 minutes')""")
        job = conn.execute("""select j.*,c.credentials,p.external_id from kattis_jobs j
            join kattis_connections c on c.user_id=j.user_id and c.version=j.version
            join problem_catalog p on p.id=j.problem_id and p.source='kattis'
            where j.state='queued' order by j.created limit 1 for update of j skip locked""").fetchone()
        if not job:
            # Check abandoned leases promptly after a restart. Otherwise park.
            if conn.execute("select from kattis_jobs where state='judging' limit 1").fetchone():
                return None
            return False
        conn.execute(
            "update kattis_jobs set claimed=clock_timestamp(),source=null,state='judging' where id=%s",
            (job["id"],),
        )
    try:
        cipher = keys()
        account = json.loads(cipher.decrypt(job["credentials"]))
        owner, job_id, code = json.loads(cipher.decrypt(job["source"]))
        if (
            account.pop("version") != str(job["version"])
            or account.pop("owner") != job["user_id"]
            or owner != job["user_id"]
            or job_id != str(job["id"])
        ):
            raise InvalidToken
        result = judge_submission(script, job["external_id"], code, json.dumps(account))
    except (InvalidToken, ValueError, KeyError):
        result = {"error": "Unable to unlock this account or job. Reconnect and retry."}
    if "error" in result:
        result.pop("verdict", None)
    finish(job, result)
    return True


def expire_diagnostics():
    with db.connect() as conn:
        conn.execute("""update kattis_jobs set result=result-'details'
            where result ? 'details' and created<now()-interval '7 days'""")


async def consume(maintenance=False):
    next_cleanup = 0
    while True:
        pending.clear()
        try:
            if maintenance and time.monotonic() >= next_cleanup:
                await asyncio.to_thread(expire_diagnostics)
                next_cleanup = time.monotonic() + 3600
            claimed = await asyncio.to_thread(process)
            if claimed:
                continue
            # A submit sets the event immediately. Idle workers hold no connection.
            timeout = 60 if claimed is None else (3600 if maintenance else None)
            await asyncio.wait_for(pending.wait(), timeout=timeout)
        except asyncio.TimeoutError:
            pass
        except Exception:
            log.warning("Kattis queue interrupted. Checking for expired jobs shortly.")
            await asyncio.sleep(5)
