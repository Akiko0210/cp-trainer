import { useState } from "react";
import type { CampData, Round, Score, Member } from "@/lib/bootcamp";
import LocalTime from "../LocalTime";
import {
  action,
  quiet,
  box,
  label,
  field,
  topic,
  type Command,
} from "./Controls";
import { problemLink } from "./Board";

function localMinute(timestamp: number) {
  const date = new Date(timestamp);
  return new Date(timestamp - date.getTimezoneOffset() * 60_000)
    .toISOString()
    .slice(0, 16);
}

export function Training({
  data,
  round,
  scores,
  admin,
  run,
  change,
}: {
  data: CampData;
  round: Round;
  scores: Score[];
  admin: boolean;
  run: Command;
  change: (id: number) => void;
}) {
  const [chosen, setChosen] = useState<number[]>([]);
  const [editing, setEditing] = useState(false);
  const [due, setDue] = useState("");
  const [dueError, setDueError] = useState("");
  const assignments = data.assignments.filter((a) => a.round_id === round.id);
  const mine = scores.find((s) => s.mine);
  const deadline = +new Date(round.ends) + 604800000;
  const lastMinute = Math.floor(deadline / 60_000) * 60_000;
  const canAssign = admin && lastMinute > data.now && !!data.problems.length;
  const recipients =
    round.mode === "solo" ? "registered players" : "registered teams";
  const other = data.assignments.filter(
    (a) => a.round_id !== round.id && +new Date(a.due) > data.now,
  );
  return (
    <>
      <div className={box}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="font-display text-lg font-semibold">
            Training · {round.title}
          </h3>
          {canAssign && (
            <button
              type="button"
              className={editing ? quiet : action}
              onClick={() => {
                if (!editing) {
                  setDue(
                    localMinute(Math.min(Date.now() + 86_400_000, lastMinute)),
                  );
                  setDueError("");
                }
                setEditing(!editing);
              }}
            >
              {editing ? "Close editor" : "Create assignment"}
            </button>
          )}
        </div>
        <p className="mt-2 text-muted">
          Publish a set of practice problems from this round and track
          completion.
        </p>
        {editing && (
          <form
            className="mt-4 space-y-3"
            onSubmit={async (e) => {
              e.preventDefault();
              const form = new FormData(e.currentTarget);
              const dueAt = Date.parse(due);
              if (
                !Number.isFinite(dueAt) ||
                dueAt <= Date.now() ||
                dueAt > deadline
              ) {
                setDueError(
                  "Choose a future date and time within the practice window.",
                );
                e.currentTarget
                  .querySelector<HTMLInputElement>("[name=due]")
                  ?.focus();
                return;
              }
              if (
                await run("assign", {
                  id: round.id,
                  name: form.get("name"),
                  due: new Date(dueAt).toISOString(),
                  problems: chosen,
                })
              ) {
                setEditing(false);
                setChosen([]);
              }
            }}
          >
            <div className="grid gap-3 sm:grid-cols-2">
              <label>
                Assignment name
                <input
                  className={field}
                  required
                  name="name"
                  minLength={2}
                  maxLength={48}
                  placeholder="e.g. Graphs review"
                />
              </label>
              <label>
                Due in local time
                <input
                  className={field}
                  name="due"
                  type="datetime-local"
                  value={due}
                  max={localMinute(lastMinute)}
                  aria-describedby="assignment-deadline"
                  aria-invalid={!!dueError}
                  onChange={(e) => {
                    setDue(e.target.value);
                    setDueError("");
                  }}
                  onInvalid={() =>
                    setDueError(
                      "Enter a complete date and time by the latest deadline.",
                    )
                  }
                />
                <span
                  id="assignment-deadline"
                  className="mt-1 block text-xs text-muted"
                >
                  Latest deadline ·{" "}
                  <LocalTime iso={new Date(lastMinute).toISOString()} />
                </span>
                {dueError && (
                  <span role="alert" className="mt-1 block text-sm">
                    {dueError}
                  </span>
                )}
              </label>
            </div>
            <div className="flex flex-wrap gap-2">
              {[...new Set(data.problems.map((p) => p.topic))].map((t) => (
                <button
                  type="button"
                  className={quiet}
                  key={t}
                  onClick={() =>
                    setChosen(
                      data.problems
                        .filter((p) => p.topic === t)
                        .map((p) => p.id),
                    )
                  }
                >
                  Select {topic(t)}
                </button>
              ))}
            </div>
            <div className="max-h-48 overflow-auto">
              {data.problems.map((p) => (
                <label className="flex items-center gap-2 py-1" key={p.id}>
                  <input
                    type="checkbox"
                    checked={chosen.includes(p.id)}
                    onChange={(e) =>
                      setChosen(
                        e.target.checked
                          ? [...chosen, p.id]
                          : chosen.filter((id) => id !== p.id),
                      )
                    }
                  />
                  <span className="min-w-0 flex-1">{p.title}</span>
                  <span className="text-xs text-muted">{topic(p.topic)}</span>
                </label>
              ))}
            </div>
            <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-3">
              <p className="text-sm text-muted">
                {chosen.length} selected · Visible to all {scores.length}{" "}
                {recipients}
              </p>
              <button
                type="submit"
                className={action}
                disabled={!chosen.length}
              >
                Publish assignment
              </button>
            </footer>
          </form>
        )}
      </div>
      {assignments.map((a) => {
        const complete = new Map<number, Set<number>>();
        for (const r of data.runs)
          if (
            r.verdict === "OK" &&
            +new Date(r.sent) <= +new Date(a.due) &&
            a.problems.includes(r.problem)
          ) {
            const ids = complete.get(r.entry) ?? new Set();
            ids.add(r.problem);
            complete.set(r.entry, ids);
          }
        return (
          <section className={box} key={a.id}>
            <p className={label}>
              {+new Date(a.due) > data.now ? "Due" : "Closed"} ·{" "}
              <LocalTime iso={new Date(a.due).toISOString()} />
            </p>
            <h3 className="my-2 font-semibold">{a.title}</h3>
            {scores.map((s) => (
              <div
                key={s.id}
                className="flex items-center justify-between border-t border-line py-2"
              >
                {s.name}
                <span className="num">
                  {complete.get(s.id)?.size ?? 0} / {a.problems.length}
                </span>
              </div>
            ))}
            <details className="mt-2">
              <summary className="cursor-pointer">Practice problems</summary>
              {data.problems
                .filter((p) => a.problems.includes(p.id))
                .map((p) => (
                  <a
                    key={p.id}
                    className="block py-1 text-accent-dk"
                    href={problemLink(p, round, !!mine && data.now < deadline)}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {p.title} ↗{" "}
                    {mine && complete.get(mine.id)?.has(p.id) ? " · AC" : ""}
                  </a>
                ))}
            </details>
          </section>
        );
      })}
      {!assignments.length && (
        <p className="text-muted">
          No assignments for this round. Organizers can assign problems once the
          round starts.
        </p>
      )}
      {!!other.length && (
        <div className={box}>
          <h3 className="font-semibold">Also due</h3>
          {other.map((a) => (
            <button
              key={a.id}
              className="block py-2 text-accent-dk"
              onClick={() => change(a.round_id)}
            >
              {a.title} · <LocalTime iso={new Date(a.due).toISOString()} /> ↗
            </button>
          ))}
        </div>
      )}
    </>
  );
}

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
