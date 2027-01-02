/**
 * Real contests a round can use from Codeforces, newest first. Their problems are
 * already in problem_catalog under the contest's number, so nothing else is stored.
 *
 * Every title was compared with the official problem set (2026-12). Compare a new
 * contest too before adding it. EUC 2025 has one known difference: its chief judge
 * says one problem on Codeforces is a harder version.
 *
 * `pdf` marks the ones whose problem links open a bare PDF. Codeforces has no page with
 * all their statements, and a PDF shows no tags, so those links are safe as they are.
 */
export const CF_CONTESTS = [
  { contest: 2206, name: "APC 2026", problems: 13 },
  { contest: 2073, name: "APC 2025", problems: 13, pdf: true },
  { contest: 2068, name: "EUC 2025", problems: 11 },
  { contest: 1938, name: "APC 2024", problems: 13, pdf: true },
  { contest: 1949, name: "EUC 2024", problems: 11 },
];

/** What the round form sends for one. Kattis sets send a plain database id. */
export const cfContestId = (contest: number) => "cf-" + contest;
