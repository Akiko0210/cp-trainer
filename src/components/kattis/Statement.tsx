"use client";

import { memo, useEffect, useRef } from "react";
import type { Problem } from "./api";

type MathEngine = {
  startup: { promise: Promise<void>; defaultReady: () => void };
  config: { options: { menuOptions?: unknown } };
  typesetPromise: (els: Element[]) => Promise<void>;
  typesetClear: (els: Element[]) => void;
  texReset: () => void;
};
let loader: Promise<MathEngine> | undefined;
function loadMath() {
  const win = window as Window & { MathJax?: MathEngine };
  return (loader ??= new Promise<MathEngine>((resolve, reject) => {
    const path = "/mathjax/4.1.3";
    Object.assign(win, {
      MathJax: {
        loader: {
          paths: { mathjax: path, fonts: path + "/fonts" },
          load: ["input/tex", "output/chtml", "ui/safe", "a11y/assistive-mml"],
        },
        tex: {
          inlineMath: [
            ["$", "$"],
            ["\\(", "\\)"],
          ],
          packages: ["base", "ams", "newcommand", "textmacros", "noundefined"],
        },
        output: {
          font: "mathjax-tex",
          displayAlign: "left",
          displayOverflow: "linebreak",
        },
        options: {
          enableAssistiveMml: true,
          safeOptions: {
            allow: {
              URLs: "none",
              classes: "none",
              cssIDs: "none",
              styles: "none",
            },
          },
        },
        startup: {
          typeset: false,
          ready() {
            const mj = win.MathJax!;
            delete mj.config.options.menuOptions;
            mj.startup.defaultReady();
          },
        },
      },
    });
    const script = document.createElement("script");
    script.src = path + "/startup.js";
    script.onload = () => {
      const mj = win.MathJax!;
      mj.startup.promise.then(() => resolve(mj), reject);
    };
    script.onerror = reject;
    document.head.appendChild(script);
  }));
}
export const Statement = memo(function Statement({
  problem,
  className = "",
}: {
  problem: Problem;
  className?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const node = ref.current!;
    // The worker allowlists statement markup and strips executable content.
    node.innerHTML = problem.statement;
    for (const sample of node.querySelectorAll("table.sample pre")) {
      const copy = document.createElement("button");
      copy.type = "button";
      copy.textContent = "Copy";
      copy.className = "mb-1 text-xs text-accent-dk";
      copy.onclick = async () => {
        try {
          await navigator.clipboard.writeText(sample.textContent ?? "");
          copy.textContent = "Copied";
        } catch {
          copy.textContent = "Select and copy manually";
        }
      };
      sample.before(copy);
    }
    const expressions = Array.from(
      node.querySelectorAll(".tex2jax_process"),
    ).filter((n) => !n.closest("pre,code"));
    let active = true;
    let engine: MathEngine | undefined;
    if (expressions.length)
      void loadMath()
        .then((mj) => {
          if (active) {
            engine = mj;
            mj.texReset();
            return mj.typesetPromise(expressions);
          }
        })
        .catch(() => {
          if (active)
            node.prepend(
              "Some formulas could not render. Open the original for reference.",
            );
        });
    return () => {
      active = false;
      engine?.typesetClear([node]);
    };
  }, [problem]);
  return (
    <article
      className={`min-w-0 overflow-auto rounded-(--radius-card) border border-line bg-card p-4 text-sm leading-relaxed sm:p-5 ${className}`}
    >
      <a
        href={problem.url}
        target="_blank"
        rel="noreferrer"
        className="font-display text-xl font-semibold"
      >
        {problem.title}{" "}
        <span className="font-sans text-sm font-normal text-muted">Kattis ↗</span>
      </a>
      <div
        ref={ref}
        className="[&_p]:my-3 [&_pre]:overflow-auto [&_pre]:bg-page [&_pre]:p-2 [&_h2]:mt-4 [&_h2]:font-semibold [&_h3]:font-semibold [&_table]:my-3 [&_table]:w-full [&_td]:border [&_td]:border-line [&_td]:p-2 [&_td]:align-top [&_a]:underline [&_ul]:list-inside [&_ul]:list-disc [&_ol]:list-inside [&_ol]:list-decimal"
      />
    </article>
  );
});
