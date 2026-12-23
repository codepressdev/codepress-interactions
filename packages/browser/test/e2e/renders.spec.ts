/**
 * The render counter against production React builds in a real browser. What the
 * counter reports is compared with counts the components keep themselves.
 */
import { buildSync } from "esbuild";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { resolve } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { events, expectValid, init, openPage, output, sdkBundle, validateBatch } from "./harness";
import { counting, packageDir, REACT_19_2, reactKit, script, setVisibility } from "./react-kit";

const BUILDS = { "19.2.5": reactKit(REACT_19_2), "19.3.0": reactKit() };
const latest = BUILDS["19.3.0"];
const rendersOf = (out: { batches: any[] }) => events(out as any).filter((e) => e.type === "perf.renders");

for (const [version, bundle] of Object.entries(BUILDS)) {
  test.describe(`react-dom ${version}, production`, () => {
    test.beforeEach(async ({ page }) => {
      const { errors } = await openPage(page, script(bundle));
      expect(errors).toEqual([]);
      expect(await page.evaluate(() => (window as any).kit.React.version)).toBe(version);
    });

    test("counts what the components count: streaming text, a list redrawn, an item removed and added back", async ({ page }) => {
      const out = await page.evaluate(() => {
        const { h, React, hit, set, mount, step } = (window as any).kit;
        const { useState, memo } = React;
        const Row = ({ i }: any) => (hit("Row"), h("li", null, "row " + i));
        const Still = memo(() => (hit("Still"), h("li", null, "still")));
        const Stream = () => {
          hit("Stream");
          const [text, setText] = useState("");
          set.stream = setText;
          return h("p", { "data-testid": "stream" }, text);
        };
        const List = () => {
          hit("List");
          set.list = useState(0)[1];
          // Everything React gets here is new and equal: handler, style, elements.
          return h(
            "ul",
            { "data-testid": "list", onClick: () => {}, style: { color: "red" } },
            Array.from({ length: 10 }, (_, i) => h(Row, { key: i, i })),
            h(Still),
          );
        };
        const Toggle = () => {
          hit("Toggle");
          const [open, setOpen] = useState(true);
          set.toggle = setOpen;
          return h("div", { "data-testid": "toggle" }, open ? h(Row, { i: 99 }) : null);
        };
        const App = () => (hit("App"), h("main", null, h(Stream), h(List), h(Toggle)));
        mount(h(App));
        return {
          stream: step(5, (i: number) => set.stream("t" + i)),
          list: step(5, (i: number) => set.list(i + 1)),
          toggle: step(2, (i: number) => set.toggle(i === 1)),
          // The known miss: React calls the component, finds nothing to do and drops the result.
          same: step(3, () => set.toggle(true)),
        };
      });
      expect(out.stream.ran).toEqual({ Stream: 5 });
      expect(out.stream.data).toMatchObject({
        commits: 5, renders: 5, unneeded: 0, mounts: 0, stopped: false,
        areas: [{ area: "stream", renders: 5, unneeded: 0 }], other: { renders: 0, unneeded: 0 },
      });
      expect(out.list.ran).toEqual({ List: 5, Row: 50 });
      expect(out.list.data).toMatchObject({
        commits: 5, renders: 55, unneeded: 55, mounts: 0,
        areas: [{ area: "list", renders: 55, unneeded: 55 }], other: { renders: 0, unneeded: 0 },
      });
      // Toggle rerenders twice; the row added back is a mount, not a rerender.
      expect(out.toggle.ran).toEqual({ Toggle: 2, Row: 1 });
      expect(out.toggle.data).toMatchObject({
        commits: 2, renders: 2, unneeded: 0, mounts: 1, areas: [{ area: "toggle", renders: 2, unneeded: 0 }],
      });
      expect(out.same.ran).toEqual({ Toggle: 1 });
      expect(out.same.data).toBeNull();
    });

    // Each case renders `view(n)` in a component, for n = 0, 1, 2, 3: every rerender changes the screen.
    const CHANGES: Record<string, string> = {
      "a class name": `(n) => h("p", { className: "c" + n }, "x")`,
      "a style value": `(n) => h("p", { style: { color: "red", width: n } }, "x")`,
      "a style property added and removed": `(n) => h("p", { style: n % 2 ? { color: "red", top: 0 } : { color: "red" } }, "x")`,
      "an attribute": `(n) => h("p", { title: "t" + n }, "x")`,
      "an attribute added and removed": `(n) => h("p", n % 2 ? { hidden: true } : {}, "x")`,
      "an input's value": `(n) => h("input", { value: "v" + n, onChange() {} })`,
      "text": `(n) => h("p", null, "text " + n)`,
      "a number as text": `(n) => h("p", null, n)`,
      "text beside elements": `(n) => h("p", null, h("b", null, "x"), "text " + n)`,
      "text to an element": `(n) => h("p", null, n % 2 ? "x" : h("b", null, "x"))`,
      "text to nothing": `(n) => h("p", null, n % 2 ? "x" : null)`,
      "inner HTML": `(n) => h("p", { dangerouslySetInnerHTML: { __html: "<b>" + n + "</b>" } })`,
      "a component inside it": `(n) => h("p", null, h(Label, { n }))`,
      "an element added and removed": `(n) => h("p", null, "x", n % 2 ? h("b") : null)`,
      "an element replaced by key": `(n) => h("p", null, h("b", { key: n }))`,
      "the order of elements": `(n) => h("p", null, (n % 2 ? ["a", "b", "c"] : ["c", "a", "b"]).map((k) => h("b", { key: k }, k)))`,
      "the order of components": `(n) => h("p", null, (n % 2 ? ["a", "b"] : ["b", "a"]).map((k) => h(Fixed, { key: k })))`,
      "a Suspense fallback": `(n) => h(React.Suspense, { fallback: h("i") }, h(Wait, { on: n % 2 === 1 }))`,
      "an Activity": `(n) => h(React.Activity, { mode: n % 2 ? "hidden" : "visible" }, h("b", null, "x"))`,
      "a portal's content": `(n) => createPortal(h("p", { title: "t" + n }), document.body)`,
      "the page title": `(n) => h("title", null, "title " + n)`,
    };
    for (const [what, view] of Object.entries(CHANGES))
      test(`never unneeded when a rerender changes ${what}`, async ({ page }) => {
        const out = await page.evaluate((view) => {
          const { h, React, createPortal, hit, set, mount, step } = (window as any).kit;
          // Named apart, so that "box" is the box alone.
          const inner = { "data-testid": "inner" };
          const Label = ({ n }: any) => h("b", inner, "label " + n);
          const Fixed = () => h("b", inner, "fixed");
          const never = new Promise(() => {});
          const Wait = ({ on }: any) => (on ? React.use(never) : h("b", inner, "ready"));
          const render = new Function("h", "React", "createPortal", "Label", "Fixed", "Wait", `return ${view}`)(
            h, React, createPortal, Label, Fixed, Wait,
          );
          const Box = () => {
            hit("Box");
            const [n, setN] = React.useState(0);
            set.n = setN;
            return h("section", { "data-testid": "box" }, render(n));
          };
          mount(h(Box));
          return [1, 2, 3].map((n) => {
            const { data, ran } = step(1, () => set.n(n));
            return { ran: ran.Box, box: data.areas.find((a: any) => a.area === "box") };
          });
        }, view);
        expect(out).toEqual(Array(3).fill({ ran: 1, box: { area: "box", renders: 1, unneeded: 0 } }));
      });

    // The same way round for what React updates without changing the screen.
    const NO_CHANGES: Record<string, string> = {
      "an equal style object": `() => h("p", { style: { color: "red" } }, "x")`,
      "a new handler and ref callback": `() => h("button", { onClick() {}, ref() {} }, "x")`,
      "equal inner HTML": `() => h("p", { dangerouslySetInnerHTML: { __html: "<b>x</b>" } })`,
      "new equal elements": `() => h("p", null, [1, 2, 3].map((k) => h("b", { key: k }, k)))`,
      "equal portal content": `() => createPortal(h("p", { title: "t" }), document.body)`,
      "nothing at all": `() => null`,
    };
    for (const [what, view] of Object.entries(NO_CHANGES))
      test(`unneeded when a rerender makes ${what}`, async ({ page }) => {
        const data = await page.evaluate((view) => {
          const { h, React, createPortal, set, mount, step } = (window as any).kit;
          const render = new Function("h", "createPortal", `return ${view}`)(h, createPortal);
          const Box = () => {
            set.n = React.useState(0)[1];
            return render();
          };
          mount(h(Box));
          return step(3, (i: number) => set.n(i + 1)).data;
        }, view);
        expect(data).toMatchObject({ commits: 3, renders: 3, unneeded: 3, mounts: 0 });
      });

    test("one count per call for every kind of component, and none for one that bailed out", async ({ page }) => {
      const out = await page.evaluate(() => {
        const { h, React, hit, set, mount, step } = (window as any).kit;
        const { memo, forwardRef, createContext, useContext, useState } = React;
        const Context = createContext(null);
        const Fn = () => (hit("Fn"), h("i"));
        class Class extends React.Component {
          render() {
            hit("Class");
            return h("i");
          }
        }
        const Forward = forwardRef((_: any, ref: any) => (hit("Forward"), h("i", { ref })));
        const Memo = memo(({ n }: any) => (hit("Memo"), h("i", { title: n })));
        // A compare function gives React two fibers for one component, both marked as having run.
        const Compared = memo(({ n }: any) => (hit("Compared"), h("i", { title: n })), (a: any, b: any) => a.n === b.n);
        const MemoForward = memo(forwardRef(({ n }: any, ref: any) => (hit("MemoForward"), h("i", { ref, title: n }))));
        const Skipped = memo(() => (hit("Skipped"), h("i")));
        const SkippedCompared = memo(() => (hit("Skipped"), h("i")), () => true);
        const Reader = memo(() => (hit("Reader"), h("i", null, (useContext(Context) as any).label)));
        const App = () => {
          hit("App");
          const [n, setN] = useState(0);
          set.n = setN;
          return h(
            Context.Provider,
            { value: { label: "same" } },
            h(Fn), h(Class), h(Forward), h(Memo, { n }), h(Compared, { n }), h(MemoForward, { n }),
            h(Skipped), h(SkippedCompared), h(Reader),
          );
        };
        const before = step(1, () => mount(h(App)));
        return { before, after: step(4, (i: number) => set.n(i + 1)) };
      });
      expect(out.before.data).toMatchObject({ renders: 0, unneeded: 0, mounts: out.before.total });
      expect(out.after.ran).toEqual({ App: 4, Fn: 4, Class: 4, Forward: 4, Memo: 4, Compared: 4, MemoForward: 4, Reader: 4 });
      expect(out.after.data.renders).toBe(out.after.total);
      // App, Memo, Compared and MemoForward changed something; Fn, Class, Forward and Reader did not.
      expect(out.after.data.unneeded).toBe(16);
      expect(out.after.data.mounts).toBe(0);
    });

    test("names a render by its own first element, else the nearest one above with a recorded ID", async ({ page }) => {
      const data = await page.evaluate(() => {
        const { h, React, set, mount, step } = (window as any).kit;
        const Plain = () => h("i");
        const Own = () => h(React.Fragment, null, h(Plain), h("b", { "data-testid": "not-first" }));
        const Named = () => h("div", { "data-testid": "named" }, h(Plain));
        const Outer = () => h(Named); // its first element is Named's
        const Row = ({ id }: any) => h("div", { "data-testid": `row-${id}.example.com` }, h(Plain));
        const App = () => {
          set.n = React.useState(0)[1];
          return h("main", null, h(Plain), h(Outer), h("section", { "data-testid": "orders" }, h(Own), h(Row, { id: 7 })));
        };
        mount(h(App));
        return step(1, () => set.n(1)).data;
      });
      expect(data.areas).toEqual([
        { area: "orders", renders: 4, unneeded: 4 }, // Own, Plain in it, Row, Plain in it
        { area: "named", renders: 3, unneeded: 3 }, // Outer, Named, Plain in it
      ]);
      expect(data.other).toEqual({ renders: 2, unneeded: 2 }); // App, Plain
    });
  });
}

