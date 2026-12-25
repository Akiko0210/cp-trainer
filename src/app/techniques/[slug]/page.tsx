import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { Card, Empty } from "@/components/ui";
import { getCurrentUser } from "@/lib/queries";
import { CATEGORY_NAMES, categoryColor } from "@/lib/taxonomy";
import { getTechnique, TECHNIQUE_PAGE, type TechniqueProblem } from "@/lib/technique-queries";

export const dynamic = "force-dynamic";

export default async function TechniquePage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const user = await getCurrentUser();
  if (!user) redirect("/signin");
  const found = await getTechnique(user.id, slug);
  if (!found) notFound();
  const { technique, problems } = found;
  const judges = (["kattis", "cf"] as const)
    .map((source) => ({ source, list: problems.filter((p) => p.source === source) }))
    .filter((j) => j.list.length > 0);

  return (
    <div className="pt-6" style={{ "--cat": categoryColor(technique.area) } as React.CSSProperties}>
      <nav className="mb-4 text-sm text-muted" aria-label="Breadcrumb">
        <Link href="/" className="hover:text-ink">
          Mastery
        </Link>
        <span className="mx-2">/</span>
        <Link href={`/categories/${technique.area}`} className="hover:text-ink">
          {CATEGORY_NAMES[technique.area]}
        </Link>
        <span className="mx-2">/</span>
        <span className="text-ink">{technique.name}</span>
      </nav>
      <h1 className="font-display text-[26px] font-semibold tracking-tight">{technique.name}</h1>
      <p className="mb-5 mt-1 max-w-[70ch] text-sm text-muted">
        Problems an AI solved with this technique, unsolved first. It can be wrong, and this
        doesn&apos;t change your scores.
      </p>

      {judges.length === 0 ? (
        <Card>
          <Empty title="No problems here yet">They appear as the AI works through the catalog.</Empty>
        </Card>
      ) : (
        <div className={`grid grid-cols-1 items-start gap-4 ${judges.length > 1 ? "lg:grid-cols-2" : ""}`}>
          {judges.map(({ source, list }) => (
            <Card key={source}>
              <h2 className="mb-3 text-[11px] font-semibold uppercase tracking-[0.12em] text-muted">
                {source === "cf" ? "Codeforces" : "Kattis"}
              </h2>
              {source === "cf" && (
                <p className="mb-2 text-xs text-muted">
                  Worked out from titles and tags, because Codeforces doesn&apos;t share statements
                  with apps. Expect more mistakes here.
                </p>
              )}
              <ul className="divide-y divide-line">
                {list.map((p) => (
                  <Row key={p.id} problem={p} />
                ))}
              </ul>
            </Card>
          ))}
        </div>
      )}
      {problems.length === TECHNIQUE_PAGE && (
        <p className="mt-3 text-xs text-muted">Showing the first {TECHNIQUE_PAGE}.</p>
      )}
    </div>
  );
}

function Row({ problem: p }: { problem: TechniqueProblem }) {
  const kattis = p.source === "kattis";
  return (
    <li className="flex items-center gap-3 py-2.5">
      <span className="num w-11 shrink-0 text-right text-xs text-muted">
        {(kattis ? p.kattis_difficulty?.toFixed(1) : p.rating) ?? "—"}
      </span>
      <a
        href={kattis ? `/icpc/kattis?problem=${encodeURIComponent(p.url)}` : p.url}
        {...(kattis ? {} : { target: "_blank", rel: "noreferrer" })}
        className="min-w-0 flex-1 truncate text-sm hover:text-accent"
      >
        {p.title}
      </a>
      {p.confidence === "low" && (
        <span className="shrink-0 text-xs text-muted" title="The AI doubted its solution">
          unsure
        </span>
      )}
      {p.solved && (
        <span className="num shrink-0 rounded-md bg-ac-soft px-1.5 py-0.5 text-[11px] font-semibold text-ac">
          AC
        </span>
      )}
    </li>
  );
}
