/**
 * Experience primitives (1.6.0) in a real browser: the focused / populated /
 * dirty / outside_visual_viewport state bits and the visual viewport,
 * ui.transition.settled across routes, reloads and restarts, transient churn
 * inside clicks and transitions, and the four checks derived from them.
 */
import { expect, test, type Page, type Route } from "@playwright/test";
import { APP, events, expectValid, init, openPage, output, rejections, rowOf } from "./harness";

const STATE = { focused: 1024, populated: 2048, dirty: 4096, outside_visual_viewport: 8192 };
const NEW_BITS = STATE.focused | STATE.populated | STATE.dirty | STATE.outside_visual_viewport;

const bitsOf = (body: any, testId: string): number => {
  const row = rowOf(body, testId);
  const at = body.state?.element.indexOf(row) ?? -1;
  return at === -1 ? 0 : body.state.bits[at];
};

const findings = async (page: Page, check: string) =>
  events(await output(page)).filter((e) => e.type === "ui.finding" && e.data.check === check);

const transitions = async (page: Page) => events(await output(page)).filter((e) => e.type === "ui.transition.settled");

async function waitForTransition(page: Page, match: (data: any) => boolean): Promise<any> {
  await expect.poll(async () => (await transitions(page)).some((e) => match(e.data)), { timeout: 10_000 }).toBe(true);
  return (await transitions(page)).find((e) => match(e.data))!;
}

/** Time for idle-time checks to run before asserting a finding is absent. */
const settleChecks = (page: Page) => page.waitForTimeout(1500);

async function expectNoText(page: Page, text: string): Promise<void> {
  const out = await output(page);
  expect(out.serialized.join("")).not.toContain(text);
  expect(out.snapshots.map((s) => s.serialized).join("")).not.toContain(text);
  const stored = await page.evaluate(() => {
    try {
      return JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage });
    } catch {
      return "";
    }
  });
  expect(stored).not.toContain(text);
}

// ---- Primitive 1: state bits and the visual viewport ----------------------

/**
 * A Visual Viewport API whose height a test sets, as an on-screen keyboard
 * would: `__keyboard(height)` shrinks it and fires `resize`.
 */
const FAKE_VISUAL_VIEWPORT = `(() => {
  const target = new EventTarget();
  const state = { height: null };
  const view = () => document.documentElement;
  const props = {
    width: () => view().clientWidth,
    height: () => state.height ?? view().clientHeight,
    offsetTop: () => 0, offsetLeft: () => 0, pageTop: () => scrollY, pageLeft: () => scrollX, scale: () => 1,
  };
  for (const [key, get] of Object.entries(props)) Object.defineProperty(target, key, { get });
  Object.defineProperty(window, "visualViewport", { configurable: true, get: () => target });
  window.__keyboard = (height) => { state.height = height; target.dispatchEvent(new Event("resize")); };
})();`;

const FORM = `
  <main style="position:relative;height:800px">
    <input data-testid="title" style="position:absolute;top:20px;left:10px;width:300px;height:30px">
    <input type="password" data-testid="pw" style="position:absolute;top:80px;left:10px">
    <input autocomplete="one-time-code" data-testid="otp" style="position:absolute;top:120px;left:10px">
    <div data-interactions-exclude><input data-testid="secret" style="position:absolute;top:160px;left:10px"></div>
    <textarea data-testid="draft" style="position:absolute;top:600px;left:10px;width:300px;height:60px"></textarea>
  </main>`;

async function keyboardScenario(page: Page, focus: "draft" | "title") {
  const { errors } = await openPage(page, FORM, { initScript: FAKE_VISUAL_VIEWPORT });
  await init(page, { resizeSettleMs: 100, transitionSettleMs: 100 });
  await page.fill('[data-testid="pw"]', "hunter2-password");
  await page.fill('[data-testid="otp"]', "424242");
  await page.fill('[data-testid="secret"]', "excluded-value");
  await page.fill('[data-testid="draft"]', "On my way home");
  if (focus === "title") await page.focus('[data-testid="title"]');
  await page.evaluate(() => (window as any).__keyboard(400));
  const transition = await waitForTransition(page, (d) => d.trigger === "visual_viewport");
  await expect.poll(async () => events(await output(page)).some((e) => e.type === "ui.snapshot" && e.data.trigger === "visual_viewport")).toBe(true);
  const out = await output(page);
  expectValid(out);
  const sha = events(out).find((e) => e.type === "ui.snapshot" && e.data.trigger === "visual_viewport").data.sha256;
  const body = out.snapshots.find((s) => s.sha256 === sha)!.body;
  return { errors, transition, body };
}

