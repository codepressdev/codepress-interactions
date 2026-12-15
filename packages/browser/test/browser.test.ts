import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { checkEvents } from "../src/detect";
import { createMemorySink, initInteractions, type InteractionHandle, type InteractionOptions } from "../src/index";
import { RecentKeys } from "../src/util";
let handles: InteractionHandle[] = [];
let sent: { input: RequestInfo | URL; init?: RequestInit }[];
let transport: ReturnType<typeof vi.fn>;
const options = {
  projectKey: "public-project-key",
  endpoint: "https://telemetry.test",
  flushIntervalMs: 100000,
  allowedApiOrigins: ["http://localhost:3000", "http://localhost"],
  retryBaseMs: 1,
};
const init = () => {
  const handle = initInteractions(options);
  handles.push(handle);
  return handle;
};
const batches = () =>
  sent
    .filter((call) => String(call.input).includes("telemetry.test"))
    .map((call) => JSON.parse(String(call.init?.body)));
const events = () => batches().flatMap((batch) => batch.events);
beforeEach(() => {
  sent = [];
  transport = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    sent.push({ input, init });
    return new Response(null, {
      status: String(input).includes("telemetry.test") ? 202 : 200,
    });
  });
  window.fetch = transport as typeof fetch;
  document.body.innerHTML = "";
});
afterEach(() => {
  handles.forEach((handle) => handle.shutdown());
  handles = [];
  vi.restoreAllMocks();
});
describe("initialization capture", () => {
  it("captures dynamically mounted semantic control without exposing private content", async () => {
    const handle = init();
    document.body.innerHTML =
      '<button data-testid="transfer-confirm"><span>Secret customer text</span></button><input value="password"><div data-interactions-exclude><button>Secret</button></div>';
    document
      .querySelector("span")!
      .dispatchEvent(new MouseEvent("click", { bubbles: true }));
    document
      .querySelector("[data-interactions-exclude] button")!
      .dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await Promise.resolve();
    await handle.flush();
    expect(
      events().filter((event) => event.type === "interaction.started"),
    ).toHaveLength(1);
    expect(
      events().find((event) => event.type === "interaction.started").data
        .control_id,
    ).toBe("transfer-confirm");
    expect(JSON.stringify(batches())).not.toMatch(/Secret|password|innerHTML/);
    expect(
      events().some(
        (event) => event.data.feedback_type === "structural_change",
      ),
    ).toBe(true);
  });
  it("shares instrumentation and restores only its own patches", async () => {
    const original = window.fetch;
    const first = init();
    const second = init();
    const patched = window.fetch;
    first.shutdown();
    expect(window.fetch).toBe(patched);
    second.shutdown();
    expect(window.fetch).toBe(original);
    const third = init();
    const otherPatch = vi.fn((...args: Parameters<typeof fetch>) =>
      patched(...args),
    );
    window.fetch = otherPatch;
    third.shutdown();
    expect(window.fetch).toBe(otherPatch);
  });
  it("does not capture URLs during navigation", async () => {
    const handle = init();
    history.pushState({}, "", "/customers/private-id?token=secret");
    await handle.flush();
    expect(events()[0].data.feedback_type).toBe("navigation");
    expect(JSON.stringify(batches())).not.toMatch(/private-id|token|secret/);
  });
});
describe("causal request attribution", () => {
  it("does not assign polling or another click to a suspended async action", async () => {
    const handle = init();
    let resume!: () => void;
    const gate = new Promise<void>((resolve) => {
      resume = resolve;
    });
    let actionId = "";
    const work = handle.runAction("transfer.confirm", async (context) => {
      actionId = context.interactionId;
      await window.fetch("/api/sync", {
        headers: { "X-Trace-Id": "existing-trace" },
      });
      await gate;
      await context.fetch("/api/bound");
      await window.fetch("/api/unbound");
    });
    await window.fetch("/api/polling");
    handle.runAction("other.action", () => window.fetch("/api/other"));
    resume();
    await work;
    const headers = (url: string) =>
      new Headers(
        sent.find((call) => String(call.input) === new URL(url, document.baseURI).href)!.init?.headers,
      );
    expect(headers("/api/sync").get("X-Interaction-Id")).toBe(actionId);
    expect(headers("/api/sync").get("X-Trace-Id")).toBe("existing-trace");
    expect(headers("/api/bound").get("X-Interaction-Id")).toBe(actionId);
    expect(headers("/api/unbound").has("X-Interaction-Id")).toBe(false);
    expect(headers("/api/polling").has("X-Interaction-Id")).toBe(false);
    expect(headers("/api/other").get("X-Interaction-Id")).not.toBe(actionId);
    await window.fetch("https://third-party.test/resource");
    expect(sent.at(-1)!.init).toBeUndefined();
  });
  it("preserves host errors and unknown automatic request attribution", async () => {
    const handle = init();
    document.body.innerHTML = "<button>Click</button>";
    // No action and no open click: polling stays unlinked.
    await window.fetch("/api/poll");
    await handle.flush();
    const request = events().find((event) => event.type === "request.started");
    expect(request.interaction_id).toBeNull();
    expect(request.attribution).toBe("unknown");
    expect(
      events().find((event) => event.type === "request.completed").data.phase,
    ).toBe("http_200");
    expect(() =>
      handle.runAction("error", () => {
        throw new Error("host error");
      }),
    ).toThrow("host error");
  });
});
describe("click window correlation", () => {
  const clickOptions = { ...options, clickSettleMs: 10, clickTimeoutMs: 200 };
  const sentTo = (url: string) =>
    sent.filter((call) => String(call.input) === new URL(url, document.baseURI).href);
  it("links a request made while a click is open and sends its ID only to allowed origins", async () => {
    const handle = initInteractions(clickOptions);
    handles.push(handle);
    document.body.innerHTML = `<button data-testid="save">Save</button>`;
    const save = document.querySelector("button")!;
    let work: Promise<unknown> | undefined;
    save.addEventListener("click", () => {
      // Async, like a mutation: no action context, only the open click.
      work = Promise.resolve().then(() =>
        Promise.all([
          window.fetch("/api/save", { method: "POST" }),
          window.fetch("https://third-party.test/pixel"),
        ]),
      );
    });
    save.click();
    await work;
    await handle.flush();

    const clickId = events().find((event) => event.type === "interaction.started").interaction_id;
    expect(clickId).toMatch(/^[0-9a-f-]{36}$/);
    const [request] = sentTo("/api/save");
    expect(new Headers(request.init?.headers).get("X-Interaction-Id")).toBe(clickId);
    const requests = events().filter((event) => event.type.startsWith("request."));
    expect(requests.map((event) => [event.type, event.interaction_id, event.attribution])).toEqual([
      ["request.started", clickId, "inferred"],
      ["request.completed", clickId, "inferred"],
    ]);
    // Never to an origin outside allowedApiOrigins: the third party gets the host's
    // own call, untouched. (After the click settles a request is unlinked again; the
    // settle needs a real browser, so test/e2e/clicks.spec.ts covers it.)
    const [thirdParty] = sentTo("https://third-party.test/pixel");
    expect(thirdParty.init).toBeUndefined();
  });
  it("keeps an action's explicit ID and sends no header when propagation is off", async () => {
    const handle = initInteractions({ ...clickOptions, propagateHeader: false });
    handles.push(handle);
    document.body.innerHTML = `<button data-testid="save">Save</button>`;
    const save = document.querySelector("button")!;
    save.addEventListener("click", () => void window.fetch("/api/quiet"));
    save.click();
    await handle.flush();
    const [quiet] = sentTo("/api/quiet");
    expect(new Headers(quiet.init?.headers).has("X-Interaction-Id")).toBe(false);
    const started = events().find((event) => event.type === "request.started");
    expect(started.attribution).toBe("inferred");
  });
});
describe("transport", () => {
  it("retries identical batch and event IDs without recursive capture", async () => {
    let attempts = 0;
    transport.mockImplementation(async (input, init) => {
      sent.push({ input, init });
      return new Response(null, { status: ++attempts === 1 ? 503 : 202 });
    });
    const handle = init();
    handle.runAction("test", () => {});
    await handle.flush();
    await new Promise((resolve) => setTimeout(resolve, 3));
    await handle.flush();
    expect(batches()).toHaveLength(2);
    expect(batches()[0]).toEqual(batches()[1]);
    expect(
      events().every((event) => event.type === "interaction.started"),
    ).toBe(true);
    expect(handle.getDiagnostics().acceptedBatches).toBe(1);
  });
  it("bounds queues and stops capture on denied admission", async () => {
    const handle = initInteractions({ ...options, maxQueueEvents: 2 });
    handles.push(handle);
    for (let i = 0; i < 10; i++) handle.runAction("bounded", () => {});
    expect(handle.getDiagnostics().queuedEvents).toBe(2);
    expect(handle.getDiagnostics().droppedEvents).toBe(8);
    transport.mockImplementation(
      async () => new Response(null, { status: 403 }),
    );
    await handle.flush();
    expect(handle.getDiagnostics().enabled).toBe(false);
    expect(handle.getDiagnostics().queuedEvents).toBe(0);
    expect(handle.getDiagnostics().lastError).toBe("admission_denied");
  });
});

