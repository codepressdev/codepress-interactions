/**
 * Experience primitives (1.6.0): the focused / populated / dirty /
 * outside_visual_viewport state bits, the dirty field tracker, the continuity
 * record, sub-settle churn, and the four checks derived from them.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ANCHOR_TTL_MS,
  CONTINUITY_KEY,
  ContinuityStore,
  EXIT_TTL_MS,
  MAX_ANCHORS,
  MAX_STORED_BYTES,
} from "../src/continuity";
import { checkEvents, checkSnapshot, experienceEventFindings, type SnapshotBody } from "../src/detect/index";
import { resolveOptions } from "../src/detect/types";
import {
  DirtyTracker,
  activeOccluded,
  experienceBits,
  experienceContext,
  outsideVisual,
  populated,
  privateField,
  visualBand,
} from "../src/experience";
import { Churn, TRANSIENT_MAX_MS } from "../src/follow";
import { FLAGS, HIT_POINTS, POSITIONS, STATE } from "../src/format";
import { createMemorySink, initInteractions } from "../src/index";
import { walkSnapshot } from "../src/snapshot";
import { INTERACTIVE } from "../src/snapshot";

// Node 25+ defines its own `localStorage` global (undefined without --localstorage-file), hiding jsdom's.
if (typeof localStorage === "undefined") {
  const own = (globalThis as unknown as { jsdom?: { window: Window } }).jsdom?.window.localStorage;
  if (own) Object.defineProperty(globalThis, "localStorage", { configurable: true, get: () => own });
}

const walk = async (dirty?: (element: Element) => boolean) =>
  (await walkSnapshot({
    root: document.documentElement,
    maxElements: 50000,
    maxSliceMs: 1000,
    ignoreSelector: "",
    routeTemplate: "/",
    shouldAbort: () => false,
    dirty,
  }))!.body;

const bitsOf = (body: SnapshotBody) => {
  const out: Record<string, number> = {};
  body.state?.element.forEach((row, i) => {
    const id = body.elements.test_id[row];
    if (id >= 0) out[body.dictionaries.test_id[id]] = body.state!.bits[i];
  });
  return out;
};

const byId = (id: string) => document.querySelector(`[data-testid="${id}"]`)!;

/** A fake Visual Viewport API whose height and top a test sets. */
function fakeVisualViewport(height: number, offsetTop = 0) {
  const target = new EventTarget() as EventTarget & Record<string, number>;
  Object.assign(target, { width: 1024, height, offsetTop, offsetLeft: 0, scale: 1, pageTop: offsetTop, pageLeft: 0 });
  Object.defineProperty(window, "visualViewport", { configurable: true, get: () => target });
  return target;
}

beforeEach(() => {
  document.body.innerHTML = "";
  history.replaceState(null, "", "/");
  localStorage.clear();
  sessionStorage.clear();
});

