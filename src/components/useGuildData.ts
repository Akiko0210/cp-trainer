"use client";

import { useCallback, useEffect, useSyncExternalStore } from "react";
import { createGuildCache, type Entry } from "@/lib/guild-cache";
import { guildUrl, useGuildLive } from "./GuildLive";

const cache = createGuildCache((url) => fetch(url));
const nothing: Entry = { failed: false };

/** What this guild has saved for `path`, without asking for it. */
export function useSavedGuildData<T>(path: string): { data?: T; failed: boolean } {
  const { guildId } = useGuildLive();
  const url = guildUrl(path, guildId);
  const subscribe = useCallback((tell: () => void) => cache.subscribe(url, tell), [url]);
  return useSyncExternalStore(
    subscribe,
    () => cache.read(url),
    () => nothing,
  ) as { data?: T; failed: boolean };
}

/** Saved data at once, then a fresh copy on every visit and every live event. */
export function useGuildData<T>(path: string) {
  const { guildId, version } = useGuildLive();
  const url = guildUrl(path, guildId);
  const load = useCallback(() => cache.load(url), [url]);
  useEffect(() => {
    void load();
  }, [load, version]);
  return { ...useSavedGuildData<T>(path), load };
}

/** Load these in the background, one at a time, once the open tab has settled. */
export function usePreloadGuildData(paths: readonly string[], enabled: boolean) {
  const { guildId } = useGuildLive();
  useEffect(() => {
    if (!enabled || guildId === null) return;
    let stopped = false;
    const timer = setTimeout(async () => {
      for (const path of paths) {
        if (stopped) return;
        await cache.preload(guildUrl(path, guildId));
      }
    }, 800);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [paths, enabled, guildId]);
}