test("several roots and two React copies on one page are counted together", async ({ page }) => {
  const { errors } = await openPage(page, script(reactKit(REACT_19_2, "first")) + script(reactKit({}, "second")));
  const out = await page.evaluate(() => {
    const { first, second } = window as any;
    const counter = first.createRenderCounter({ surface: "web" });
    const tick = (kit: any, key: string) => () => {
      kit.set[key] = kit.React.useState(0)[1];
      return kit.h("p", { "data-testid": key });
    };
    first.mount(first.h(tick(first, "one")));
    first.mount(first.h(tick(first, "two")));
    second.mount(second.h(tick(second, "three")));
    counter.take();
    first.flushSync(() => first.set.one(1));
    first.flushSync(() => first.set.two(1));
    second.flushSync(() => second.set.three(1));
    return { data: counter.take(), ids: [...(window as any).__REACT_DEVTOOLS_GLOBAL_HOOK__.renderers.keys()] };
  });
  expect(errors).toEqual([]);
  expect(out.ids).toEqual([1, 2]);
  expect(out.data[0]).toMatchObject({ commits: 3, renders: 3, unneeded: 3 });
  expect(out.data[0].areas.map((a: any) => a.area).sort()).toEqual(["one", "three", "two"]);
});

const TICKER = `
  const { h, React, set, mount } = kit;
  const Ticker = () => {
    const [n, setN] = React.useState(0);
    set.n = setN;
    return h("p", { "data-testid": "ticker" }, "n " + n);
  };
  mount(h(Ticker));`;
