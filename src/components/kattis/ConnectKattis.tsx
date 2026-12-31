"use client";

import { useState } from "react";
import ConnectDialog from "./ConnectDialog";
import type { Account } from "./api";

/** Indigo, not amber: amber means TLE everywhere in this app. */
export function WarningIcon() {
  return (
    <svg
      aria-hidden
      width="16"
      height="16"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="shrink-0"
    >
      <path d="M8 2.2 14.4 13.4H1.6Z" />
      <path d="M8 6.6v3.2M8 11.6v.01" />
    </svg>
  );
}

/** Opens the connect steps where you are, instead of sending you to Settings. */
export function ConnectKattis({
  className,
  children = "Connect Kattis",
  onConnected,
  ...rest
}: {
  className: string;
  children?: React.ReactNode;
  onConnected: (account: Account) => void;
  "aria-label"?: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className={className} onClick={() => setOpen(true)} {...rest}>
        {children}
      </button>
      {open && <ConnectDialog onClose={() => setOpen(false)} onConnected={onConnected} />}
    </>
  );
}

/** Says why Kattis is needed here, next to the button that fixes it. */
export function KattisWarning({
  children,
  onConnected,
  className = "",
}: {
  children: React.ReactNode;
  onConnected: (account: Account) => void;
  className?: string;
}) {
  return (
    <div
      className={`flex flex-wrap items-center gap-x-4 gap-y-3 rounded-lg bg-accent-soft p-3 text-sm ${className}`}
    >
      <p className="flex min-w-0 grow basis-60 items-start gap-2">
        <span className="mt-0.5 text-accent-dk">
          <WarningIcon />
        </span>
        <span>{children}</span>
      </p>
      <ConnectKattis
        className="rounded-lg bg-accent px-4 py-2 text-sm font-medium text-accent-ink hover:brightness-110 disabled:opacity-50"
        onConnected={onConnected}
      />
    </div>
  );
}
