"use client";

import { useState } from "react";
import ConnectDialog from "@/components/kattis/ConnectDialog";
import { useKattisAccount } from "@/components/kattis/api";

const QUIET =
  "rounded-xl border border-line px-3 py-2 text-sm hover:border-accent/50 disabled:opacity-40";

export default function KattisAccount() {
  const { account, setAccount, disconnect } = useKattisAccount();
  const [connecting, setConnecting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  if (!account) return <p className="text-sm text-muted">Checking…</p>;
  if (!account.enabled)
    return (
      <p className="text-sm text-muted">
        Submitting to Kattis isn&apos;t set up on this server.
      </p>
    );
  const rejected = account.status === "Rejected";
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          {account.connected && (
            <div className="num text-lg font-semibold">{account.username ?? "Connected"}</div>
          )}
          <p className="mt-0.5 text-sm text-muted">
            {!account.connected
              ? "Connect to submit ICPC problems without leaving CP Trainer."
              : rejected
                ? "Kattis stopped accepting this key. Reconnect to keep submitting."
                : "ICPC submissions are sent from this account."}
          </p>
        </div>
        <div className="flex gap-2">
          <button className={QUIET} onClick={() => setConnecting(true)}>
            {!account.connected ? "Connect Kattis" : rejected ? "Reconnect" : "Change"}
          </button>
          {account.connected && (
            <button
              className={QUIET}
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                setError("");
                await disconnect().catch((e) => setError(e.message));
                setBusy(false);
              }}
            >
              Disconnect
            </button>
          )}
        </div>
      </div>
      {error && <p role="alert" className="mt-3 text-sm">{error}</p>}
      {connecting && (
        <ConnectDialog onClose={() => setConnecting(false)} onConnected={setAccount} />
      )}
    </>
  );
}