it("instruments XHR once, preserves trace header, and restores native methods", async () => {
  const nativeOpen = XMLHttpRequest.prototype.open;
  const nativeSend = XMLHttpRequest.prototype.send;
  const nativeHeader = XMLHttpRequest.prototype.setRequestHeader;
  const headers: Record<string, string> = {};
  XMLHttpRequest.prototype.open = vi.fn();
  XMLHttpRequest.prototype.setRequestHeader = vi.fn((name, value) => {
    headers[name] = value;
  });
  XMLHttpRequest.prototype.send = function () {
    Object.defineProperty(this, "status", { value: 201, configurable: true });
    this.dispatchEvent(new Event("loadend"));
  };
  const stubSend = XMLHttpRequest.prototype.send;
  try {
    const handle = init();
    let interactionId = "";
    handle.runAction("xhr.submit", (context) => {
      interactionId = context.interactionId;
      const request = new XMLHttpRequest();
      request.open("POST", "/api/xhr");
      request.setRequestHeader("X-Trace-Id", "existing-trace");
      request.send("secret body");
    });
    await handle.flush();
    expect(headers["X-Trace-Id"]).toBe("existing-trace");
    expect(headers["X-Interaction-Id"]).toBe(interactionId);
    expect(
      events().find((event) => event.type === "request.completed").data.phase,
    ).toBe("http_201");
    expect(JSON.stringify(batches())).not.toContain("secret body");
    handle.shutdown();
    expect(XMLHttpRequest.prototype.send).toBe(stubSend);
  } finally {
    XMLHttpRequest.prototype.open = nativeOpen;
    XMLHttpRequest.prototype.send = nativeSend;
    XMLHttpRequest.prototype.setRequestHeader = nativeHeader;
  }
});