afterEach(() => {
  delete (window as { visualViewport?: unknown }).visualViewport;
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("experience state bits", () => {
  it("sets focused, populated and dirty on a field the user typed in, and none on private fields", async () => {
    document.body.innerHTML = `
      <textarea data-testid="note"></textarea>
      <input data-testid="name" value="">
      <select data-testid="size"><option>S</option><option>M</option></select>
      <select data-testid="color"><option>red</option><option selected>blue</option></select>
      <div contenteditable="true" data-testid="rich"><p>Hi</p></div>
      <input type="password" data-testid="pw" value="secret">
      <input autocomplete="one-time-code" data-testid="otp" value="123456">
      <input autocomplete="cc-number" data-testid="card" value="4111">
      <input type="hidden" data-testid="hid" value="x">
      <div data-interactions-exclude><input data-testid="excluded" value="x"></div>`;
    const note = byId("note") as HTMLTextAreaElement;
    note.value = "Leave at the door";
    (byId("size") as HTMLSelectElement).selectedIndex = 1;
    note.focus();
    const dirty = new Set<Element>([note, byId("pw"), byId("otp"), byId("excluded")]);
    const body = await walk((element) => dirty.has(element));
    const bits = bitsOf(body);
    expect(bits.note).toBe(STATE.focused | STATE.populated | STATE.dirty);
    expect(bits.name).toBeUndefined();
    expect(bits.size).toBe(STATE.populated);
    // A select on its default option holds nothing the user chose.
    expect(bits.color).toBeUndefined();
    expect(bits.rich).toBe(STATE.populated);
    for (const id of ["pw", "otp", "card", "hid", "excluded"]) expect(bits[id], id).toBeUndefined();
    expect(body.legend.state).toEqual(STATE);
  });

  it("private fields are recognised by type, autocomplete and exclusion", () => {
    document.body.innerHTML = `
      <input type="password" id="a"><input type="file" id="b"><input autocomplete="shipping one-time-code" id="c">
      <input autocomplete="cc-exp" id="d"><div data-interactions-exclude><textarea id="e"></textarea></div><input id="f">`;
    for (const id of ["a", "b", "c", "d", "e"]) expect(privateField(document.getElementById(id)!), id).toBe(true);
    expect(privateField(document.getElementById("f")!)).toBe(false);
    (document.getElementById("a") as HTMLInputElement).value = "x";
    expect(populated(document.getElementById("a")!)).toBe(false);
  });

  it("outside_visual_viewport: at least half in the layout viewport, less than half in the visual one", () => {
    const band = { top: 0, bottom: 400, layoutHeight: 800 };
    expect(outsideVisual(600, 40, band)).toBe(true);
    expect(outsideVisual(390, 40, band)).toBe(true);
    expect(outsideVisual(370, 40, band)).toBe(false);
    expect(outsideVisual(100, 40, band)).toBe(false);
    // Scrolled out of the layout viewport: off screen, not hidden by the visual viewport.
    expect(outsideVisual(900, 40, band)).toBe(false);
    expect(outsideVisual(600, 40, null)).toBe(false);
  });

  it("the visual viewport band is null without the API or when it is the whole layout viewport", () => {
    expect(visualBand()).toBeNull();
    const height = document.documentElement.clientHeight || window.innerHeight;
    fakeVisualViewport(height);
    expect(visualBand()).toBeNull();
    fakeVisualViewport(height / 2, 10);
    expect(visualBand()).toEqual({ top: 10, bottom: 10 + height / 2, layoutHeight: height });
  });

  it("experienceBits marks an interactive, visible element hidden by the visual viewport", () => {
    document.body.innerHTML = `<input data-testid="f">`;
    const input = byId("f");
    const ctx = { active: input, band: { top: 0, bottom: 400, layoutHeight: 800 } };
    expect(experienceBits(input, 600, 40, true, true, ctx)).toBe(STATE.focused | STATE.outside_visual_viewport);
    expect(experienceBits(input, 600, 40, true, false, ctx)).toBe(STATE.focused);
    expect(experienceBits(input, 100, 40, true, true, { ...ctx, active: null })).toBe(0);
    expect(experienceContext().active).toBeNull();
  });

  it("the snapshot viewport records the visual viewport's size as integers and its top", async () => {
    fakeVisualViewport(412.6, 3.456);
    const body = await walk();
    expect(body.viewport.visual_width).toBe(1024);
    expect(body.viewport.visual_height).toBe(413);
    expect(body.viewport.visual_offset_top).toBe(3.46);
    delete (window as { visualViewport?: unknown }).visualViewport;
    const plain = await walk();
    expect("visual_height" in plain.viewport).toBe(false);
  });

  it("activeOccluded is false without focus, without layout, or for a focused field in view", () => {
    document.body.innerHTML = `<input id="f">`;
    expect(activeOccluded(INTERACTIVE)).toBe(false);
    (document.getElementById("f") as HTMLInputElement).focus();
    // jsdom has no layout: an element with no box is never called occluded.
    expect(activeOccluded(INTERACTIVE)).toBe(false);
  });
});

describe("dirty field tracker", () => {
  const changes: [string, boolean][] = [];
  let tracker: DirtyTracker;
  const type = (field: Element, inputType = "insertText") =>
    field.dispatchEvent(new InputEvent("input", { bubbles: true, inputType }));

  beforeEach(() => {
    changes.length = 0;
    tracker = new DirtyTracker({
      root: document.documentElement,
      changed: (field, dirty) => changes.push([field.id, dirty]),
      acceptUntrusted: true,
    });
    tracker.start();
  });
  afterEach(() => tracker.stop());

  it("marks a field on input and clears it on submit, Enter, and deleting to empty", () => {
    document.body.innerHTML = `<form id="form"><textarea id="a"></textarea></form><input id="b"><input id="c"><input type="password" id="pw">`;
    const a = document.getElementById("a") as HTMLTextAreaElement;
    const b = document.getElementById("b") as HTMLInputElement;
    const c = document.getElementById("c") as HTMLInputElement;
    a.value = "draft";
    type(a);
    b.value = "hello";
    type(b);
    c.value = "x";
    type(c);
    expect(tracker.has(a) && tracker.has(b) && tracker.has(c)).toBe(true);
    document.getElementById("form")!.dispatchEvent(new Event("submit", { bubbles: true }));
    expect(tracker.has(a)).toBe(false);
    b.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(tracker.has(b)).toBe(false);
    // Deleting one character of several leaves it dirty; deleting to empty clears it.
    c.value = "";
    type(c, "deleteContentBackward");
    expect(tracker.has(c)).toBe(false);
    const pw = document.getElementById("pw") as HTMLInputElement;
    pw.value = "secret";
    type(pw);
    expect(tracker.has(pw)).toBe(false);
    expect(changes).toEqual([["a", true], ["b", true], ["c", true], ["a", false], ["b", false], ["c", false]]);
  });

  it("Shift+Enter in a textarea keeps it dirty; a line break input re-marks a field cleared by Enter", () => {
    document.body.innerHTML = `<textarea id="a"></textarea>`;
    const a = document.getElementById("a") as HTMLTextAreaElement;
    a.value = "line";
    type(a);
    a.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", shiftKey: true, bubbles: true }));
    expect(tracker.has(a)).toBe(true);
    a.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(tracker.has(a)).toBe(false);
    a.value = "line\n";
    type(a, "insertLineBreak");
    expect(tracker.has(a)).toBe(true);
  });

  it("ignores script-dispatched input unless told otherwise", () => {
    const strict = new DirtyTracker({ root: document.documentElement, changed: () => {} });
    strict.start();
    document.body.innerHTML = `<input id="x">`;
    const x = document.getElementById("x") as HTMLInputElement;
    x.value = "y";
    type(x);
    expect(strict.has(x)).toBe(false);
    strict.stop();
  });
});

describe("continuity record", () => {
  it("keeps at most 16 anchors for 30 minutes, under 4 KB, with no text", () => {
    let t = 1_000_000;
    const store = new ContinuityStore(() => t);
    for (let i = 0; i < 20; i++) store.upsert(`/route/${i}`, `field-${"x".repeat(100)}-${i}`);
    expect(store.anchors()).toHaveLength(MAX_ANCHORS);
    expect(store.anchors()[0].routeTemplate).toBe("/route/4");
    const raw = localStorage.getItem(CONTINUITY_KEY)!;
    expect(raw.length).toBeLessThanOrEqual(MAX_STORED_BYTES);
    t += ANCHOR_TTL_MS + 1;
    store.upsert("/a", "note");
    expect(store.anchors().map((a) => a.controlId)).toEqual(["note"]);
    // A new page load reads what the last one left.
    expect(new ContinuityStore(() => t).anchorsFor("/a")).toHaveLength(1);
    store.remove("/a", "note");
    expect(new ContinuityStore(() => t).anchors()).toEqual([]);
  });

  it("the exit envelope is read once, within 2 minutes, and its path is compared by digest only", () => {
    let t = 5_000_000;
    const left = new ContinuityStore(() => t);
    left.writeExit({ routeTemplate: "/orders/:id", path: "/orders/8f14e45f", exitReason: "restart", triggerControlId: null }, true);
    const raw = localStorage.getItem(CONTINUITY_KEY)!;
    expect(raw).not.toContain("8f14e45f");
    t += 1000;
    const next = new ContinuityStore(() => t);
    const taken = next.takeExit();
    expect(taken.envelope).toMatchObject({ routeTemplate: "/orders/:id", exitReason: "restart" });
    expect(taken.samePath("/orders/8f14e45f/")).toBe(true);
    expect(taken.samePath("/")).toBe(false);
    // Deleted on that read.
    expect(new ContinuityStore(() => t).takeExit().envelope).toBeNull();
    // Older than 2 minutes: expired, and deleted too.
    left.writeExit({ routeTemplate: "/orders/:id", path: "/orders/1", exitReason: "pagehide", triggerControlId: "reload" }, true);
    t += EXIT_TTL_MS + 1;
    const late = new ContinuityStore(() => t).takeExit();
    expect(late).toMatchObject({ envelope: null, expired: true });
    expect(new ContinuityStore(() => t).takeExit()).toMatchObject({ envelope: null, expired: false });
  });

  it("a restart reason sticks over later exits of the same page; another tab's plain exit is not read", () => {
    const store = new ContinuityStore();
    store.writeExit({ routeTemplate: "/a", path: "/a", exitReason: "restart", triggerControlId: null }, true);
    store.writeExit({ routeTemplate: "/a", path: "/a", exitReason: "pagehide", triggerControlId: null }, true);
    expect(new ContinuityStore().takeExit().envelope?.exitReason).toBe("restart");
    store.writeExit({ routeTemplate: "/a", path: "/a", exitReason: "hidden", triggerControlId: null }, true);
    sessionStorage.clear();
    expect(new ContinuityStore().takeExit().envelope).toBeNull();
  });

  it.each([
    ["SecurityError", "getter"],
    ["QuotaExceededError", "setItem"],
    ["SecurityError", "getItem"],
  ])("storage throwing %s (%s) degrades to memory without throwing", (name, where) => {
    const error = () => {
      throw new DOMException("blocked", name);
    };
    if (where === "getter") {
      vi.spyOn(window, "localStorage", "get").mockImplementation(error);
      vi.spyOn(window, "sessionStorage", "get").mockImplementation(error);
    } else vi.spyOn(Storage.prototype, where as "setItem" | "getItem").mockImplementation(error);
    const store = new ContinuityStore();
    expect(() => {
      store.upsert("/a", "note");
      store.writeExit({ routeTemplate: "/a", path: "/a", exitReason: "pagehide", triggerControlId: null }, true);
      store.takeExit();
      store.clearExit();
      store.remove("/a", "note");
    }).not.toThrow();
    store.upsert("/b", "note");
    expect(store.anchorsFor("/b")).toHaveLength(1);
  });
});

describe("churn", () => {
  const added = (node: Element) => [{ type: "childList", addedNodes: [node], removedNodes: [] }] as unknown as MutationRecord[];
  const removed = (node: Element) => [{ type: "childList", addedNodes: [], removedNodes: [node] }] as unknown as MutationRecord[];
  const attribute = (target: Element, name: string, oldValue: string | null) =>
    [{ type: "attributes", target, attributeName: name, oldValue, addedNodes: [], removedNodes: [] }] as unknown as MutationRecord[];

  it("measures a skeleton shown 80-1500 ms and the subtree that came and went", () => {
    const churn = new Churn();
    const skeleton = document.createElement("div");
    skeleton.setAttribute("data-skeleton", "");
    document.body.append(skeleton);
    churn.records(added(skeleton), 1000);
    expect(churn.holdMs(1100)).toBe(TRANSIENT_MAX_MS - 100);
    skeleton.remove();
    churn.records(removed(skeleton), 1300);
    expect(churn.holdMs(1300)).toBe(0);
    // jsdom has no layout, so the subtree never counted as rendered.
    expect(churn.summary()).toEqual({ transient_busy_ms: 300, transient_mount_count: 0, state_oscillations: 0 });
  });

  it("does not count indicators shown under 80 ms or over 1500 ms, and follows aria-busy and classes", () => {
    const churn = new Churn();
    const quick = document.createElement("div");
    quick.className = "animate-pulse";
    document.body.append(quick);
    churn.records(added(quick), 0);
    quick.remove();
    churn.records(removed(quick), 50);
    const panel = document.createElement("section");
    document.body.append(panel);
    panel.setAttribute("aria-busy", "true");
    churn.records(attribute(panel, "aria-busy", null), 100);
    panel.setAttribute("aria-busy", "false");
    churn.records(attribute(panel, "aria-busy", "true"), 2100);
    expect(churn.summary().transient_busy_ms).toBe(0);
    panel.setAttribute("aria-busy", "true");
    churn.records(attribute(panel, "aria-busy", "false"), 3000);
    panel.setAttribute("aria-busy", "false");
    churn.records(attribute(panel, "aria-busy", "true"), 3400);
    expect(churn.summary().transient_busy_ms).toBe(400);
  });

  it("counts an element whose state changed more than once as an oscillation", () => {
    const churn = new Churn();
    document.body.innerHTML = `<button id="a" aria-expanded="false"></button><button id="b" aria-pressed="false"></button>`;
    const a = document.getElementById("a")!;
    const b = document.getElementById("b")!;
    a.setAttribute("aria-expanded", "true");
    b.setAttribute("aria-pressed", "true");
    churn.records([...attribute(a, "aria-expanded", "false"), ...attribute(b, "aria-pressed", "false")], 0);
    a.setAttribute("aria-expanded", "false");
    churn.records(attribute(a, "aria-expanded", "true"), 100);
    expect(churn.summary().state_oscillations).toBe(1);
  });
});

describe("experience checks", () => {
  const options = resolveOptions();
  const place = { route: "/compose", width: 1280, height: 800, sha256: null };
  const transition = (data: Record<string, unknown>) => ({
    trigger: "route", from_route: "/inbox", route_template: "/compose", settle_ms: 100, request_count: 0,
    request_failed_count: 0, error_count: 0, state_changes: 0, state_reverted: false, state_oscillations: 0,
    transient_busy_ms: 0, transient_mount_count: 0, dirty_before: 0, dirty_dropped: 0, route_fell_back: false,
    active_occluded: false, before_snapshot_hash: null, after_snapshot_hash: null, ...data,
  });
  const checks = (type: string, data: Record<string, unknown>, requestMaxMs?: number) =>
    experienceEventFindings(type, data, place, options, null, requestMaxMs).map((f) => f.check);

  it("state.unsubmitted_input_lost on dirty_dropped, for transitions and clicks", () => {
    expect(checks("ui.transition.settled", transition({ dirty_dropped: 1, control_id: "draft" }))).toEqual(["state.unsubmitted_input_lost"]);
    expect(checks("ui.transition.settled", transition({}))).toEqual([]);
    expect(checks("ui.click.settled", { control_id: "tab", route_template: "/compose", dirty_dropped: 2, request_count: 0 })).toEqual([
      "state.unsubmitted_input_lost",
    ]);
  });

  it("navigation.context_lost_on_resume on a reload or restart that fell back, placed on the route left", () => {
    const [finding] = experienceEventFindings(
      "ui.transition.settled",
      transition({ trigger: "restart", from_route: "/orders/:id", route_template: "/", route_fell_back: true }),
      place,
      options,
    );
    expect(finding).toMatchObject({ check: "navigation.context_lost_on_resume", route_template: "/orders/:id" });
    expect(finding.evidence.restart).toBe(true);
    expect(checks("ui.transition.settled", transition({ trigger: "reload", route_fell_back: false }))).toEqual([]);
    expect(checks("ui.transition.settled", transition({ trigger: "route", route_fell_back: true }))).toEqual([]);
  });

  it("stability.transient_flash: 80-1500 ms busy with no request or only quick ones", () => {
    expect(checks("ui.transition.settled", transition({ transient_busy_ms: 300 }))).toEqual(["stability.transient_flash"]);
    expect(checks("ui.transition.settled", transition({ transient_busy_ms: 60 }))).toEqual([]);
    expect(checks("ui.transition.settled", transition({ transient_busy_ms: 1600 }))).toEqual([]);
    // A request explains the indicator unless it finished within 250 ms (known only in the page).
    expect(checks("ui.transition.settled", transition({ transient_busy_ms: 300, request_count: 1 }))).toEqual([]);
    expect(checks("ui.transition.settled", transition({ transient_busy_ms: 300, request_count: 1 }), 120)).toEqual(["stability.transient_flash"]);
    expect(checks("ui.transition.settled", transition({ transient_busy_ms: 300, request_count: 1 }), 2000)).toEqual([]);
    expect(checks("ui.click.settled", { control_id: "open", route_template: "/", transient_busy_ms: 300, request_count: 0, end_reason: "settled" })).toEqual([
      "stability.transient_flash",
    ]);
  });

  it("checkEvents finds them over stored events; the checks can be turned off", () => {
    const events = [{ type: "ui.transition.settled", interaction_id: null, data: transition({ dirty_dropped: 1, transient_busy_ms: 200 }) }];
    expect(checkEvents(events).map((f) => f.check).sort()).toEqual(["stability.transient_flash", "state.unsubmitted_input_lost"]);
    expect(checkEvents(events, { checks: ["dead_click"] })).toEqual([]);
  });

  /** A body with one focused field: `bits` on row 2, its hit test `points`. */
  const focusBody = (bits: number, points = 0): SnapshotBody =>
    ({
      schema_version: 2,
      route_template: "/compose",
      viewport: {
        width: 400, height: 800, client_width: 400, client_height: 800, device_pixel_ratio: 1, scroll_x: 0, scroll_y: 0,
        visual_width: 400, visual_height: 400, visual_offset_top: 0,
      },
      document: { width: 400, height: 800 },
      element_count: 4,
      truncated: false,
      torn: false,
      legend: { position: POSITIONS, flags: FLAGS, hit_points: HIT_POINTS, state: STATE },
      dictionaries: { tag: ["body", "main", "textarea", "footer"], role: ["textbox"], test_id: ["draft", "bar"] },
      elements: {
        parent: [-1, 0, 1, 0],
        tag: [0, 1, 2, 3],
        role: [-1, -1, 0, -1],
        test_id: [-1, -1, 0, 1],
        x: [0, 0, 0, 0],
        y: [0, 0, 600, 580],
        width: [400, 400, 400, 400],
        height: [800, 800, 40, 80],
        z_index: [null, null, null, 10],
        position: [0, 0, 0, 3],
        flags: [1, 1, FLAGS.visible | FLAGS.interactive, FLAGS.visible | FLAGS.overlay],
        text_length: [0, 0, 0, 0],
      },
      text_boxes: { element: [], x: [], y: [], width: [], height: [], lines: [] },
      hit_tests: { element: [2], tested: [5], blocked: [points ? 5 : 0], points: [points], top: [points ? 3 : -1] },
      state: { element: [2], bits: [bits], truncated: false },
    }) as SnapshotBody;

  it("layout.active_element_occluded for a focused field under the keyboard or covered at its center", () => {
    const keyboard = checkSnapshot(focusBody(STATE.focused | STATE.populated | STATE.dirty | STATE.outside_visual_viewport));
    const occluded = keyboard.filter((f) => f.check === "layout.active_element_occluded");
    expect(occluded).toHaveLength(1);
    expect(occluded[0].subject?.test_id).toBe("draft");
    expect(occluded[0].evidence).toMatchObject({ outside_visual_viewport: true, center_blocked: false, dirty: true, visual_ratio: 0, visual_height: 400 });
    const covered = checkSnapshot(focusBody(STATE.focused, 31)).filter((f) => f.check === "layout.active_element_occluded");
    expect(covered[0].other?.test_id).toBe("bar");
    expect(covered[0].evidence.center_blocked).toBe(true);
    // Not focused, or focused and in view: nothing.
    expect(checkSnapshot(focusBody(STATE.outside_visual_viewport)).some((f) => f.check === "layout.active_element_occluded")).toBe(false);
    expect(checkSnapshot(focusBody(STATE.focused | STATE.populated)).some((f) => f.check === "layout.active_element_occluded")).toBe(false);
  });
});

describe("transitions in the runtime", () => {
  it("a client-side route change sends ui.transition.settled with a fresh interaction id", async () => {
    const sink = createMemorySink();
    const handle = initInteractions({ sink, flushIntervalMs: 3_600_000, routeSettleMs: 3_600_000, transitionSettleMs: 30, snapshots: false, routeSegments: ["inbox", "compose"] });
    history.pushState({}, "", "/inbox");
    await vi.waitFor(async () => {
      await handle.flush();
      expect(sink.batches.flatMap((b) => b.events).some((e) => e.type === "ui.transition.settled")).toBe(true);
    });
    const event = sink.batches.flatMap((b) => b.events).find((e) => e.type === "ui.transition.settled")!;
    expect(event.attribution).toBe("inferred");
    expect(event.interaction_id).toMatch(/^[0-9a-f-]{36}$/);
    expect(event.data).toMatchObject({ trigger: "route", from_route: "/", route_template: "/inbox", dirty_dropped: 0, route_fell_back: false });
    expect("control_id" in event.data).toBe(false);
    expect(handle.getDiagnostics().adapters).toContain("transitions");
    handle.shutdown();
  });
});
