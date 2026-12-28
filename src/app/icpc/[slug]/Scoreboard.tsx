import type { ContestRow, SetProblem } from "@/lib/icpc-queries";

export const letter = (i: number) => String.fromCharCode(65 + i);

/* The ICPC scoreboard: "+1" is one rejected try before the solve, the number
   under it is the minute. "−2" is two rejected tries and no solve yet. */
export default function Scoreboard({
  rows,
  problems,
}: {
  rows: ContestRow[];
  problems: SetProblem[];
}) {
  return (
    <>
      <div className="overflow-x-auto">
        <table className="num w-full border-separate border-spacing-y-1 text-sm">
          <thead className="text-[11px] uppercase tracking-[0.08em] text-muted">
            <tr>
              <th scope="col" className="w-8 px-2 text-left font-semibold">#</th>
              <th scope="col" className="px-2 text-left font-semibold">Name</th>
              <th scope="col" className="px-2 text-right font-semibold">Solved</th>
              <th scope="col" className="px-2 text-right font-semibold">Penalty</th>
              {problems.map((p, i) => (
                <th key={p.id} scope="col" title={p.title} className="min-w-11 px-1 text-center font-semibold">
                  {letter(i)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.id} className={row.me ? "bg-(--icpc-soft)" : ""}>
                <td className="rounded-l-lg px-2 py-1.5 text-muted">{row.place}</td>
                <th scope="row" className="max-w-44 truncate px-2 text-left font-medium">
                  {row.me ? "You" : row.name}
                </th>
                <td className="px-2 text-right font-semibold">{row.solved}</td>
                <td className="px-2 text-right text-muted">{row.penalty}</td>
                {problems.map((p) => {
                  const cell = row.cells[p.id];
                  if (!cell) return <td key={p.id} />;
                  const solved = cell.minute != null;
                  return (
                    <td key={p.id} className="px-0.5">
                      <div
                        className={`rounded-md py-0.5 text-center text-xs font-semibold leading-tight ${
                          solved ? "bg-ac-soft text-ac" : "bg-wa-soft text-wa"
                        }`}
                      >
                        {solved ? `+${cell.rejected || ""}` : `−${cell.rejected}`}
                        <div className="text-[11px] font-normal">{solved ? cell.minute : "\u00a0"}</div>
                      </div>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="mt-3 text-xs text-muted">
        {rows.length > 1
          ? "Guildmates are shown with their first run of this set, at the same point on the clock."
          : "None of your guildmates have run this set yet. When they do, you'll race here."}
      </p>
    </>
  );
}
