"""No external requests. Run on a disposable local *_test database after migration.

    DATABASE_URL='postgresql://…/solver_test' uv run python -m unittest test_solver
"""

import json
import os
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from types import SimpleNamespace as NS
from unittest import TestCase, skipUnless
from unittest.mock import patch
from urllib.parse import urlsplit
from uuid import uuid4

import anthropic
import httpx2
from anthropic.types.messages import MessageBatch

import db
import solver

_url = urlsplit(os.environ.get("DATABASE_URL", ""))
DATABASE = _url.hostname in ("localhost", "127.0.0.1") and _url.path.endswith("_test")
CREATIVE = '<a rel="license" href="https://creativecommons.org/licenses/by-sa/3.0/">x</a>'
GOOD = {"known": True, "outline": "Sort, then sweep.", "techniques": ["sorting"], "confidence": "high"}


def settings(budget="100", **env):
    return solver.Settings({"ANTHROPIC_API_KEY": "k", "SOLVER_BUDGET_USD": budget, **env})


def api_error(kind, status):
    response = httpx2.Response(status, request=httpx2.Request("POST", "https://api.test"))
    return kind("no", response=response, body=None)


def message(answer, stop="end_turn", tokens=(1000, 2000)):
    text = answer if isinstance(answer, str) else json.dumps(answer)
    usage = NS(input_tokens=tokens[0], output_tokens=tokens[1],
               cache_creation_input_tokens=None, cache_read_input_tokens=None)
    content = [NS(type="thinking", thinking=""), NS(type="text", text=text)]
    return NS(type="succeeded", message=NS(stop_reason=stop, content=content, usage=usage, model="m-1"))


class FakeClient:
    """Stands in for client.messages.batches. `answer(request)` decides each result."""

    def __init__(self, answer=lambda request: message(GOOD)):
        self.answer, self.sent, self.made, self.ended = answer, [], {}, True
        self.fail = self.lose = None
        self.messages = NS(batches=self)

    def create(self, requests):
        if self.fail:
            raise self.fail
        batch = f"msgbatch_{uuid4().hex}"
        self.made[batch] = (datetime.now(timezone.utc), requests)
        self.sent += requests
        if self.lose:
            raise self.lose
        return self.retrieve(batch)

    def retrieve(self, batch):
        if batch not in self.made:
            raise api_error(anthropic.NotFoundError, 404)
        return NS(id=batch, created_at=self.made[batch][0],
                  processing_status="ended" if self.ended else "in_progress")

    def results(self, batch):
        # Any order is allowed, so return them backwards.
        for r in reversed(self.made[batch][1]):
            yield NS(custom_id=r["custom_id"], result=self.answer(r))

    def list(self, limit):
        return [self.retrieve(b) for b in reversed(self.made)]

    def ids(self):
        return [int(r["custom_id"].split("-")[1]) for r in self.sent]


class SettingsTests(TestCase):
    def test_off_until_configured(self):
        key = {"ANTHROPIC_API_KEY": "k"}
        for env in ({}, key, {"SOLVER_BUDGET_USD": "5"}, {**key, "SOLVER_BUDGET_USD": "0"},
                    {**key, "SOLVER_BUDGET_USD": "-1"}, {**key, "SOLVER_BUDGET_USD": "five"},
                    {**key, "SOLVER_BUDGET_USD": "nan"}, {**key, "SOLVER_BUDGET_USD": "inf"},
                    {**key, "SOLVER_BUDGET_USD": "5", "SOLVER_MODEL": "unpriced"}):
            with self.subTest(env), self.assertRaises(solver.Off):
                solver.Settings(env)
        self.assertEqual(settings().model, "claude-opus-5-6")

    def test_technique_list(self):
        slugs = [s for group in solver.TECHNIQUES.values() for s, _ in group]
        self.assertEqual(len(slugs), len(set(slugs)))
        self.assertEqual(list(solver.TECHNIQUES), [area for area, _ in solver.CATEGORIES])

    def test_fake_matches_sdk(self):
        self.assertLessEqual({"id", "created_at", "processing_status"}, set(MessageBatch.model_fields))
        batches = solver.anthropic.Anthropic(api_key="k").messages.batches
        for name in ("create", "retrieve", "results", "list"):
            self.assertTrue(callable(getattr(batches, name)))