const tick = (page: Page, times = 1) =>
  page.evaluate((times) => {
    const { flushSync, set } = (window as any).kit;
    for (let i = 0; i < times; i++) flushSync(() => set.n((n: number) => n + 1));
  }, times);

test("a hook installed first, as DevTools does it, still gets every commit", async ({ page }) => {
  // DevTools defines the hook with only a getter, so it cannot be assigned over.
  const { errors } = await openPage(page, script(latest) + script(TICKER), {
    initScript: `
      window.seen = [];
      const hook = { renderers: new Map(), supportsFiber: true, inject(r) { hook.renderers.set(7, r); return 7; },
        onCommitFiberRoot(id, root, priority) { window.seen.push([this === hook, id, !!root.current]); } };
      Object.defineProperty(window, "__REACT_DEVTOOLS_GLOBAL_HOOK__", { configurable: false, enumerable: false, get: () => hook });`,
  });
  const out = await page.evaluate(() => {
    const { flushSync, set, createRenderCounter } = (window as any).kit;
    const w = window as any;
    const counter = createRenderCounter({ surface: "desktop" });
    w.seen = [];
    flushSync(() => set.n(1));
    return { seen: w.seen, data: counter.take() };
  });
  expect(errors).toEqual([]);
  expect(out.seen).toEqual([[true, 7, true]]);
  expect(out.data[0]).toMatchObject({ surface: "desktop", commits: 1, renders: 1, unneeded: 0 });
});

