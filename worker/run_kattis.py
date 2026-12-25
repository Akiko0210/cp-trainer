"""Run the official client with this job's Open Kattis credentials on stdin."""

import configparser
import importlib.util
import json
import sys


if __name__ == "__main__":
    CLI, *arguments = sys.argv[1:]
    spec = importlib.util.spec_from_file_location("official_kattis_client", CLI)
    client = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(client)

    account = json.load(sys.stdin)
    config = configparser.ConfigParser(interpolation=None)
    config["user"] = {"username": account["username"], "token": account["token"]}
    config["kattis"] = {"hostname": "open.kattis.com"}

    # Inject a fresh config so the client never reads host or adjacent .kattisrc files.
    client.get_config = lambda: config

    if arguments == ["--check-login"]:
        print(f"KATTIS_LOGIN={client.login_from_config(config).status_code}")
        sys.exit()

    get_status = getattr(client, "get_submission_status", None)
    if get_status is not None:

        def report_status(submission_url, cookies):
            status, next_poll = get_status(submission_url, cookies)
            case = status.get("testcase_index")
            # Kattis status 14 is Wrong Answer. Publish only the case number.
            if status.get("status_id") == 14 and type(case) is int and case > 0:
                print(f"KATTIS_FAILED_TEST_CASE={case}", file=sys.stderr, flush=True)
            return status, next_poll

        client.get_submission_status = report_status

    sys.argv = [CLI, *arguments]
    client.main()
