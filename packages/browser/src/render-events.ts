/**
 * The recorder's side of the render counter (1.7.0): when a window ends, and
 * when its `perf.renders` leaves. Loaded with the counter, and only when the
 * `renders` option is on.
 */
import { createRenderCounter, readRenderCounts, type RenderCounter } from "./renders";
import type { PerfRendersData, RenderSurface } from "./types";
import { filterTestId, now, type TestIdFilter } from "./util";

/** A window ends after this much visible time, at the next flush. */
const WINDOW_MS = 60_000;
/** Longest a finished window waits for another event to travel with. */
const HOLD_MS = 300_000;
/** Most finished windows waiting; the oldest are dropped. */
const MAX_WAITING = 100;

export interface RenderEventsHost {
  surface: RenderSurface;
  root: Element;
  route: string | null;
  testId: TestIdFilter;
  record(data: PerfRendersData, occurredAt: string): void;
  dropped(): void;
}

const showing = (): boolean => document.visibilityState !== "hidden";

export class RenderEvents {
  private counter: RenderCounter | null;
  private waiting: { data: PerfRendersData; at: string }[] = [];
  /** When the oldest waiting window was put there (performance.now). */
  private since = 0;

  constructor(private host: RenderEventsHost) {
    const { root } = host;
    this.counter = createRenderCounter({
      surface: host.surface,
      route: host.route,
      visible: showing(),
      // Nothing inside an excluded subtree, or outside the observed root, is named; it is still counted.
      testId: (value, instance) =>
        instance instanceof Element &&
        root.contains(instance) &&
        !instance.parentElement?.closest("[data-interactions-exclude]")
          ? host.testId(value, instance)
          : null,
    });
  }

  get counting(): boolean {
    return this.counter?.counting ?? false;
  }

  routeChanged(route: string | null): void {
    this.counter?.setRoute(route);
  }

  shown(): void {
    this.counter?.setVisible(showing());
  }

  /** The page is hidden or going away: ends the window. Returns whether anything is waiting to be sent. */
  hidden(): boolean {
    this.counter?.setVisible(false);
    this.endWindow();
    return this.waiting.length > 0;
  }

  /** Counts from outside the page: one finished window. */
  accept(counts: PerfRendersData): void {
    // There is no element for these names; the filter gets the observed root.
    const data = readRenderCounts(counts, (value) => filterTestId(value, this.host.root, this.host.testId) ?? null);
    if (data) this.hold(data);
  }

  /**
   * Called before each batch is built. Ends the window when it is due, then
   * lets the waiting events go if a batch is `leaving` anyway, the page is
   * hidden, or they have waited long enough.
   */
  flush(leaving: boolean): void {
    if (this.counter && this.counter.windowMs() >= WINDOW_MS) this.endWindow();
    if (!this.waiting.length || !(leaving || !showing() || now() - this.since >= HOLD_MS)) return;
    for (const { data, at } of this.waiting.splice(0)) this.host.record(data, at);
  }

  stop(): void {
    this.counter?.stop();
    this.waiting = [];
  }

  private endWindow(): void {
    for (const data of this.counter?.take() ?? []) this.hold(data);
  }

  private hold(data: PerfRendersData): void {
    if (!this.waiting.length) this.since = now();
    this.waiting.push({ data, at: new Date().toISOString() });
    if (this.waiting.length > MAX_WAITING) {
      this.waiting.shift();
      this.host.dropped();
    }
  }
}