class StatementTests(TestCase):
    def read(self, body="", status=200, license=CREATIVE):
        page = NS(status_code=status, content=(
            f'<h1>T</h1><div class="problembody">{body}</div>{license}').encode())
        with patch.object(solver.requests, "get", return_value=page) as get:
            text = solver.read_statement("hello", "me@example.test")
        self.assertIn("me@example.test", get.call_args.kwargs["headers"]["User-Agent"])
        return text

    def test_only_openly_licensed_statements_are_read(self):
        self.assertIn("Add two numbers", self.read("<p>Add two numbers</p>"))
        self.assertIsNone(self.read("<p>Add two numbers</p>", license=""))
        self.assertIsNone(self.read("<p>Add</p>", license='<a rel="license" href="https://x.test">x</a>'))

    def test_text_keeps_its_meaning(self):
        text = self.read('<p>n &le; 10<sup>5</sup></p><img src="/a.png"><pre>1 2\n3</pre>')
        self.assertIn("^5", text)
        self.assertIn("[figure]", text)
        self.assertIn("1 2\n3", text)

    def test_long_statements_are_not_cut(self):
        self.assertIsNone(self.read("é" * solver.STATEMENT_BYTES))

    def test_status_codes(self):
        for status in (404, 301):
            self.assertIsNone(self.read(status=status))
        for status in (403, 429, 500, 503):
            with self.subTest(status), self.assertRaises(solver.Unavailable):
                self.read(status=status)

    def test_stops_asking_when_kattis_is_down(self):
        rows = [dict(id=i, source="kattis", external_id=str(i)) for i in range(9)]
        rows.append(dict(id=99, source="cf", external_id="1A"))
        with patch.object(solver, "read_statement", side_effect=solver.Unavailable) as read, \
                patch.object(solver.time, "sleep"):
            self.assertEqual(solver.read_statements(rows, "c"), {99: None})
        self.assertEqual(read.call_count, 3)

    def test_largest_request_fits_the_reservation(self):
        row = dict(id=2**62, source="kattis", external_id="x" * 128, title="é" * 300, rating=3500,
                   kattis_difficulty=9.9, tags=["constructive algorithms"] * 15)
        r = solver.request_for(solver.uuid.uuid4(), row, "x" * (solver.STATEMENT_BYTES - 2), "m")
        self.assertLess(len(json.dumps(r)), solver.INPUT_BYTES)
        self.assertRegex(r["custom_id"], r"^[a-zA-Z0-9_-]{1,64}$")


