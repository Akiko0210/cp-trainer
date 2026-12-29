/*
  What each guild panel last loaded, kept in memory for as long as the page is
  open. A tab you come back to shows this at once while a new copy loads.

  Keys are full URLs, guild id included, so one guild's data can't answer for
  another's. Switching guilds and signing in both reload the page, which empties it.
*/

export type Entry = { data?: unknown; failed: boolean };

type Slot = {
  entry: Entry;
  /** Requests are numbered so an older reply can't replace a newer one. */
  asked: number;
  answered: number;
  listeners: Set<() => void>;
};

const EMPTY: Entry = { failed: false };

export function createGuildCache(get: (url: string) => Promise<Response>) {
  const slots = new Map<string, Slot>();

  const slot = (url: string): Slot => {
    let s = slots.get(url);
    if (!s) {
      s = { entry: EMPTY, asked: 0, answered: 0, listeners: new Set() };
      slots.set(url, s);
    }
    return s;
  };

  async function load(url: string): Promise<void> {
    const s = slot(url);
    const ticket = ++s.asked;
    let entry: Entry;
    try {
      const res = await get(url);
      if (res.ok) entry = { data: await res.json(), failed: false };
      // Signed out, or no longer in this guild: what we saved isn't theirs to see.
      else if (res.status === 401 || res.status === 404) entry = { failed: true };
      else entry = { data: s.entry.data, failed: true };
    } catch {
      // Keep the last good copy. The next visit or live event tries again.
      entry = { data: s.entry.data, failed: true };
    }
    if (ticket < s.answered) return;
    s.answered = ticket;
    s.entry = entry;
    for (const tell of [...s.listeners]) tell();
  }

  return {
    load,
    read: (url: string): Entry => slots.get(url)?.entry ?? EMPTY,
    /** Load only what nobody has asked for yet. */
    preload: (url: string): Promise<void> =>
      slot(url).asked > 0 ? Promise.resolve() : load(url),
    subscribe(url: string, listener: () => void): () => void {
      const { listeners } = slot(url);
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}
