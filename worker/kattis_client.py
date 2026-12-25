"""Restricted statement extraction and isolated official CLI invocation."""

import os
import re
import subprocess
import sys
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.parse import urlsplit

import nh3
from lxml import html

JUDGE_TIMEOUT = 300
KATTIS = "https://open.kattis.com"
PROBLEM_PATH = re.compile(r"/problems/([a-z0-9][a-z0-9_-]{0,127})/?")
STATEMENT_CLEANER = nh3.Cleaner(
    tags={
        "a",
        "b",
        "blockquote",
        "br",
        "caption",
        "code",
        "dd",
        "div",
        "dl",
        "dt",
        "em",
        "figcaption",
        "figure",
        "h2",
        "h3",
        "h4",
        "h5",
        "hr",
        "i",
        "img",
        "li",
        "ol",
        "p",
        "pre",
        "s",
        "small",
        "span",
        "strong",
        "sub",
        "sup",
        "table",
        "tbody",
        "td",
        "th",
        "thead",
        "tr",
        "tt",
        "ul",
    },
    clean_content_tags={"button", "script", "style", "textarea"},
    attributes={
        "a": {"href", "title"},
        "img": {"alt", "src", "width", "height"},
        "td": {"colspan", "rowspan"},
        "th": {"colspan", "rowspan", "scope"},
    },
    allowed_classes={
        "table": {"sample"},
        "span": {"tex2jax_process"},
        "div": {"tex2jax_process"},
    },
    url_schemes={"https", "http", "mailto"},
)


def problem_id_from_url(value):
    if isinstance(value, str):
        try:
            url = urlsplit(value.strip())
        except ValueError:
            return None
        path = PROBLEM_PATH.fullmatch(url.path)
        if url.scheme == "https" and url.netloc.lower() == "open.kattis.com" and path:
            return path.group(1)
    return None


def extract_problem(page, url):
    document = html.fromstring(page)
    titles = document.xpath(
        '//h1[contains(concat(" ", normalize-space(@class), " "), " book-page-heading ")]'
    )
    bodies = document.xpath(
        '//div[contains(concat(" ", normalize-space(@class), " "), " problembody ")'
        ' or contains(concat(" ", normalize-space(@class), " "), " problem-body ")]'
    )
    if not titles:
        titles = document.xpath("//h1")
    if not titles or not bodies:
        raise ValueError("The page did not contain a Kattis problem statement.")
    body = bodies[0]
    body.make_links_absolute(url, resolve_base_href=False)
    statement = STATEMENT_CLEANER.clean(html.tostring(body, encoding="unicode", with_tail=False))
    return {"title": titles[0].text_content().strip(), "statement": statement}


RUNNER = Path(__file__).with_name("run_kattis.py").resolve()
SUBMISSION_ID = re.compile(r"Submission ID: ([0-9]+)")
ANSI = re.compile(r"\x1b\[[0-9;]*m")
FAILED_TEST_CASE = re.compile(r"^KATTIS_FAILED_TEST_CASE=([1-9][0-9]{0,8})$", re.MULTILINE)
VERDICT = re.compile(
    r"(?:^|[\r\n])\x1b\[(?:31|32)m([A-Za-z][A-Za-z0-9 ]*?)"
    r"(?: \([^\r\n]*\))?\x1b\[0m"
)


def submission_result(output):
    submission = SUBMISSION_ID.search(output)
    if not submission:
        return {}

    result = {"submission_url": f"{KATTIS}/submissions/{submission.group(1)}"}
    verdict = VERDICT.search(output, submission.end())
    if verdict:
        result["verdict"] = verdict.group(1)
        if result["verdict"] == "Compile Error":
            details = ANSI.sub("", output[verdict.end() :]).lstrip(":").strip()
            if details:
                result["details"] = details[:6000]
    return result


def judge_submission(script, problem_id, source, credentials):
    try:
        with TemporaryDirectory(prefix="kattis-") as folder:
            file = Path(folder) / f"{problem_id}.cpp"
            file.write_text(source, encoding="utf-8")
            completed = subprocess.run(
                [
                    sys.executable,
                    "-I",
                    str(RUNNER),
                    str(script),
                    "--force",
                    "--problem",
                    problem_id,
                    "--language",
                    "C++",
                    str(file),
                ],
                input=credentials,
                capture_output=True,
                encoding="utf-8",
                errors="replace",
                cwd=folder,
                timeout=JUDGE_TIMEOUT,
                env={"PATH": os.defpath},
            )
    except subprocess.TimeoutExpired as error:
        output = (error.stdout or b"").decode("utf-8", errors="replace")
        return {
            **submission_result(output),
            "error": "Timed out waiting for Kattis. Check Kattis before resubmitting.",
        }
    except (OSError, UnicodeError):
        return {"error": "Could not start the Kattis submission client."}

    result = submission_result(completed.stdout)
    if result.get("verdict") == "Wrong Answer":
        case = FAILED_TEST_CASE.search(completed.stderr)
        if case:
            result["failed_test_case"] = int(case.group(1))
    if "verdict" in result:
        return result
    if "Incorrect username or password/token (403)" in completed.stdout:
        return {
            "error": "Kattis rejected your credentials. Paste a fresh .kattisrc in your connection settings."
        }
    if result:
        return {
            **result,
            "error": "Kattis did not return a final verdict. Check the submission link.",
        }
    return {
        "error": "Submission failed before the app received an ID. Check Kattis before resubmitting."
    }
