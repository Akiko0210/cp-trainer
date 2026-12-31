"use client";

import { useRef, useState } from "react";
import { QRCodeSVG } from "qrcode.react";
import type { CampData } from "@/lib/bootcamp";
import LocalTime from "../LocalTime";
import { action, field, quiet, type Command } from "./Controls";

/*
  A team's invite link, as text and as a QR code. The code is drawn here, never by
  an outside service: whoever has the link can join the team.
*/
export default function TeamLink({
  team,
  link,
  run,
}: {
  team: string;
  link: CampData["link"];
  run: Command;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const address = useRef<HTMLInputElement>(null);
  const [copied, setCopied] = useState(false);
  // Read on the click that opens the dialog. The server doesn't know it, and the
  // page must first draw the same there and here even when a link already exists.
  const [origin, setOrigin] = useState("");
  const url = link && origin && `${origin}/guild/team/${link.code}`;

  async function make(replace = false) {
    setCopied(false);
    // What went wrong shows on the page, which the dialog covers.
    if (!(await run("link", { replace }))) dialog.current?.close();
  }
  async function copy() {
    if (!url) return;
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // The clipboard can be blocked. Leave the link selected to copy by hand.
      address.current?.select();
    }
  }

  return (
    <>
      <button
        type="button"
        className={action + " w-full"}
        onClick={() => {
          setOrigin(window.location.origin);
          dialog.current?.showModal();
          if (!link) void make();
        }}
      >
        Invite with a link or QR code
      </button>
      <dialog
        ref={dialog}
        aria-labelledby="team-link-title"
        className="m-auto w-[min(24rem,calc(100vw-2rem))] rounded-2xl border border-line bg-card p-5 text-ink backdrop:bg-black/45"
      >
        <div className="mb-4 flex items-center justify-between gap-3">
          <h2 id="team-link-title" className="min-w-0 truncate font-semibold">
            Invite to {team}
          </h2>
          <button
            type="button"
            className="p-1 text-muted hover:text-ink"
            onClick={() => dialog.current?.close()}
          >
            Close
          </button>
        </div>
        {link && url ? (
          <div className="space-y-4">
            {/* Black on white in both themes: phone cameras need the contrast. */}
            <div className="mx-auto w-fit rounded-xl border border-line bg-white p-2">
              <QRCodeSVG value={url} size={208} marginSize={2} title={`QR code to join ${team}`} />
            </div>
            <div className="flex gap-2">
              <input
                ref={address}
                readOnly
                value={url}
                aria-label="Team invite link"
                className={field + " num text-xs"}
                onFocus={(e) => e.currentTarget.select()}
              />
              <button type="button" className={action + " shrink-0"} onClick={() => void copy()}>
                <span aria-live="polite">{copied ? "Copied" : "Copy link"}</span>
              </button>
            </div>
            <p className="text-xs leading-relaxed text-muted">
              Anyone with this link can join the guild and your team, even without an account yet.
              It works until your team is full, someone leaves it, or{" "}
              <LocalTime iso={new Date(link.expires).toISOString()} mode="dateTime" />.
            </p>
            <button
              type="button"
              className="text-xs text-muted underline underline-offset-2 hover:text-ink"
              onClick={() => void make(true)}
            >
              Replace link (the old one stops working)
            </button>
          </div>
        ) : (
          <button type="button" className={quiet + " w-full"} onClick={() => void make()}>
            Make a link
          </button>
        )}
      </dialog>
    </>
  );
}
