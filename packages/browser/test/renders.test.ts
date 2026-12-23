/**
 * The render counter's limits and the recorder's timing, with hand-made fibers
 * and a clock the tests move. Real React builds are in e2e/renders.spec.ts.
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import Ajv2020 from "ajv/dist/2020";
import addFormats from "ajv-formats";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createMemorySink,
  initInteractions,
  type InteractionHandle,
  type InteractionOptions,
  type PerfRendersData,
} from "../src/index";
import { createRenderCounter, type RenderCounterOptions } from "../src/renders";

const ajv = new Ajv2020({ strict: true, allErrors: true });
addFormats(ajv);
const validateBatch = ajv.compile(
  JSON.parse(readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "../../../protocol/v2-batch.schema.json"), "utf8")),
);

// Minutes of fake time and 30,000 fibers take a second here, and longer on a busy machine.
vi.setConfig({ testTimeout: 30_000 });

const KEY = Symbol.for("@codepress/interactions-browser/renders");
const host = globalThis as any;
const hook = () => host.__REACT_DEVTOOLS_GLOBAL_HOOK__;
const listeners = (): number => hook()[KEY].size;

const FN = 0;
const ROOT = 3;
const HOST = 5;
interface Shape {
  tag: number;
  props?: Record<string, unknown>;
  children?: Shape[];
}
const fiber = ({ tag, props = {}, children = [] }: Shape, alternate: any = null): any => {
  const made: any = {
    tag, alternate, flags: tag === FN ? 1 : 0, index: 0, child: null, sibling: null, memoizedState: null,
    // A props object of its own for each fiber, as every render makes one.
    memoizedProps: Object.defineProperties({}, Object.getOwnPropertyDescriptors(props)), stateNode: tag === HOST ? (props.element ?? {}) : null,
  };
  let previous: any = null;
  let old = alternate?.child ?? null;
  children.forEach((child, index) => {
    const next = fiber(child, old);
    next.index = index;
    old = old?.sibling ?? null;
    if (previous) previous.sibling = next;
    else made.child = next;
    previous = next;
  });
  return made;
};
/** Commits `after` over `before` (default: the same shape, so nothing changed). */
const commit = (after: Shape[], before: Shape[] = after): void => {
  const old = fiber({ tag: ROOT, children: before });
  hook().onCommitFiberRoot(1, { current: fiber({ tag: ROOT, children: after }, old) });
};
/** `count` components in an element with this test ID. */
const part = (testId: string | null, count = 1, title = "same"): Shape => ({
  tag: HOST,
  props: testId === null ? {} : { "data-testid": testId },
  children: Array.from({ length: count }, () => ({ tag: FN, children: [{ tag: HOST, props: { title } }] })),
});

beforeEach(async () => {
  delete host.__REACT_DEVTOOLS_GLOBAL_HOOK__;
  vi.resetModules();
  await import("../src/renders-boot" as string); // it exports nothing, so to TypeScript it is no module
});

