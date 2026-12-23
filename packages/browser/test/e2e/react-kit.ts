import { buildSync } from "esbuild";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Page } from "@playwright/test";

export const packageDir = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
/** esbuild aliases for the older React the counter is tested with. */
export const REACT_19_2 = { react: "react-19-2", "react-dom": "react-dom-19-2" };

/** test/fixtures/renders-kit.js with a production React (the newest by default), as a classic script; `name` is its global. */
export const reactKit = (alias: Record<string, string> = {}, name = "kit"): string =>
  buildSync({
    entryPoints: [resolve(packageDir, "test/fixtures/renders-kit.js")],
    absWorkingDir: packageDir,
    bundle: true,
    format: "iife",
    target: "es2022",
    alias,
    define: { "process.env.NODE_ENV": '"production"', NAME: JSON.stringify(name) },
    write: false,
  }).outputFiles[0].text;

export const script = (code: string): string => `<script>${code.replaceAll("</script", "<\\/script")}</script>`;

/** Hides or shows the page as the browser would tell it. */
export const setVisibility = (page: Page, state: "hidden" | "visible"): Promise<void> =>
  page.evaluate((state) => {
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
    document.dispatchEvent(new Event("visibilitychange"));
  }, state);

/** How many render counters listen to React in the page. */
export const counting = (page: Page): Promise<number> =>
  page.evaluate(
    () => (window as any).__REACT_DEVTOOLS_GLOBAL_HOOK__[Symbol.for("@codepress/interactions-browser/renders")].size as number,
  );