test("a typed, focused textarea under a shrunken visual viewport: all four bits, visual_height, active_occluded and layout.active_element_occluded", async ({ page }) => {
  const { errors, transition, body } = await keyboardScenario(page, "draft");
  expect(bitsOf(body, "draft") & NEW_BITS).toBe(NEW_BITS);
  expect(body.viewport).toMatchObject({ height: 800, visual_height: 400, visual_offset_top: 0 });
  expect(body.legend.state).toMatchObject(STATE);
  // Password, one-time-code and excluded fields never show populated or dirty.
  expect(bitsOf(body, "pw") & (STATE.populated | STATE.dirty)).toBe(0);
  expect(bitsOf(body, "otp") & (STATE.populated | STATE.dirty)).toBe(0);
  expect(body.dictionaries.test_id).not.toContain("secret");
  expect(transition.data).toMatchObject({ trigger: "visual_viewport", active_occluded: true, route_template: "/" });
  expect(transition.attribution).toBe("inferred");
  await expect.poll(async () => (await findings(page, "layout.active_element_occluded")).length).toBe(1);
  const [finding] = await findings(page, "layout.active_element_occluded");
  expect(finding.data.subject.test_id).toBe("draft");
  expect(finding.data.evidence).toMatchObject({ outside_visual_viewport: true, dirty: true, populated: true, visual_height: 400 });
  await expectNoText(page, "On my way home");
  await expectNoText(page, "hunter2-password");
  await expectNoText(page, "424242");
  expect(errors).toEqual([]);
});

test("an unfocused field under the keyboard and a focused field in view: no occlusion", async ({ page }) => {
  const { errors, transition, body } = await keyboardScenario(page, "title");
  expect(bitsOf(body, "draft") & NEW_BITS).toBe(STATE.populated | STATE.dirty | STATE.outside_visual_viewport);
  expect(bitsOf(body, "title") & NEW_BITS).toBe(STATE.focused);
  expect(transition.data.active_occluded).toBe(false);
  await settleChecks(page);
  expect(await findings(page, "layout.active_element_occluded")).toEqual([]);
  expect(errors).toEqual([]);
});

// ---- Primitive 2: unsent input across routes and reloads ------------------

/** A two-route app: /compose holds a form with a draft; /inbox does not. Send and Enter clear the draft. */
const ROUTER = `
  <nav><a href="/compose" data-testid="to-compose">Compose</a> <a href="/inbox" data-testid="to-inbox">Inbox</a></nav>
  <main id="view"></main>
  <script>
    function render() {
      const view = document.getElementById("view");
      view.innerHTML = location.pathname === "/compose"
        ? '<form id="form"><textarea data-testid="draft"></textarea><button data-testid="send">Send</button></form>'
        : "<p>Inbox</p>";
      const form = document.getElementById("form");
      if (!form) return;
      const draft = form.querySelector("textarea");
      form.addEventListener("submit", (event) => { event.preventDefault(); draft.value = ""; });
      draft.addEventListener("keydown", (event) => {
        if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); draft.value = ""; }
      });
    }
    document.addEventListener("click", (event) => {
      const link = event.target.closest("a");
      if (!link) return;
      event.preventDefault();
      history.pushState({}, "", link.getAttribute("href"));
      render();
    });
    render();
  </script>`;
const ROUTER_OPTIONS = { routeSegments: ["compose", "inbox", "orders"], transitionSettleMs: 100, clickSettleMs: 100 };
const DRAFT = "Remember the oat milk";

async function awayAndBack(page: Page) {
  await page.click('[data-testid="to-inbox"]');
  await waitForTransition(page, (d) => d.trigger === "route" && d.route_template === "/inbox");
  await page.click('[data-testid="to-compose"]');
  return waitForTransition(page, (d) => d.trigger === "route" && d.route_template === "/compose");
}

