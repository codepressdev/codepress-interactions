/**
 * Regenerates protocol/v2-batch.json and protocol/v2-snapshot.json from a real
 * browser run: `UPDATE_GOLDEN=1 pnpm --filter @codepress/interactions-browser test:browser golden`.
 * IDs and timestamps are replaced with fixed values so the files are stable.
 */
import { writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import { events, openPage, output, validateBatch, validateSnapshot } from "./harness";
import { counting, reactKit, script, setVisibility } from "./react-kit";

const protocol = resolve(dirname(fileURLToPath(import.meta.url)), "../../../../protocol");

test.skip(!process.env.UPDATE_GOLDEN, "set UPDATE_GOLDEN=1 to regenerate the golden fixtures");

test("regenerate golden fixtures", async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 600 });
  await openPage(
    page,
    `<header data-testid="toolbar" style="position:sticky;top:0;height:48px;background:#eee;z-index:1">
       <button data-testid="checkout-pay" style="position:absolute;left:16px;top:8px;width:160px;height:32px">Pay now</button>
       <div data-testid="promo-banner" style="position:absolute;left:120px;top:4px;width:140px;height:40px;background:#fc0"></div>
     </header>
     <main style="padding:16px">
       <h1>Checkout</h1>
       <p style="width:240px">Your order ships in two to three business days.</p>
       <nav data-testid="steps"><a data-testid="step-checkout" href="/checkout/8f14e45f/" aria-current="step">Checkout</a></nav>
       <button data-testid="checkout-save" id="save">Save</button>
       <label style="display:block;margin-top:8px">Note <textarea data-testid="order-note"></textarea></label>
       <div id="cart" style="position:relative;width:32px;height:32px;margin-top:16px"></div>
     </main>
     ${script(reactKit())}
     ${script(`
       const { h, React, set, mount } = kit;
       const Count = ({ full }) => h("span", { "data-testid": "cart-count", "data-layout-allow-overlap": "cart-icon", style: { position: "absolute", right: -6, top: -6, width: 14, height: 14, background: full ? "#900" : "#c00" } });
       const Icon = () => h("div", { "data-testid": "cart-icon", style: { width: 32, height: 32, background: "#ccc" } });
       const Cart = () => {
         const [items, setItems] = React.useState(1);
         set.items = setItems;
         return h(React.Fragment, null, h(Icon), h(Count, { full: items > 9 }));
       };
       mount(h(Cart), document.getElementById("cart"));`)}
     <script>
       document.getElementById("save").addEventListener("click", async () => {
         await fetch("/api/cart", { method: "POST" });
         document.querySelector("h1").textContent = "Saved";
       });
       const pay = document.querySelector('[data-testid="checkout-pay"]');
       pay.addEventListener("mouseenter", () => {
         const tip = document.createElement("div");
         tip.id = "tip";
         tip.setAttribute("role", "tooltip");
         tip.style.cssText = "position:absolute;left:16px;top:52px;width:180px;height:24px;background:#333;color:#fff";
         tip.textContent = "Pays with your saved card";
         document.body.append(tip);
       });
       pay.addEventListener("mouseleave", () => document.getElementById("tip")?.remove());
     </script>`,
    {
      api: (route) =>
        route.fulfill({ contentType: "application/json", headers: { "X-Trace-Id": "4bf92f3577b34da6" }, body: "{}" }),
    },
    "/checkout/8f14e45f",
  );
  await page.evaluate(() => {
    const w = window as any;
    w.handle = w.CodepressInteractions.initInteractions({
      sink: w.sink,
      flushIntervalMs: 3_600_000,
      routeSettleMs: 3_600_000,
      clickSettleMs: 100,
      release: "shop-web@1.8.0",
      routeSegments: ["checkout"],
      requestLabel: (url: URL, init?: RequestInit) => `cart.${(init?.method ?? "GET").toLowerCase()}`,
      renders: { surface: "web" },
    });
  });
  await expect.poll(() => counting(page)).toBe(1);
  // A note the user typed and has not sent: focused, populated and dirty in the snapshot's state table.
  await page.fill('[data-testid="order-note"]', "Leave at the door");
  await page.evaluate(() => (window as any).handle.snapshot());
  // Snapshot checks run in idle time after the snapshot.
  await expect.poll(async () => events(await output(page)).some((e) => e.type === "ui.finding")).toBe(true);
  await page.click("#save");
  await expect.poll(async () => events(await output(page)).some((e) => e.type === "ui.click.settled")).toBe(true);
  // A resting pointer opens the tooltip: ui.hover.settled with a hover snapshot.
  await page.mouse.move(790, 590);
  await page.waitForTimeout(100);
  // The pay button's left part, clear of the promo banner over its right half.
  await page.mouse.move(40, 24);
  await expect.poll(async () => events(await output(page)).some((e) => e.type === "ui.hover.settled")).toBe(true);
  // A client-side route change: ui.transition.settled.
  await page.evaluate(() => history.pushState({}, "", "/checkout/8f14e45f/review"));
  await expect.poll(async () => events(await output(page)).some((e) => e.type === "ui.transition.settled")).toBe(true);
  const out = await output(page);
  // The cart renders for every item, and shows a change once: perf.renders as the page is hidden.
  await page.evaluate(() => {
    const { flushSync, set } = (window as any).kit;
    for (let items = 2; items < 12; items++) flushSync(() => set.items(items));
  });
  await setVisibility(page, "hidden");
  const renders = events(await output(page)).find((e) => e.type === "perf.renders");
  expect(renders?.data).toMatchObject({ commits: 10, renders: 30, unneeded: 28 });
  const golden = out.snapshots[0];
  const body = golden.body;
  expect(JSON.stringify(body)).toBe(golden.serialized);
  expect(validateSnapshot(body)).toBe(true);

  const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
  const ids = new Map<string, string>();
  const fixed = (value: string | null) => {
    if (!value) return value;
    if (!ids.has(value)) ids.set(value, uuid(100 + ids.size));
    return ids.get(value)!;
  };
  const hover = events(out).find((e) => e.type === "ui.hover.settled");
  expect(hover.data).toMatchObject({ kind: "pointer", control_id: "checkout-pay", overlay_opened: true });
  expect(events(out).find((e) => e.type === "ui.snapshot" && e.data.sha256 === hover.data.snapshot_sha256)?.data.trigger).toBe("hover");
  const picked = events(out).filter(
    (e) =>
      ["interaction.started", "request.started", "request.completed", "ui.click.settled", "ui.hover.settled", "ui.transition.settled", "perf.summary"].includes(e.type) ||
      (e.type === "ui.snapshot" && (e.data.sha256 === golden.sha256 || e.data.sha256 === hover.data.snapshot_sha256)),
  );
  // A real finding from the SDK's own checks: the banner over the pay button.
  const finding = events(out).find(
    (e) => e.type === "ui.finding" && e.data.check === "layout.overlap" && e.data.snapshot_sha256 === golden.sha256,
  );
  expect(finding?.data.subject.test_id).toBe("checkout-pay");
  expect(finding?.data.other.test_id).toBe("promo-banner");
  const all = [...picked, finding, renders].map((event, index) => ({
    ...event,
    event_id: uuid(index + 1),
    interaction_id: fixed(event.interaction_id),
    source_instance_id: "browser-golden",
    sequence: index + 1,
    occurred_at: new Date(Date.UTC(2026, 10, 1, 12, 0, 0, index * 50)).toISOString(),
  }));
  const batch = {
    batch_id: uuid(1),
    schema_version: 2,
    sdk_version: out.batches[0].sdk_version,
    release: "shop-web@1.8.0",
    events: all,
  };
  expect(validateBatch(batch), JSON.stringify(validateBatch.errors)).toBe(true);
  writeFileSync(resolve(protocol, "v2-snapshot.json"), JSON.stringify(body, null, 2) + "\n");
  writeFileSync(resolve(protocol, "v2-batch.json"), JSON.stringify(batch, null, 2) + "\n");
});
