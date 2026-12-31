import { useState, useEffect } from "react";
import type { CampData, Member, Round } from "@/lib/bootcamp";
import { ICPC_LEVELS } from "@/lib/taxonomy";
import TeamLink from "./TeamLink";

export const box = "rounded-xl border border-line bg-card p-4 sm:p-5";
export const action =
  "rounded-lg bg-accent px-4 py-2 motion-safe:active:scale-[.98] text-sm font-medium text-accent-ink hover:brightness-110 disabled:opacity-50";
export const quiet =
  "rounded-lg border border-line px-3 py-2 text-sm font-medium hover:bg-card-2 disabled:opacity-50";
export const field =
  "block w-full min-w-0 rounded-xl border border-line bg-page px-3 py-2 text-sm text-ink";
export const label =
  "text-[11px] font-semibold uppercase tracking-[.14em] text-muted";
export const formats = {
  sprint: [
    "Sprint",
    "Any length",
    "Race to claim each problem. Only the first team to solve it earns a point.",
  ],
  marathon: [
    "Marathon",
    "7 days",
    "Three topics, 20 problems each. Every distinct solve by any teammate counts.",
  ],
  icpc: [
    "ICPC team",
    "5 hours",
    "Most solves wins. Ties use penalty minutes, then last solve time.",
  ],
  solo: [
    "Individual",
    "5 hours",
    "Compete on your own using ICPC scoring. No team points.",
  ],
};
const tags = [
  "dp",
  "graphs",
  "math",
  "greedy",
  "binary search",
  "data structures",
  "number theory",
  "trees",
  "strings",
  "constructive algorithms",
  "combinatorics",
  "geometry",
  "dfs and similar",
  "shortest paths",
  "two pointers",
  "bitmasks",
  "implementation",
  "sortings",
];
export function topic(tag: string) {
  return tag === "dp"
    ? "Dynamic programming"
    : tag[0].toUpperCase() + tag.slice(1);
}
/** A sprint's length is chosen per round. The other formats have a fixed one. */
export function lasts(r: Round) {
  if (r.mode !== "sprint") return formats[r.mode][1];
  const minutes = Math.round((+new Date(r.ends) - +new Date(r.starts)) / 60000);
  const rest = minutes % 60;
  return minutes < 120
    ? minutes + " min"
    : Math.floor(minutes / 60) + " hours" + (rest ? " " + rest + " min" : "");
}
/** The difficulty a round draws from, when it was limited. */
export function difficulty({ low, high }: Round) {
  if (low == null && high == null) return "";
  return low === high
    ? "Rated " + low
    : low == null
      ? "Rated up to " + high
      : high == null
        ? "Rated " + low + "+"
        : "Rated " + low + "–" + high;
}
type KattisSet = {
  id: number;
  source: "kattis";
  name: string;
  level: string;
  region: string | null;
};
type ContestSet = KattisSet | { id: string; source: "cf"; name: string };
/** Kattis contests under the heading each belongs to, in the order they arrive. */
export function sections(sets: ContestSet[]) {
  const found = new Map<string, KattisSet[]>();
  for (const s of sets) {
    if (s.source !== "kattis") continue;
    const level = "Kattis · " + (ICPC_LEVELS[s.level]?.label ?? s.level);
    const heading = s.level === "regional" ? `${level} · ${s.region ?? "Other"}` : level;
    found.set(heading, [...(found.get(heading) ?? []), s]);
  }
  return [...found];
}
export type Command = (
  action: string,
  values?: Record<string, unknown>,
) => Promise<boolean>;

/** A moment as a datetime-local input shows it, in the viewer's time zone. */
function localInput(time: Date) {
  return new Date(+time - time.getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 16);
}

