import assert from "node:assert/strict";
import test from "node:test";
import { leaveEffects } from "../../src/lib/leave-guild.ts";

const says = (g) => leaveEffects(g).join(" ");

test("a member of a club only hears that they need an invite back", () => {
  assert.equal(
    says({ kind: "club", isLeader: false, members: 9 }),
    "You'll need an invite to come back.",
  );
});

test("a leader hears who takes over", () => {
  assert.match(says({ kind: "club", isLeader: true, members: 2 }), /Leadership passes to an officer/);
});

test("the last member hears the guild will be empty, not that someone takes over", () => {
  const text = says({ kind: "club", isLeader: true, members: 1 });
  assert.match(text, /left empty/);
  assert.doesNotMatch(text, /Leadership/);
});

test("a Bootcamp also says what happens to the team", () => {
  assert.match(says({ kind: "icpc_bootcamp", isLeader: false, members: 4 }), /lose your place/);
});