test("unsent input lost across a client-side route change: dirty_dropped 1 and state.unsubmitted_input_lost, with no text stored or sent", async ({ page }) => {
  const { errors } = await openPage(page, ROUTER, {}, "/compose");
  await init(page, ROUTER_OPTIONS);
  await page.fill('[data-testid="draft"]', DRAFT);
  const back = await awayAndBack(page);
  const away = (await transitions(page)).find((e) => e.data.route_template === "/inbox");
  expect(away.data).toMatchObject({ from_route: "/compose", dirty_before: 1, dirty_dropped: 0, control_id: "to-inbox" });
  expect(back.data).toMatchObject({ from_route: "/inbox", route_template: "/compose", dirty_dropped: 1, control_id: "draft" });
  await expect.poll(async () => (await findings(page, "state.unsubmitted_input_lost")).length).toBe(1);
  const [finding] = await findings(page, "state.unsubmitted_input_lost");
  expect(finding.data).toMatchObject({ route_template: "/compose", control_id: "draft" });
  expect(finding.data.evidence.dirty_dropped).toBe(1);
  expectValid(await output(page));
  await expectNoText(page, DRAFT);
  expect(errors).toEqual([]);
});

for (const [name, clear] of [
  ["submitting the form", async (page: Page) => page.click('[data-testid="send"]')],
  ["Enter to send", async (page: Page) => page.press('[data-testid="draft"]', "Enter")],
  ["Backspace to empty", async (page: Page) => {
    await page.press('[data-testid="draft"]', "ControlOrMeta+a");
    await page.press('[data-testid="draft"]', "Backspace");
  }],
] as const)
  test(`${name} before leaving: dirty_dropped 0 and no finding`, async ({ page }) => {
    await openPage(page, ROUTER, {}, "/compose");
    await init(page, ROUTER_OPTIONS);
    await page.fill('[data-testid="draft"]', DRAFT);
    await clear(page);
    expect(await page.inputValue('[data-testid="draft"]')).toBe("");
    const back = await awayAndBack(page);
    expect(back.data).toMatchObject({ dirty_dropped: 0 });
    // Nothing was lost: the transition is about the link that led to it.
    expect(back.data.control_id).toBe("to-compose");
    await settleChecks(page);
    expect(await findings(page, "state.unsubmitted_input_lost")).toEqual([]);
    expect(events(await output(page)).filter((e) => e.type === "ui.click.settled").every((e) => e.data.dirty_dropped === 0)).toBe(true);
  });

test("unsent input lost on a reload: a reload transition with dirty_dropped 1", async ({ page }) => {
  const { errors } = await openPage(page, ROUTER, {}, "/compose");
  await init(page, ROUTER_OPTIONS);
  await page.fill('[data-testid="draft"]', DRAFT);
  await page.reload();
  await init(page, ROUTER_OPTIONS);
  const reload = await waitForTransition(page, (d) => d.trigger === "reload");
  expect(reload.data).toMatchObject({ from_route: "/compose", route_template: "/compose", dirty_before: 1, dirty_dropped: 1, route_fell_back: false });
  await expect.poll(async () => (await findings(page, "state.unsubmitted_input_lost")).length).toBe(1);
  expect(await findings(page, "navigation.context_lost_on_resume")).toEqual([]);
  await expectNoText(page, DRAFT);
  expect(errors).toEqual([]);
});

// ---- Primitive 2: context across reloads and restarts ---------------------

/** On a reload the app sends the user to / (it lost where they were); `redirect` false keeps them. */
const ORDERS = (redirect: boolean) => `
  <h1>Order</h1>
  <script>
    ${redirect ? `if (sessionStorage.getItem("seen")) history.replaceState({}, "", "/");` : ""}
    sessionStorage.setItem("seen", "1");
  </script>`;

const continuityRecord = (page: Page) =>
  page.evaluate(() => JSON.parse(localStorage.getItem("codepress-interactions:continuity") ?? "null"));

test("a restart on /orders/:id landing on /: route_fell_back, navigation.context_lost_on_resume, and the envelope is deleted", async ({ page }) => {
  const { errors } = await openPage(page, ORDERS(false), {}, "/orders/8f14e45f");
  await init(page, ROUTER_OPTIONS);
  await page.evaluate(() => window.dispatchEvent(new Event("codepress:prepare-restart")));
  expect((await continuityRecord(page)).e).toMatchObject({ r: "/orders/:id", x: "restart" });
  await page.goto(APP + "/");
  await init(page, ROUTER_OPTIONS);
  const restart = await waitForTransition(page, (d) => d.trigger === "restart");
  expect(restart.data).toMatchObject({ from_route: "/orders/:id", route_template: "/", route_fell_back: true });
  expect(restart.data.elapsed_ms).toBeLessThan(120_000);
  expect((await continuityRecord(page)).e).toBeUndefined();
  await expect.poll(async () => (await findings(page, "navigation.context_lost_on_resume")).length).toBe(1);
  const [finding] = await findings(page, "navigation.context_lost_on_resume");
  expect(finding.data.route_template).toBe("/orders/:id");
  expect(finding.data.evidence.restart).toBe(true);
  expectValid(await output(page));
  expect(JSON.stringify(await continuityRecord(page))).not.toContain("8f14e45f");
  expect(errors).toEqual([]);
});

