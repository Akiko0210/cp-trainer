/*
  Lets `node --test` import the app's own modules: the "@/" alias, extensionless
  paths, TSX and CSS modules. TypeScript (already a dev dependency) does the
  transpiling, so the tests exercise the real source and need no bundler.

  next/headers and next/server only work inside a request, so they resolve to
  stand-ins whose cookies a test can set.
*/
import { existsSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";

const src = new URL("../../src/", import.meta.url);
const stubs = new URL("./next-stubs.mjs", import.meta.url).href;

registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "next/headers" || specifier === "next/server")
      return { url: stubs, shortCircuit: true };
    if (/^next\/[a-z-]+$/.test(specifier)) return next(specifier + ".js", context);
    const base = specifier.startsWith("@/")
      ? new URL(specifier.slice(2), src)
      : /^\.\.?\//.test(specifier) && context.parentURL?.startsWith(src.href)
        ? new URL(specifier, context.parentURL)
        : null;
    if (!base) return next(specifier, context);
    const path = fileURLToPath(base);
    const file = ["", ".ts", ".tsx"].map((end) => path + end).find((p) => /\.\w+$/.test(p) && existsSync(p));
    if (!file) throw new Error(`Cannot resolve ${specifier} from ${context.parentURL}`);
    return { url: pathToFileURL(file).href, shortCircuit: true };
  },
  load(url, context, next) {
    if (url.endsWith(".css"))
      return { format: "module", source: "export default {}", shortCircuit: true };
    if (!url.startsWith(src.href) || !/\.tsx?$/.test(url)) return next(url, context);
    const { outputText } = ts.transpileModule(readFileSync(fileURLToPath(url), "utf8"), {
      fileName: fileURLToPath(url),
      compilerOptions: {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.ESNext,
        jsx: ts.JsxEmit.ReactJSX,
      },
    });
    return { format: "module", source: outputText, shortCircuit: true };
  },
});
