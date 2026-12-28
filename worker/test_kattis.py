"""No external requests. Run on a disposable local *_test database after migration."""

import importlib.util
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
from kattis_client import (
    LANGUAGES,
    extract_problem,
    file_name,
    java_main_class,
    problem_id_from_url,
    submission_result,
)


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

    def test_figure_layout_is_kept(self):
        text = """<h1>Grid</h1><div class="problembody"><div class="figure evil"><center>
            <img src="/a.png" style="width:82.00%;position:fixed;background:url(//x.test)">
            <div class="caption">Figure 1</div></center></div></div>"""
        statement = extract_problem(text, "https://open.kattis.com/problems/grid")["statement"]
        for kept in ('class="figure"', "<center>", "82", 'class="caption"'):
            self.assertIn(kept, statement)
        for dropped in ("evil", "position", "url("):
            self.assertNotIn(dropped, statement)

    def test_compile(self):
        result = submission_result(
            "Submission ID: 12\n\x1b[31mCompile Error\x1b[0m: missing identifier"
        )
        self.assertEqual(result["details"], "missing identifier")

    def test_file_names(self):
        for language, extension in LANGUAGES.items():
            self.assertTrue(file_name(language, "").endswith(extension))
        for source, name in (
            ("public class Solve { public static void main(String[] a) {} }", "Solve"),
            ("class Edge {}\npublic final class Go { class In {} void main() {} }", "Go"),
            ("class Edge { int x; }\nclass Run { static class P {} static void main(String[] a) {} }", "Run"),
            ("class First {} class Second {}", "First"),
            ("int x;", "Main"),
        ):
            self.assertEqual(java_main_class(source), name)

    def test_bundled_client(self):
        """The real client is present and still has what the adapter calls."""
        spec = importlib.util.spec_from_file_location("bundled", kattis.BUNDLED_CLIENT)
        client = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(client)
        for name in ("main", "get_config", "login_from_config", "get_submission_status"):
            self.assertTrue(callable(getattr(client, name)), name)
        self.assertLessEqual(set(LANGUAGES), set(client._LANGUAGE_GUESS.values()))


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

class Reply:
    def __init__(self, status_code):
        self.status_code = status_code

def login_from_config(config):
    assert config["kattis"]["hostname"] == "open.kattis.com"
    return Reply({"fixture_test_token": 200, "old": 403}.get(config["user"]["token"], 500))

def main():
    assert get_config()["kattis"]["hostname"] == "open.kattis.com"
    assert get_config()["user"]["token"] == "fixture_test_token"
    assert sys.argv[2:4] == ["--problem","hello"]
    print("language", sys.argv[5], Path(sys.argv[-1]).name)
    if "wrong" in Path(sys.argv[-1]).read_text():
        get_submission_status(None,None)
        print("Submission ID: 99\n\x1b[31mWrong Answer\x1b[0m")
    else:
        print("Submission ID: 100\n\x1b[32mAccepted\x1b[0m")
""")
            with db.connect() as conn:
                conn.execute("update kattis_jobs set state='done',source=null")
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

            ini = "[user]\nusername=test\ntoken=fixture_test_token\n[kattis]\nhostname=open.kattis.com"
            for config, status in (
                (ini.replace("fixture_test_token", "old"), 400),
                (ini.replace("fixture_test_token", "unreachable"), 502),
                (ini.replace("open.kattis.com", "school.kattis.com"), 400),
                ("hello", 400),
                (None, 400),
            ):
                with self.assertRaises(HTTPException) as refused:
                    request("connect", config=config)
                self.assertEqual(refused.exception.status_code, status, config)
                self.assertFalse(request("info")["connected"], "a key that fails is not saved")
            self.assertEqual(request("connect", config=ini)["username"], "test")
            info = request("info")
            self.assertEqual((info["status"], info["username"]), ("Verified", "test"))
            self.assertNotIn("fixture_test_token", str(info))
            with patch.dict(os.environ, {"KATTIS_CREDENTIAL_KEY": Fernet.generate_key().decode()}):
                self.assertEqual(request("info")["status"], "Rejected", "sealed with a lost key")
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
            hold = "update kattis_jobs set state=%s,claimed=now() where id=%s"
            with db.connect() as conn:
                conn.execute(hold, ("judging", job))
            self.assertIsNone(kattis.process(), "look again soon while a job is being judged")
            with db.connect() as conn:
                conn.execute(hold, ("queued", job))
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
