/**
 * Follow-through windows, shared by clicks, hovers and keyboard focus: one
 * MutationObserver that is attached only while a window is open (idle pages
 * pay nothing), the quiet timer that settles a window once nothing happened
 * for `settleMs`, the hard timeout, and bounded detection of dialogs and
 * overlays in added subtrees.
 */
import { STATE } from "./format";
import { STATE_ATTRIBUTES, stateBits } from "./state";
import { now } from "./util";

export const DIALOGS = 'dialog[open],[role="dialog"],[role="alertdialog"],[aria-modal="true"]';
/** Dialogs and what a hover or focus typically opens. `[popover]:popover-open` is tested separately (older browsers throw on it). */
export const OVERLAYS = `${DIALOGS},[role="tooltip"],[role="menu"],[role="listbox"]`;
/** Elements inspected per mutation callback, across all added subtrees. */
export const SCAN_BUDGET = 256;

const OBSERVED_ATTRIBUTES = [
  "class", "hidden", "open", "disabled", "aria-expanded", "aria-hidden",
  "aria-busy", "aria-selected", "aria-checked", "aria-pressed", "aria-modal", "data-skeleton",
];

/** The observer configuration for a follow-through window; `extra` adds attributes (hovers add `style`). */
export const observeOptions = (extra: readonly string[] = []): MutationObserverInit => ({
  subtree: true,
  childList: true,
  characterData: true,
  attributes: true,
  attributeFilter: [...OBSERVED_ATTRIBUTES, ...extra],
});

/** `element` is an overlay: a dialog, tooltip, menu, listbox or an open popover. */
export function isOverlay(element: Element): boolean {
  try {
    if (element.matches(OVERLAYS)) return true;
  } catch {
    return false;
  }
  try {
    return element.matches("[popover]:popover-open");
  } catch {
    return false;
  }
}

/**
 * Looks for an element passing `test` in the subtrees added by `records`,
 * visiting at most `budget` elements in total (the first 32 records, 16 added
 * nodes each).
 */
export function scanAdded(
  records: readonly MutationRecord[],
  test: (element: Element) => boolean,
  budget = SCAN_BUDGET,
): boolean {
  for (let i = 0; i < records.length && i < 32 && budget > 0; i++) {
    const added = records[i].addedNodes;
    for (let j = 0; j < added.length && j < 16 && budget > 0; j++) {
      const node = added[j];
      if (!(node instanceof Element)) continue;
      const walker = node.ownerDocument.createTreeWalker(node, NodeFilter.SHOW_ELEMENT);
      for (let current: Node | null = node; current && budget > 0; current = walker.nextNode()) {
        budget--;
        if (test(current as Element)) return true;
      }
    }
  }
  return false;
}

/** The timing state every follow-through window has. */
export interface FollowWindow {
  t0: number;
  lastEffect: number;
  /** Observed requests still running: a window never settles while one is. */
  inflight: number;
  /**
   * false while the window may not settle yet (a hover still inside its dwell):
   * effects are recorded but start no quiet timer, and whoever commits it calls
   * `scheduleQuiet`. Absent means committed.
   */
  committed?: boolean;
  /**
   * Milliseconds the window must stay open after it went quiet (a busy
   * indicator it showed may still clear as a transient flash); 0 or absent
   * settles it.
   */
  hold?: () => number;
  quiet?: ReturnType<typeof setTimeout>;
  hard?: ReturnType<typeof setTimeout>;
}

export interface FollowerHost<W extends FollowWindow, R extends string> {
  root: Element;
  observe: MutationObserverInit;
  settleMs: number;
  timeoutMs: number;
  /** Mutations while `window` is open. Exceptions are swallowed. */
  records(window: W, records: MutationRecord[]): void;
  /** The window ended: `settled`, `timeout`, or the reason passed to `end`. */
  ended(window: W, reason: R | "settled" | "timeout" | "overlapped"): void;
}

/** One open window at a time: opening another ends the open one as `overlapped`. */
export class Follower<W extends FollowWindow, R extends string = never> {
  current: W | null = null;
  private observer: MutationObserver | null = null;

  constructor(private host: FollowerHost<W, R>) {}

