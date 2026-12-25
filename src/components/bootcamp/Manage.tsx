import { useEffect, useRef, useState } from "react";
import type { CampData, Member } from "@/lib/bootcamp";
import LocalTime from "../LocalTime";
import { action, quiet, field, type Command } from "./Controls";

const roleOrder = ["leader", "officer", "member"];
const changes: Record<string, string> = {
  promote: "made an officer",
  demote: "returned to member",
  remove: "removed from the team",
};

export function Manage({
  me,
  data,
  run,
}: {
  me: Member;
  data: CampData;
  run: Command;
}) {
  const [target, setTarget] = useState<Member>();
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (target) dialog.current?.showModal();
  }, [target]);
  const [showHistory, setShowHistory] = useState(false);
  const members = new Map(data.members.map((m) => [m.id, m.name]));
  const teams = new Map(data.teams.map((t) => [t.id, t.name]));
  const sorted = [...data.members].sort(
    (a, b) =>
      roleOrder.indexOf(a.role) - roleOrder.indexOf(b.role) ||
      a.name.localeCompare(b.name, "en"),
  );
  const leader = me.role === "leader";
  const promoting = target?.role === "member";
  return (
    <section aria-label="Guild roles">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-display text-lg font-semibold">Guild roles</h2>
        {!!data.history.length && (
          <button
            className="py-2 text-sm font-medium text-accent-dk hover:underline"
            aria-expanded={showHistory}
            onClick={() => setShowHistory(!showHistory)}
          >
            {showHistory ? "Hide changes" : "Recent changes"}
          </button>
        )}
      </div>
      {showHistory && (
        <ul className="mb-5 max-h-64 divide-y divide-line overflow-auto rounded-xl border border-line bg-card px-4">
          {data.history.map((h) => (
            <li key={h.id} className="py-3">
              <p>
                {members.get(h.subject) ?? "Former member"} ·{" "}
                {changes[h.action] ?? h.action}
              </p>
              <p className="mt-1 text-xs text-muted">
                {members.get(h.actor) ?? "Former member"} ·{" "}
                <LocalTime
                  mode="dateTime"
                  iso={new Date(h.created).toISOString()}
                />{" "}
                · {h.reason}
              </p>
            </li>
          ))}
        </ul>
      )}
      <ul className="divide-y divide-line border-y border-line">
        {sorted.map((m) => {
          const team = teams.get(m.team ?? -1) ?? "No team";
          const canChange =
            leader &&
            m.id !== me.id &&
            (m.role === "member" || m.role === "officer");
          return (
            <li
              key={m.id}
              className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 py-3 sm:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)_minmax(0,1fr)_9rem] sm:px-2"
            >
              <div className="min-w-0">
                <p className="font-medium [overflow-wrap:anywhere]">
                  {m.name}
                  {m.id === me.id && (
                    <span className="ml-2 text-xs text-accent-dk">You</span>
                  )}
                </p>
                <p className="mt-0.5 text-xs text-muted">
                  <span
                    className={
                      m.role === "officer"
                        ? "capitalize text-accent-dk"
                        : "capitalize"
                    }
                  >
                    {m.role}
                  </span>
                  <span className="sm:hidden"> · {team}</span>
                </p>
              </div>
              <span className="hidden truncate text-muted sm:block">
                {team}
              </span>
              <span className="hidden text-xs text-muted sm:block">
                {m.linked
                  ? "CF sync " + (m.sync ?? "not started")
                  : "CF unlinked"}
                {m.last_run && (
                  <span className="block">
                    <LocalTime
                      mode="dateTime"
                      iso={new Date(m.last_run).toISOString()}
                    />
                  </span>
                )}
              </span>
              {canChange && (
                <button
                  type="button"
                  className={quiet + " justify-self-end"}
                  onClick={() => setTarget(m)}
                >
                  {m.role === "officer" ? "Remove officer" : "Make officer"}
                </button>
              )}
            </li>
          );
        })}
      </ul>
      {leader && (
        <dialog
          ref={dialog}
          aria-labelledby="role-title"
          aria-describedby="role-description"
          onClose={() => setTarget(undefined)}
          className="m-auto w-md max-w-[94vw] rounded-2xl border border-line bg-card p-5 text-ink backdrop:bg-black/50"
        >
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!target) return;
              const reason = String(
                new FormData(e.currentTarget).get("reason"),
              ).trim();
              if (reason.length < 2) return;
              dialog.current?.close();
              void run(promoting ? "promote" : "demote", {
                user: target.id,
                reason,
              });
            }}
          >
            <h2
              id="role-title"
              className="font-display text-lg font-semibold [overflow-wrap:anywhere]"
            >
              {promoting
                ? "Make " + target?.name + " an officer?"
                : "Remove officer access for " + target?.name + "?"}
            </h2>
            <p
              id="role-description"
              className="mt-2 leading-relaxed text-muted"
            >
              {promoting
                ? "Officers can invite members, schedule and cancel rounds, and manage team rosters. Only the guild leader can change roles."
                : "They’ll return to the member role and keep their guild membership, team and round registrations."}
            </p>
            <label className="mt-4 block">
              Reason for the change
              <input
                key={target?.id}
                name="reason"
                className={field + " mt-1.5"}
                required
                minLength={2}
                maxLength={48}
                onInput={(e) => {
                  const input = e.currentTarget;
                  input.setCustomValidity(
                    input.value.trim().length < 2
                      ? "Enter a reason of at least two characters."
                      : "",
                  );
                }}
              />
            </label>
            <div className="mt-5 flex flex-wrap justify-end gap-2">
              <button
                type="button"
                className={quiet}
                onClick={() => dialog.current?.close()}
              >
                Cancel
              </button>
              <button className={action} type="submit">
                {promoting ? "Make officer" : "Remove officer"}
              </button>
            </div>
          </form>
        </dialog>
      )}
    </section>
  );
}