test("methods replaced after the stub, wrapping it or not, keep both sides working", async ({ page }) => {
  await openPage(page, script(latest) + script(TICKER));
  const out = await page.evaluate(() => {
    const { flushSync, set, createRenderCounter } = (window as any).kit;
    const hook = (window as any).__REACT_DEVTOOLS_GLOBAL_HOOK__;
    const counter = createRenderCounter({ surface: "web" });
    const seen: string[] = [];
    const run = () => {
      seen.length = 0;
      flushSync(() => set.n((n: number) => n + 1));
      return { seen: [...seen], commits: counter.take()[0]?.commits };
    };
    const first = hook.onCommitFiberRoot;
    hook.onCommitFiberRoot = function (...args: unknown[]) {
      seen.push("wrapper");
      return first.apply(this, args);
    };
    const wrapped = run();
    const second = hook.onCommitFiberRoot;
    hook.onCommitFiberRoot = function (...args: unknown[]) {
      seen.push("outer");
      return second.apply(this, args);
    };
    const twice = run();
    hook.onCommitFiberRoot = () => seen.push("alone");
    const replaced = run();
    hook.onCommitFiberRoot = null;
    const removed = run();
    hook.onCommitFiberRoot = () => {
      throw new Error("another tool's bug");
    };
    return { wrapped, twice, replaced, removed, throwing: run(), after: run() };
  });
  expect(out).toEqual({
    wrapped: { seen: ["wrapper"], commits: 1 },
    twice: { seen: ["outer", "wrapper"], commits: 1 },
    replaced: { seen: ["alone"], commits: 1 },
    removed: { seen: [], commits: 1 },
    throwing: { seen: [], commits: 1 },
    after: { seen: [], commits: 1 },
  });
});