describe("counter", () => {
  let at = 0;
  /** What each look at the clock costs, so a commit's walk takes this long. */
  let cost = 0;
  const start = (options: Partial<RenderCounterOptions> = {}) => {
    at = 0;
    cost = 0;
    return createRenderCounter({
      surface: "web",
      now: () => {
        const now = at;
        at += cost;
        return now;
      },
      ...options,
    })!;
  };
  const costly = (ms: number, run: () => void) => {
    cost = ms;
    run();
    cost = 0;
  };

  it("stops for the session once the walk passes 1% of visible time, and says so in its last event", () => {
    const counter = start({ route: "/orders" });
    at = 100_000;
    costly(10, () => {
      for (let i = 0; i < 100; i++) commit([part("list")]);
    });
    // 1,000 ms of walking in 101,000 ms: under 1%.
    expect(counter.counting).toBe(true);
    expect(counter.take()[0]).toMatchObject({ commits: 100, walk_ms: 1000, stopped: false });
    costly(100, () => commit([part("list")]));
    expect(counter.counting).toBe(false);
    expect(listeners()).toBe(0);
    const stoppedAt = at;
    at += 30_000;
    commit([part("list")]);
    const last = counter.take();
    expect(last).toHaveLength(1);
    expect(last[0]).toMatchObject({ commits: 1, renders: 1, walk_ms: 100, stopped: true });
    // Only the time up to the stop, not the 30 s after it.
    expect(last[0].window_ms).toBeLessThanOrEqual(stoppedAt - 101_000);
    at += 60_000;
    commit([part("list")]);
    expect(counter.take()).toEqual([]);
  });

  it("lets the first seconds go over 1%, up to what 10 s would allow", () => {
    const counter = start();
    at = 500;
    costly(30, () => {
      for (let i = 0; i < 3; i++) commit([part("list")]);
    });
    expect(counter.counting).toBe(true); // 90 ms in under a second
    costly(30, () => commit([part("list")]));
    expect(counter.counting).toBe(false); // 120 ms
  });

  it("does not count hidden time or hidden commits, and hidden time earns no budget", () => {
    const counter = start();
    at = 5_000;
    commit([part("list")]);
    counter.setVisible(false);
    at = 900_000;
    commit([part("list")]);
    counter.setVisible(true);
    at = 906_000;
    commit([part("list")]);
    expect(counter.take()[0]).toMatchObject({ window_ms: 11_000, commits: 2, renders: 2 });
    costly(120, () => commit([part("list")])); // over 1% of 11 s, far under 1% of 906 s
    expect(counter.counting).toBe(false);
  });

  it("keeps routes apart; only the route it stopped on says stopped, last", () => {
    const counter = start({ route: "/a" });
    at = 1_000;
    commit([part("list")]);
    counter.setRoute("/b");
    at = 3_000;
    commit([part("list", 2)]);
    counter.setRoute("/a");
    costly(200, () => commit([part("list")]));
    counter.setRoute("/c");
    const out = counter.take();
    expect(out.map((d) => [d.route_template, d.renders, d.stopped])).toEqual([["/b", 2, false], ["/a", 2, true]]);
    expect(out[0].window_ms).toBe(2_000);
  });

  it("folds routes past 20 into the unknown route and refuses an unsafe template", () => {
    const counter = start({ route: "/r0" });
    for (let i = 0; i < 30; i++) {
      counter.setRoute(`/r${i}`);
      commit([part("list")]);
    }
    counter.setRoute("/orders?customer=acme");
    commit([part("list")]);
    const out = counter.take();
    expect(out).toHaveLength(21);
    expect(out.find((d) => d.route_template === null)?.renders).toBe(11);
  });

  it("sends at most 20 areas, most unneeded first, and the sums hold", () => {
    const counter = start();
    const names = Array.from({ length: 25 }, (_, i) => `part-${String.fromCharCode(97 + i)}`);
    commit([...names.map((name, i) => part(name, i + 1)), part(null, 4)]);
    commit([part("busy", 40, "new")], [part("busy", 40, "old")]);
    const [data] = counter.take();
    expect(data.areas).toHaveLength(20);
    expect(data.areas[0]).toEqual({ area: "part-y", renders: 25, unneeded: 25 });
    const order = data.areas.map((a) => a.unneeded);
    expect(order).toEqual([...order].sort((a, b) => b - a));
    expect(new Set(data.areas.map((a) => a.area)).size).toBe(20);
    const sum = (key: "renders" | "unneeded") => data.areas.reduce((n, a) => n + a[key], data.other[key]);
    expect(data.renders).toBe(325 + 4 + 40);
    expect(data.unneeded).toBe(325 + 4);
    expect([sum("renders"), sum("unneeded")]).toEqual([data.renders, data.unneeded]);
  });

  it("stops looking at 20,000 fibers in a commit and calls nothing above the rest unneeded", () => {
    const counter = start();
    commit([{ tag: FN, children: [part("huge", 30_000)] }]);
    const [data] = counter.take();
    expect(data.renders).toBeGreaterThan(9_000);
    expect(data.renders).toBeLessThanOrEqual(20_000);
    // The component around them, and the one the walk stopped in: not known, so not unneeded.
    expect(data.renders - data.unneeded).toBe(2);
    // The same for what is mounted.
    commit([part("huge", 30_000)], []);
    expect(counter.take()[0].mounts).toBeLessThanOrEqual(20_000);
  });

  it("is null without the boot module", () => {
    delete host.__REACT_DEVTOOLS_GLOBAL_HOOK__;
    expect(createRenderCounter({ surface: "web" })).toBeNull();
  });

  it("asks the test ID filter once per element, and treats a throw as a drop", () => {
    const asked: string[] = [];
    const counter = start({
      testId: (value) => {
        asked.push(value);
        if (value === "bad") throw new Error("no");
        return value.toUpperCase();
      },
    });
    const list = part("list", 3);
    list.props!.element = {};
    const bad = part("bad");
    bad.props!.element = {};
    commit([list, bad]);
    commit([list, bad]);
    const [data] = counter.take();
    expect(data.areas).toEqual([{ area: "LIST", renders: 6, unneeded: 6 }]);
    expect(data.other).toEqual({ renders: 2, unneeded: 2 });
    expect(asked).toEqual(["list", "bad"]);
  });
});

