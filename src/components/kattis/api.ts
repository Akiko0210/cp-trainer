"use client";

import { useCallback, useEffect, useState } from "react";

export type Problem = {
  title: string;
  url: string;
  statement: string;
  round?: { title: string; ends: string; now: string };
};

export type Account = {
  connected: boolean;
  /** False when this server has no judge set up. Nothing the user can fix. */
  enabled: boolean;
  status?: string | null;
  username?: string | null;
};

export const LANGUAGES = ["C++", "C", "Java", "Kotlin", "Python 3"] as const;
export type Language = (typeof LANGUAGES)[number];

export async function kattis<T>(
  action: string,
  values: Record<string, unknown> = {},
): Promise<T> {
  const res = await fetch("/api/kattis", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action, ...values }),
  });
  const json = await res.json().catch(() => null);
  if (!res.ok) throw Error(json?.error ?? "Could not reach CP Trainer.");
  return json;
}

/** Your Kattis connection. Undefined until the first answer arrives. */
export function useKattisAccount() {
  const [account, setAccount] = useState<Account>();
  useEffect(() => {
    let active = true;
    kattis<Account>("info")
      .catch(() => ({ connected: false, enabled: false }))
      .then((info) => active && setAccount(info));
    return () => {
      active = false;
    };
  }, []);
  const disconnect = useCallback(async () => {
    await kattis("disconnect");
    setAccount((a) => ({ connected: false, enabled: a?.enabled ?? false }));
  }, []);
  return { account, setAccount, disconnect };
}

export const problemSlug = (url: string) =>
  url.split(/[?#]/)[0].replace(/\/$/, "").split("/").pop() ?? "";