test("react-refresh keeps refreshing, whether it joins the hook before or after the stub", async ({ page }) => {
  // Fast Refresh needs a development React.
  const app = (order: string) =>
    buildSync({
      stdin: {
        contents: `
          ${order}
          import * as React from "react";
          import { createRoot } from "react-dom/client";
          import { flushSync } from "react-dom";
          import * as Refresh from "react-refresh/runtime";
          import { createRenderCounter } from "./src/renders";
          window.joined = joined;
          const h = React.createElement;
          const first = () => h("p", { "data-testid": "label" }, "old");
          const second = () => h("p", { "data-testid": "label" }, "new");
          Refresh.register(first, "Label");
          const root = createRoot(document.body.appendChild(document.createElement("div")));
          flushSync(() => root.render(h(first)));
          window.counter = createRenderCounter({ surface: "web", now: () => 0 });
          window.refresh = () => { Refresh.register(second, "Label"); Refresh.performReactRefresh(); };`,
        resolveDir: packageDir,
      },
      absWorkingDir: packageDir,
      bundle: true,
      format: "iife",
      define: { "process.env.NODE_ENV": '"development"' },
      write: false,
    }).outputFiles[0].text;
  const refreshFirst = `import { joined } from "./test/fixtures/refresh-boot.js"; import "./src/renders-boot";`;
  const stubFirst = `import "./src/renders-boot"; import { joined } from "./test/fixtures/refresh-boot.js";`;
  await openPage(page, "");
  for (const order of [refreshFirst, stubFirst]) {
    await page.goto("https://app.test/");
    await page.addScriptTag({ content: app(order) });
    await expect(page.getByTestId("label")).toHaveText("old");
    await page.evaluate(() => (window as any).refresh());
    await expect(page.getByTestId("label")).toHaveText("new");
    const [data] = await page.evaluate(() => (window as any).counter.take());
    expect(data).toMatchObject({ commits: 1, renders: 1, unneeded: 0 });
  }
});

test("an error in the counter stops counting; the app keeps rendering and nothing is raised", async ({ page }) => {
  const { errors } = await openPage(
    page,
    script(latest) +
      script(`
        const { h, React, set, mount } = kit;
        // React hands an object prop to a custom element without reading it; the counter compares it.
        const trap = () => ({ get inner() { throw new Error("unreadable"); } });
        const App = () => {
          const [n, setN] = React.useState(0);
          set.n = setN;
          return h("main", { "data-testid": "app" }, h("b", null, "n " + n), n === 2 ? h("x-chart", { data: trap() }) : h("x-chart", { data: {} }));
        };
        mount(h(App));`),
  );
  const logged: string[] = [];
  page.on("console", (message) => logged.push(message.text()));
  await init(page, { renders: { surface: "web" }, snapshots: false });
  await expect.poll(() => counting(page)).toBe(1);
  await tick(page, 4);
  await expect(page.locator("b")).toHaveText("n 4");
  expect(await counting(page)).toBe(0);
  await setVisibility(page, "hidden");
  const out = await output(page);
  expectValid(out);
  const sent = rendersOf(out);
  expect(sent).toHaveLength(1);
  // Commit 1 is counted whole; commit 2 failed; 3 and 4 are not seen.
  expect(sent[0].data).toMatchObject({ commits: 2, renders: 1, unneeded: 0, stopped: true });
  expect(errors).toEqual([]);
  expect(logged).toEqual([]);
});

