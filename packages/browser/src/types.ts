import type { DetectOptions, FindingData } from "./detect/types";
import type { Theme } from "./format";
import type { InteractionSink } from "./sink";
import type { SnapshotSummary } from "./snapshot";

/** Capture evidence asynchronously. No raw DOM text, HTML, input values or URLs are emitted. */
export interface InteractionOptions {
  /** Public project key. Required with `endpoint`; ignored by a custom `sink`. */
  projectKey?: string;
  /** Full service base URL (without /v2/batches). Use this or `sink`. */
  endpoint?: string;
  /** Destination for batches and snapshot bodies instead of `endpoint`. */
  sink?: InteractionSink;
  /** Local diagnostic label; tenant/environment authority comes from the key. */
  environment?: string;
  /** Application release label, e.g. a version or commit. Bounded token, sent per batch. */
  release?: string;
  enabled?: boolean;
  allowedApiOrigins?: string[];
  flushIntervalMs?: number;
  retryBaseMs?: number;
  maxRetries?: number;
  maxQueueEvents?: number;
  maxBatchEvents?: number;
  maxBatchBytes?: number;
  maxMutationRecords?: number;
  requestTimeoutMs?: number;
  /** Explicitly scoped observation root; defaults to document.documentElement. */
  root?: Element;
  /**
   * Maps the current location to a bounded route label. Default: the path with
   * every segment replaced by `:id` unless it is listed in `routeSegments`; never
   * the query or hash.
   */
  routeTemplate?: (location: URL) => string | null | undefined;
  /**
   * Static lowercase path words the default route template may keep, for example
   * `["orders", "items", "settings"]` (pattern `[a-z][a-z_-]*`, at most 32
   * characters, 256 words). Default: none, so every segment is `:id`.
   */
  routeSegments?: string[];
  /** Bounded static label for an observed request. Default: no label. */
  requestLabel?: (url: URL, init: RequestInit | undefined) => string | null | undefined;
  /** Correlation header added to allowed-origin requests. `false` disables it. Default `X-Interaction-Id`. */
  propagateHeader?: string | false;
  /** Capture screen snapshots. Default true. */
  snapshots?: boolean;
  /** Elements per snapshot before it is marked `truncated`. Default 5000 (max 50000). */
  maxElements?: number;
  /** Text elements per snapshot whose contrast is worked out; later text is not measured. Default 2000 (max 50000); 0 turns contrast off. */
  maxContrastElements?: number;
  /** Main-thread time per walk slice before yielding. Default 6 ms (max 50). */
  maxSliceMs?: number;
  /** Uncompressed body size cap; larger bodies drop trailing elements and are `truncated`. Default 1,500,000. */
  maxSnapshotBytes?: number;
  /** Snapshot walks per page session. Default 100. */
  maxSnapshotsPerSession?: number;
  /** DOM quiet time after a route change before a snapshot. Default 1000 ms. */
  routeSettleMs?: number;
  /** Quiet time after a click's last effect before it counts as settled. Default 500 ms. */
  clickSettleMs?: number;
  /** Longest a click is followed before it is reported `incomplete`. Default 10000 ms. */
  clickTimeoutMs?: number;
  /**
   * Follow hovers (mouse or pen) and keyboard focus like clicks, and check that
   * keyboard focus is visible. Default true.
   */
  hovers?: boolean;
  /** How long a mouse or pen pointer must rest on a control before its hover counts. Default 150 ms. */
  hoverDwellMs?: number;
  /** Quiet time after a hover's dwell (or a keyboard focus) and its last effect before it counts as settled. Default 600 ms. */
  hoverSettleMs?: number;
  /** At most one `ui.hover.settled` per control and route in this many ms. Default 30000. */
  hoverRecordIntervalMs?: number;
  /** At most this many `ui.hover.settled` events per minute per page. Default 30. */
  maxHoverRecordsPerMinute?: number;
  /**
   * Quiet time (no DOM change, no observed request in flight) after a route
   * change, reload, restart, return to the tab or visual viewport change before
   * its `ui.transition.settled` is sent (1.6.0). Default 500 ms.
   */
  transitionSettleMs?: number;
  /** Quiet time after the last resize (or visual viewport change) before a snapshot. Default 500 ms. */
  resizeSettleMs?: number;
  /** Delay after the tab becomes visible again before a snapshot. Default 300 ms. */
  visibleSettleMs?: number;
  /** Subtrees recorded as one box flagged `ignored`, never descended. Always includes `[data-layout-ignore]` and `[data-interactions-exclude]`. */
  ignoreSelector?: string;
  /** Run the checks in idle time and send `ui.finding` events, once per fingerprint per page session. Default true. */
  findings?: boolean;
  /** Check thresholds (see `@codepress/interactions-browser/detect`). */
  detect?: Omit<DetectOptions, "now">;
  /**
   * The theme actually showing, for apps with their own theme toggle; read at
   * every snapshot. Anything other than "light", "dark" or "unknown" (or a throw)
   * is recorded as "unknown". Default: the user's `prefers-color-scheme`.
   */
  theme?: () => Theme;
  /**
   * Decides which `data-interaction-id` / `data-testid` values are recorded,
   * wherever one is read: the snapshot `test_id` dictionary, a click's
   * `control_id`, UI state events, and so a finding's `stable_id` and
   * fingerprint. Return the value (or a static replacement) to keep it, `null`
   * to drop it; the element is then identified by its tag path, as if it had
   * no test ID. A throw or a non-string result drops the ID. The
   * result must still be a plain identifier (`[a-zA-Z][a-zA-Z0-9_.:-]*`, at
   * most 128 characters). Replaces the default, `defaultTestIdFilter`, which
   * drops values containing a `.` or a segment with a digit or more than 32
   * characters; call it from the hook to extend it.
   */
  testId?: (value: string, element: Element) => string | null;
  /**
   * Count how often each part of a React screen rerenders, and how many of
   * those rerenders changed nothing on screen, and send the counts as
   * `perf.renders` (1.7.0). `surface` says where the screen is shown. Needs
   * `@codepress/interactions-browser/renders-boot` imported before react-dom.
   * Default: off.
   */
  renders?: { surface: RenderSurface };
}

