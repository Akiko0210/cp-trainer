import type { CampData, Member } from "@/lib/bootcamp";
import LocalTime from "../LocalTime";
import { quiet, box, type Command } from "./Controls";

export function Manage({
  me,
  data,
  run,
}: {
  me: Member;
  data: CampData;
  run: Command;
}) {
  const members = new Map(data.members.map((m) => [m.id, m.name]));
  function moderate(m: Member, name: "remove" | "promote" | "demote") {
    const reason = prompt(
      (name === "remove"
        ? "Remove " +
          m.name +
          " from this team? This also cancels its future registrations."
        : "Change the role of " + m.name + "?") +
        " Enter a reason for the organizer log (2–48 characters).",
    );
    if (reason) void run(name, { reason, user: m.id, team: m.team });
  }
  return (
    <>
      <div className={box}>
        <h3 className="font-display text-lg font-semibold">Coach overview</h3>
        <p className="my-2 text-muted">
          {
            data.teams.filter(
              (t) => data.members.filter((m) => m.team === t.id).length === 3,
            ).length
          }{" "}
          of {data.teams.length} teams ready ·{" "}
          {data.members.filter((m) => !m.team).length} unassigned. Officers can
          organize rounds and moderate rosters.
        </p>
        {data.members.map((m) => (
          <div
            key={m.id}
            className="flex flex-wrap items-center gap-2 border-t border-line py-2"
          >
            <div className="mr-auto">
              {m.name} · {m.role}
              <div className="text-xs text-muted">
                {data.teams.find((t) => t.id === m.team)?.name ?? "No team"} ·{" "}
                {m.linked
                  ? "CF sync " + (m.sync ?? "not started")
                  : "CF unlinked"}{" "}
                {m.last_run && (
                  <LocalTime iso={new Date(m.last_run).toISOString()} />
                )}
              </div>
            </div>
            {m.id !== me.id && m.team && (
              <button className={quiet} onClick={() => moderate(m, "remove")}>
                Remove seat
              </button>
            )}
            {me.role === "leader" && m.id !== me.id && (
              <button
                className={quiet}
                onClick={() =>
                  moderate(m, m.role === "member" ? "promote" : "demote")
                }
              >
                {m.role === "member" ? "Make officer" : "Make member"}
              </button>
            )}
          </div>
        ))}
      </div>
      <div className={box}>
        <h3 className="mb-2 font-semibold">Recent changes</h3>
        {data.history.map((h) => (
          <p key={h.id} className="py-2">
            <LocalTime iso={new Date(h.created).toISOString()} /> ·{" "}
            {members.get(h.actor) ?? "Former member"} · {h.action} ·{" "}
            {members.get(h.subject) ?? "Former member"} · {h.reason}
          </p>
        ))}
        {!data.history.length && "No moderation changes."}
      </div>
    </>
  );
}
