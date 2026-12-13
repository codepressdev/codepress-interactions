/**
 * Transition follow-through (1.6.0): what followed a change the user did not
 * make with a click (a route change, a reload or restart landing, a return to
 * the tab, the visual viewport changing under an on-screen keyboard) until the
 * page went quiet, sent as `ui.transition.settled`. The same window measures
 * transient churn (busy indicators, subtrees, state that came and went), and
 * checks what the continuity record says the user had: unsent input on this
 * route, and the path the page left before a reload or restart.
 */
import { stateDiff, trackState, type StateTrack } from "./click-effects";
import type { ContinuityStore, ExitEnvelope } from "./continuity";
import { activeOccluded, FIELD_SELECTOR, editableField, populated, type DirtyTracker } from "./experience";
import { Churn, Follower, observeOptions, type FollowWindow } from "./follow";
import type { PerfSignals, SignalCounters } from "./perf";
import { INTERACTIVE } from "./snapshot";
import type { TransitionSettledData, TransitionTrigger } from "./types";
import { clampMs, now } from "./util";

const MAX_COUNT = 1_000_000;
/** Fields compared with an anchor's control ID on one route. */
const MAX_FIELDS = 2000;

export interface TransitionHost {
  root: Element;
  settleMs: number;
  timeoutMs: number;
  perf: PerfSignals;
  route(): string | null;
  currentHash(): string | null;
  controlId(element: Element): string;
  dirty: DirtyTracker;
  store: ContinuityStore;
  /** Snapshot after settling; resolves with its hash, or null when skipped. */
  snapshotAfter(trigger: TransitionTrigger): Promise<string | null>;
  /** `requestMaxMs`: the slowest request the window waited for (local only). */
  emit(interactionId: string, data: TransitionSettledData, requestMaxMs: number): void;
}

export interface TransitionStart {
  fromRoute: string | null;
  /** The control clicked just before (a link, a reload button), when known. */
  controlId?: string | null;
  /** Time away (see `elapsed_ms`); absent when unknown. */
  elapsedMs?: number | null;
  /** Reload or restart: the envelope the page left, and how to compare its path. */
  exit?: { envelope: ExitEnvelope | null; samePath: (path: string) => boolean };
}

interface TransitionWindow extends FollowWindow, StateTrack {
  id: string;
  trigger: TransitionTrigger;
  fromRoute: string | null;
  controlId: string | null;
  elapsedMs: number | null;
  exit: TransitionStart["exit"];
  before: string | null;
  requests: number;
  failed: number;
  errors: number;
  requestMaxMs: number;
  dirtyBefore: number;
  churn: Churn;
}

type EndReason = "page_hidden";

export class TransitionEffects {
  private follow: Follower<TransitionWindow, EndReason>;
  private removals: (() => void)[] = [];
  private active = false;
  private awaitingAfter = new Set<() => void>();

  constructor(private host: TransitionHost) {
    this.follow = new Follower<TransitionWindow, EndReason>({
      root: host.root,
      observe: { ...observeOptions(["aria-current", "aria-invalid", "aria-disabled", "checked"]), attributeOldValue: true },
      settleMs: host.settleMs,
      timeoutMs: host.timeoutMs,
      records: (window, records) => {
        trackState(window, records);
        window.churn.records(records);
        this.follow.effect(window);
      },
      ended: (window, reason) => this.finish(window, reason),
    });
  }

  start(): void {
    this.active = true;
    this.removals.push(
      this.host.perf.subscribe((delta: Partial<SignalCounters>) => {
        const open = this.follow.current;
        if (open) open.errors += delta.uncaughtErrorCount ?? 0;
      }),
    );
  }

  /** The open transition's trigger, or null. */
  openTrigger(): TransitionTrigger | null {
    return this.follow.current?.trigger ?? null;
  }

  /**
   * Starts following a transition. A route change while a route, reload or
   * restart transition is open is part of it (a redirect); a return to the tab
   * or a viewport change while any is open is too. Otherwise the open one ends
   * as overlapped and is reported.
   */
  begin(trigger: TransitionTrigger, start: TransitionStart): void {
    if (!this.active) return;
    const open = this.follow.current;
    if (open) {
      const navigation = open.trigger === "route" || open.trigger === "reload" || open.trigger === "restart";
      if (trigger !== "route" || navigation) {
        this.follow.effect(open);
        return;
      }
    }
    const t0 = now();
    const window: TransitionWindow = {
      id: crypto.randomUUID(),
      trigger,
      fromRoute: start.fromRoute,
      controlId: start.controlId ?? null,
      elapsedMs: typeof start.elapsedMs === "number" && Number.isFinite(start.elapsedMs) ? start.elapsedMs : null,
      exit: start.exit,
      before: this.host.currentHash(),
      t0,
      lastEffect: t0,
      inflight: 0,
      requests: 0,
      failed: 0,
      errors: 0,
      requestMaxMs: 0,
      dirtyBefore: 0,
      churn: new Churn(),
      moved: new Map(),
      attributeTrack: new Map(),
    };
    window.hold = () => window.churn.holdMs();
    try {
      window.dirtyBefore = this.host.store.anchorsFor(start.fromRoute).length;
    } catch {
      /* Unknown: 0. */
    }
    this.follow.open(window);
  }