export interface Diagnostics {
  enabled: boolean;
  queuedEvents: number;
  droppedEvents: number;
  acceptedBatches: number;
  failedBatches: number;
  lastError: string | null;
  adapters: string[];
  attribution: "explicit synchronous runAction only";
  snapshots: {
    taken: number;
    uploaded: number;
    deduplicated: number;
    skipped: number;
    last: SnapshotSummary | null;
  };
  /** Performance signal availability; missing browser APIs are reported `false`. */
  signals: Record<SignalName, boolean>;
}

export interface ActionContext {
  interactionId: string;
  /** Carries this action through an async callback without global async context. */
  fetch: typeof fetch;
}

export interface InteractionHandle {
  flush(): Promise<void>;
  shutdown(): void;
  getDiagnostics(): Diagnostics;
  runAction<T>(name: string, callback: (context: ActionContext) => T): T;
  /** Takes a snapshot now (trigger `manual`). Resolves null when skipped. */
  snapshot(): Promise<SnapshotSummary | null>;
  /**
   * Sends render counts taken outside this page, for example by a native shell
   * around it (1.7.0): one finished window, as `RenderCounter.take()` returns
   * it. Hand over at most one per route a minute. Names go through the `testId`
   * filter with the observed root as the element. Does nothing unless the
   * `renders` option is on.
   */
  recordRenders(counts: PerfRendersData): void;
}

export type SignalName =
  | "layout_shift"
  | "event_timing"
  | "long_task"
  | "image_error"
  | "uncaught_error";

export type LegacyEventType =
  | "interaction.started"
  | "ui.state.changed"
  | "request.started"
  | "request.completed"
  | "capture.interrupted"
  | "capture.events_dropped";

export type EventType =
  | LegacyEventType
  | "ui.snapshot"
  | "ui.click.settled"
  | "ui.hover.settled"
  | "ui.transition.settled"
  | "ui.finding"
  | "perf.summary"
  | "perf.renders";

export type LegacyData = Partial<{
  phase: string;
  action: string;
  control_id: string;
  feedback_type: string;
  outcome: "pending" | "completed" | "error" | "abandoned";
  duration_ms: number;
  count: number;
  trace_id: string;
  route_template: string;
  request_label: string;
  /** Click starts: opaque per-session key of the element clicked (0.3.0). */
  target_key: number;
}>;

export type SnapshotTrigger =
  | "route"
  | "click"
  | "resize"
  | "visible"
  | "manual"
  | "hover"
  | "focus"
  /** 1.6.0: the visual viewport changed (an on-screen keyboard, pinch zoom) without a window resize. */
  | "visual_viewport";

