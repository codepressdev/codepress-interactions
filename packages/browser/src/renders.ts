/**
 * Render counter (1.7.0): how often each part of a React screen rerenders, and
 * how many of those rerenders changed nothing on screen. After every commit it
 * walks what React just worked on, in production builds too. It reads React's
 * own tree and never the DOM, so it also runs in React Native.
 *
 * `./renders-boot` must have run before the renderer (react-dom) loaded.
 */
import type { PerfRendersData, RenderSurface } from "./types";
import { clampMs, defaultTestIdFilter, filterTestId, RENDER_SURFACES, safeRoute, type TestIdFilter } from "./util";

export type { PerfRendersData, RenderArea, RenderSurface } from "./types";

/** The same key `./renders-boot` puts its set of listeners under. */
const LISTENERS = Symbol.for("@codepress/interactions-browser/renders");

/** Most areas in one event; the rest count toward `other`. */
const MAX_AREAS = 20;
/** Most area names and routes held in one window; past them, `other` and a null route. */
const MAX_NAMES = 500;
const MAX_ROUTES = 20;
/** The protocol's maximum for a render count: one number above it makes a receiver refuse the whole batch. */
const MAX_COUNT = 1_000_000_000;
/** Fibers visited in one commit; what is left of a larger commit is not counted. */
const MAX_FIBERS = 20_000;
/** Counting stops for the session past this share of visible time... */
const MAX_SHARE = 0.01;
/** ...measured over at least this much of it, so the first screen's burst does not decide. */
const WARMUP_MS = 10_000;

/** The parts of a React fiber the walk reads. */
interface Fiber {
  tag: number;
  flags: number;
  index: number;
  child: Fiber | null;
  sibling: Fiber | null;
  alternate: Fiber | null;
  memoizedProps: any;
  memoizedState: unknown;
  stateNode: unknown;
}

// React's work tags (ReactWorkTags) and flags (ReactFiberFlags), as in React 19.
const HOST_COMPONENT = 5;
const HOST_TEXT = 6;
const SUSPENSE = 13;
const OFFSCREEN = 22;
const HOST_HOISTABLE = 26;
const HOST_SINGLETON = 27;
const PERFORMED_WORK = 1;
const CHILD_DELETION = 16;

/**
 * Function, class, forwardRef and simple memo components. A memo component with
 * its own compare (tag 14) is left out: React wraps the component it renders in
 * it and flags both, so counting it would count one call twice.
 */
const isComponent = (tag: number): boolean => tag === 0 || tag === 1 || tag === 11 || tag === 15;
const isHost = (tag: number): boolean => tag === HOST_COMPONENT || tag === HOST_SINGLETON || tag === HOST_HOISTABLE;

/** Equal by value. Functions count as absent; objects are compared `depth` levels down, plain ones and arrays only. */
function same(a: any, b: any, depth: number): boolean {
  if (typeof a === "function") a = undefined;
  if (typeof b === "function") b = undefined;
  if (a === b || (a == null && b == null) || (a !== a && b !== b)) return true;
  if (!depth || !a || !b || typeof a !== "object" || typeof b !== "object") return false;
  const prototype = Object.getPrototypeOf(a);
  if (prototype !== Object.getPrototypeOf(b)) return false;
  // Anything but a plain object or an array (a Date, a class instance) may differ in ways its keys do not show.
  if (prototype && Object.getPrototypeOf(prototype) && !Array.isArray(a)) return false;
  for (const key in b) if (!same(a[key], b[key], depth - 1)) return false;
  for (const key in a) if (!(key in b) && !same(a[key], undefined, 0)) return false;
  return true;
}

/** The text React puts in an element for its `children` prop; "" when it is not plain text. */
const textOf = (children: unknown): string =>
  typeof children === "string" || typeof children === "number" || typeof children === "bigint" ? `${children}` : "";