  /** Counts a request started now; returns its completion callback. */
  requestStarted(): (failed: boolean) => void {
    const window = this.follow.current;
    if (!window) return () => {};
    window.requests = Math.min(MAX_COUNT, window.requests + 1);
    window.inflight++;
    const started = now();
    window.lastEffect = started;
    clearTimeout(window.quiet);
    let done = false;
    return (failed) => {
      if (done) return;
      done = true;
      if (this.follow.current !== window) return;
      window.requestMaxMs = Math.max(window.requestMaxMs, now() - started);
      window.inflight--;
      if (failed) window.failed++;
      this.follow.effect(window);
    };
  }

  /** Something outside the DOM moved the page on (the visual viewport changed): an effect for the open window. */
  nudge(): void {
    const open = this.follow.current;
    if (open) this.follow.effect(open);
  }

  /** The page is going away: report the open transition now, synchronously. */
  pageHidden(): void {
    if (this.follow.current) this.follow.end(this.follow.current, "page_hidden");
    for (const report of this.awaitingAfter) report();
  }

  stop(): void {
    this.active = false;
    this.awaitingAfter.clear();
    this.follow.stop();
    for (const remove of this.removals) remove();
    this.removals = [];
  }

  private finish(window: TransitionWindow, reason: EndReason | "settled" | "timeout" | "overlapped"): void {
    const end = reason === "settled" ? window.lastEffect : now();
    const route = this.host.route();
    const data: TransitionSettledData = {
      trigger: window.trigger,
      from_route: window.fromRoute,
      route_template: route,
      settle_ms: clampMs(end - window.t0),
      request_count: window.requests,
      request_failed_count: Math.min(MAX_COUNT, window.failed),
      error_count: Math.min(MAX_COUNT, window.errors),
      state_changes: 0,
      state_reverted: false,
      state_oscillations: 0,
      transient_busy_ms: 0,
      transient_mount_count: 0,
      dirty_before: window.dirtyBefore,
      dirty_dropped: 0,
      route_fell_back: false,
      active_occluded: false,
      before_snapshot_hash: window.before,
      after_snapshot_hash: null,
    };
    let dropped: string | null = null;
    try {
      const diff = stateDiff(window, this.host.root);
      data.state_changes = diff.changes;
      data.state_reverted = diff.reverted;
      Object.assign(data, window.churn.summary());
      data.active_occluded = activeOccluded(INTERACTIVE);
      const lost = this.dropped(route);
      data.dirty_dropped = lost.length;
      dropped = lost[0] ?? null;
      if ((window.trigger === "reload" || window.trigger === "restart") && window.exit?.envelope)
        data.route_fell_back = !window.exit.samePath(location.pathname);
    } catch {
      /* What cannot be read stays at its default. */
    }
    const controlId = dropped ?? window.controlId;
    if (controlId) data.control_id = controlId.slice(0, 128);
    if (window.elapsedMs !== null) data.elapsed_ms = clampMs(window.elapsedMs);
    if (reason === "page_hidden") {
      this.host.emit(window.id, data, window.requestMaxMs);
      return;
    }
    let reported = false;
    const report = (hash: string | null) => {
      if (reported) return;
      reported = true;
      this.awaitingAfter.delete(flush);
      if (!this.active) return;
      data.after_snapshot_hash = hash;
      this.host.emit(window.id, data, window.requestMaxMs);
    };
    const flush = () => report(null);
    this.awaitingAfter.add(flush);
    this.host
      .snapshotAfter(window.trigger)
      .catch(() => null)
      .then(report, flush);
  }

  /**
   * Anchors on `route` whose control is in the page again and empty: the
   * user's unsent input was lost. They are forgotten. A control found holding
   * something (the app restored the draft) is followed as dirty again, so
   * sending it clears its anchor.
   */
  private dropped(route: string | null): string[] {
    const anchors = this.host.store.anchorsFor(route);
    if (!anchors.length) return [];
    this.host.dirty.prune();
    const wanted = new Set(anchors.map((anchor) => anchor.controlId));
    const found = new Map<string, Element>();
    const fields = this.host.root.querySelectorAll(FIELD_SELECTOR);
    for (let i = 0; i < fields.length && i < MAX_FIELDS && found.size < wanted.size; i++) {
      const field = fields[i];
      if (!editableField(field)) continue;
      const id = this.host.controlId(field);
      if (wanted.has(id) && !found.has(id)) found.set(id, field);
    }
    const lost: string[] = [];
    for (const [id, field] of found) {
      if (populated(field)) {
        this.host.dirty.adopt(field);
        continue;
      }
      // Still dirty in this page and empty: the app cleared it after a send (a click with a request); not lost here.
      if (this.host.dirty.has(field)) continue;
      lost.push(id);
      this.host.store.remove(route, id);
    }
    return lost;
  }
}