test("a reload on /orders/:id that the app sends to /: a reload transition that fell back", async ({ page }) => {
  await openPage(page, ORDERS(true), {}, "/orders/8f14e45f");
  await init(page, ROUTER_OPTIONS);
  await page.reload();
  expect(new URL(page.url()).pathname).toBe("/");
  await init(page, ROUTER_OPTIONS);
  const reload = await waitForTransition(page, (d) => d.trigger === "reload");
  expect(reload.data).toMatchObject({ from_route: "/orders/:id", route_template: "/", route_fell_back: true });
  await expect.poll(async () => (await findings(page, "navigation.context_lost_on_resume")).length).toBe(1);
});

test("a reload landing back on /orders/:id, or after the 2-minute TTL: route_fell_back false and no finding", async ({ page }) => {
  await openPage(page, ORDERS(false), {}, "/orders/8f14e45f");
  await init(page, ROUTER_OPTIONS);
  await page.reload();
  await init(page, ROUTER_OPTIONS);
  const same = await waitForTransition(page, (d) => d.trigger === "reload");
  expect(same.data).toMatchObject({ from_route: "/orders/:id", route_template: "/orders/:id", route_fell_back: false });
  // The next load runs three minutes later: the envelope has expired.
  await page.addInitScript(() => {
    const real = Date.now;
    Date.now = () => real() + 180_000;
  });
  await page.evaluate(() => history.replaceState({}, "", "/"));
  await page.reload();
  await init(page, ROUTER_OPTIONS);
  const late = await waitForTransition(page, (d) => d.trigger === "reload");
  expect(late.data).toMatchObject({ from_route: null, route_template: "/", route_fell_back: false });
  expect("elapsed_ms" in late.data).toBe(false);
  expect((await continuityRecord(page))?.e).toBeUndefined();
  await settleChecks(page);
  expect(await findings(page, "navigation.context_lost_on_resume")).toEqual([]);
});

// ---- Primitive 3: transient churn -----------------------------------------

const FLASH = (ms: number, fetchFirst = false) => `
  <button data-testid="open">Open</button>
  <div id="out"></div>
  <script>
    document.querySelector('[data-testid="open"]').addEventListener("click", async () => {
      const out = document.getElementById("out");
      const skeleton = document.createElement("div");
      skeleton.setAttribute("data-skeleton", "");
      skeleton.style.cssText = "width:200px;height:20px;background:#eee";
      out.append(skeleton);
      ${fetchFirst ? `await fetch("/api/slow");` : `await new Promise((r) => setTimeout(r, ${ms}));`}
      skeleton.remove();
      out.textContent = "Loaded";
    });
  </script>`;

test("a skeleton shown for 600 ms in a click with no request: transient fields and stability.transient_flash", async ({ page }) => {
  const { errors } = await openPage(page, FLASH(600));
  // The click goes quiet after 200 ms; the window stays open for the skeleton to clear.
  await init(page, { clickSettleMs: 200 });
  await page.click('[data-testid="open"]');
  await expect.poll(async () => events(await output(page)).some((e) => e.type === "ui.click.settled")).toBe(true);
  const click = events(await output(page)).find((e) => e.type === "ui.click.settled").data;
  expect(click.transient_busy_ms).toBeGreaterThanOrEqual(550);
  expect(click.transient_busy_ms).toBeLessThanOrEqual(1000);
  expect(click.transient_mount_count).toBeGreaterThanOrEqual(1);
  expect(click.request_count).toBe(0);
  await expect.poll(async () => (await findings(page, "stability.transient_flash")).length).toBe(1);
  const [finding] = await findings(page, "stability.transient_flash");
  expect(finding.data.control_id).toBe("open");
  expect(finding.data.evidence.transient_busy_ms).toBe(click.transient_busy_ms);
  expectValid(await output(page));
  expect(errors).toEqual([]);
});

