import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { camp, inHours, join, one, pool, problems, q, startAgo, user } from "../support/camp.mjs";

after(() => pool.end());
before(() => problems(60, ["teams pool"]));
const seats = (team) => q("select user_id id,seat,captain from camp_rosters where team_id=$1 order by seat", [team]);

describe("creating a team", () => {
  test("seats the creator as captain and trims the name", async () => {
    const c = await camp();
    const me = await c.member();
    await c.act(me, "create", { name: "  Byte Club  " });
    const data = await c.view(me);
    assert.equal(data.teams[0].name, "Byte Club");
    const row = data.members.find((m) => m.id === me);
    assert.equal(row.team, data.teams[0].id);
    assert.equal(row.captain, true);
  });

  test("needs a name of 2 to 48 characters", async () => {
    const c = await camp();
    const me = await c.member();
    for (const name of [undefined, 7, "", " a ", "x".repeat(49)])
      await assert.rejects(c.act(me, "create", { name }), /2–48 characters/);
    await c.act(me, "create", { name: "x".repeat(48) });
  });

  test("allows one team per member and one active team per name, ignoring case", async () => {
    const c = await camp();
    const [a, b] = [await c.member(), await c.member()];
    await c.act(a, "create", { name: "Moonshots" });
    await assert.rejects(c.act(a, "create", { name: "Second" }), /already have a team/);
    await assert.rejects(c.act(b, "create", { name: "MOONSHOTS" }), /already exists/);
    // A rejected command leaves nothing half-written.
    assert.equal((await c.view(b)).members.find((m) => m.id === b).team, null);
  });

  test("clears invitations the creator was holding", async () => {
    const c = await camp();
    const [captain, friend] = [await c.member(), await c.member()];
    await c.act(captain, "create", { name: "First" });
    await c.invite(captain, friend);
    await c.act(friend, "create", { name: "Own team" });
    assert.deepEqual((await c.view(friend)).invitations, []);
  });

  test("keeps teams separate between bootcamps", async () => {
    const [one_, two] = [await camp(), await camp()];
    const me = await one_.member();
    await join(two.guild, me);
    await one_.act(me, "create", { name: "Same name" });
    await two.act(me, "create", { name: "Same name" });
    assert.equal((await one_.view(me)).teams.length, 1);
    assert.equal((await two.view(me)).teams.length, 1);
  });
});