  /**
   * Opens `window` and starts observing. With `settle` false the quiet timer
   * waits for `scheduleQuiet` (a hover still inside its dwell; see `committed`).
   */
  open(window: W, settle = true): void {
    if (this.current) this.end(this.current, "overlapped");
    this.current = window;
    this.observer ??= new MutationObserver((records) => {
      const open = this.current;
      if (!open) return;
      try {
        this.host.records(open, records);
      } catch {
        /* Never affect the page. */
      }
    });
    this.observer.observe(this.host.root, this.host.observe);
    window.hard = setTimeout(() => this.end(window, "timeout"), this.host.timeoutMs);
    if (settle) this.scheduleQuiet(window);
  }

  /** Something happened in `window`: it settles `settleMs` after the last effect. */
  effect(window: W, at = now()): void {
    window.lastEffect = at;
    if (window.inflight === 0 && window.committed !== false) this.scheduleQuiet(window);
  }

  scheduleQuiet(window: W): void {
    clearTimeout(window.quiet);
    const fire = () => {
      if (this.current !== window || window.inflight !== 0) return;
      let wait = 0;
      try {
        wait = window.hold?.() ?? 0;
      } catch {
        /* Settle as usual. */
      }
      if (wait > 0) window.quiet = setTimeout(fire, wait);
      else this.end(window, "settled");
    };
    window.quiet = setTimeout(fire, this.host.settleMs);
  }

  /** Ends `window` if it is the open one and reports it; false when it was not open. */
  end(window: W, reason: R | "settled" | "timeout" | "overlapped"): boolean {
    if (!this.close(window)) return false;
    this.host.ended(window, reason);
    return true;
  }

  /** Drops the open window without reporting it. */
  cancel(): void {
    if (this.current) this.close(this.current);
  }

  stop(): void {
    this.cancel();
    this.observer?.disconnect();
    this.observer = null;
  }

  private close(window: W): boolean {
    if (this.current !== window) return false;
    this.current = null;
    this.observer?.disconnect();
    clearTimeout(window.quiet);
    clearTimeout(window.hard);
    return true;
  }
}

/** Busy and skeleton indicators (1.6.0): what a transient flash is made of. */
export const BUSY_INDICATORS =
  '[aria-busy="true"],[role="progressbar"],progress,[data-skeleton],[data-testid*="skeleton"],.animate-pulse';
/** A busy indicator or subtree shown for less than this is not something a user sees. */
export const TRANSIENT_MIN_MS = 80;
/** A busy indicator shown longer than this is a loading state, not a flash. */
export const TRANSIENT_MAX_MS = 1500;
/** Attributes whose change can make an element a busy indicator or stop it being one. */
const BUSY_ATTRIBUTES = new Set(["aria-busy", "class", "data-skeleton", "role", "data-testid"]);
const STATE_ATTRIBUTE_NAMES = new Set<string>(STATE_ATTRIBUTES);
const SKIP_MOUNT = new Set(["SCRIPT", "STYLE", "LINK", "META", "TEMPLATE", "NOSCRIPT", "BASE", "TITLE"]);
/** Elements followed per window for each measure. */
const MAX_BUSY = 64;
const MAX_MOUNTS = 256;
const MAX_STATEFUL = 256;
/** Added subtrees whose rendering is checked per mutation callback. */
const MOUNT_CHECKS = 16;
const CLAIMED = ~STATE.links_here;

const isBusy = (element: Element): boolean => {
  try {
    return element.matches(BUSY_INDICATORS);
  } catch {
    return false;
  }
};

/** What happened inside a follow-through window and was gone before it settled (1.6.0). Counts only. */
export interface ChurnSummary {
  /** The longest a busy or skeleton indicator that appeared in the window showed before it cleared, 80 to 1500 ms; 0 when none did. */
  transient_busy_ms: number;
  /** Subtrees added in the window, rendered, and removed again at least 80 ms later. */
  transient_mount_count: number;
  /** Elements whose state bits changed more than once in the window (A -> B -> A, or A -> B -> C). */
  state_oscillations: number;
}

/**
 * Sub-settle churn: busy indicators and subtrees that came and went, and
 * state that changed more than once, inside one follow-through window. Fed
 * the window's mutation records; reads no text.
 */
export class Churn {
  private busy = new Map<Element, number>();
  private mounts = new Map<Element, { at: number; rendered: boolean }>();
  /** Per element: state bits after its last change, and how many changes. */
  private stateful = new Map<Element, { bits: number; changes: number }>();
  private busyMax = 0;
  private mountCount = 0;

