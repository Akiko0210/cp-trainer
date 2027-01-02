/* The browser-side maths: league table, topic cards, solve curves. No database. */
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import Leaderboard from "../../src/components/Leaderboard.tsx";
import { blind, indexResults, problemLink, Standings, submitLink } from "../../src/components/bootcamp/Board.tsx";
import { difficulty, lasts } from "../../src/components/bootcamp/Controls.tsx";
import { clock, phase, Rounds } from "../../src/components/bootcamp/Bootcamp.tsx";
import { League, standings } from "../../src/components/bootcamp/League.tsx";
import { elapsed, firstSolves, ticks } from "../../src/components/bootcamp/SolveGraph.tsx";
import Submissions from "../../src/components/Submissions.tsx";
import { inOrder, topicStandings } from "../../src/components/bootcamp/topic-standings.ts";

const NOW = Date.parse("2026-01-10T12:00:00Z");
const at = (h) => new Date(NOW + h * 3600_000).toISOString();
const run = (entry, problem, minutes, extra = {}) => ({
  entry, problem, minutes, player: 1, member: "M", verdict: "OK", sent: at(0), upsolve: false, ...extra,
});

describe("league table", () => {
  const round = (id, mode, ends) => ({ id, mode, title: "R" + id, starts: at(ends - 5), ends: at(ends) });
  const score = (round_id, team_id, place, points, solves = 1, name = "T" + team_id) => ({
    id: round_id * 10 + (team_id ?? 0), round_id, team_id, place, points, solves, name,
  });
  const data = (extra) => ({ now: NOW, teams: [{ id: 1, name: "Ants" }, { id: 2, name: "Bees" }], members: [], rounds: [], scores: [], ...extra });

  test("adds points from finished team rounds only", () => {
    const rows = standings(data({
      rounds: [round(1, "icpc", -1), round(2, "sprint", 0), round(3, "icpc", 1), round(4, "solo", -1)],
      scores: [score(1, 1, 1, 10, 4), score(2, 1, 2, 7, 3), score(3, 1, 1, 10), score(4, 1, 1, 10), score(1, 2, 2, 7)],
    }), "all");
    assert.deepEqual(rows.map((r) => [r.name, r.total, r.wins, r.solves, r.results.length]), [["Ants", 17, 1, 7, 2], ["Bees", 7, 0, 1, 1]]);
  });

  test("filters by format", () => {
    const input = data({
      rounds: [round(1, "icpc", -1), round(2, "sprint", -2)],
      scores: [score(1, 1, 1, 10), score(2, 2, 1, 10), score(2, 1, 2, 7)],
    });
    assert.deepEqual(standings(input, "sprint").map((r) => [r.name, r.total]), [["Bees", 10], ["Ants", 7]]);
  });

  test("shares places on equal totals (1, 1, 3) and orders ties by name", () => {
    const rows = standings(data({
      teams: [{ id: 3, name: "Cats" }, { id: 2, name: "Bees" }, { id: 1, name: "Ants" }],
      rounds: [round(1, "icpc", -1)],
      scores: [score(1, 2, 1, 10), score(1, 1, 1, 10), score(1, 3, 3, 5)],
    }), "all");
    assert.deepEqual(rows.map((r) => [r.name, r.place, r.tied]), [["Ants", 1, true], ["Bees", 1, true], ["Cats", 3, false]]);
  });

  test("a first place without points is not a win", () => {
    const [row] = standings(data({ rounds: [round(1, "icpc", -1)], scores: [score(1, 1, 1, 0, 0)] }), "all");
    assert.equal(row.wins, 0);
  });

  test("keeps disbanded teams that competed, and lists new teams at zero", () => {
    const rows = standings(data({ rounds: [round(1, "icpc", -1)], scores: [score(1, 99, 1, 10, 2, "Ghosts")] }), "all");
    assert.deepEqual(rows.map((r) => [r.name, r.total]), [["Ghosts", 10], ["Ants", 0], ["Bees", 0]]);
  });

  test("lists the newest result first, and the current roster", () => {
    const [row] = standings(data({
      members: [{ team: 1, name: "Luna" }, { team: null, name: "Free" }, { team: 77, name: "Gone" }],
      rounds: [round(1, "icpc", -50), round(2, "icpc", -1)],
      scores: [score(1, 1, 1, 10), score(2, 1, 1, 10)],
    }), "all");
    assert.deepEqual(row.results.map((r) => r.round.id), [2, 1]);
    assert.deepEqual(row.roster, ["Luna"]);
  });

  test("shows every team before any round has finished", () => {
    const show = (input) => renderToStaticMarkup(createElement(League, { data: input, teamId: 1 }));
    const html = show(data({}));
    assert.match(html, /Ants/);
    assert.match(html, /Bees/);
    assert.doesNotMatch(html, /No teams yet/);
    assert.match(show(data({ teams: [] })), /No teams yet/);
  });

  test("an empty bootcamp has an empty table", () => {
    assert.deepEqual(standings(data({ teams: [] }), "all"), []);
  });
});