function propDiffers(key: string, before: unknown, after: unknown): boolean {
  if (before === after || key === "ref") return false;
  // Element children are fibers of their own and are walked.
  if (key === "children") return textOf(before) !== textOf(after);
  // Deep enough for a React Native style: an array of arrays of objects with a transform.
  return !same(before, after, 5);
}

/** React flags an element as updated whenever its props object is new, so the props themselves are compared. */
function hostChanged(before: any, after: any): boolean {
  if (before === after) return false;
  for (const key in after) if (propDiffers(key, before[key], after[key])) return true;
  for (const key in before) if (!(key in after) && propDiffers(key, before[key], undefined)) return true;
  return false;
}

/** Counts for one route in one window. `renders` and `unneeded` always equal the sum of `areas` and `other`. */
class Tally {
  ms = 0;
  commits = 0;
  mounts = 0;
  walkMs = 0;
  renders = 0;
  unneeded = 0;
  /** Counting stopped itself on this route in this window. */
  stopped = false;
  private areas = new Map<string, [number, number]>();
  private other: [number, number] = [0, 0];

  add(area: string | null, renders: number, unneeded: number): void {
    // Past the protocol's maximum nothing more is counted, so the sums still hold.
    renders = Math.min(renders, MAX_COUNT - this.renders);
    unneeded = Math.min(unneeded, renders);
    if (renders <= 0) return;
    let row = area === null ? this.other : this.areas.get(area);
    if (!row) {
      if (this.areas.size < MAX_NAMES) this.areas.set(area!, (row = [0, 0]));
      else row = this.other;
    }
    row[0] += renders;
    row[1] += unneeded;
    this.renders += renders;
    this.unneeded += unneeded;
  }

  /** The event's data; null when no component ran (React also commits without one), unless it has to say counting stopped. */
  data(surface: RenderSurface, route: string | null): PerfRendersData | null {
    if (!this.renders && !this.mounts && !this.stopped) return null;
    const rows = [...this.areas].sort(([a, x], [b, y]) => y[1] - x[1] || y[0] - x[0] || (a < b ? -1 : 1));
    const other = { renders: this.other[0], unneeded: this.other[1] };
    for (const [, [renders, unneeded]] of rows.splice(MAX_AREAS)) {
      other.renders += renders;
      other.unneeded += unneeded;
    }
    return {
      window_ms: clampMs(this.ms),
      surface,
      route_template: route,
      commits: Math.min(this.commits, MAX_COUNT),
      renders: this.renders,
      unneeded: this.unneeded,
      mounts: Math.min(this.mounts, MAX_COUNT),
      walk_ms: clampMs(this.walkMs),
      stopped: this.stopped,
      areas: rows.map(([area, [renders, unneeded]]) => ({ area, renders, unneeded })),
      other,
    };
  }
}

export interface RenderCounterOptions {
  /** Where the screen is shown. */
  surface: RenderSurface;
  /** The route template on screen now. Default null (unknown). */
  route?: string | null;
  /** Whether the screen is visible now. Default true. Nothing is counted while it is not. */
  visible?: boolean;
  /**
   * Which test IDs may be used as area names: return the ID (or a static
   * replacement) to keep it, null to drop it. `instance` is what the renderer
   * made for the element (a DOM element on the web). Asked once per element and
   * value. Default `defaultTestIdFilter`.
   */
  testId?: (value: string, instance: unknown) => string | null;
  /** A clock in milliseconds that never goes back. Default `performance.now`. */
  now?: () => number;
}

export interface RenderCounter {
  /** False once counting stopped: past its time budget, after an error, or by `stop()`. */
  readonly counting: boolean;
  /** Visible time since the last `take()`. */
  windowMs(): number;
  /** Later commits count toward this route. */
  setRoute(route: string | null): void;
  setVisible(visible: boolean): void;
  /**
   * Ends the window: the `perf.renders` data of each route that has counts.
   * When counting stopped itself, the last one says `stopped` and covers the
   * time up to the stop; later calls return nothing.
   */
  take(): PerfRendersData[];
  stop(): void;
}