describe("recorder", () => {
  let handles: InteractionHandle[] = [];
  const start = async (options: Partial<InteractionOptions> = {}) => {
    const sink = createMemorySink();
    const handle = initInteractions({ sink, snapshots: false, renders: { surface: "web" }, ...options });
    handles.push(handle);
    // The counter's code loads in the background.
    await import("../src/render-events");
    await vi.dynamicImportSettled();
    const sent = () => sink.batches.flatMap((batch) => batch.events).filter((e) => e.type === "perf.renders") as any[];
    return { handle, sink, sent };
  };
  const visibility = (state: "hidden" | "visible") => {
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
    document.dispatchEvent(new Event("visibilitychange"));
  };
  /** Moves the clock, with one commit a second. */
  const seconds = async (count: number, busy = true) => {
    for (let i = 0; i < count; i++) {
      if (busy) commit([part("list")]);
      await vi.advanceTimersByTimeAsync(1000);
    }
  };

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date", "performance"] });
    history.replaceState({}, "", "/");
  });
  afterEach(() => {
    handles.forEach((handle) => handle.shutdown());
    handles = [];
    delete (document as any).visibilityState;
    vi.useRealTimers();
  });
  const valid = (sink: ReturnType<typeof createMemorySink>) => {
    for (const batch of sink.batches) expect(validateBatch(batch), JSON.stringify(validateBatch.errors)).toBe(true);
  };

  it("makes one event a minute, and with nothing else to send holds them five minutes", async () => {
    const { sink, sent } = await start();
    await seconds(355);
    expect(sink.batches).toHaveLength(0);
    await seconds(15);
    expect(sink.batches).toHaveLength(1);
    const events = sent();
    expect(events.length).toBeGreaterThanOrEqual(5);
    expect(events.length).toBeLessThanOrEqual(6);
    for (const event of events) {
      expect(event.data.window_ms).toBeGreaterThanOrEqual(60_000);
      expect(event.data.window_ms).toBeLessThanOrEqual(65_000);
      expect(event.data.renders).toBeGreaterThanOrEqual(59);
    }
    // Each says when its window ended, not when it was sent.
    const times = events.map((e) => Date.parse(e.occurred_at));
    for (let i = 1; i < times.length; i++) expect(times[i] - times[i - 1]).toBeGreaterThanOrEqual(60_000);
    valid(sink);
  });

  it("travels with a batch that is going out anyway", async () => {
    const { handle, sink, sent } = await start();
    await seconds(30);
    handle.runAction("save", () => {});
    await seconds(10);
    expect(sink.batches).toHaveLength(1); // the action's
    expect(sent()).toHaveLength(0); // the window is still open
    await seconds(30);
    expect(sink.batches).toHaveLength(1);
    handle.runAction("save", () => {});
    await seconds(5);
    expect(sink.batches).toHaveLength(2);
    expect(sink.batches[1].events.map((e) => e.type)).toEqual(["interaction.started", "perf.renders"]);
    expect(sent()).toHaveLength(1);
    valid(sink);
  });

  it("sends nothing at all when nothing rendered", async () => {
    const { sink } = await start();
    await seconds(300, false);
    for (let i = 0; i < 300; i++) commit([{ tag: HOST }]); // React also commits when no component ran
    await seconds(400, false);
    visibility("hidden");
    await vi.advanceTimersByTimeAsync(10_000);
    expect(sink.batches).toHaveLength(0);
  });

  it("ends the window and sends it as the page is hidden; an app's own flush only sends finished windows", async () => {
    const { handle, sink, sent } = await start();
    await seconds(10);
    await handle.flush();
    expect(sink.batches).toHaveLength(0);
    visibility("hidden");
    await vi.advanceTimersByTimeAsync(0);
    expect(sent()).toHaveLength(1);
    expect(sent()[0].data).toMatchObject({ window_ms: 10_000, commits: 10, stopped: false });
    await seconds(600); // hidden: nothing is counted
    visibility("visible");
    await seconds(62);
    expect(sent()).toHaveLength(1);
    await handle.flush();
    expect(sent()).toHaveLength(2);
    expect(sent()[1].data.window_ms).toBeLessThanOrEqual(65_000);
    valid(sink);
  });

  it("sends the event that says counting stopped, and no other after it", async () => {
    const { sink, sent } = await start();
    await seconds(5);
    // An unreadable prop: the walk throws.
    const broken = part("list");
    broken.props = { "data-testid": "list", get title() { throw new Error("unreadable"); } };
    expect(() => commit([broken])).not.toThrow();
    expect(listeners()).toBe(0);
    await seconds(400);
    visibility("hidden");
    await vi.advanceTimersByTimeAsync(0);
    expect(sent().map((e) => [e.data.stopped, e.data.commits, e.data.window_ms])).toEqual([[true, 6, 5000]]);
    valid(sink);
  });

  it("names nothing inside an excluded subtree, outside the observed root, or dropped by the filter", async () => {
    document.body.innerHTML = `
      <main><p id="plain"></p><section data-interactions-exclude id="private"><p id="inside"></p></section></main><aside id="outside"></aside>`;
    const at = (id: string, element: string) => {
      const shape = part(id);
      shape.props!.element = document.getElementById(element);
      return shape;
    };
    const { handle, sink, sent } = await start({
      root: document.querySelector("main")!,
      testId: (value) => (value.startsWith("acme") ? null : value),
    });
    commit([at("plain", "plain"), at("private", "private"), at("inside", "inside"), at("outside", "outside"), at("acme-row", "plain")]);
    visibility("hidden");
    await handle.flush();
    expect(sent()[0].data.areas.map((a: any) => a.area).sort()).toEqual(["plain", "private"]);
    expect(sent()[0].data.other).toEqual({ renders: 3, unneeded: 3 }); // counted all the same
    expect(JSON.stringify(sink.batches)).not.toMatch(/acme|inside|outside/);
  });

  it("stops listening on shutdown, also when that comes before the code has loaded", async () => {
    const { handle } = await start();
    expect(listeners()).toBe(1);
    handle.shutdown();
    expect(listeners()).toBe(0);
    const early = initInteractions({ sink: createMemorySink(), snapshots: false, renders: { surface: "web" } });
    early.shutdown();
    await vi.dynamicImportSettled();
    expect(listeners()).toBe(0);
  });

  describe("recordRenders", () => {
    const counts: PerfRendersData = {
      window_ms: 60_000, surface: "phone_shell", route_template: "/inbox", commits: 9, renders: 12, unneeded: 7, mounts: 3,
      walk_ms: 1.23, stopped: false, areas: [{ area: "inbox-list", renders: 10, unneeded: 6 }], other: { renders: 2, unneeded: 1 },
    };

    it("sends counts taken outside the page as they are", async () => {
      const { handle, sink, sent } = await start({ renders: { surface: "phone_web" } });
      handle.recordRenders(counts);
      await vi.advanceTimersByTimeAsync(20_000);
      expect(sink.batches).toHaveLength(0); // waits like the page's own
      await handle.flush();
      expect(sent()[0].data).toEqual({ ...counts, walk_ms: 1.2 });
      valid(sink);
    });

    it("takes counts handed over before the counter's code has loaded, and works without the boot module", async () => {
      delete host.__REACT_DEVTOOLS_GLOBAL_HOOK__;
      const sink = createMemorySink();
      const handle = initInteractions({ sink, snapshots: false, renders: { surface: "phone_web" } });
      handles.push(handle);
      handle.recordRenders(counts);
      await vi.dynamicImportSettled();
      await handle.flush();
      expect(sink.batches[0].events.map((e) => e.type)).toEqual(["perf.renders"]);
    });

    it("cuts, filters and adds up again whatever does not fit the protocol", async () => {
      const { handle, sink, sent } = await start();
      handle.recordRenders({
        window_ms: 1e12, surface: "phone_shell", route_template: "/inbox?user=jane", commits: 5e9, renders: 1, unneeded: 99, mounts: 1.7,
        walk_ms: -4, stopped: "yes" as any,
        areas: [
          { area: "list", renders: 9e8, unneeded: 9e9 },
          { area: "list", renders: 9e8, unneeded: 5 },
          { area: "row-acme.example.com", renders: 4, unneeded: 4 },
          { area: "<b>Jane</b>", renders: 4, unneeded: NaN },
          null as any,
        ],
        other: { renders: Infinity, unneeded: -1 },
      });
      await handle.flush();
      valid(sink);
      const { data } = sent()[0];
      expect(data).toEqual({
        window_ms: 86_400_000, surface: "phone_shell", route_template: null, commits: 1e9, renders: 1e9, unneeded: 9e8 + 5, mounts: 1,
        walk_ms: 0, stopped: false, areas: [{ area: "list", renders: 1e9, unneeded: 9e8 + 5 }], other: { renders: 0, unneeded: 0 },
      });
      expect(JSON.stringify(sink.batches)).not.toMatch(/acme|jane/i);
    });

    it("ignores what is not counts, zero counts, and everything with the option off", async () => {
      const on = await start();
      for (const bad of [null, undefined, "x", 5, {}, { ...counts, surface: "tv" }, { surface: "web" }, { ...counts, mounts: 0, areas: "x", other: null }])
        expect(() => on.handle.recordRenders(bad as any)).not.toThrow();
      await on.handle.flush();
      expect(on.sink.batches).toHaveLength(0);
      on.handle.shutdown();
      const off = await start({ renders: undefined });
      off.handle.recordRenders(counts);
      commit([part("list")]);
      visibility("hidden");
      await off.handle.flush();
      expect(listeners()).toBe(0);
      expect(off.sink.batches).toHaveLength(0);
      initInteractions({ enabled: false }).recordRenders(counts);
    });
  });
});