describe("member leaderboard", () => {
  const person = (user_id, display_name) => ({
    user_id, display_name, github_login: null, avatar_url: null, cf_handle: "cf" + user_id, cf_rating: 1500,
    role: "member", value: 1600 - user_id, solved_30d: 4, streak: 2, se: 80, trend: null, crowns: 0, linked: true,
  });
  const initial = { standings: [person(1, "Luna"), person(2, "Max")], activity: [] };
  const show = (props) => renderToStaticMarkup(createElement(Leaderboard, { meId: 2, initial, ...props }));

  test("in a bootcamp, shows each member's team and nothing to select", () => {
    const html = show({ teams: new Map([[1, "Bees"]]), controls: false });
    const [luna, max] = html.split("<li").slice(1);
    assert.match(luna, /Luna.*title="Team Bees"/);
    assert.match(max, /Max.*No team/);
    assert.doesNotMatch(html, /<button|role="tab|<select|combobox/);
  });

  test("in a club guild, keeps its controls and has no team tags", () => {
    const html = show({});
    for (const label of ["Ability", "Streak", "Solved · 30d", "All areas"]) assert.ok(html.includes(label), label);
    assert.doesNotMatch(html, /Team |No team/);
  });

  test("the league opens on teams, with members one click away", () => {
    const input = { now: NOW, teams: [{ id: 1, name: "Ants" }], members: [], rounds: [], scores: [] };
    const html = renderToStaticMarkup(createElement(League, { data: input, teamId: 1, me: 1 }));
    assert.match(html, /aria-pressed="true"[^>]*>Teams</);
    assert.match(html, /aria-pressed="false"[^>]*>Members</);
    assert.match(html, /aria-label="League standings"/);
  });
});

describe("marathon topic standings", () => {
  const problems = [{ id: 1, topic: "dp" }, { id: 2, topic: "dp" }, { id: 3, topic: "math" }];
  const scores = [{ id: 10, name: "Bees", mine: true }, { id: 11, name: "Ants" }, { id: 12, name: "Cats" }];

  test("count each problem once per team, inside the round and the topic", () => {
    const { rows, total } = topicStandings("dp", problems, [
      run(10, 1, 5), run(10, 1, 9, { player: 2 }), run(10, 3, 6),
      run(11, 1, 1, { verdict: "WRONG_ANSWER" }), run(11, 2, 2, { upsolve: true }), run(12, 2, 3),
    ], scores);
    assert.equal(total, 2);
    assert.deepEqual(rows.map((r) => [r.name, r.solves, r.place]), [["Bees", 1, 1], ["Cats", 1, 1], ["Ants", 0, 3]]);
    assert.equal(rows[0].mine, true);
  });

  test("list ties by who reached the count first, and teams without a solve by name", () => {
    const { rows } = topicStandings("dp", problems, [
      run(12, 1, 1), run(10, 2, 2), run(12, 3, 3), run(12, 1, 9, { player: 2 }),
    ], [...scores, { id: 13, name: "Aces" }]);
    assert.deepEqual(rows.map((r) => [r.name, r.place]), [["Cats", 1], ["Bees", 1], ["Aces", 3], ["Ants", 3]]);
  });

  test("the whole round lists ties the same way, under the places it was given", () => {
    const names = (places, runs, sprint) =>
      inOrder(scores.map((s, i) => ({ ...s, place: places[i] })), runs, sprint).map((s) => s.name);
    // Ants had one first, but Bees reached two first.
    const runs = [run(11, 1, 1), run(10, 1, 2), run(10, 2, 3), run(11, 2, 4), run(12, 3, 5)];
    assert.deepEqual(names([1, 1, 3], runs), ["Bees", "Ants", "Cats"]);
    assert.deepEqual(names([2, 2, 1], runs), ["Cats", "Bees", "Ants"], "the place comes first");
    // In a sprint each problem counts only for the first to solve it.
    assert.deepEqual(names([1, 1, 1], [run(12, 1, 1), run(11, 2, 2), run(12, 2, 3), run(10, 3, 4), run(11, 3, 5)], true), ["Cats", "Ants", "Bees"]);
    assert.deepEqual(names([1, 1, 1], []), ["Ants", "Bees", "Cats"]);
  });
});

describe("solve curve", () => {
  test("advances once per problem for the chosen team", () => {
    const runs = [
      run(1, 5, 3, { verdict: "WRONG_ANSWER" }), run(1, 5, 4), run(1, 5, 4, { player: 2 }),
      run(2, 6, 5), run(1, 6, 9), run(1, 7, 400, { upsolve: true }),
    ];
    assert.deepEqual(firstSolves(runs, 1).map((r) => [r.problem, r.minutes]), [[5, 4], [6, 9]]);
    assert.deepEqual(firstSolves(runs, 3), []);
  });
});

describe("problem list", () => {
  test("credits the first in-round Accepted and keeps every attempt", () => {
    const index = indexResults([
      run(1, 5, 1, { verdict: "WRONG_ANSWER" }), run(2, 5, 2), run(1, 5, 3), run(1, 6, 400, { upsolve: true }),
    ]);
    assert.equal(index.get(5).winner.entry, 2);
    assert.equal(index.get(5).attempts.length, 3);
    assert.equal(index.get(6).winner, undefined, "practice never wins a problem");
  });

  test("counts each team that solved a problem in the round once", () => {
    const index = indexResults([
      run(1, 5, 1), run(1, 5, 2, { player: 2 }), run(2, 5, 3), run(3, 5, 4, { verdict: "WRONG_ANSWER" }),
      run(3, 5, 400, { upsolve: true }), run(3, 6, 5, { verdict: "WRONG_ANSWER" }),
    ]);
    assert.deepEqual([...index.get(5).solvers], [1, 2]);
    assert.equal(index.get(6).solvers.size, 0);
  });

  test("Kattis links open the editor, bound to the round only for entrants", () => {
    const p = { url: "https://open.kattis.com/problems/hello" };
    const encoded = "/icpc/kattis?problem=https%3A%2F%2Fopen.kattis.com%2Fproblems%2Fhello";
    assert.equal(problemLink(p, { id: 7, judge: "cf" }, true), p.url);
    assert.equal(problemLink(p, { id: 7, judge: "kattis" }, true), encoded + "&round=7");
    assert.equal(problemLink(p, { id: 7, judge: "kattis" }, false), encoded);
    assert.equal(problemLink(p, { id: 7, judge: "kattis" }, true, true), encoded + "&round=7");
  });

  test("only a live 5-hour round is blind", () => {
    const r = (mode, ends) => blind({ mode, ends: at(ends) }, NOW);
    assert.deepEqual(["icpc", "solo", "sprint", "marathon"].map((m) => r(m, 1)), [true, true, false, false]);
    assert.deepEqual([r("icpc", 0), r("solo", -1)], [false, false], "ratings return at the end");
  });

  test("a blind round links to Codeforces pages without tags", () => {
    const cf = { id: 7, judge: "cf" };
    const p = (contest, index, title) => ({ title, url: `https://codeforces.com/contest/${contest}/problem/${index}` });
    const link = (...args) => problemLink(p(...args), cf, true, true);
    const all = "https://codeforces.com/contest/2068/problems#:~:text=";
    assert.equal(link(2068, "E", "Porto Vs. Benfica"), all + "E.%20Porto%20Vs.%20Benfica");
    assert.equal(link(2068, "F1", "A-B, C & D"), all + "F1.%20A%2DB%2C%20C%20%26%20D", "fragment syntax is escaped");
    for (const contest of [1938, 2073])
      assert.equal(link(contest, "C", "Any"), p(contest, "C").url, "these open a PDF, which has no tags");
    assert.equal(problemLink(p(2068, "E", "Any"), cf, true), p(2068, "E").url, "the usual page otherwise");
    assert.equal(submitLink(p(2068, "E", "Any")), "https://codeforces.com/contest/2068/submit/E");
  });
});

describe("clocks", () => {
  test("a round is live from its start until just before its end", () => {
    const r = { starts: at(0), ends: at(1) };
    assert.equal(phase(r, NOW - 1), "Upcoming");
    assert.equal(phase(r, NOW), "Live");
    assert.equal(phase(r, NOW + 3600_000 - 1), "Live");
    assert.equal(phase(r, NOW + 3600_000), "Finished");
  });

  test("countdowns stop at zero and show days", () => {
    assert.equal(clock(-5000), "0:00:00");
    assert.equal(clock(1), "0:00:01");
    assert.equal(clock(3661_000), "1:01:01");
    assert.equal(clock(23430_000), "6:30:30");
    assert.equal(clock(90061_000), "1d 1:01:01");
  });

  test("elapsed time", () => {
    assert.equal(elapsed(0), "0:00");
    assert.equal(elapsed(65), "1:05");
    assert.equal(elapsed(1500), "1d 1:00");
  });
});

describe("submission list", () => {
  const show = (verdict) => renderToStaticMarkup(createElement(Submissions, {
    meId: 1, items: [{ id: 1, user_id: 1, name: "M", submitted_at: at(0), verdict, label: null }],
  }));
  test("names results by their short code, with the full name on hover", () => {
    for (const [verdict, short, label] of [
      ["OK", "AC", "Accepted"], ["WRONG_ANSWER", "WA", "Wrong answer"], ["TIME_LIMIT_EXCEEDED", "TLE", "Time limit"],
      ["RUNTIME_ERROR", "RE", "Runtime error"], ["COMPILATION_ERROR", "CE", "Compile error"], ["MEMORY_LIMIT_EXCEEDED", "MLE", "Memory limit"],
    ])
      assert.match(show(verdict), new RegExp(`<abbr title="${label}"[^>]*>${short}</abbr>`));
  });
  test("keeps green, red and amber for AC, WA and TLE", () => {
    for (const verdict of ["RUNTIME_ERROR", "COMPILATION_ERROR", "MEMORY_LIMIT_EXCEEDED"])
      assert.doesNotMatch(show(verdict), /text-(ac|wa|tle)\b/);
  });
  test("says when a submission is still being judged", () => {
    for (const verdict of [null, "TESTING"]) assert.match(show(verdict), /Received, judging/);
  });
});

describe("round standings", () => {
  const score = (id, place, solves, extra = {}) => ({
    id, team_id: id, name: "T" + id, place, solves, firsts: 0, penalty: 0, mine: false, ...extra,
  });
  const show = (mode, scores, { ends = at(1), teams = [{ id: 1, name: "T1" }, { id: 9, name: "Newcomers" }] } = {}) =>
    renderToStaticMarkup(createElement(Standings, {
      data: { now: NOW, teams, members: [{ id: 5, name: "Nora", team: 9 }], players: [{ entry: 1, player: 2, name: "Luna" }] },
      round: { id: 1, mode, ends }, scores, me: 5, inspect() {},
    }));
  const rows = (html) => [...html.matchAll(/<li>(.*?)<\/li>/g)].map((m) => m[1].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim());

  test("lists teams that haven't submitted, at zero and without a rank, while a round is open to them", () => {
    for (const mode of ["marathon", "icpc"]) {
      const list = rows(show(mode, [score(1, 1, 2)]));
      assert.equal(list.length, 2);
      assert.match(list[0], /^Rank 1 .*T1.*Luna.* 2 solved$/);
      assert.match(list[1], /^— .*Newcomers You Nora.* 0 solved$/);
    }
  });

  test("says You once for someone who changed teams during the round", () => {
    const list = rows(show("marathon", [score(1, 1, 2, { mine: true })]));
    assert.deepEqual(list.map((r) => r.includes(" You ")), [true, false]);
  });

  test("leaves them out once the round is over, in sprints and in individual rounds", () => {
    assert.equal(rows(show("marathon", [score(1, 1, 2)], { ends: at(0) })).length, 1);
    assert.equal(rows(show("sprint", [score(1, 1, 2, { firsts: 1 })])).length, 1);
    assert.equal(rows(show("solo", [score(1, 1, 2, { team_id: null })])).length, 1);
  });

  test("ranks only teams that scored, and marks ties", () => {
    const list = rows(show("marathon", [score(1, 1, 2), score(2, 1, 2), score(3, 3, 0)], { teams: [] }));
    assert.deepEqual(list.map((r) => /^(Tied for rank 1|Rank \d|—)/.exec(r)[0]), ["Tied for rank 1", "Tied for rank 1", "—"]);
  });

  test("shows claims in sprints and penalty in 5-hour rounds", () => {
    assert.match(rows(show("sprint", [score(1, 1, 4, { firsts: 3 })]))[0], /3 claims$/);
    assert.match(rows(show("icpc", [score(1, 1, 4, { penalty: 215 })], { teams: [] }))[0], /215 penalty 4 solved$/);
  });
});

describe("rounds list", () => {
  const show = (mode, score, [starts, ends] = [at(-1), at(1)]) =>
    renderToStaticMarkup(createElement(Rounds, { data: {
      now: NOW, rounds: [{ id: 1, title: "R", mode, judge: "cf", count: 60, starts, ends }],
      scores: score ? [{ round_id: 1, mine: true, solves: 0, firsts: 0, place: 2, ...score }] : [],
    } })).replace(/<[^>]+>/g, "");

  test("shows your rank beside your result, live and finished", () => {
    assert.match(show("marathon", { solves: 3 }), /3 \/ 60 solvedRank 2/);
    assert.match(show("icpc", { solves: 3 }, [at(-6), at(-1)]), /3 \/ 60 solvedRank 2/);
    assert.match(show("sprint", { solves: 5, firsts: 4 }), /4 claimsRank 2/);
  });
  test("counts down to the start, then to the end, and stops when finished", () => {
    assert.match(show("marathon", null, [at(6.5), at(200)]), /Starts in 6:30:00$/);
    assert.match(show("marathon", null, [at(102.5), at(200)]), /Starts in 4d 6:30:00$/);
    assert.match(show("icpc", { solves: 3 }, [at(-1.75), at(3.25)]), /Rank 2Ends in 3:15:00Insights$/);
    assert.doesNotMatch(show("icpc", { solves: 3 }, [at(-6), at(-1)]), /(Starts|Ends) in/);
  });
  test("shows no rank before you score, before the start, or for someone else's", () => {
    assert.doesNotMatch(show("marathon", {}), /Rank/);
    assert.doesNotMatch(show("sprint", { solves: 5 }), /Rank/);
    assert.doesNotMatch(show("sprint", {}, [at(1), at(2)]), /Rank/);
    assert.doesNotMatch(show("marathon", { mine: false, solves: 3 }), /Rank/);
  });
  test("names each round's judge, and warns on a Kattis one you can still play without a key", () => {
    const list = (judge, starts, ends, keyless = true) =>
      renderToStaticMarkup(createElement(Rounds, { keyless, data: {
        now: NOW, scores: [], rounds: [{ id: 1, title: "R", mode: "icpc", judge, count: 9, starts, ends }],
      } }));
    const warning = /aria-label="Connect Kattis to play R"/;
    const text = (html) => html.replace(/<[^>]+>/g, "");
    assert.match(text(list("cf", at(-1), at(4))), /Codeforces · ICPC team/);
    assert.match(list("kattis", at(-1), at(4)), warning);
    assert.match(list("kattis", at(1), at(6)), warning);
    assert.match(text(list("kattis", at(-6), at(-1))), /Kattis · ICPC team/);
    assert.doesNotMatch(list("kattis", at(-6), at(-1)), warning, "finished");
    assert.doesNotMatch(list("kattis", at(-1), at(4), false), warning, "connected");
    assert.doesNotMatch(list("cf", at(-1), at(4)), warning);
  });
});

describe("sprint settings", () => {
  const sprint = (minutes, low = null, high = null) =>
    ({ mode: "sprint", starts: at(0), ends: new Date(+new Date(at(0)) + minutes * 60000).toISOString(), low, high });

  test("shows each sprint's length, and the fixed length of other formats", () => {
    assert.deepEqual([5, 60, 90, 120, 150, 1440].map((m) => lasts(sprint(m))),
      ["5 min", "60 min", "90 min", "2 hours", "2 hours 30 min", "24 hours"]);
    assert.equal(lasts({ ...sprint(60), mode: "marathon" }), "7 days");
  });
  test("shows the difficulty only when it was limited", () => {
    assert.deepEqual(
      [[null, null], [1200, 1600], [1200, null], [null, 1600], [1500, 1500]].map(([a, b]) => difficulty(sprint(60, a, b))),
      ["", "Rated 1200–1600", "Rated 1200+", "Rated up to 1600", "Rated 1500"]);
  });
  test("marks whole minutes on the time axis at any length", () => {
    assert.deepEqual(ticks(60), [0, 15, 30, 45, 60]);
    assert.deepEqual(ticks(300), [0, 60, 120, 180, 240, 300]);
    for (let d = 1; d <= 1440; d++) {
      const marks = ticks(d);
      assert.ok(marks.length >= 2 && marks.length <= 6 && marks.every((m) => Number.isInteger(m) && m <= d), String(d));
    }
  });
});
