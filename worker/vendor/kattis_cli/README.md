The official Kattis submission client, unmodified.

- Source: https://github.com/Kattis/kattis-cli
- Commit: `ccd55b40090e057ae0e70ec45e30cd160339140f` (2026-11-10)
- License: MIT, see LICENSE

To update, replace `submit.py` with a newer version you have read, change the
commit above, and run `worker/test_kattis.py`. The worker runs it in a separate
process and never lets it read a `.kattisrc` from disk (`worker/run_kattis.py`).