it("records progress and busy evidence without status text or numeric values", async () => {
  const handle = init();
  document.body.innerHTML =
    '<button data-testid="transfer">Transfer</button><div data-interactions-exclude></div>';
  await Promise.resolve();
  const button = document.querySelector("button")!;
  button.setAttribute("aria-busy", "true");
  button.disabled = true;
  const progress = document.createElement("progress");
  progress.value = 0.123456;
  document.body.append(progress);
  document.querySelector("[data-interactions-exclude]")!.innerHTML =
    '<div role="status">Secret status</div>';
  await Promise.resolve();
  progress.remove();
  button.setAttribute("aria-busy", "false");
  await Promise.resolve();
  await handle.flush();
  const states = events().filter((event) => event.type === "ui.state.changed");
  expect(
    states.some(
      (event) =>
        event.data.feedback_type === "busy" && event.data.phase === "active",
    ),
  ).toBe(true);
  expect(
    states.some(
      (event) =>
        event.data.feedback_type === "busy" && event.data.phase === "inactive",
    ),
  ).toBe(true);
  expect(
    states.some(
      (event) =>
        event.data.feedback_type === "progress_indicator" &&
        event.data.phase === "appeared",
    ),
  ).toBe(true);
  expect(
    states.some(
      (event) =>
        event.data.feedback_type === "progress_indicator" &&
        event.data.phase === "removed",
    ),
  ).toBe(true);
  expect(
    states.some((event) => event.data.feedback_type === "status_region"),
  ).toBe(false);
  expect(JSON.stringify(batches())).not.toMatch(/Secret|0\.123456/);
});

