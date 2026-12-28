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
# Shorter than the web tier's 18 s, so a slow login gets an answer rather than a dropped request.
LOGIN_TIMEOUT = 14
# Kattis language name -> file extension. The languages allowed at ICPC.
LANGUAGES = {"C++": ".cpp", "C": ".c", "Java": ".java", "Kotlin": ".kt", "Python 3": ".py"}
KATTIS = "https://open.kattis.com"
PROBLEM_PATH = re.compile(r"/problems/([a-z0-9][a-z0-9_-]{0,127})/?")
STATEMENT_CLEANER = nh3.Cleaner(
    tags={
        "a",
        "b",
        "blockquote",
        "br",
        "caption",
        "center",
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
        "img": {"alt", "src", "width", "height", "style"},
        "td": {"colspan", "rowspan", "style"},
        "th": {"colspan", "rowspan", "scope", "style"},
    },
    # Kattis sizes figures and aligns cells inline. Every other property is dropped.
    filter_style_properties={"width", "height", "text-align"},
    allowed_classes={
        "table": {"sample"},
        "span": {"tex2jax_process"},
        "div": {"tex2jax_process", "figure", "caption"},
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
LOGIN_STATUS = re.compile(r"^KATTIS_LOGIN=([0-9]{3})$", re.MULTILINE)
JAVA_CLASS = re.compile(r"\b(public\s+)?(?:(?:final|abstract|strictfp)\s+)*class\s+([A-Za-z_]\w*)")
JAVA_MAIN = re.compile(r"\bvoid\s+main\s*\(")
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


def java_main_class(source):
    """Kattis starts a Java program by class name, which the client takes from the file name."""
    top_level = [
        found
        for found in JAVA_CLASS.finditer(source)
        if source.count("{", 0, found.start()) == source.count("}", 0, found.start())
    ]
    main = JAVA_MAIN.search(source)
    before_main = [c for c in top_level if main and c.start() < main.start()]
    chosen = (
        next((c for c in top_level if c.group(1)), None)
        or (before_main[-1] if before_main else None)
        or (top_level[0] if top_level else None)
    )
    return chosen.group(2) if chosen else "Main"


def file_name(language, source):
    stem = java_main_class(source) if language == "Java" else "main"
    return stem + LANGUAGES[language]


def run_client(script, credentials, folder, timeout, *arguments):
    # Credentials travel on stdin: arguments and environment are visible to other processes.
    return subprocess.run(
        [sys.executable, "-I", str(RUNNER), str(script), *arguments],
        input=credentials,
        capture_output=True,
        encoding="utf-8",
        errors="replace",
        cwd=folder,
        timeout=timeout,
        env={"PATH": os.defpath},
    )


def check_login(script, credentials):
    """True or False from Kattis itself. None when it could not be asked."""
    try:
        with TemporaryDirectory(prefix="kattis-") as folder:
            completed = run_client(script, credentials, folder, LOGIN_TIMEOUT, "--check-login")
    except (OSError, subprocess.TimeoutExpired):
        return None
    answer = LOGIN_STATUS.search(completed.stdout)
    return {"200": True, "403": False}.get(answer and answer.group(1))


def judge_submission(script, problem_id, source, credentials, language="C++"):
    try:
        with TemporaryDirectory(prefix="kattis-") as folder:
            file = Path(folder) / file_name(language, source)
            file.write_text(source, encoding="utf-8")
            completed = run_client(
                script,
                credentials,
                folder,
                JUDGE_TIMEOUT,
                "--force",
                "--problem",
                problem_id,
                "--language",
                language,
                str(file),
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
            "error": "Kattis rejected your credentials. Reconnect Kattis with a freshly downloaded file."
        }
    if result:
        return {
            **result,
            "error": "Kattis did not return a final verdict. Check the submission link.",
        }
    return {
        "error": "Submission failed before the app received an ID. Check Kattis before resubmitting."
    }