export interface SnapshotEventData {
  sha256: string;
  trigger: SnapshotTrigger;
  route_template: string | null;
  viewport_width: number;
  viewport_height: number;
  element_count: number;
  truncated: boolean;
  torn: boolean;
  bytes: number;
  walk_ms: number;
  slices: number;
  max_slice_ms: number;
  /** Color scheme on screen, as in the body's `viewport.theme`. Absent before 0.3.0. */
  theme?: Theme;
}

export type ClickEndReason =
  | "settled"
  | "overlapped"
  | "timeout"
  | "page_hidden";

export interface ClickSettledData {
  action: "click";
  control_id: string;
  route_template: string | null;
  first_feedback_ms: number | null;
  settle_ms: number;
  mutation_count: number;
  request_count: number;
  request_failed_count: number;
  error_count: number;
  long_task_count: number | null;
  layout_shift_score: number | null;
  route_changed: boolean;
  dialog_opened: boolean;
  focus_moved: boolean;
  /** The click landed on a control (button, link, field, label, summary, control role or tabindex), not only inside a container. */
  target_interactive?: boolean;
  /** An input or change event fired on the clicked field (checkbox, radio, select…). */
  value_changed?: boolean;
  /** The click put focus in a text field, select or editable region: the caret or picker is the effect. */
  field_focused?: boolean;
  /** The click opened a new tab or window (link target, modifier key, download or window.open). */
  new_context?: boolean;
  /** The click changed the text selection or moved the caret (1.0.0). */
  selection_changed?: boolean;
  /** Stateful elements whose state bits (all but links_here) differ between the click and its end (1.5.0). */
  state_changes?: number;
  /** The clicked control's own state bits changed (1.5.0). */
  clicked_state_changed?: boolean;
  /** A state attribute changed and changed back before the click ended (1.5.0). */
  state_reverted?: boolean;
  /** Elements marked current or selected in the control's nearest group when the click began (1.5.0); absent outside a group. */
  marked_before?: number;
  /** The same count at the click's end (1.5.0); absent outside a group, or when the group is gone. */
  marked_after?: number;
  /** Same-origin links pointing at the page's path at the click's end (1.5.0). */
  links_here_after?: number;
  /** Of those, links that are (or whose parent is) current or selected (1.5.0). */
  links_here_marked_after?: number;
  /** 1.6.0: the longest a busy or skeleton indicator that appeared during the click showed before it cleared (80 to 1500 ms); 0 when none did. */
  transient_busy_ms?: number;
  /** 1.6.0: subtrees added during the click, rendered, and removed at least 80 ms later before it settled. */
  transient_mount_count?: number;
  /** 1.6.0: elements whose state bits changed more than once during the click (A -> B -> A, or A -> B -> C). */
  state_oscillations?: number;
  /** 1.6.0: fields the user had changed and not sent that the click left empty, without a request or a submit. */
  dirty_dropped?: number;
  /** 1.6.0: when the click ended, the focused control was mostly outside the visual viewport or its center was covered. */
  active_occluded?: boolean;
  overlapped: boolean;
  incomplete: boolean;
  end_reason: ClickEndReason;
  before_sha256: string | null;
  after_sha256: string | null;
}

/** How a hover was made: a resting mouse or pen pointer, or keyboard focus. */
export type HoverKind = "pointer" | "focus";

/** What followed a hover or keyboard focus (1.2.0). Sent only when at least one effect was seen. */
export interface HoverSettledData {
  kind: HoverKind;
  control_id: string;
  route_template: string | null;
  /** How long the pointer rested before the hover counted; 0 for focus. */
  dwell_ms: number;
  /** Time from the pointer arriving (or focus) to the last observed effect. */
  settle_ms: number;
  /** A CSS transition ran on the control, around it, or in what appeared. */
  transition_started: boolean;
  /** A CSS animation started on the control, around it, or in what appeared. */
  animation_started: boolean;
  /** Elements were added anywhere in the observed root. */
  nodes_added: boolean;
  /** A dialog, tooltip, menu, listbox or popover appeared. */
  overlay_opened: boolean;
  /** An `aria-expanded` attribute changed. */
  expanded_changed: boolean;
  /** A class changed on the control, an ancestor, or what appeared. */
  class_changed: boolean;
  /** An inline style changed on the control, an ancestor, or what appeared. */
  style_changed: boolean;
  /** The snapshot taken because an overlay appeared (trigger `hover` or `focus`); null when none was taken. */
  snapshot_sha256: string | null;
  /** A React hover handler (onMouseEnter/Over, onPointerEnter/Over) on the control or up to 3 ancestors; null on non-React pages. */
  has_hover_handler: boolean | null;
}