describe("invitations", () => {
  test("anyone on a team invites, and only free members of this bootcamp", async () => {
    const c = await camp();
    const [captain, friend, busy] = [await c.member(), await c.member(), await c.member()];
    const outsider = await user();
    await assert.rejects(c.act(captain, "invite", { user: friend }), /Join or create a team/);
    await c.act(captain, "create", { name: "Alpha" });
    await c.act(busy, "create", { name: "Beta" });
    await assert.rejects(c.act(captain, "invite", { user: outsider }), /open seats/);
    await assert.rejects(c.act(captain, "invite", { user: busy }), /open seats/);
    await assert.rejects(c.act(captain, "invite", { user: "abc" }), /Select a valid/);
    await c.act(friend, "accept", { id: await c.invite(captain, friend) });
    await c.act(friend, "invite", { user: await c.member() });
  });

  test("pending invitations reserve seats, and expired ones release them", async () => {
    const c = await camp();
    const captain = await c.member();
    await c.act(captain, "create", { name: "Alpha" });
    const [a, b, d] = [await c.member(), await c.member(), await c.member()];
    const first = await c.invite(captain, a);
    await c.invite(captain, b);
    await assert.rejects(c.act(captain, "invite", { user: d }), /open seats/);
    await q("update camp_invites set expires=now()-interval '1 second' where id=$1", [first]);
    assert.deepEqual((await c.view(a)).invitations, [], "expired invitations are hidden");
    await assert.rejects(c.act(a, "accept", { id: first }), /unavailable/);
    await c.act(captain, "invite", { user: d });
  });

  test("the same member cannot be invited twice", async () => {
    const c = await camp();
    const [captain, friend] = [await c.member(), await c.member()];
    await c.act(captain, "create", { name: "Alpha" });
    await c.invite(captain, friend);
    await assert.rejects(c.act(captain, "invite", { user: friend }), /already exists/);
  });

  test("are visible to the team and the recipient only", async () => {
    const c = await camp();
    const [captain, friend, other] = [await c.member(), await c.member(), await c.member()];
    await c.act(captain, "create", { name: "Alpha" });
    await c.invite(captain, friend);
    assert.equal((await c.view(captain)).invitations.length, 1);
    const mate = await c.member();
    await c.act(mate, "accept", { id: await c.invite(captain, mate) });
    assert.equal((await c.view(mate)).invitations.length, 1);
    assert.equal((await c.view(other)).invitations.length, 0);
    assert.equal((await c.view(c.leader)).invitations.length, 0);
  });

  test("only the recipient accepts or declines, and only the team withdraws", async () => {
    const c = await camp();
    const [captain, friend, other] = [await c.member(), await c.member(), await c.member()];
    await c.act(captain, "create", { name: "Alpha" });
    let id = await c.invite(captain, friend);
    for (const [who, action] of [[other, "accept"], [other, "decline"], [captain, "accept"], [friend, "withdraw"], [other, "withdraw"]])
      await assert.rejects(c.act(who, action, { id }), /unavailable/, action);
    await c.act(friend, "decline", { id });
    id = await c.invite(captain, friend);
    await c.act(captain, "withdraw", { id });
    await assert.rejects(c.act(friend, "accept", { id }), /unavailable/);
  });

  test("accepting clears the member's other invitations", async () => {
    const c = await camp();
    const [a, b, friend] = [await c.member(), await c.member(), await c.member()];
    await c.act(a, "create", { name: "Alpha" });
    await c.act(b, "create", { name: "Beta" });
    const chosen = await c.invite(a, friend);
    const spare = await (async () => {
      await c.act(b, "invite", { user: friend });
      return (await c.view(friend)).invitations.find((i) => i.id !== chosen).id;
    })();
    await c.act(friend, "accept", { id: chosen });
    await assert.rejects(c.act(friend, "accept", { id: spare }), /unavailable/);
  });

  test("an invitation id from another bootcamp is refused", async () => {
    const [c, other] = [await camp(), await camp()];
    const [captain, friend] = [await c.member(), await c.member()];
    await join(other.guild, friend);
    await c.act(captain, "create", { name: "Alpha" });
    const id = await c.invite(captain, friend);
    await assert.rejects(other.act(friend, "accept", { id }), /unavailable/);
  });

  test("two members racing for the last seat: exactly one gets it", async () => {
    const c = await camp();
    const { id: team, people } = await c.team();
    await c.act(people[2], "leave");
    const rivals = [await c.member(), await c.member()];
    // Bypass the reservation to prove acceptance itself holds the limit.
    const ids = [];
    for (const r of rivals)
      ids.push((await one(
        "insert into camp_invites(guild_id,team_id,user_id,sender) values($1,$2,$3,$4) returning id",
        [c.guild, team, r, people[0]],
      )).id);
    const results = await Promise.allSettled(rivals.map((r, i) => c.act(r, "accept", { id: ids[i] })));
    assert.deepEqual(results.map((r) => r.status).sort(), ["fulfilled", "rejected"]);
    assert.match(results.find((r) => r.status === "rejected").reason.message, /full/);
    assert.equal((await seats(team)).length, 3);
  });
});

describe("leaving a team", () => {
  test("passes captaincy to the longest-serving teammate", async () => {
    const c = await camp();
    const { id, people } = await c.team();
    await c.act(people[0], "leave");
    const left = await seats(id);
    assert.deepEqual(left.map((s) => [s.id, s.captain]), [[people[1], true], [people[2], false]]);
    const next = await c.member();
    await c.act(next, "accept", { id: await c.invite(people[1], next) });
    assert.equal((await seats(id)).find((s) => s.id === next).captain, false, "the newcomer takes seat 1, not the captaincy");
  });

  test("archives an empty team and frees its name", async () => {
    const c = await camp();
    const [a, b] = [await c.member(), await c.member()];
    await c.act(a, "create", { name: "Phoenix" });
    await c.act(a, "leave");
    assert.deepEqual((await c.view(a)).teams, []);
    await c.act(b, "create", { name: "Phoenix" });
  });

  test("withdraws upcoming entries but keeps live rosters fixed", async () => {
    const c = await camp();
    const { captain, people } = await c.team();
    const [live, upcoming] = [await c.round("sprint"), await c.round("sprint")];
    for (const id of [live, upcoming]) await c.act(captain, "register", { id });
    await startAgo(live, 10);
    await c.act(people[1], "leave");
    assert.equal((await c.view(c.leader, live)).players.length, 3);
    assert.equal((await c.view(c.leader, upcoming)).players.length, 0);
  });

  test("leaving the guild gives up the seat, invitations and upcoming entries", async () => {
    const c = await camp();
    const { id: team, people } = await c.team();
    const sprint = await c.round("sprint");
    await c.act(people[0], "register", { id: sprint });
    await q("delete from guild_memberships where guild_id=$1 and user_id=$2", [c.guild, people[1]]);
    assert.equal((await seats(team)).length, 2);
    assert.equal((await c.view(c.leader, sprint)).players.length, 0);
  });
});