/** Starts counting React commits. Null when `./renders-boot` has not run, so there is nothing to listen to. */
export function createRenderCounter(options: RenderCounterOptions): RenderCounter | null {
  const listeners = (globalThis as any).__REACT_DEVTOOLS_GLOBAL_HOOK__?.[LISTENERS] as
    | Set<(root: { current: Fiber }) => void>
    | undefined;
  if (!listeners) return null;

  const now = options.now ?? (() => performance.now());
  const filter = (options.testId ?? defaultTestIdFilter) as TestIdFilter;
  /** Filtered names by element: a row's ID is looked at once, not at every commit. */
  const names = new WeakMap<object, [value: string, name: string | null]>();
  let tallies = new Map<string | null, Tally>();
  let route = safeRoute(options.route);
  let visible = options.visible !== false;
  let counting = true;
  /** Visible time up to `mark`, in the session and in this window, and walk time in the session. */
  let mark = now();
  let sessionMs = 0;
  let windowMs = 0;
  let walkMs = 0;
  // The commit being walked.
  let tally: Tally;
  let visited = 0;

  const tallyOf = (key: string | null): Tally => {
    let found = tallies.get(key);
    if (!found) {
      if (key !== null && tallies.size >= MAX_ROUTES) return tallyOf(null);
      tallies.set(key, (found = new Tally()));
    }
    return found;
  };

  /** Adds the time since `mark` to the current route. A route's time ends when counting does. */
  const settle = (): void => {
    const at = now();
    if (visible) {
      const elapsed = Math.max(0, at - mark);
      sessionMs += elapsed;
      windowMs += elapsed;
      if (counting) tallyOf(route).ms += elapsed;
    }
    mark = at;
  };

  const halt = (): void => {
    if (!counting) return;
    listeners.delete(onCommit);
    settle();
    counting = false;
  };

  /** The element's test ID when it may be recorded. */
  const nameOf = (host: Fiber): string | null => {
    const props = host.memoizedProps;
    const value = props["data-testid"] ?? props.testID;
    if (!value || typeof value !== "string") return null;
    const instance = host.stateNode as Element | null;
    const known = instance && names.get(instance);
    if (known && known[0] === value) return known[1];
    const name = filterTestId(value, instance as Element, filter) ?? null;
    if (instance) names.set(instance, [value, name]);
    return name;
  };

  /** The first element a component renders, through components and fragments, looking at no more than `budget` fibers. */
  const firstHost = (fiber: Fiber, budget: { left: number }): Fiber | null => {
    for (let child = fiber.child; child && budget.left-- > 0; child = child.sibling) {
      const found = isHost(child.tag) ? child : firstHost(child, budget);
      if (found) return found;
    }
    return null;
  };

  /** Counts the components of a subtree that was not there before this commit. */
  const mount = (fiber: Fiber): void => {
    if (visited++ >= MAX_FIBERS) return;
    if (isComponent(fiber.tag)) tally.mounts++;
    for (let child = fiber.child; child && visited < MAX_FIBERS; child = child.sibling) mount(child);
  };

  /**
   * Counts the rerenders in `fiber`, which React worked on in this commit;
   * `before` is the same fiber as it was. `area` is the nearest name above.
   * Returns whether anything in it changed on screen.
   */
  const walk = (fiber: Fiber, before: Fiber, area: string | null): boolean => {
    visited++;
    const { tag } = fiber;
    if (tag === HOST_TEXT) return fiber.memoizedProps !== before.memoizedProps;
    let changed = (fiber.flags & CHILD_DELETION) !== 0;
    if (isHost(tag)) {
      changed = hostChanged(before.memoizedProps, fiber.memoizedProps) || changed;
      area = nameOf(fiber) ?? area;
    } else if (tag === SUSPENSE || tag === OFFSCREEN) {
      // A Suspense fallback or an Activity (both an Offscreen inside) shown or hidden.
      changed = (fiber.memoizedState === null) !== (before.memoizedState === null) || changed;
    }
    // The same child object means React did not go below this fiber.
    if (fiber.child !== before.child) {
      let last = 0;
      for (let child = fiber.child; child; child = child.sibling) {
        if (visited >= MAX_FIBERS) {
          // The rest is not looked at, so nothing above may be called unneeded.
          changed = true;
          break;
        }
        const old = child.alternate;
        if (!old) {
          mount(child);
          changed = true;
          continue;
        }
        // React has cleared its Placement flag by now. A move is a child that was before a sibling it now follows.
        if (old.index < last) changed = true;
        else last = old.index;
        if (walk(child, old, area)) changed = true;
      }
    }
    if ((fiber.flags & PERFORMED_WORK) !== 0 && isComponent(tag)) {
      const own = firstHost(fiber, { left: 50 });
      tally.add((own && nameOf(own)) ?? area, 1, changed ? 0 : 1);
    }
    return changed;
  };

  function onCommit(root: { current: Fiber }): void {
    if (!visible) return;
    // Stays true when something below throws: an error ends counting, like a spent budget.
    let over = true;
    try {
      const start = now();
      tally = tallyOf(route);
      tally.commits++;
      visited = 0;
      const before = root.current.alternate;
      if (before) walk(root.current, before, null);
      const end = now();
      const spent = Math.max(0, end - start);
      tally.walkMs += spent;
      walkMs += spent;
      over = walkMs > MAX_SHARE * Math.max(WARMUP_MS, sessionMs + end - mark);
    } catch {
      /* Never reaches React. */
    }
    if (!over) return;
    halt();
    tally.stopped = true;
  }
  listeners.add(onCommit);

  return {
    get counting() {
      return counting;
    },
    windowMs() {
      settle();
      return windowMs;
    },
    setRoute(next) {
      settle();
      route = safeRoute(next);
    },
    setVisible(next) {
      settle();
      visible = next;
    },
    take() {
      settle();
      const out: PerfRendersData[] = [];
      for (const [key, counts] of tallies) {
        const data = counts.data(options.surface, key);
        if (data) out.push(data);
      }
      tallies = new Map();
      windowMs = 0;
      // The event that says counting stopped is the session's last.
      return out.sort((a, b) => +a.stopped - +b.stopped);
    },
    stop: halt,
  };
}

