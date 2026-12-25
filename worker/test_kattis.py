"""No external requests. Run on a disposable local *_test database after migration."""

import os
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase, skipUnless
from unittest.mock import patch
from urllib.parse import urlsplit
from uuid import uuid4

from cryptography.fernet import Fernet
from fastapi import HTTPException

import db
import kattis
from kattis_client import extract_problem, problem_id_from_url, submission_result


class ParserTests(TestCase):
    def test_statement(self):
        text = r"""<h1>Grid</h1><div class="problembody">
            <span class="tex2jax_process">\(x \textrm{ and } y \textrm{ are integers}\)</span>
            <script>secret()</script><img src="/image" onerror="alert()">
            <table class="sample"><tr><td><pre>  xyz</pre></td></tr></table></div>"""
        result = extract_problem(text, "https://open.kattis.com/problems/grid")
        self.assertIn(" are integers", result["statement"])
        self.assertIn("  xyz", result["statement"])
        self.assertIn("https://open.kattis.com/image", result["statement"])
        self.assertNotIn("onerror", result["statement"])
        self.assertNotIn("secret", result["statement"])
        self.assertIsNone(
            problem_id_from_url("https://open.kattis.com@elsewhere.test/problems/hello")
        )

    def test_compile(self):
        result = submission_result(
            "Submission ID: 12\n\x1b[31mCompile Error\x1b[0m: missing identifier"
        )
        self.assertEqual(result["details"], "missing identifier")


url = urlsplit(db.DATABASE_URL)


@skipUnless(
    url.hostname in ("127.0.0.1", "localhost") and url.path.endswith("_test"), "isolated DB only"
)
class JobTests(TestCase):
    def test_round(self):
        with (
            TemporaryDirectory() as tmp,
            patch.dict(os.environ, {"KATTIS_CREDENTIAL_KEY": Fernet.generate_key().decode()}),
            patch.object(kattis, "script", Path(tmp) / "client.py"),
        ):
            kattis.script.write_text(r"""
import sys
from pathlib import Path

def get_submission_status(url, cookies):
    return {"testcase_index":3, "status_id":14}, None

def main():
    assert get_config()["kattis"]["hostname"] == "open.kattis.com"
    assert get_config()["user"]["token"] == "fixture_test_token"
    assert sys.argv[2:6] == ["--problem","hello","--language","C++"]
    if "wrong" in Path(sys.argv[-1]).read_text():
        get_submission_status(None,None)
        print("Submission ID: 99\n\x1b[31mWrong Answer\x1b[0m")
    else:
        print("Submission ID: 100\n\x1b[32mAccepted\x1b[0m")
""")
            with db.connect() as conn:
                uid, other = [
                    conn.execute("insert into users default values returning id").fetchone()["id"]
                    for _ in range(2)
                ]
                gid = conn.execute(
                    """insert into guilds(slug,name,invite_code,kind)
                    values(%s,'Kattis test',%s,'icpc_bootcamp') returning id""",
                    (str(uuid4()), str(uuid4())),
                ).fetchone()["id"]
                conn.execute(
                    "insert into guild_memberships(guild_id,user_id) values(%s,%s)", (gid, uid)
                )
                pid = conn.execute("""insert into problem_catalog(source,external_id,title,url,active)
                    values('kattis','hello','Hello','https://open.kattis.com/problems/hello',false)
                    on conflict(source,external_id) do update set active=false returning id""").fetchone()[
                    "id"
                ]
                rid = conn.execute(
                    """insert into camp_rounds(guild_id,title,mode,judge,starts,ends,created_by)
                    values(%s,'Test','solo','kattis',now()-interval '5 minutes',now()+interval '2 hours',%s)
                    returning id""",
                    (gid, uid),
                ).fetchone()["id"]
                conn.execute("insert into camp_problems values(%s,%s,1,'archive')", (rid, pid))
                entry = conn.execute(
                    "insert into camp_entries(round_id,name) values(%s,'Test') returning id", (rid,)
                ).fetchone()["id"]
                conn.execute(
                    "insert into camp_players(round_id,entry_id,user_id,name) values(%s,%s,%s,'Test')",
                    (rid, entry, uid),
                )

            def request(action, user=uid, **values):
                return kattis.handle({"user": user, "action": action, **values})

            def submit(job, code):
                return request(
                    "submit",
                    job=job,
                    url="https://open.kattis.com/problems/hello",
                    round=rid,
                    code=code,
                )

            ini = "[user]\nusername=test\ntoken=fixture_test_token\n[kattis]\nhostname=example.org"
            request("connect", config=ini)
            job = str(uuid4())
            submit(job, "wrong")
            self.assertEqual(submit(job, "wrong")["state"], "queued")
            with self.assertRaises(HTTPException):
                request("status", user=other, job=job)
            with db.connect() as conn:
                row = conn.execute(
                    """select credentials,source from kattis_connections c
                    join kattis_jobs j on j.user_id=c.user_id where j.id=%s""",
                    (job,),
                ).fetchone()
                self.assertNotIn(b"fixture_test_token", row["credentials"])
                self.assertNotIn(b"wrong", row["source"])
            with ThreadPoolExecutor(max_workers=2) as pool:
                self.assertEqual(sum(pool.map(lambda _: bool(kattis.process()), range(2))), 1)
            self.assertEqual(request("status", job=job)["failed_test_case"], 3)
            job = str(uuid4())
            submit(job, "correct")
            kattis.process()
            self.assertEqual(request("status", job=job)["verdict"], "Accepted")
            with db.connect() as conn:
                score = conn.execute(
                    "select solves,penalty from camp_scores where id=%s", (entry,)
                ).fetchone()
                self.assertEqual(score, {"solves": 1, "penalty": 25})
            job = str(uuid4())
            submit(job, "correct")
            request("disconnect")
            self.assertIn("cancelled", request("status", job=job)["error"])
            request("connect", config=ini)
            job = str(uuid4())
            submit(job, "correct")
            with patch.dict(os.environ, {"KATTIS_CREDENTIAL_KEY": Fernet.generate_key().decode()}):
                kattis.process()
            self.assertIn("unlock", request("status", job=job)["error"])
            request("disconnect")