test("the recorder counts from when it starts, and sends one event as the page is hidden", async ({ page }) => {
  const { errors } = await openPage(page, script(latest) + script(TICKER), {}, "/orders/42");
  await tick(page, 3); // before the recorder: not counted
  await init(page, { renders: { surface: "phone_web" }, routeSegments: ["orders"], snapshots: false });
  await expect.poll(() => counting(page)).toBe(1);
  expect(await page.evaluate(() => (window as any).handle.getDiagnostics().adapters)).toContain("renders");
  await tick(page, 4);
  await page.evaluate(() => (window as any).handle.flush());
  expect(rendersOf(await output(page))).toHaveLength(0); // the window is still open
  await setVisibility(page, "hidden");
  await tick(page, 2); // hidden: not counted
  // Sent by hiding the page, not by a flush of the app's.
  await expect.poll(() => page.evaluate(() => (window as any).sink.batches.length)).toBeGreaterThan(0);
  await setVisibility(page, "visible");
  await tick(page, 1);
  await setVisibility(page, "hidden");
  const out = await output(page);
  expectValid(out);
  const sent = rendersOf(out);
  expect(sent).toHaveLength(2);
  expect(sent[0]).toMatchObject({ interaction_id: null, operation_id: null, source: "browser", attribution: "unknown" });
  expect(sent[0].data).toMatchObject({
    surface: "phone_web", route_template: "/orders/:id", commits: 4, renders: 4, unneeded: 0, mounts: 0, stopped: false,
    areas: [{ area: "ticker", renders: 4, unneeded: 0 }], other: { renders: 0, unneeded: 0 },
  });
  expect(sent[1].data).toMatchObject({ commits: 1, renders: 1 });
  expect(errors).toEqual([]);
});

test("each route gets its own event, with its own visible time", async ({ page }) => {
  await openPage(page, script(latest) + script(TICKER), {}, "/orders");
  await init(page, { renders: { surface: "web" }, routeSegments: ["orders", "settings"], snapshots: false });
  await expect.poll(() => counting(page)).toBe(1);
  await tick(page, 2);
  await page.waitForTimeout(300);
  const settingsMs = await page.evaluate(() => {
    const { flushSync, set } = (window as any).kit;
    const from = performance.now();
    history.pushState({}, "", "/settings");
    for (let i = 0; i < 3; i++) flushSync(() => set.n((n: number) => n + 1));
    history.pushState({}, "", "/orders");
    return performance.now() - from;
  });
  await tick(page, 1);
  await setVisibility(page, "hidden");
  const sent = rendersOf(await output(page)).map((e) => e.data);
  expect(sent.map((d) => [d.route_template, d.renders])).toEqual([["/orders", 3], ["/settings", 3]]);
  expect(sent[0].window_ms).toBeGreaterThanOrEqual(300);
  expect(sent[1].window_ms).toBeLessThanOrEqual(settingsMs + 1);
});