it("leaves signed requests and existing correlation headers intact", async () => {
  const handle = init();
  await handle.runAction("upload", () =>
    window.fetch("/upload?X-Amz-Signature=private"),
  );
  expect(sent[0].init).toBeUndefined();
  await handle.runAction("request", () =>
    window.fetch("/api/request", {
      headers: { "X-Interaction-Id": "existing" },
    }),
  );
  expect(new Headers(sent[1].init?.headers).get("X-Interaction-Id")).toBe(
    "existing",
  );
  await handle.flush();
  expect(
    events().filter((event) => event.type === "request.started"),
  ).toHaveLength(1);
  expect(
    events().find((event) => event.type === "request.started").interaction_id,
  ).toBeNull();
  expect(JSON.stringify(batches())).not.toContain("private");
});

describe("mutation callback work budget", () => {
  it.each([
    "one large subtree",
    "many records and subtrees",
    "excluded siblings",
    "text siblings",
  ])("shares one inspection budget across %s", async (shape) => {
    const limit = 32;
    const roots: Element[][] = [];
    for (
      let record = 0;
      record < (shape === "many records and subtrees" ? 12 : 1);
      record++
    ) {
      const group: Element[] = [];
      for (
        let subtree = 0;
        subtree < (shape === "many records and subtrees" ? 12 : 1);
        subtree++
      ) {
        const tree = document.createElement("section");
        tree.innerHTML =
          shape === "excluded siblings"
            ? '<div data-interactions-exclude><progress data-testid="private-indicator"></progress></div>'.repeat(
                5000,
              ) + "<progress></progress>"
            : "<progress></progress>".repeat(
                shape === "many records and subtrees" ? 12 : 5000,
              );
        if (shape === "text siblings") {
          tree.replaceChildren();
          for (let index = 0; index < 5000; index++)
            tree.append(document.createTextNode("private text"));
          tree.append(document.createElement("progress"));
        }
        group.push(tree);
      }
      roots.push(group);
    }
    const NativeObserver = MutationObserver;
    let callbackActive = false;
    let callbacks = 0;
    let work = 0;
    const hasAttribute = Element.prototype.hasAttribute;
    const firstChild = Object.getOwnPropertyDescriptor(
      Node.prototype,
      "firstChild",
    )!.get!;
    const parentNode = Object.getOwnPropertyDescriptor(
      Node.prototype,
      "parentNode",
    )!.get!;
    // Real mutation delivery, with counters only while the SDK callback runs.
    // One record lookup and each element/document privacy inspection are units.
    vi.spyOn(Element.prototype, "hasAttribute").mockImplementation(function (
      this: Element,
      name,
    ) {
      if (callbackActive && name === "data-interactions-exclude") work++;
      return hasAttribute.call(this, name);
    });
    vi.spyOn(Node.prototype, "parentNode", "get").mockImplementation(function (
      this: Node,
    ) {
      if (callbackActive && this instanceof Document) work++;
      return parentNode.call(this);
    });
    vi.spyOn(Node.prototype, "firstChild", "get").mockImplementation(function (
      this: Node,
    ) {
      if (callbackActive && this instanceof Text) work++;
      return firstChild.call(this);
    });
    vi.stubGlobal(
      "MutationObserver",
      class extends NativeObserver {
        constructor(callback: MutationCallback) {
          super((records, observer) => {
            callbacks++;
            callbackActive = true;
            try {
              callback(
                records.map(
                  (record) =>
                    new Proxy(record, {
                      get(target, property) {
                        if (property === "target") work++;
                        return Reflect.get(target, property, target);
                      },
                    }),
                ),
                observer,
              );
            } finally {
              callbackActive = false;
            }
          });
        }
      },
    );
    try {
      const handle = initInteractions({
        ...options,
        maxMutationRecords: limit,
      });
      handles.push(handle);
      for (const group of roots) document.body.append(...group);
      await Promise.resolve();
      expect(callbacks).toBe(1);
      expect(work).toBeGreaterThan(0);
      expect(work).toBeLessThanOrEqual(limit);
      expect(handle.getDiagnostics().droppedEvents).toBeGreaterThan(0);
      await handle.flush();
      expect(
        events().filter(
          (event) => event.data.feedback_type === "progress_indicator",
        ).length,
      ).toBeLessThanOrEqual(limit);
      expect(JSON.stringify(batches())).not.toMatch(
        /private-indicator|private text/,
      );
      if (shape === "excluded siblings" || shape === "text siblings") {
        expect(
          events().some(
            (event) => event.data.feedback_type === "progress_indicator",
          ),
        ).toBe(false);
      }
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

it("uses bounded tag ancestry without scanning a large sibling collection", async () => {
  document.body.innerHTML = "<button></button>".repeat(5000);
  const target = document.body.lastElementChild as HTMLButtonElement;
  const siblings = vi.spyOn(document.body, "children", "get");
  const handle = init();
  target.click();
  await handle.flush();
  expect(siblings).not.toHaveBeenCalled();
  const action = events().find((event) => event.type === "interaction.started");
  expect(action.data.control_id).toBe("body/button");
  expect(action.data.control_id.split("/").length).toBeLessThanOrEqual(5);
});

describe("finding fingerprint memory", () => {
  const run = (keys: RecentKeys, list: string[]) => {
    keys.beginRun();
    return list.filter((key) => keys.admit(key) === "new");
  };
  const range = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => `f${from + i}`);

  it("sends each key once while it keeps recurring, past the limit", () => {
    const keys = new RecentKeys(2000);
    // A long session: one screen's 300 findings recur on every run while
    // other screens add new ones, far past 2000 in total.
    const hot = range(0, 300);
    expect(run(keys, hot)).toHaveLength(300);
    for (let screen = 1; screen <= 20; screen++) {
      const fresh = range(screen * 1000, screen * 1000 + 200);
      expect(run(keys, [...hot, ...fresh])).toEqual(fresh);
    }
    expect(keys.size).toBe(2000);
  });

  it("forgets the least recently seen keys, which can then be sent again", () => {
    const keys = new RecentKeys(3);
    expect(run(keys, ["a", "b", "c"])).toEqual(["a", "b", "c"]);
    expect(run(keys, ["a"])).toEqual([]); // a is now the newest
    expect(run(keys, ["d"])).toEqual(["d"]); // b, the least recently seen, is forgotten
    expect(run(keys, ["a", "c", "d"])).toEqual([]);
    expect(run(keys, ["b"])).toEqual(["b"]);
  });

  it("one run with more keys than the limit sends the limit once and does not resend on later runs", () => {
    const keys = new RecentKeys(2000);
    const screen = range(0, 2500);
    expect(run(keys, screen)).toHaveLength(2000);
    for (let i = 0; i < 5; i++) expect(run(keys, screen)).toEqual([]);
    // The FIFO it replaces resent all 2500 on every run.
  });
});
describe("recent motion", () => {
  it("counts animation and transition starts on an element's subtree since a time, until shutdown", () => {
    const handle = init();
    document.body.innerHTML = '<div id="menu"><span id="icon"></span></div><p id="other"></p>';
    const runtime = (window as unknown as Record<symbol, any>)[Symbol.for("@codepress/interactions-browser/v1")];
    const since = performance.now();
    const fire = (id: string, type: string) =>
      document.getElementById(id)!.dispatchEvent(new Event(type, { bubbles: true }));
    fire("icon", "transitionrun");
    fire("icon", "transitionend");
    fire("menu", "animationstart");
    fire("other", "transitionrun");
    const menu = document.getElementById("menu")!;
    expect(runtime.recentMotion(menu, since)).toEqual({ animations: 1, transitions: 1 });
    expect(runtime.recentMotion(document.getElementById("icon")!, since)).toEqual({ animations: 0, transitions: 1 });
    expect(runtime.recentMotion(menu, performance.now() + 1)).toEqual({ animations: 0, transitions: 0 });
    handle.shutdown();
    handles = [];
    fire("icon", "transitionrun");
    expect(runtime.recentMotion(menu, since)).toEqual({ animations: 0, transitions: 0 });
  });
});

/** A runtime writing to a memory sink, with only the timers a test asks for. */
const startMemory = (extra: Partial<InteractionOptions> = {}) => {
  const sink = createMemorySink();
  const handle = initInteractions({
    sink,
    flushIntervalMs: 3_600_000,
    routeSettleMs: 3_600_000,
    resizeSettleMs: 3_600_000,
    visibleSettleMs: 3_600_000,
    ...extra,
  });
  handles.push(handle);
  const recorded = async () => {
    await handle.flush();
    return sink.batches.flatMap((batch) => batch.events) as any[];
  };
  return { handle, recorded };
};
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
const findingChecks = (events: any[]) =>
  events.filter((event) => event.type === "ui.finding").map((event) => event.data.check);

describe("fetch outcome", () => {
  const clickOptions = { clickSettleMs: 20, clickTimeoutMs: 1000, snapshots: false };
  /** One click whose handler only fetches and changes nothing on screen. */
  const click = async (respond: () => Promise<Response>) => {
    window.fetch = vi.fn(respond) as typeof fetch;
    const { handle, recorded } = startMemory(clickOptions);
    document.body.innerHTML = '<button data-testid="refresh">Refresh</button>';
    await tick();
    const button = document.querySelector("button")!;
    button.addEventListener("click", () => void window.fetch("/api/data").catch(() => {}));
    button.click();
    let events: any[] = [];
    await vi.waitFor(async () => {
      events = await recorded();
      expect(events.some((event) => event.type === "ui.click.settled")).toBe(true);
    });
    // The transition below needs its own runtime, not a lease on this one.
    handle.shutdown();
    return {
      events,
      completed: events.find((event) => event.type === "request.completed")!.data,
      settled: events.find((event) => event.type === "ui.click.settled")!.data,
    };
  };
  /** One route change that makes a request while its transition is open. */
  const transition = async (respond: () => Promise<Response>) => {
    window.fetch = vi.fn(respond) as typeof fetch;
    const { handle, recorded } = startMemory({ transitionSettleMs: 30, snapshots: false, routeSegments: ["inbox"] });
    try {
      history.pushState({}, "", "/inbox");
      await window.fetch("/api/inbox").catch(() => {});
      let settled: any;
      await vi.waitFor(async () => {
        settled = (await recorded()).find((event) => event.type === "ui.transition.settled");
        expect(settled).toBeDefined();
      });
      return settled.data;
    } finally {
      handle.shutdown();
      history.replaceState({}, "", "/");
    }
  };

  it("counts HTTP 304 Not Modified as a completed request, not a failure", async () => {
    const { events, completed, settled } = await click(async () => new Response(null, { status: 304 }));
    expect(completed).toMatchObject({ outcome: "completed", phase: "http_304" });
    expect(settled).toMatchObject({ request_count: 1, request_failed_count: 0, mutation_count: 0 });
    expect(checkEvents(events).map((finding) => finding.check)).not.toContain("click.silent_failure");
    expect(findingChecks(events)).not.toContain("click.silent_failure");
    expect(await transition(async () => new Response(null, { status: 304 }))).toMatchObject({
      request_count: 1,
      request_failed_count: 0,
    });
  });

  it.each([
    ["HTTP 400", async () => new Response(null, { status: 400 }), "http_400"],
    ["HTTP 404", async () => new Response(null, { status: 404 }), "http_404"],
    ["HTTP 500", async () => new Response(null, { status: 500 }), "http_500"],
    ["status 0 (Response.error())", async () => Response.error(), "http_0"],
    ["a rejected fetch", async () => Promise.reject(new TypeError("Failed to fetch")), undefined],
  ] as const)("still counts %s as a failed request", async (_name, respond, phase) => {
    expect(Response.error().status).toBe(0);
    const { events, completed, settled } = await click(respond);
    expect(completed.outcome).toBe("error");
    expect(completed.phase).toBe(phase);
    expect(settled).toMatchObject({ request_count: 1, request_failed_count: 1, mutation_count: 0 });
    // The screen did not change, so a failed request after the click is a silent failure.
    expect(checkEvents(events).map((finding) => finding.check)).toContain("click.silent_failure");
    expect(await transition(respond)).toMatchObject({ request_count: 1, request_failed_count: 1 });
  });
});

describe("busy, progress and status indicators", () => {
  const KINDS = new Set(["busy", "progress_indicator", "status_region"]);
  const indicatorStates = (events: any[]) =>
    events
      .filter((event) => event.type === "ui.state.changed" && KINDS.has(event.data.feedback_type))
      .map((event) => [event.data.feedback_type, event.data.phase, event.data.control_id ?? null]);
  /** Stuck busy findings were the indicators' clock read a minute from now. */
  const stuck = (events: any[]) =>
    checkEvents(events, { checks: ["stuck_busy"], now: Date.now() + 60_000 }).map((finding) => finding.check);

  it.each([
    ["busy", '<div aria-busy="true" data-testid="loading"></div>'],
    ["progress_indicator", '<progress data-testid="loading"></progress>'],
    ["progress_indicator", '<div role="progressbar" data-testid="loading"></div>'],
    ["status_region", '<div role="status" data-testid="loading"></div>'],
  ])("opens a %s mounted with its container once and closes it once", async (kind, markup) => {
    const { recorded } = startMemory();
    const container = document.createElement("section");
    // Two records in one batch, both reaching the indicator: the container's
    // insertion into body and the indicator's into the container.
    document.body.append(container);
    container.innerHTML = `<div>${markup}</div>`;
    await tick();
    expect(indicatorStates(await recorded())).toEqual([[kind, "appeared", "loading"]]);
    container.remove();
    await tick();
    const events = await recorded();
    expect(indicatorStates(events)).toEqual([
      [kind, "appeared", "loading"],
      [kind, "removed", "loading"],
    ]);
    expect(stuck(events)).toEqual([]);
  });

  it("opens a busy element once when both its insertion and its attribute reach it", async () => {
    const { recorded } = startMemory();
    const busy = document.createElement("div");
    busy.dataset.testid = "loading";
    document.body.append(busy);
    busy.setAttribute("aria-busy", "true");
    busy.setAttribute("aria-busy", "true");
    await tick();
    // Two records that each read it as no longer busy: one close.
    busy.setAttribute("aria-busy", "false");
    busy.removeAttribute("aria-busy");
    await tick();
    const events = await recorded();
    expect(indicatorStates(events)).toEqual([
      ["busy", "appeared", "loading"],
      ["busy", "inactive", "loading"],
    ]);
    expect(stuck(events)).toEqual([]);
  });

  it("keeps an indicator open while it moves inside the root, and closes it when it leaves", async () => {
    const { recorded } = startMemory();
    document.body.innerHTML = '<section id="a"></section><section id="b"></section>';
    await tick();
    const [a, b] = Array.from(document.querySelectorAll("section"));
    a.innerHTML = '<div><div aria-busy="true" data-testid="loading"></div></div>';
    await tick();
    const busy = a.querySelector("[aria-busy]")!;
    // The indicator moves alone, then its new container moves: no close, no reopen.
    b.append(busy);
    await tick();
    a.append(b);
    await tick();
    expect(indicatorStates(await recorded())).toEqual([["busy", "appeared", "loading"]]);
    expect(stuck(await recorded())).toEqual(["stability.stuck_busy"]);
    busy.remove();
    await tick();
    const events = await recorded();
    expect(indicatorStates(events)).toEqual([
      ["busy", "appeared", "loading"],
      ["busy", "removed", "loading"],
    ]);
    expect(stuck(events)).toEqual([]);
  });

  it("closes an indicator that moves out of a custom root but stays in the document", async () => {
    document.body.innerHTML = '<main id="app"></main><aside id="outside"></aside>';
    const app = document.getElementById("app")!;
    const { recorded } = startMemory({ root: app });
    app.innerHTML = '<div role="progressbar" data-testid="upload"></div>';
    await tick();
    const progress = app.firstElementChild!;
    document.getElementById("outside")!.append(progress);
    await tick();
    expect(progress.isConnected).toBe(true);
    const events = await recorded();
    expect(indicatorStates(events)).toEqual([
      ["progress_indicator", "appeared", "upload"],
      ["progress_indicator", "removed", "upload"],
    ]);
    expect(stuck(events)).toEqual([]);
    // Outside the root it is no longer observed: its removal there says nothing.
    progress.remove();
    await tick();
    expect(indicatorStates(await recorded())).toHaveLength(2);
  });

  it("closes an open indicator under its opening ID after its test ID changes or the hook stops allowing it", async () => {
    let allowed = true;
    const { recorded } = startMemory({ testId: (value) => (allowed ? value : null) });
    document.body.innerHTML = '<div data-testid="save-status"></div><div data-testid="sync-status"></div>';
    await tick();
    const [renamed, hidden] = Array.from(document.querySelectorAll("div"));
    renamed.setAttribute("aria-busy", "true");
    hidden.setAttribute("aria-busy", "true");
    await tick();
    renamed.setAttribute("data-testid", "other-status");
    renamed.remove();
    allowed = false;
    hidden.setAttribute("aria-busy", "false");
    await tick();
    const events = await recorded();
    expect(indicatorStates(events)).toEqual([
      ["busy", "active", "save-status"],
      ["busy", "active", "sync-status"],
      ["busy", "removed", "save-status"],
      ["busy", "inactive", "sync-status"],
    ]);
    expect(stuck(events)).toEqual([]);
  });

  it.each(["removed", "no longer busy"])(
    "closes an indicator %s in a batch the work budget cut short",
    async (change) => {
      const { handle, recorded } = startMemory({ maxMutationRecords: 16 });
      document.body.innerHTML = '<div id="noise"></div><div aria-busy="true" data-testid="loading"></div>';
      await tick();
      const busy = document.querySelector("[aria-busy]")!;
      const noise = document.getElementById("noise")!;
      const dropped = handle.getDiagnostics().droppedEvents;
      // Enough earlier records to exhaust the budget before the indicator's.
      for (let index = 0; index < 20; index++) noise.append(document.createElement("span"));
      if (change === "removed") busy.remove();
      else busy.setAttribute("aria-busy", "false");
      await tick();
      expect(handle.getDiagnostics().droppedEvents).toBeGreaterThan(dropped);
      const events = await recorded();
      expect(indicatorStates(events)).toEqual([
        ["busy", "appeared", "loading"],
        ["busy", change === "removed" ? "removed" : "inactive", "loading"],
      ]);
      expect(stuck(events)).toEqual([]);
    },
  );

  it("closes a busy indicator that was showing before start once per batch", async () => {
    document.body.innerHTML =
      '<section><div aria-busy="true" data-testid="loading"></div></section><div aria-busy="true" data-testid="saving"></div>';
    const { recorded } = startMemory();
    const saving = document.querySelector('[data-testid="saving"]')!;
    document.querySelector("section")!.remove();
    saving.setAttribute("aria-busy", "false");
    saving.removeAttribute("aria-busy");
    await tick();
    expect(indicatorStates(await recorded())).toEqual([
      ["busy", "removed", "loading"],
      ["busy", "inactive", "saving"],
    ]);
  });

  it("reports a busy progress bar as a progress indicator and closes indicators that lose their role", async () => {
    const { recorded } = startMemory();
    document.body.innerHTML =
      '<progress aria-busy="true" data-testid="upload"></progress><div role="progressbar" aria-busy="true" data-testid="sync"></div><div role="status" data-testid="saved"></div>';
    await tick();
    expect(indicatorStates(await recorded())).toEqual([
      ["progress_indicator", "appeared", "upload"],
      ["progress_indicator", "appeared", "sync"],
      ["status_region", "appeared", "saved"],
    ]);
    document.querySelector('[data-testid="sync"]')!.removeAttribute("role");
    document.querySelector('[data-testid="saved"]')!.removeAttribute("role");
    document.querySelector("progress")!.remove();
    await tick();
    const events = await recorded();
    expect(indicatorStates(events).slice(3)).toEqual([
      ["progress_indicator", "removed", "upload"],
      ["progress_indicator", "inactive", "sync"],
      ["status_region", "inactive", "saved"],
    ]);
    expect(stuck(events)).toEqual([]);
  });

  it("still reports a busy indicator that never closes as stuck", async () => {
    const { recorded } = startMemory();
    const container = document.createElement("section");
    document.body.append(container);
    container.innerHTML = '<div aria-busy="true" data-testid="loading"></div>';
    await tick();
    const findings = checkEvents(await recorded(), { checks: ["stuck_busy"], now: Date.now() + 60_000 });
    expect(findings.map((finding) => finding.check)).toEqual(["stability.stuck_busy"]);
    expect(findings[0].evidence).toMatchObject({ open_count: 1 });
  });

  it("forgets open indicators and the observer on shutdown", async () => {
    const { handle, recorded } = startMemory();
    const runtime = (window as any)[Symbol.for("@codepress/interactions-browser/v1")];
    document.body.innerHTML = '<div aria-busy="true" data-testid="loading"></div>';
    await tick();
    expect(runtime.openIndicators.get("busy").size).toBe(1);
    const before = indicatorStates(await recorded());
    handle.shutdown();
    expect(runtime.openIndicators.size).toBe(0);
    expect(runtime.observer).toBeUndefined();
    document.body.innerHTML = "";
    await tick();
    expect(indicatorStates(await recorded())).toEqual(before);
  });
});