const countOf = (value: unknown): number =>
  typeof value === "number" && value > 0 ? Math.floor(Math.min(value, MAX_COUNT)) : 0;
const msOf = (value: unknown): number => (typeof value === "number" && value > 0 ? value : 0);

/**
 * Counts handed over from outside the page, made safe to send: names go
 * through `name`, totals are worked out again from the areas, and anything out
 * of range is cut to fit. Null when they are not counts, or say that nothing ran.
 */
export function readRenderCounts(
  input: PerfRendersData,
  name: (value: string) => string | null,
): PerfRendersData | null {
  if (!input || !RENDER_SURFACES.includes(input.surface)) return null;
  const tally = new Tally();
  tally.ms = msOf(input.window_ms);
  tally.walkMs = msOf(input.walk_ms);
  tally.commits = countOf(input.commits);
  tally.mounts = countOf(input.mounts);
  tally.stopped = input.stopped === true;
  const areas = Array.isArray(input.areas) ? input.areas.slice(0, MAX_NAMES) : [];
  for (const row of areas)
    if (row) tally.add(typeof row.area === "string" ? name(row.area) : null, countOf(row.renders), countOf(row.unneeded));
  tally.add(null, countOf(input.other?.renders), countOf(input.other?.unneeded));
  return tally.data(input.surface, safeRoute(input.route_template));
}