/** Moves a round that hasn't started. Everything else about it stays. */
export function Reschedule({
  round,
  run,
  close,
}: {
  round: Round;
  run: Command;
  close: () => void;
}) {
  return (
    <form
      className="mt-4 space-y-3 border-t border-line pt-4"
      onSubmit={(e) => {
        e.preventDefault();
        const start = String(new FormData(e.currentTarget).get("start"));
        void run("reschedule", {
          id: round.id,
          start: new Date(start).toISOString(),
        }).then((moved) => {
          if (moved) close();
        });
      }}
    >
      <label className="block max-w-xs">
        New start in your time zone
        <input
          required
          autoFocus
          type="datetime-local"
          name="start"
          className={field}
          defaultValue={localInput(new Date(round.starts))}
        />
      </label>
      <p className="text-xs text-muted">
        The length and problems stay the same
        {round.mode === "sprint" && ", and registered teams stay registered"}.
        {round.repeat_weekly && " Later weekly repeats move with it."}
      </p>
      <div className="flex flex-wrap gap-2">
        <button className={action}>Save new time</button>
        <button className={quiet} type="button" onClick={close}>
          Close
        </button>
      </div>
    </form>
  );
}

export function Schedule({
  endpoint,
  run,
  close,
}: {
  endpoint: string;
  run: Command;
  close: () => void;
}) {
  const [sets, setSets] = useState<ContestSet[]>([]);
  useEffect(() => {
    const controller = new AbortController();
    void fetch(endpoint + "&sets=1", { signal: controller.signal })
      .then((r) => r.json())
      .then(setSets)
      .catch(() => {});
    return () => controller.abort();
  }, [endpoint]);
  const [mode, setMode] = useState<Round["mode"]>("sprint");
  const [source, setSource] = useState("");
  const archive = mode !== "marathon" && !!source;
  const [range, setRange] = useState({ low: "", high: "" });
  const [publishing, setPublishing] = useState(false);
  const [start] = useState(() => localInput(new Date(Date.now() + 3600000)));
  return (
    <form
      className={box + " space-y-4"}
      onSubmit={(e) => {
        e.preventDefault();
        const form = new FormData(e.currentTarget);
        setPublishing(true);
        void run("schedule", {
          name: form.get("name"),
          mode,
          count: form.get("count") ?? 8,
          minutes: form.get("minutes") ?? undefined,
          low: form.get("low"),
          high: form.get("high"),
          start: new Date(String(form.get("start"))).toISOString(),
          set: form.get("set"),
          topics: form.getAll("topic"),
          repeat: form.has("repeat"),
        }).finally(() => setPublishing(false));
      }}
    >
      <div className="flex items-center justify-between">
        <h2 className="font-display text-xl font-semibold">Schedule a round</h2>
        <button className={quiet} type="button" onClick={close}>
          Close
        </button>
      </div>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {(Object.keys(formats) as Round["mode"][]).map((m) => (
          <button
            key={m}
            type="button"
            aria-pressed={m === mode}
            onClick={() => setMode(m)}
            className={
              quiet +
              " text-left aria-pressed:border-accent aria-pressed:bg-accent-soft"
            }
          >
            {formats[m][0]}
            <span className="block text-xs text-muted">{formats[m][1]}</span>
          </button>
        ))}
      </div>
      <p className="text-sm text-muted">
        {formats[mode][2]}{mode === "sprint" && " Registration closes at the start."}
      </p>
      <div className="grid gap-3 md:grid-cols-2">
        <label>
          Round name
          <input
            required
            minLength={2}
            maxLength={48}
            name="name"
            className={field}
            placeholder="e.g. Midweek relay"
          />
        </label>
        <label>
          Starts in your time zone
          <input
            required
            type="datetime-local"
            name="start"
            className={field}
            defaultValue={start}
          />
        </label>
      </div>
      {mode === "marathon" ? (
        <>
          <div className="grid gap-3 md:grid-cols-3">
            {[0, 1, 2].map((i) => (
              <label key={i}>
                Topic {i + 1}
                <select className={field} name="topic" defaultValue={tags[i]}>
                  {tags.map((t) => (
                    <option key={t} value={t}>
                      {topic(t)}
                    </option>
                  ))}
                </select>
              </label>
            ))}
          </div>
          <label className="flex items-center gap-2">
            <input type="checkbox" name="repeat" defaultChecked />
            Repeat weekly with a fresh Codeforces draw
          </label>
        </>
      ) : (
        <div className="flex flex-wrap gap-3">
          <label className="min-w-0 flex-1">
            Problem source
            <select
              className={field}
              name="set"
              value={source}
              onChange={(e) => setSource(e.target.value)}
            >
              <optgroup label="Codeforces">
                <option value="">Random Codeforces draw</option>
                {sets
                  .filter((s) => s.source === "cf")
                  .map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
              </optgroup>
              {sections(sets).map(([heading, contests]) => (
                <optgroup key={heading} label={heading}>
                  {contests.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>
          </label>
          {mode !== "sprint" && !archive && (
            <label>
              Problems
              <select className={field} defaultValue="8" name="count">
                {[7, 8, 9, 10].map((n) => (
                  <option key={n}>{n}</option>
                ))}
              </select>
            </label>
          )}
        </div>
      )}
      {(mode === "sprint" || !archive) && (
        <div
          className={
            "grid grid-cols-2 gap-3" + (mode === "sprint" ? " sm:grid-cols-4" : "")
          }
        >
          {mode === "sprint" && (
            <>
              <label>
                Problems
                <input
                  required
                  type="number"
                  name="count"
                  min={1}
                  max={100}
                  defaultValue={8}
                  className={field}
                />
              </label>
              <label>
                Minutes
                <input
                  required
                  type="number"
                  name="minutes"
                  min={1}
                  max={1440}
                  defaultValue={60}
                  className={field}
                />
              </label>
            </>
          )}
          {!archive &&
            (["low", "high"] as const).map((name) => (
              <label key={name}>
                {name === "low" ? "Lowest difficulty" : "Highest difficulty"}
                <input
                  type="number"
                  name={name}
                  min={800}
                  max={3500}
                  step={100}
                  placeholder="Any"
                  value={range[name]}
                  // Both or neither.
                  required={!!(range.low || range.high)}
                  onChange={(e) => setRange({ ...range, [name]: e.target.value })}
                  className={field}
                />
              </label>
            ))}
        </div>
      )}
      <p className="text-xs text-muted">
        {archive
          ? source.startsWith("cf-")
            ? "The problems keep their contest order and open on Codeforces. None are skipped, even ones a guild member has already submitted to."
            : "Kattis uses the archive order. Each player needs a personal connection to submit."
          : `Problems get harder in even steps from the lowest to the highest difficulty${
              mode === "marathon" ? ", in each topic" : ""
            }. Leave both blank for a random mix. Anything a guild member has already submitted to is skipped.`}
      </p>
      <button className={action} disabled={publishing}>
        {!publishing ? "Publish round" : archive ? "Publishing…" : "Checking everyone’s submissions…"}
      </button>
    </form>
  );
}

export function Teams({
  data,
  me,
  run,
}: {
  data: CampData;
  me: Member;
  run: Command;
}) {
  const [query, setQuery] = useState("");
  const incoming = data.invitations.filter((i) => i.recipient === me.id);
  const pending = data.invitations.filter((i) => i.team === me.team);
  const members = data.members.filter(
    (m) => !m.team && !pending.some((i) => i.recipient === m.id),
  );
  const roster = data.members.filter((m) => m.team === me.team);
  return (
    <div className="space-y-4">
      {incoming.map((i) => (
        <div key={i.id} className={box + " flex flex-wrap items-center gap-2"}>
          <span className="mr-auto">
            <strong>{data.teams.find((t) => t.id === i.team)?.name}</strong>{" "}
            invited you to join
          </span>
          <button
            className={action}
            onClick={() => run("accept", { id: i.id })}
          >
            Accept
          </button>
          <button
            className={quiet}
            onClick={() => run("decline", { id: i.id })}
          >
            Decline
          </button>
        </div>
      ))}
      {!me.team && (
        <form
          className={box + " flex flex-wrap items-end gap-3"}
          onSubmit={(e) => {
            e.preventDefault();
            void run("create", {
              name: new FormData(e.currentTarget).get("team"),
            });
          }}
        >
          <label className="min-w-0 flex-1 font-semibold">
            Start a team
            <input
              required
              className={field + " mt-2"}
              name="team"
              placeholder="Team name"
              minLength={2}
              maxLength={48}
            />
          </label>
          <button className={action}>Create team</button>
          <p className="w-full text-xs text-muted">
            Play alone or invite up to two teammates, even if they aren’t in the guild yet. Joining
            or creating a team closes other invitations in this guild.
          </p>
        </form>
      )}
      <div className="grid items-start gap-3 md:grid-cols-2">
        {[...data.teams]
          .sort((a, b) => Number(b.id === me.team) - Number(a.id === me.team))
          .map((t) => {
            const mine = t.id === me.team;
            const seated = data.members.filter((m) => m.team === t.id);
            return (
              <article
                key={t.id}
                className={box + (mine ? " border-accent" : "")}
              >
                <div className={label}>
                  {mine ? "Your team · " : ""}
                  {seated.length} / 3 seats
                </div>
                <h3 className="my-2 break-words font-display text-xl font-semibold">
                  {t.name}
                </h3>
                {seated.map((m) => (
                  <div
                    className="flex items-center gap-2 border-t border-line py-2"
                    key={m.id}
                  >
                    <span className="mr-auto truncate">
                      {m.name}
                      {m.id === me.id ? " (you)" : ""}
                    </span>
                    {m.captain && (
                      <span className="text-xs text-accent-dk">Captain</span>
                    )}
                    {!m.linked && (
                      <small className="text-muted">CF unlinked</small>
                    )}
                  </div>
                ))}
                {mine && roster.length < 3 && (
                  <div className="my-3 space-y-2">
                    {pending.map((i) => (
                      <div
                        className="flex items-center justify-between"
                        key={i.id}
                      >
                        {data.members.find((m) => m.id === i.recipient)?.name} ·
                        pending
                        <button
                          className={quiet}
                          onClick={() => run("withdraw", { id: i.id })}
                        >
                          Withdraw
                        </button>
                      </div>
                    ))}
                    {roster.length + pending.length < 3 && (
                      <>
                        <TeamLink team={t.name} link={data.link} run={run} />
                        <p className="pt-2 text-xs text-muted">Or invite someone in this guild:</p>
                        <input
                          className={field}
                          type="search"
                          aria-label="Find teammates"
                          placeholder="Find teammates"
                          value={query}
                          onChange={(e) => setQuery(e.target.value)}
                        />
                        <div className="max-h-52 overflow-y-auto">
                          {members
                            .filter((m) =>
                              m.name
                                .toLowerCase()
                                .includes(query.toLowerCase()),
                            )
                            .map((m) => (
                              <div
                                key={m.id}
                                className="flex items-center justify-between py-1"
                              >
                                {m.name}
                                <button
                                  className={quiet}
                                  onClick={() => run("invite", { user: m.id })}
                                >
                                  Invite
                                </button>
                              </div>
                            ))}
                          {!members.length && (
                            <p className="text-muted">
                              Everyone here already has a team or an invitation.
                            </p>
                          )}
                        </div>
                      </>
                    )}
                    <p className="text-xs text-muted">
                      Invitations to guild members reserve a seat for seven days. A link doesn’t.
                    </p>
                  </div>
                )}
                {mine && (
                  <button
                    className="mt-3 text-xs text-muted underline"
                    onClick={() => {
                      if (
                        confirm(
                          "Leave this team? Future registrations and pending invitations will close. Live rounds keep their roster. The longest-serving remaining member becomes captain.",
                        )
                      )
                        void run("leave");
                    }}
                  >
                    Leave team
                  </button>
                )}
              </article>
            );
          })}
      </div>
      <p className="text-muted">
        Looking for a team ·{" "}
        {data.members
          .filter((m) => !m.team)
          .map((m) => m.name)
          .join(", ") || "Everyone has a seat."}
      </p>
    </div>
  );
}