@skipUnless(DATABASE, "Requires a local *_test database")
class SolverTests(TestCase):
    def setUp(self):
        with db.connect() as conn:
            conn.execute("truncate solver_jobs, problem_solutions, techniques, problem_catalog cascade")
        pause = patch.object(solver.time, "sleep")
        pause.start()
        self.addCleanup(pause.stop)

    def sql(self, query, args=()):
        with db.connect() as conn:
            cursor = conn.execute(query, args)
            return cursor.fetchall() if cursor.description else None

    def add(self, n=1, source="cf", active=True):
        return [r["id"] for r in self.sql(
            """insert into problem_catalog(source,external_id,title,url,active)
            select %s,gen_random_uuid(),'P','https://x.test',%s from generate_series(1,%s) returning id""",
            (source, active, n))]

    def solution(self, problem):
        return self.sql("select * from problem_solutions where problem_id=%s", (problem,))[0]

    def spent(self):
        return self.sql("select coalesce(sum(usd),0) as usd from solver_jobs")[0]["usd"]

    def age(self, hours=2):
        """Make the open job look abandoned, and its batch as old as the job."""
        self.sql("""update solver_jobs set created=created-%s*interval '1 hour'
            where closed is null""", (hours,))

    def test_each_problem_is_sent_once(self):
        problems = self.add(5)
        client = FakeClient()
        self.assertEqual(solver.run(settings(), client), {"solved": 0, "sent": 5})
        self.assertEqual(solver.run(settings(), client), {"solved": 5, "sent": 0})
        self.assertEqual(solver.run(settings(), client), {"solved": 0, "sent": 0})
        self.assertEqual(sorted(client.ids()), problems)
        saved = self.solution(problems[0])
        self.assertEqual((saved["status"], saved["outline"], saved["confidence"], saved["model"],
                          saved["prompt_version"], saved["saw_statement"]),
                         ("done", "Sort, then sweep.", "high", "m-1", solver.PROMPT_VERSION, False))
        self.assertEqual(len(self.sql("select technique from problem_techniques")), 5)
        # 5 x (1000 in at $2 + 2000 out at $10) per million
        self.assertEqual(self.spent(), Decimal("0.11"))

        new = self.add()  # Only the new problem goes out.
        solver.run(settings(), client)
        self.assertEqual(client.ids()[5:], new)

    def test_through_the_real_sdk(self):
        """The real client, with only the network replaced."""
        problem, = self.add()
        made = {}

        def network(request):
            path = request.url.path
            if request.method == "POST":
                made.update(json.loads(request.content)["requests"][0])
            elif path.endswith("/results"):
                usage = {"input_tokens": 1000, "output_tokens": 2000}
                return httpx2.Response(200, text=json.dumps({"custom_id": made["custom_id"], "result": {
                    "type": "succeeded", "message": {
                        "id": "msg_1", "type": "message", "role": "assistant", "model": "claude-opus-5-6",
                        "stop_reason": "end_turn", "stop_sequence": None, "usage": usage,
                        "content": [{"type": "text", "text": json.dumps(GOOD)}]}}}) + "\n")
            return httpx2.Response(200, json={
                "id": "msgbatch_1", "type": "message_batch",
                "processing_status": "in_progress" if request.method == "POST" else "ended",
                "request_counts": dict(processing=0, succeeded=1, errored=0, canceled=0, expired=0),
                "created_at": "2026-01-01T00:00:00Z", "expires_at": "2026-01-02T00:00:00Z",
                "ended_at": None, "archived_at": None, "cancel_initiated_at": None,
                "results_url": "https://api.anthropic.com/v1/messages/batches/msgbatch_1/results"})

        client = anthropic.Anthropic(
            api_key="k", max_retries=0, http_client=httpx2.Client(transport=httpx2.MockTransport(network)))
        self.assertEqual(solver.run(settings(), client)["sent"], 1)
        self.assertEqual(solver.run(settings(), client)["solved"], 1)
        params = made["params"]
        self.assertEqual((params["model"], params["max_tokens"]), ("claude-opus-5-6", solver.MAX_TOKENS))
        self.assertEqual(params["output_config"]["format"]["schema"], solver.SCHEMA)
        self.assertEqual(self.solution(problem)["confidence"], "high")
        self.assertEqual(self.spent(), Decimal("0.022"))

    def test_nothing_is_sent_while_a_batch_is_open(self):
        self.add(3)
        client = FakeClient()
        client.ended = False
        with patch.object(solver, "BATCH_SIZE", 2):
            for _ in range(3):
                solver.run(settings(), client)
        self.assertEqual(len(client.sent), 2)

    def test_two_workers(self):
        self.add(20)
        client = FakeClient()
        for _ in range(3):
            with ThreadPoolExecutor(6) as pool:
                list(pool.map(lambda _: solver.run(settings(), client), range(6)))
        self.assertEqual(len(client.ids()), 20)
        self.assertEqual(len(set(client.ids())), 20)
        self.assertEqual(self.spent(), Decimal("0.44"))

    def test_budget_is_never_exceeded(self):
        self.add(10)
        worst = solver.cost("claude-opus-5-6", solver.INPUT_BYTES, solver.MAX_TOKENS)
        budget = worst * 3 + Decimal("0.01")
        most = (solver.INPUT_BYTES, solver.MAX_TOKENS)
        client = FakeClient(lambda r: message(GOOD, tokens=most))
        for _ in range(4):
            solver.run(settings(str(budget)), client)
            self.assertLessEqual(self.spent(), budget)
        self.assertEqual(len(client.sent), 3)
        solver.run(settings(str(worst * 4 + 1)), client)  # A higher budget continues.
        self.assertGreater(len(client.sent), 3)

    def test_failures_are_retried_then_given_up(self):
        for result, tries in (
            (message(GOOD, stop="max_tokens"), 3),
            (message(GOOD, stop="schema_enforcement_failed"), 3),
            (message("not json"), 3),
            (message({**GOOD, "techniques": ["made-up"]}), 3),
            (message({**GOOD, "outline": " "}), 3),
            (NS(type="errored", error=NS(error=NS(type="invalid_request_error"))), 3),
            (message(GOOD, stop="refusal"), 1),
        ):
            with self.subTest(result):
                self.setUp()
                problem, = self.add()
                client = FakeClient(lambda r: result)  # noqa: B023
                for _ in range(6):
                    solver.run(settings(), client)
                self.assertEqual(len(client.sent), tries)
                saved = self.solution(problem)
                self.assertEqual((saved["status"], saved["outline"]), ("waiting", None))
                self.assertTrue(saved["error"])
                self.assertEqual(self.sql("select technique from problem_techniques"), [])
                paid = result.type == "succeeded"
                self.assertEqual(self.spent(), Decimal("0.022") * tries if paid else 0)

    def test_a_retry_can_succeed(self):
        problem, = self.add()
        answers = iter([message(GOOD, stop="max_tokens"), message(GOOD)])
        client = FakeClient(lambda r: next(answers))
        for _ in range(4):
            solver.run(settings(), client)
        self.assertEqual((self.solution(problem)["status"], self.solution(problem)["error"]), ("done", None))
        self.assertEqual(len(client.sent), 2)

    def test_expired_requests_are_free_and_go_again(self):
        self.add()
        client = FakeClient(lambda r: NS(type="expired"))
        for _ in range(5):
            solver.run(settings(), client)
        self.assertEqual((len(client.sent), self.spent()), (5, solver.cost("claude-opus-5-6", 40_000, 16_000)))
        client.answer = lambda r: message(GOOD)
        self.assertEqual(solver.run(settings(), client)["solved"], 1)

    def test_unknown_problem_is_final(self):
        problem, = self.add()
        client = FakeClient(lambda r: message({**GOOD, "known": False}))
        for _ in range(3):
            solver.run(settings(), client)
        saved = self.solution(problem)
        self.assertEqual((saved["status"], saved["outline"], len(client.sent)), ("done", None, 1))
        self.assertEqual(self.sql("select technique from problem_techniques"), [])

    def test_techniques_outside_the_list_are_dropped(self):
        self.add()
        many = ["made-up", "greedy", "greedy", "sorting", "trie", "fft", "primes"]
        client = FakeClient(lambda r: message({**GOOD, "techniques": many}))
        solver.run(settings(), client), solver.run(settings(), client)
        rows = self.sql("select technique from problem_techniques order by 1")
        self.assertEqual([r["technique"] for r in rows], ["fft", "greedy", "sorting", "trie"])

    def test_order(self):
        rest, in_set, touched = self.add()[0], self.add(1, "kattis", False)[0], self.add()[0]
        self.add(active=False)  # Retired Codeforces problems are skipped.
        self.sql("""with s as (insert into contest_sets(slug,name,url)
            values(gen_random_uuid(),'S','x') returning id)
            insert into contest_set_problems(set_id,problem_id,ordering) select id,%s,0 from s""", (in_set,))
        self.sql("""with u as (insert into users(display_name) values('u') returning id)
            insert into submissions(user_id,problem_id,verdict,submitted_at,source,external_submission_id)
            select id,%s,'OK',now(),'cf_api',id from u""", (touched,))
        client = FakeClient()
        with patch.object(solver, "read_statement", return_value="Solve it."):
            solver.run(settings(SOLVER_CONTACT="c"), client)
        self.assertEqual(client.ids(), [touched, in_set, rest])
        self.assertIn("Solve it.", client.sent[1]["params"]["messages"][0]["content"])
        self.assertTrue(self.solution(in_set)["saw_statement"])
        self.assertFalse(self.solution(rest)["saw_statement"])

    def test_kattis_waits_for_a_contact(self):
        self.add(2, "kattis", False)
        client = FakeClient()
        with patch.object(solver, "read_statement") as read:
            self.assertEqual(solver.run(settings(), client)["sent"], 0)
        read.assert_not_called()

    def test_kattis_outage_costs_nothing(self):
        problem, = self.add(1, "kattis", False)
        client = FakeClient()
        with patch.object(solver, "read_statement", side_effect=solver.Unavailable):
            self.assertEqual(solver.run(settings(SOLVER_CONTACT="c"), client)["sent"], 0)
        self.assertEqual((self.solution(problem)["attempts"], self.spent()), (0, 0))
        with patch.object(solver, "read_statement", return_value=None):
            self.assertEqual(solver.run(settings(SOLVER_CONTACT="c"), client)["sent"], 1)

    def test_refused_batch_releases_its_claims(self):
        problem, = self.add()
        client = FakeClient()
        client.fail = api_error(anthropic.RateLimitError, 429)
        with self.assertRaises(anthropic.RateLimitError):
            solver.run(settings(), client)
        self.assertEqual((self.solution(problem)["status"], self.spent()), ("waiting", 0))
        client.fail = None
        self.assertEqual(solver.run(settings(), client)["sent"], 1)

    def lose_answer(self, created):
        """The create call times out, whether or not the batch was made."""
        self.add(2)
        client = FakeClient()
        error = anthropic.APITimeoutError(request=httpx2.Request("POST", "https://api.test"))
        setattr(client, "lose" if created else "fail", error)
        with self.assertRaises(anthropic.APITimeoutError):
            solver.run(settings(), client)
        client.lose = client.fail = None
        self.assertGreater(self.spent(), 0)  # Held until we know.
        self.assertEqual(solver.run(settings(), client)["sent"], 0)
        self.age()
        return client

    def test_lost_answer_finds_the_batch(self):
        client = self.lose_answer(created=True)
        client.ended = False
        self.assertEqual(solver.run(settings(), client), {"solved": 0, "sent": 0})
        client.ended = True
        solver.run(settings(), client)
        self.assertEqual(solver.run(settings(), client)["solved"], 2)
        self.assertEqual(len(client.sent), 2)

    def test_lost_answer_without_a_batch_sends_again(self):
        client = self.lose_answer(created=False)
        self.assertEqual(solver.run(settings(), client)["sent"], 2)

    def test_someone_elses_batch_is_not_adopted(self):
        client = self.lose_answer(created=False)
        client.made["msgbatch_other"] = (datetime.now(timezone.utc), [{"custom_id": "other-1"}])
        self.assertEqual(solver.run(settings(), client)["sent"], 2)

    def test_worker_that_died_before_sending(self):
        self.add(2)
        client = FakeClient()
        job, _ = solver.claim(settings())
        self.assertEqual(solver.run(settings(), client)["sent"], 0)
        self.age()
        self.assertEqual(solver.run(settings(), client)["sent"], 2)

    def test_vanished_batch_counts_as_spent(self):
        self.add()
        client = FakeClient()
        solver.run(settings(), client)
        held = self.spent()
        client.made.clear()
        client.ended = False
        solver.run(settings(), client)
        self.assertEqual(self.spent(), held * 2)  # The lost one, and the one sent after it.

    def test_price_follows_the_model_that_ran(self):
        self.add()
        client = FakeClient()
        solver.run(settings(), client)
        solver.run(settings(SOLVER_MODEL="claude-haiku-5-5"), client)
        self.assertEqual(self.spent(), Decimal("0.022"))

    def test_status(self):
        self.add(3)
        client = FakeClient()
        with patch.object(solver, "BATCH_SIZE", 2):
            solver.run(settings(), client)
            solver.run(settings(), client)
        s = solver.status()
        self.assertEqual((s["solved"], s["in_progress"], s["remaining"], s["given_up"]), (2, 1, 0, 0))

    def test_scores_are_untouched(self):
        before = self.sql("select count(*) from problem_topics")
        self.add()
        client = FakeClient()
        solver.run(settings(), client), solver.run(settings(), client)
        self.assertEqual(self.sql("select count(*) from problem_topics"), before)
