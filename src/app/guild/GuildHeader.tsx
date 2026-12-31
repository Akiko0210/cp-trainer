"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useRef } from "react";
import { Crest } from "@/components/guild-ui";
import InviteCode from "./InviteCode";

export default function GuildHeader({
  id,
  name,
  slug,
  code,
  canRotate,
}: {
  id: number;
  name: string;
  slug: string;
  code: string;
  /** Replacing the code stops the link everyone else shared, so it stays with leaders and officers. */
  canRotate: boolean;
}) {
  const inRound = usePathname().startsWith("/guild/rounds/");
  const dialog = useRef<HTMLDialogElement>(null);
  return (
    <div className="mb-5 flex items-center justify-between gap-3 text-sm">
      <Link
        href={inRound ? "/guild" : "/guild/manage"}
        className="shrink-0 py-2 font-medium text-muted hover:text-ink"
      >
        <span aria-hidden>← </span>
        {inRound ? "All rounds" : "All guilds"}
      </Link>
      <div className="flex min-w-0 items-center gap-2">
        <Crest name={name} slug={slug} size={24} />
        <span className="max-w-48 truncate font-medium">{name}</span>
        <button
          className="ml-1 rounded-lg border border-line px-3 py-1.5 text-sm hover:bg-card-2"
          onClick={() => dialog.current?.showModal()}
        >
          Invite
        </button>
        <dialog
          ref={dialog}
          aria-label="Guild invitation"
          className="m-auto w-80 max-w-[94vw] rounded-2xl border border-line bg-card p-5 text-ink backdrop:bg-black/45"
        >
          <div className="mb-4 flex items-center justify-between gap-3">
            <strong className="truncate">Invite to {name}</strong>
            <button
              className="p-1 text-muted hover:text-ink"
              onClick={() => dialog.current?.close()}
            >
              Close
            </button>
          </div>
          <InviteCode guildId={id} code={code} canRotate={canRotate} />
        </dialog>
      </div>
    </div>
  );
}