/** What started a non-click transition (1.6.0). */
export type TransitionTrigger = "route" | "reload" | "restart" | "visibility" | "visual_viewport";

/**
 * What followed a route change, reload, restart, return to the tab or visual
 * viewport change until the page went quiet (1.6.0). Counts, booleans and
 * route templates only.
 */
export interface TransitionSettledData {
  trigger: TransitionTrigger;
  /** The route the user came from: the previous route, or the route the page left before a reload or restart; null when unknown. */
  from_route: string | null;
  /** The route when the transition settled. */
  route_template: string | null;
  /** The control the transition is about: the first field whose unsent input was lost, else the control clicked just before it (within 1 s of a route change, 2 s of the page leaving). Absent when none is known. */
  control_id?: string;
  settle_ms: number;
  request_count: number;
  request_failed_count: number;
  error_count: number;
  state_changes: number;
  state_reverted: boolean;
  state_oscillations: number;
  transient_busy_ms: number;
  transient_mount_count: number;
  /** Fields with unsent user input on from_route when the transition began. */
  dirty_before: number;
  /** Fields with unsent user input on this route that were found again empty. */
  dirty_dropped: number;
  /** Reload or restart only: the page landed on another path than the one it left (within 2 minutes). */
  route_fell_back: boolean;
  active_occluded: boolean;
  /** Time away: since the page left (reload, restart), was hidden (visibility), or since the previous route change (route, visual_viewport). Absent when unknown. */
  elapsed_ms?: number;
  before_snapshot_hash: string | null;
  after_snapshot_hash: string | null;
}

export interface PerfSummaryData {
  window_ms: number;
  layout_shift_score: number | null;
  layout_shift_count: number | null;
  long_task_count: number | null;
  long_task_ms: number | null;
  event_timing_count: number | null;
  event_timing_max_ms: number | null;
  image_error_count: number | null;
  uncaught_error_count: number | null;
  /** Text elements on screens snapshotted in this window whose contrast could not be measured. Absent before 1.2.0. */
  contrast_unknown?: number;
  unavailable: SignalName[];
  /** Mouse or pen hovers that rested past the dwell and changed nothing observable (1.2.0). Absent when zero. */
  hovers_silent?: number;
  /** Keyboard focuses that changed nothing observable (1.2.0). Absent when zero. */
  focus_silent?: number;
}

/** Where a counted React screen is shown (1.7.0). */
export type RenderSurface = "web" | "desktop" | "phone_web" | "phone_shell";

/** Rerenders of one part of a screen, named by a test ID (1.7.0). */
export interface RenderArea {
  area: string;
  renders: number;
  unneeded: number;
}

/**
 * React rerenders on one route in one window of at least a minute, or up to the
 * page being hidden (1.7.0). `renders` and `unneeded` equal the sum of `areas`
 * and `other`.
 */
export interface PerfRendersData {
  /** Visible time on the route in the window, while counting. */
  window_ms: number;
  surface: RenderSurface;
  route_template: string | null;
  commits: number;
  /** Components that ran again. */
  renders: number;
  /** Of those, the ones beneath which nothing changed on screen. */
  unneeded: number;
  /** Components that ran for the first time. */
  mounts: number;
  /** Time the counting itself took. */
  walk_ms: number;
  /** Counting stopped for the page session: over its time budget, or after an error. */
  stopped: boolean;
  /** At most 20, most unneeded first. */
  areas: RenderArea[];
  /** Rerenders with no recorded test ID at or above them, and those past the 20 areas. */
  other: { renders: number; unneeded: number };
}

export interface EvidenceEvent {
  event_id: string;
  schema_version: 2;
  interaction_id: string | null;
  operation_id: null;
  source: "browser";
  source_instance_id: string;
  sequence: number;
  occurred_at: string;
  type: EventType;
  attribution: "explicit" | "inferred" | "unknown";
  data:
    | LegacyData
    | SnapshotEventData
    | ClickSettledData
    | HoverSettledData
    | TransitionSettledData
    | PerfSummaryData
    | PerfRendersData
    | FindingData;
}

export interface Batch {
  batch_id: string;
  schema_version: 2;
  sdk_version: string;
  release: string | null;
  events: EvidenceEvent[];
}
