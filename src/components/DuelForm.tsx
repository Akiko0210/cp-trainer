"use client";

import { useState } from "react";
import { ActionButton } from "./arena-ui";
import Select, { type SelectOption } from "./Select";
import {
  BULLET_DURATIONS_S,
  BULLET_START,
  BULLET_STEPS,
  type DuelMode,
} from "@/lib/arena-rules";

const START_RATINGS = Array.from(
  { length: (BULLET_START.max - BULLET_START.min) / 100 + 1 },
  (_, i) => BULLET_START.min + i * 100,
);

/** Pick who to challenge and how. Shared by duels between people and teams. */
export default function DuelForm({
  label,
  options,
  disabled,
  onSend,
}: {
  label: string;
  options: SelectOption[];
  disabled: boolean;
  onSend: (
    opponent: number,
    options: { mode: DuelMode; duration_s: number; start_rating: number; step: number },
  ) => void;
}) {
  const [opponent, setOpponent] = useState("");
  const [mode, setMode] = useState<DuelMode>("classic");
  const [minutes, setMinutes] = useState("10");
  const [start, setStart] = useState("1000");
  const [step, setStep] = useState("100");
  // Whoever was picked may have left since.
  const picked = options.some((o) => o.value === opponent);

  return (
    <div>
      <div
        role="tablist"
        aria-label="Duel mode"
        className="mb-3 inline-flex rounded-xl bg-card-2 p-1"
      >
        {(
          [
            ["classic", "Classic", "one problem, first AC"],
            ["bullet", "Bullet", "a clock, a ladder, points"],
          ] as const
        ).map(([value, name, hint]) => (
          <button
            key={value}
            type="button"
            role="tab"
            aria-selected={mode === value}
            onClick={() => setMode(value)}
            title={hint}
            className={`rounded-lg px-3 py-1.5 text-sm font-medium transition-colors ${
              mode === value ? "bg-card text-ink shadow-sm" : "text-muted hover:text-ink"
            }`}
          >
            {name}
          </button>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Select
          value={opponent}
          onChange={setOpponent}
          placeholder={`${label}…`}
          ariaLabel={label}
          className="min-w-52 flex-1"
          options={options}
        />
        {mode === "bullet" && (
          <>
            <Select
              value={minutes}
              onChange={setMinutes}
              ariaLabel="Bullet clock"
              className="w-28"
              options={BULLET_DURATIONS_S.map((s) => ({
                value: String(s / 60),
                label: `${s / 60} min`,
              }))}
            />
            <Select
              value={start}
              onChange={setStart}
              ariaLabel="Ladder starts at"
              className="w-32"
              options={START_RATINGS.map((r) => ({ value: String(r), label: `from ${r}` }))}
            />
            <Select
              value={step}
              onChange={setStep}
              ariaLabel="Ladder step per round"
              className="w-32"
              options={BULLET_STEPS.map((s) => ({ value: String(s), label: `+${s} a round` }))}
            />
          </>
        )}
        <ActionButton
          disabled={disabled || !picked}
          onClick={() =>
            onSend(Number(opponent), {
              mode,
              duration_s: Number(minutes) * 60,
              start_rating: Number(start),
              step: Number(step),
            })
          }
        >
          {mode === "bullet" ? "Challenge to bullet" : "Challenge"}
        </ActionButton>
      </div>
      {mode === "bullet" && (
        <p className="mt-2 text-xs text-muted">
          Same problem for both; first AC takes the round and its rating in points, and the next,
          harder one opens at once. Most points at the bell wins.
        </p>
      )}
    </div>
  );
}