test("leaving the page sends the open window over HTTP", async ({ page }) => {
  // A real server: the test runner does not see requests a page makes as it unloads.
  const received: any[] = [];
  const server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => (body += chunk));
    request.on("end", () => {
      if (request.url === "/telemetry/v2/batches") received.push(JSON.parse(body));
      const isScript = request.url === "/sdk.js";
      response.writeHead(200, { "Content-Type": isScript ? "text/javascript" : "text/html" });
      response.end(isScript ? sdkBundle : `<!doctype html><body><script src="/sdk.js"></script>${script(latest)}${script(TICKER)}</body>`);
    });
  });
  await new Promise<void>((done) => server.listen(0, "localhost", done));
  try {
    const origin = `http://localhost:${(server.address() as AddressInfo).port}`;
    await page.goto(`${origin}/`);
    await page.evaluate((endpoint) => {
      const w = window as any;
      w.handle = w.CodepressInteractions.initInteractions({
        endpoint, projectKey: "key", flushIntervalMs: 3_600_000, snapshots: false, renders: { surface: "web" },
      });
    }, `${origin}/telemetry`);
    await expect.poll(() => counting(page)).toBe(1);
    await tick(page, 5);
    expect(received).toHaveLength(0);
    await page.goto(`${origin}/elsewhere`);
    await expect.poll(() => rendersOf({ batches: received }).length).toBe(1);
    expect(rendersOf({ batches: received })[0].data).toMatchObject({ commits: 5, renders: 5 });
    for (const batch of received) expect(validateBatch(batch), JSON.stringify(validateBatch.errors)).toBe(true);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test("with the option off the counter's code is never fetched, nothing listens and nothing is sent", async ({ page }) => {
  // The package's own code splitting, as an app's bundler does it.
  const files = buildSync({
    entryPoints: [resolve(packageDir, "src/index.ts")],
    bundle: true, format: "esm", splitting: true, outdir: "/", write: false, target: "es2022",
  }).outputFiles;
  const run = async (renders: unknown) => {
    const fetched: string[] = [];
    await page.unrouteAll();
    await openPage(page, script(latest) + script(TICKER));
    await page.route("https://app.test/esm/**", (route) => {
      const name = new URL(route.request().url()).pathname.slice("/esm".length);
      fetched.push(name);
      return route.fulfill({ contentType: "text/javascript", body: files.find((file) => file.path === name)!.text });
    });
    await page.evaluate(async (renders) => {
      const { initInteractions } = await import("https://app.test/esm/index.js" as string);
      const w = window as any;
      w.handle = initInteractions({ sink: w.sink, flushIntervalMs: 3_600_000, snapshots: false, ...(renders ? { renders } : {}) });
    }, renders);
    await page.waitForTimeout(200);
    const listeners = await counting(page);
    await tick(page, 3);
    await setVisibility(page, "hidden");
    const adapters = await page.evaluate(() => (window as any).handle.getDiagnostics().adapters);
    return { fetched: fetched.some((name) => name.includes("render-events")), listeners, adapters, sent: rendersOf(await output(page)).length };
  };
  const off = { fetched: false, listeners: 0, sent: 0 };
  expect(await run(undefined)).toMatchObject(off);
  expect(await run({ surface: "toaster" })).toMatchObject(off); // not a surface: off
  const on = await run({ surface: "web" });
  expect(on).toMatchObject({ fetched: true, listeners: 1, sent: 1 });
  expect(on.adapters).toContain("renders");
});

test("without the stub, or with a hook that cannot be joined, there are no counts and no error", async ({ page }) => {
  // React without the boot module.
  const bare = buildSync({
    stdin: { contents: `import * as React from "react"; import { createRoot } from "react-dom/client"; import { flushSync } from "react-dom";
      const App = () => { const [n, setN] = React.useState(0); window.next = () => flushSync(() => setN(n + 1)); return React.createElement("b", null, n); };
      const root = createRoot(document.body.appendChild(document.createElement("div"))); flushSync(() => root.render(React.createElement(App)));`, resolveDir: packageDir },
    bundle: true, format: "iife", define: { "process.env.NODE_ENV": '"production"' }, write: false,
  }).outputFiles[0].text;
  const { errors } = await openPage(page, script(bare));
  await init(page, { renders: { surface: "web" }, snapshots: false });
  await page.waitForTimeout(100);
  await page.evaluate(() => (window as any).next());
  await expect(page.locator("b")).toHaveText("1");
  await setVisibility(page, "hidden");
  expect(rendersOf(await output(page))).toHaveLength(0);

  await page.addInitScript(() => {
    (window as any).__REACT_DEVTOOLS_GLOBAL_HOOK__ = Object.freeze({
      renderers: new Map(), supportsFiber: true, inject: () => 1, onCommitFiberRoot() {},
    });
  });
  await page.unrouteAll();
  const frozen = await openPage(page, script(latest) + script(TICKER));
  await init(page, { renders: { surface: "web" }, snapshots: false });
  await page.waitForTimeout(100);
  await tick(page, 2);
  await expect(page.getByTestId("ticker")).toHaveText("n 2");
  await setVisibility(page, "hidden");
  expect(rendersOf(await output(page))).toHaveLength(0);
  expect([...errors, ...frozen.errors]).toEqual([]);
});
