/* What a guild tab keeps between visits. No database, no network. */
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { createGuildCache } from "../../src/lib/guild-cache.ts";

const DUELS = "/api/guild/duels?guild=1";

/** A server whose replies arrive when, and in the order, the test says. */
function server() {
  const waiting = [];
  const cache = createGuildCache(
    (url) => new Promise((resolve, reject) => waiting.push({ url, resolve, reject })),
  );
  const reply = (n, body, status = 200) =>
    waiting[n].resolve(new Response(JSON.stringify(body), { status }));
  return { cache, waiting, reply };
}

describe("guild tab cache", () => {
  test("shows the saved copy while a new one loads", async () => {
    const { cache, reply } = server();
    const first = cache.load(DUELS);
    assert.equal(cache.read(DUELS).data, undefined);
    reply(0, { n: 1 });
    await first;
    const second = cache.load(DUELS);
    assert.deepEqual(cache.read(DUELS).data, { n: 1 });
    reply(1, { n: 2 });
    await second;
    assert.deepEqual(cache.read(DUELS).data, { n: 2 });
  });

  test("ignores an older reply that arrives late", async () => {
    const { cache, reply } = server();
    const old = cache.load(DUELS);
    const fresh = cache.load(DUELS);
    reply(1, { n: "new" });
    await fresh;
    reply(0, { n: "old" });
    await old;
    assert.deepEqual(cache.read(DUELS).data, { n: "new" });
  });

  test("keeps the last good copy when a refresh fails", async () => {
    const { cache, waiting, reply } = server();
    const first = cache.load(DUELS);
    reply(0, { n: 1 });
    await first;
    const broken = cache.load(DUELS);
    reply(1, {}, 500);
    await broken;
    const offline = cache.load(DUELS);
    waiting[2].reject(new TypeError("offline"));
    await offline;
    assert.deepEqual(cache.read(DUELS), { data: { n: 1 }, failed: true });
  });

  test("drops the copy once the viewer has no access", async () => {
    for (const status of [401, 404]) {
      const { cache, reply } = server();
      const first = cache.load(DUELS);
      reply(0, { n: 1 });
      await first;
      const refused = cache.load(DUELS);
      reply(1, { error: "no" }, status);
      await refused;
      assert.equal(cache.read(DUELS).data, undefined);
    }
  });

  test("never answers one guild with another's data", async () => {
    const { cache, reply } = server();
    const first = cache.load(DUELS);
    reply(0, { n: 1 });
    await first;
    assert.equal(cache.read("/api/guild/duels?guild=2").data, undefined);
  });

  test("loading ahead asks once, and not for something already asked for", async () => {
    const { cache, waiting, reply } = server();
    const ahead = cache.preload(DUELS);
    await cache.preload(DUELS);
    assert.equal(waiting.length, 1);
    reply(0, { n: 1 });
    await ahead;
    await cache.preload(DUELS);
    assert.equal(waiting.length, 1);
  });

  test("tells every open panel, until it closes", async () => {
    const { cache, reply } = server();
    let told = 0;
    const stop = cache.subscribe(DUELS, () => told++);
    const first = cache.load(DUELS);
    reply(0, { n: 1 });
    await first;
    stop();
    const second = cache.load(DUELS);
    reply(1, { n: 2 });
    await second;
    assert.equal(told, 1);
  });
});