test("state that flips back and forth inside a click counts as an oscillation", async ({ page }) => {
  await openPage(
    page,
    `<button data-testid="menu" aria-expanded="false">Menu</button>
     <script>
       const menu = document.querySelector('[data-testid="menu"]');
       menu.addEventListener("click", () => {
         menu.setAttribute("aria-expanded", "true");
         setTimeout(() => menu.setAttribute("aria-expanded", "false"), 60);
         setTimeout(() => menu.setAttribute("aria-expanded", "true"), 120);
       });
     </script>`,
  );
  await init(page, { clickSettleMs: 150 });
  await page.click('[data-testid="menu"]');
  await expect.poll(async () => events(await output(page)).some((e) => e.type === "ui.click.settled")).toBe(true);
  const click = events(await output(page)).find((e) => e.type === "ui.click.settled").data;
  expect(click.state_oscillations).toBe(1);
  expect(click.clicked_state_changed).toBe(true);
});

test("a skeleton flashing after a route change: the transition records it and stability.transient_flash fires", async ({ page }) => {
  await openPage(
    page,
    `<main id="view">Home</main>
     <script>
       window.go = () => {
         history.pushState({}, "", "/inbox");
         const view = document.getElementById("view");
         view.innerHTML = '<div class="animate-pulse" style="height:40px;background:#ddd"></div>';
         setTimeout(() => { view.textContent = "Inbox"; }, 300);
       };
     </script>`,
  );
  await init(page, ROUTER_OPTIONS);
  await page.evaluate(() => (window as any).go());
  const route = await waitForTransition(page, (d) => d.trigger === "route");
  expect(route.data.transient_busy_ms).toBeGreaterThanOrEqual(250);
  expect(route.data.transient_busy_ms).toBeLessThanOrEqual(700);
  expect(route.data.request_count).toBe(0);
  await expect.poll(async () => (await findings(page, "stability.transient_flash")).length).toBe(1);
  const [finding] = await findings(page, "stability.transient_flash");
  expect(finding.data).toMatchObject({ route_template: "/inbox", control_id: null });
});

test("a loader held open by a 2 s request: no transient flash", async ({ page }) => {
  const slow = async (route: Route) => {
    await new Promise((r) => setTimeout(r, 2000));
    await route.fulfill({ contentType: "application/json", body: "{}" });
  };
  await openPage(page, FLASH(0, true), { api: slow });
  await init(page, { clickSettleMs: 200 });
  await page.click('[data-testid="open"]');
  await expect.poll(async () => events(await output(page)).some((e) => e.type === "ui.click.settled"), { timeout: 10_000 }).toBe(true);
  const click = events(await output(page)).find((e) => e.type === "ui.click.settled").data;
  expect(click.request_count).toBe(1);
  expect(click.transient_busy_ms).toBe(0);
  await settleChecks(page);
  expect(await findings(page, "stability.transient_flash")).toEqual([]);
});

// ---- Storage that throws ---------------------------------------------------

for (const [name, script] of [
  [
    "SecurityError",
    `for (const key of ["localStorage", "sessionStorage"])
       Object.defineProperty(window, key, { configurable: true, get() { throw new DOMException("denied", "SecurityError"); } });`,
  ],
  [
    "QuotaExceededError",
    `Storage.prototype.setItem = function () { throw new DOMException("full", "QuotaExceededError"); };`,
  ],
] as const)
  test(`storage throwing ${name}: continuity degrades silently, with no errors`, async ({ page }) => {
    const { errors } = await openPage(page, ROUTER, { initScript: script }, "/compose");
    await init(page, ROUTER_OPTIONS);
    await page.fill('[data-testid="draft"]', DRAFT);
    // In memory, the page's own routes still see the lost draft.
    const back = await awayAndBack(page);
    expect(back.data.dirty_dropped).toBe(1);
    await page.evaluate(() => window.dispatchEvent(new Event("codepress:prepare-restart")));
    await page.reload();
    await init(page, ROUTER_OPTIONS);
    const reload = await waitForTransition(page, (d) => d.trigger === "reload");
    expect(reload.data).toMatchObject({ from_route: null, route_fell_back: false, dirty_dropped: 0 });
    expectValid(await output(page));
    expect(errors).toEqual([]);
    expect(await rejections(page)).toBe(0);
  });