describe("organizer permissions", () => {
  test("outsiders and Club guilds cannot use Bootcamp commands", async () => {
    const [c, club] = [await camp(), await camp("club")];
    await assert.rejects(c.act(await user(), "create", { name: "Alpha" }), /Join this bootcamp/);
    await assert.rejects(club.act(club.leader, "create", { name: "Alpha" }), /Join this bootcamp/);
  });

  test("members cannot schedule, cancel, assign, remove or change roles", async () => {
    const c = await camp();
    const [me, other] = [await c.member(), await c.member()];
    const id = await c.round("solo");
    const denied = {
      schedule: { mode: "solo", name: "Mine", start: inHours(1), count: 8 },
      cancel: { id },
      assign: { id, name: "Work", due: inHours(48), problems: [1] },
      remove: { user: other, team: 1, reason: "Because" },
      promote: { user: other, reason: "Because" },
      demote: { user: other, reason: "Because" },
    };
    for (const [action, fields] of Object.entries(denied))
      await assert.rejects(c.act(me, action, fields), /[Oo]rganizer/, action);
    await assert.rejects(c.act(me, "nonsense"), /Unknown action/);
  });

  test("officers run rounds and rosters, but only leaders change roles", async () => {
    const c = await camp();
    const officer = await c.member({}, "officer");
    const { id: team, people } = await c.team();
    await c.act(officer, "schedule", { mode: "solo", name: "Officer round", start: inHours(1), count: 8 });
    await c.act(officer, "remove", { user: people[2], team, reason: "No shows" });
    assert.equal((await seats(team)).length, 2);
    await assert.rejects(c.act(officer, "promote", { user: people[0], reason: "Friend" }), /Only leaders/);
  });

  test("role changes need a reason, a target in the right role, and never touch yourself", async () => {
    const c = await camp();
    const target = await c.member();
    await assert.rejects(c.act(c.leader, "promote", { user: target }), /2–48/);
    await assert.rejects(c.act(c.leader, "demote", { user: target, reason: "Done" }), /current role/);
    await assert.rejects(c.act(c.leader, "demote", { user: c.leader, reason: "Done" }), /another member/);
    const coleader = await c.member({}, "leader");
    await assert.rejects(c.act(c.leader, "demote", { user: coleader, reason: "Coup" }), /current role/);
    await c.act(c.leader, "promote", { user: target, reason: "Coaching" });
    assert.equal((await c.view(target)).members.find((m) => m.id === target).role, "officer");
  });

  test("promotion keeps the member's team and registrations", async () => {
    const c = await camp();
    const { id: team, people, captain } = await c.team();
    const round = await c.round("sprint");
    await c.act(captain, "register", { id: round });
    await c.act(c.leader, "promote", { user: people[1], reason: "Coaching" });
    await c.act(c.leader, "demote", { user: people[1], reason: "Finished" });
    assert.equal((await seats(team)).length, 3);
    assert.equal((await c.view(c.leader, round)).players.length, 3);
  });

  test("changes are audited, and only organizers can read the history", async () => {
    const c = await camp();
    const { id: team, people } = await c.team();
    await c.act(c.leader, "remove", { user: people[2], team, reason: "Moved away" });
    await assert.rejects(c.act(c.leader, "remove", { user: people[2], team, reason: "Again" }), /already changed/);
    const { history } = await c.view(c.leader);
    assert.equal(history.length, 1, "a rejected change is not recorded");
    const { actor, action, subject, reason } = history[0];
    assert.deepEqual({ actor, action, subject, reason }, { actor: c.leader, action: "remove", subject: people[2], reason: "Moved away" });
    assert.deepEqual((await c.view(people[0])).history, []);
  });

  test("a bootcamp's leader has no power in another bootcamp", async () => {
    const [c, other] = [await camp(), await camp()];
    const { id: team, people } = await other.team();
    await assert.rejects(c.act(c.leader, "remove", { user: people[1], team, reason: "Sabotage" }), /already changed/);
    await assert.rejects(c.act(c.leader, "cancel", { id: await other.round("solo") }), /closed/);
    assert.equal((await seats(team)).length, 3);
  });
});