  records(records: readonly MutationRecord[], at = now()): void {
    let checks = MOUNT_CHECKS;
    /** Per element: each state attribute's value before this callback's first change to it. */
    const touched = new Map<Element, Map<string, string | null>>();
    for (let i = 0; i < records.length && i < 256; i++) {
      const record = records[i];
      if (record.type === "childList") {
        const added = record.addedNodes;
        for (let j = 0; j < added.length && j < 64; j++) {
          const node = added[j];
          if (!(node instanceof Element) || SKIP_MOUNT.has(node.tagName)) continue;
          if (!this.mounts.has(node) && this.mounts.size < MAX_MOUNTS && node.isConnected) {
            let rendered = false;
            if (checks > 0) {
              checks--;
              try {
                rendered = node.getClientRects().length > 0;
              } catch {
                /* Unknown: not counted. */
              }
            }
            this.mounts.set(node, { at, rendered });
          }
          this.scanBusy(node, at);
        }
        continue;
      }
      if (record.type !== "attributes" || !record.attributeName) continue;
      const target = record.target as Element;
      const name = record.attributeName;
      if (BUSY_ATTRIBUTES.has(name)) {
        const busy = isBusy(target);
        if (busy && !this.busy.has(target) && this.busy.size < MAX_BUSY) this.busy.set(target, at);
        else if (!busy && this.busy.has(target)) this.endBusy(target, at);
      }
      if (STATE_ATTRIBUTE_NAMES.has(name)) {
        let byName = touched.get(target);
        if (!byName) touched.set(target, (byName = new Map()));
        if (!byName.has(name)) byName.set(name, record.oldValue);
      }
    }
    // Removed: anything followed that is no longer in the page, however it left.
    for (const [element, mount] of this.mounts) {
      if (element.isConnected) continue;
      this.mounts.delete(element);
      if (mount.rendered && at - mount.at >= TRANSIENT_MIN_MS) this.mountCount++;
    }
    for (const element of [...this.busy.keys()]) if (!element.isConnected) this.endBusy(element, at);
    // State: one change per element per callback, compared with its bits before.
    for (const [element, before] of touched) {
      const after = element.isConnected ? stateBits(element, null) & CLAIMED : 0;
      let seen = this.stateful.get(element);
      if (!seen) {
        if (this.stateful.size >= MAX_STATEFUL) continue;
        const read = (name: string) => (before.has(name) ? before.get(name)! : element.getAttribute(name));
        const start = stateBits(element, null, undefined, read) & CLAIMED;
        this.stateful.set(element, (seen = { bits: start, changes: 0 }));
      }
      if (after !== seen.bits) {
        seen.bits = after;
        seen.changes++;
      }
    }
  }

  /** How long the window must stay open for a busy indicator it showed to clear or reach the flash limit. */
  holdMs(at = now()): number {
    let wait = 0;
    for (const [element, since] of this.busy)
      if (element.isConnected) wait = Math.max(wait, since + TRANSIENT_MAX_MS - at);
    return Math.ceil(Math.max(0, wait));
  }

  summary(): ChurnSummary {
    let oscillations = 0;
    for (const seen of this.stateful.values()) if (seen.changes >= 2) oscillations++;
    return {
      transient_busy_ms: Math.round(this.busyMax),
      transient_mount_count: Math.min(1_000_000, this.mountCount),
      state_oscillations: oscillations,
    };
  }

  private scanBusy(node: Element, at: number): void {
    let budget = SCAN_BUDGET;
    const walker = node.ownerDocument.createTreeWalker(node, NodeFilter.SHOW_ELEMENT);
    for (let current: Node | null = node; current && budget > 0 && this.busy.size < MAX_BUSY; current = walker.nextNode()) {
      budget--;
      const element = current as Element;
      if (!this.busy.has(element) && isBusy(element)) this.busy.set(element, at);
    }
  }

  private endBusy(element: Element, at: number): void {
    const since = this.busy.get(element);
    this.busy.delete(element);
    if (since === undefined) return;
    const shown = at - since;
    if (shown >= TRANSIENT_MIN_MS && shown <= TRANSIENT_MAX_MS) this.busyMax = Math.max(this.busyMax, shown);
  }
}
