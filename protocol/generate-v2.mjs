// Generates protocol/v2-*.schema.json. Run: node protocol/generate-v2.mjs protocol
import { writeFileSync } from "node:fs";
const out = process.argv[2];
const base = "https://github.com/quantfive/codepress-interactions/blob/main/protocol/";
const nullable = (schema) => ({ anyOf: [schema, { type: "null" }] });
const str = (max, pattern) => ({ type: "string", maxLength: max, ...(pattern ? { pattern } : {}) });
const int = (min, max) => ({ type: "integer", minimum: min, maximum: max });
const num = (min, max) => ({ type: "number", minimum: min, maximum: max });
const ms = num(0, 86400000);
const count = int(0, 1000000);
const SHA = "^[0-9a-f]{64}$";
const ID = "^[a-zA-Z][a-zA-Z0-9_.:-]{0,127}$";
const ROUTE = "^/[A-Za-z0-9_\\-./:{}\\[\\]*()+@~]{0,255}$";
const LABEL = "^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,63}$";
const TRACE = "^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$";
const strict = (properties, required = Object.keys(properties), extra = {}) => ({
  type: "object",
  additionalProperties: false,
  required,
  properties,
  ...extra,
});

const legacyTypes = [
  "interaction.started",
  "ui.state.changed",
  "request.started",
  "request.completed",
  "operation.started",
  "operation.phase",
  "operation.completed",
  "capture.interrupted",
  "capture.events_dropped",
];
const LegacyData = {
  ...strict(
    {
      control_id: nullable(str(128)),
      surface: nullable(str(128)),
      action: nullable(str(128)),
      route_template: nullable(str(256, ROUTE)),
      feedback_type: nullable(str(64)),
      trace_id: nullable(str(128, TRACE)),
      phase: nullable(str(128)),
      outcome: nullable({
        type: "string",
        enum: ["running", "succeeded", "failed", "cancelled", "pending", "completed", "error", "abandoned"],
      }),
      duration_ms: nullable(ms),
      count: nullable(count),
      request_label: nullable(str(64, LABEL)),
      target_key: {
        ...int(1, 1000000),
        description: "interaction.started for a click: an opaque per-page-session number for the element clicked (the nearest control or label inside control_id, else the clicked element). Only equality is meaningful; rage_click groups by it. Absent before 0.3.0.",
      },
    },
    [],
  ),
  description:
    "v1 event data, unchanged except: sdk_version moved to the batch, request_label (a bounded label returned by the host's requestLabel callback) was added, and target_key was added in 0.3.0.",
};
const TRIGGERS = ["route", "click", "resize", "visible", "manual", "hover", "focus", "visual_viewport"];
const THEMES = ["light", "dark", "unknown"];
const SnapshotData = {
  ...strict({
    sha256: { type: "string", pattern: SHA, description: "SHA-256 of the uncompressed snapshot body bytes; the body is stored at /v2/snapshots/{sha256}." },
    trigger: { type: "string", enum: TRIGGERS, description: "What took the snapshot. hover and focus (added in 1.2.0): an overlay opened after a resting pointer or keyboard focus (see ui.hover.settled). visual_viewport (added in 1.6.0): the visual viewport changed without a window resize (an on-screen keyboard opened or closed, pinch zoom), or a visual_viewport transition settled." },
    route_template: nullable(str(256, ROUTE)),
    viewport_width: int(0, 100000),
    viewport_height: int(0, 100000),
    element_count: int(0, 50000),
    truncated: { type: "boolean" },
    torn: { type: "boolean" },
    bytes: int(0, 10000000),
    walk_ms: ms,
    slices: int(1, 1000000),
    max_slice_ms: ms,
    theme: { type: "string", enum: THEMES, description: "Color scheme on screen, as in the body's viewport.theme. Absent before 0.3.0." },
  }, ["sha256", "trigger", "route_template", "viewport_width", "viewport_height", "element_count", "truncated", "torn", "bytes", "walk_ms", "slices", "max_slice_ms"]),
  description: "A screen was captured. Sent once per distinct sha256 per page session.",
};
const SIGNALS = ["layout_shift", "event_timing", "long_task", "image_error", "uncaught_error"];
const ClickData = {
  ...strict({
    action: { const: "click" },
    control_id: str(128),
    route_template: nullable(str(256, ROUTE)),
    first_feedback_ms: { ...nullable(ms), description: "First DOM change, route change, dialog or focus move after the click; null when none was observed." },
    settle_ms: { ...ms, description: "Time to the last observed effect when settled; otherwise time until the window ended." },
    mutation_count: count,
    request_count: count,
    request_failed_count: count,
    error_count: count,
    long_task_count: { ...nullable(count), description: "Null when long tasks are unavailable in this browser." },
    layout_shift_score: { ...nullable(num(0, 1000)), description: "Null when layout shifts are unavailable in this browser." },
    route_changed: { type: "boolean" },
    dialog_opened: { type: "boolean" },
    focus_moved: { type: "boolean" },
    target_interactive: { type: "boolean", description: "The click landed on a control (button, link, form field, label, summary, control role or tabindex), not only inside a container. Absent before 0.3.0." },
    value_changed: { type: "boolean", description: "An input or change event fired on the clicked field (checkbox, radio, select). Absent before 0.3.0." },
    field_focused: { type: "boolean", description: "The click put focus in a text field, select or editable region; the caret or picker is its effect. Absent before 0.3.0." },
    new_context: { type: "boolean", description: "The click opened a new tab or window (link target, modifier key, download or window.open). Absent before 0.3.0." },
    selection_changed: { type: "boolean", description: "The click changed the text selection or moved the caret (a selectionchange from its own press or while it was open), for example selecting a word with a double-click. rage_click counts it as an answer. Absent before 1.0.0." },
    state_changes: { ...count, description: "Added in 1.5.0. Elements whose state (see the snapshot legend.state bits, all but links_here) differs between the click and the end of its window: elements whose state attributes changed, elements added or removed with state set, and the clicked control itself (including a checkbox's checked). Worked out from the window's DOM changes, not by scanning the page; property-only state of other elements (a field disabled through its fieldset) is not compared. At most about 4000 elements are compared. Absent before 1.5.0." },
    clicked_state_changed: { type: "boolean", description: "Added in 1.5.0. The clicked control's (or the control it landed in) own state bits changed: it became checked, pressed, expanded, current, selected, disabled and so on, or the reverse. Absent before 1.5.0." },
    state_reverted: { type: "boolean", description: "Added in 1.5.0. A state attribute (aria-current, aria-selected, aria-expanded, aria-pressed, aria-checked, aria-disabled, aria-invalid, aria-busy, open, disabled or checked) changed while the click was open and was back where it started when the window ended, for example a tab selected and then unselected again. Absent before 1.5.0." },
    marked_before: { ...count, description: "Added in 1.5.0. Elements marked current (aria-current present and not false) or selected (aria-selected=true) inside the clicked control's nearest nav, navigation, tablist, menu, menubar, listbox or radiogroup, else its nearest landmark, when the click began. Absent when the control is in none." },
    marked_after: { ...count, description: "Added in 1.5.0. The same count when the window ended; a group replaced meanwhile is found again by its position among groups. Absent when marked_before is, or when the group is gone." },
    links_here_after: { ...count, description: "Added in 1.5.0. Same-origin links (a[href]) whose path, trailing slash dropped except for /, equals the page's path when the window ended. The paths themselves are never recorded. Absent before 1.5.0." },
    links_here_marked_after: { ...count, description: "Added in 1.5.0. Of links_here_after, the links that are, or whose parent element is, current or selected. A link here with nothing marked is a page that does not show where the user is. Absent before 1.5.0." },
    transient_busy_ms: { ...ms, description: "Added in 1.6.0. The longest a busy or skeleton indicator ([aria-busy=true], [role=progressbar], progress, [data-skeleton], [data-testid*=skeleton], .animate-pulse) that appeared during the click showed before it cleared, counted only between 80 and 1500 ms; 0 when none did. A window stays open up to 1500 ms after such an indicator appeared so a flash can clear inside it. Absent before 1.6.0." },
    transient_mount_count: { ...count, description: "Added in 1.6.0. Subtrees added during the click that rendered and were removed at least 80 ms later, before it settled. Absent before 1.6.0." },
    state_oscillations: { ...count, description: "Added in 1.6.0. Elements whose state bits (the 1.5.0 bits, all but links_here) changed more than once during the click: A to B and back to A, or A to B to C. Absent before 1.6.0." },
    dirty_dropped: { ...count, description: "Added in 1.6.0. Fields the user had changed and not sent (see the snapshot dirty bit) that held something when the click began and were still in the page but empty when it ended, when the click made no request and was not on a submit control. Absent before 1.6.0." },
    active_occluded: { type: "boolean", description: "Added in 1.6.0. When the click ended, the focused control (an editable field or a control) was at least half inside the layout viewport but less than half inside the visual viewport, or another element was on top at its center. Absent before 1.6.0." },
    overlapped: { type: "boolean", description: "Another click started before this one settled (on both clicks). Counts are never shared between them." },
    incomplete: { type: "boolean", description: "The window ended by timeout or by the page being hidden/unloaded." },
    end_reason: { type: "string", enum: ["settled", "overlapped", "timeout", "page_hidden"] },
    before_sha256: nullable({ type: "string", pattern: SHA }),
    after_sha256: nullable({ type: "string", pattern: SHA }),
  }, [
    "action", "control_id", "route_template", "first_feedback_ms", "settle_ms", "mutation_count",
    "request_count", "request_failed_count", "error_count", "long_task_count", "layout_shift_score",
    "route_changed", "dialog_opened", "focus_moved", "overlapped", "incomplete", "end_reason",
    "before_sha256", "after_sha256",
  ]),
  description:
    "What followed a click until the page was quiet for clickSettleMs with no observed request in flight. Always attribution \"inferred\"; interaction_id is the click's interaction.started id. Requests in the window are counted here and never marked explicit.",
};
const bool = (description) => ({ type: "boolean", description });
const TRANSITION_TRIGGERS = ["route", "reload", "restart", "visibility", "visual_viewport"];
const TransitionData = {
  ...strict({
    trigger: { type: "string", enum: TRANSITION_TRIGGERS, description: "route: the path or route template changed (history, popstate, hashchange to another path), or the first load of a route where the user left unsent input. reload: the page was reloaded (or a discarded tab came back). restart: the page loaded after the app dispatched codepress:prepare-restart on window, within 2 minutes. visibility: the tab became visible again after at least 1 s hidden, or came back from the back-forward cache. visual_viewport: the visual viewport changed without a window resize (an on-screen keyboard, pinch zoom)." },
    from_route: { ...nullable(str(256, ROUTE)), description: "The route the user came from: the previous route (route), the route the page left (reload, restart, read from the exit record kept in localStorage for 2 minutes), the current route (visibility, visual_viewport). Null when unknown." },
    route_template: { ...nullable(str(256, ROUTE)), description: "The route when the transition settled (after any redirect)." },
    control_id: { ...str(128), description: "The control the transition is about: the first field whose unsent input was found empty, else the control clicked within 1 s before a route change or 2 s before the page left (a link, a reload or restart button). Absent when none is known." },
    settle_ms: { ...ms, description: "Time from the transition to its last observed effect (DOM change, request end, viewport change) when settled; otherwise until the window ended." },
    request_count: count,
    request_failed_count: count,
    error_count: count,
    state_changes: { ...count, description: "Elements whose state bits (the 1.5.0 bits, all but links_here) differ between the start and the end of the window, worked out from its DOM changes." },
    state_reverted: bool("A state attribute changed and was back where it started when the window ended."),
    state_oscillations: { ...count, description: "Elements whose state bits changed more than once in the window (A to B to A, or A to B to C)." },
    transient_busy_ms: { ...ms, description: "The longest a busy or skeleton indicator that appeared in the window showed before it cleared, counted only between 80 and 1500 ms; 0 when none did. See ClickSettledData.transient_busy_ms." },
    transient_mount_count: { ...count, description: "Subtrees added in the window that rendered and were removed at least 80 ms later, before it settled." },
    dirty_before: { ...count, description: "Fields with unsent user input on from_route when the transition began (from the continuity record: route template and control ID only, never text)." },
    dirty_dropped: { ...count, description: "Fields with unsent user input on route_template, from earlier on this route or before a reload or restart, that were in the page again and empty when the transition settled. Input submitted with its form, sent with Enter or emptied by deleting or cutting is not unsent." },
    route_fell_back: bool("Reload or restart only: the page left within the last 2 minutes and landed on another path than it left (the paths are compared in the page as salted digests and never sent). False for other triggers, and when the exit record is missing or expired."),
    active_occluded: bool("When the window ended, the focused control was at least half inside the layout viewport but less than half inside the visual viewport, or another element was on top at its center."),
    elapsed_ms: { ...ms, description: "Time away: since the page left (reload, restart), since the tab was hidden (visibility), since the previous route change (route, visual_viewport). Absent when unknown." },
    before_snapshot_hash: { ...nullable({ type: "string", pattern: SHA }), description: "The latest snapshot when the transition began; null when none." },
    after_snapshot_hash: { ...nullable({ type: "string", pattern: SHA }), description: "The snapshot taken when it settled; null when skipped or the page went away." },
  }, [
    "trigger", "from_route", "route_template", "settle_ms", "request_count", "request_failed_count", "error_count",
    "state_changes", "state_reverted", "state_oscillations", "transient_busy_ms", "transient_mount_count",
    "dirty_before", "dirty_dropped", "route_fell_back", "active_occluded", "before_snapshot_hash", "after_snapshot_hash",
  ]),
  description:
    "Added in 1.6.0. What followed a change the user did not make with a click (a route change, a reload or restart landing, a return to the tab, a visual viewport change) until the page was quiet for transitionSettleMs with no observed request in flight. A route change during an open route, reload or restart transition (a redirect) is part of it. Always attribution \"inferred\" with a fresh interaction_id. Counts, booleans and route templates only.",
};
const HoverData = {
  ...strict({
    kind: { type: "string", enum: ["pointer", "focus"], description: "pointer: a mouse or pen pointer (never touch) rested on the control for at least hoverDwellMs. focus: keyboard focus (:focus-visible) reached it." },
    control_id: { ...str(128), description: "The hovered or focused control, identified as a click's control_id is (test ID, else a tag path)." },
    route_template: nullable(str(256, ROUTE)),
    dwell_ms: { ...ms, description: "How long the pointer rested before the hover counted; 0 for focus." },
    settle_ms: { ...ms, description: "Time from the pointer arriving (or focus) to the last observed effect." },
    transition_started: bool("A CSS transition ran on the control, an ancestor, or inside what appeared."),
    animation_started: bool("A CSS animation started on the control, an ancestor, or inside what appeared."),
    nodes_added: bool("Elements were added anywhere in the observed root."),
    overlay_opened: bool("A dialog, tooltip, menu, listbox or popover appeared (added, or shown by an attribute, class or style change, or a popover toggle)."),
    expanded_changed: bool("An aria-expanded attribute changed."),
    class_changed: bool("A class attribute changed on the control, an ancestor, or inside what appeared."),
    style_changed: bool("An inline style changed on the control, an ancestor, or inside what appeared."),
    snapshot_sha256: { ...nullable({ type: "string", pattern: SHA }), description: "The snapshot taken after settling because an overlay opened (trigger hover or focus); null when none was taken." },
    has_hover_handler: { anyOf: [{ type: "boolean" }, { type: "null" }], description: "A React onMouseEnter, onMouseOver, onPointerEnter or onPointerOver handler on the control or up to 3 ancestors; false when they are React elements without one; null when none is a React element." },
  }),
  description:
    "Added in 1.2.0. What followed a resting mouse or pen pointer or a keyboard focus until the page was quiet for hoverSettleMs. Sent only when at least one effect boolean is true; hovers and focuses that changed nothing are counted in perf.summary (hovers_silent, focus_silent). At most one per kind, control and route every hoverRecordIntervalMs (default 30 s) and maxHoverRecordsPerMinute (default 30) per page. Always attribution \"unknown\" with a null interaction_id.",
};
const PerfData = {
  ...strict({
    window_ms: ms,
    layout_shift_score: nullable(num(0, 1000)),
    layout_shift_count: nullable(count),
    long_task_count: nullable(count),
    long_task_ms: nullable(ms),
    event_timing_count: nullable(count),
    event_timing_max_ms: nullable(ms),
    image_error_count: nullable(count),
    uncaught_error_count: nullable(count),
    contrast_unknown: { ...count, description: "Text elements on screens snapshotted in this window whose contrast could not be measured: an image or gradient behind them, opacity below 1 on the way up, or (looked for only around text measuring below 4.5:1) a filter or blend mode on the way up or a positioned layer overlapping them. Absent when zero (and before 1.2.0)." },
    unavailable: { type: "array", uniqueItems: true, maxItems: 5, items: { type: "string", enum: SIGNALS } },
    hovers_silent: { ...count, description: "Mouse or pen hovers in this window that rested past the dwell and changed nothing observable. Absent when zero (always with hovers: false, and before 1.2.0)." },
    focus_silent: { ...count, description: "Keyboard focuses in this window that changed nothing observable. Absent when zero (always with hovers: false, and before 1.2.0)." },
  }, ["window_ms", "layout_shift_score", "layout_shift_count", "long_task_count", "long_task_ms", "event_timing_count", "event_timing_max_ms", "image_error_count", "uncaught_error_count", "unavailable"]),
  description:
    "Performance signal totals since the previous summary. A signal the browser does not support is null and listed in unavailable, never reported as zero.",
};
const SURFACES = ["web", "desktop", "phone_web", "phone_shell"];
/** A busy screen passes a million rerenders in minutes. */
const renderCount = int(0, 1000000000);
const RendersData = {
  ...strict({
    window_ms: { ...ms, description: "Visible time on this route in the window, while counting. Time the page was hidden is left out, and nothing is counted then." },
    surface: { type: "string", enum: SURFACES, description: "Where the screen was shown, as the app says: web (a browser), desktop (a desktop app), phone_web (a page inside a phone app) or phone_shell (a phone app's native screens)." },
    route_template: nullable(str(256, ROUTE)),
    commits: { ...renderCount, description: "React commits." },
    renders: { ...renderCount, description: "Function, class, memo and forwardRef components that ran again. Equals the sum over areas plus other. A component React called and then discarded without a commit is not seen." },
    unneeded: { ...renderCount, description: "Of renders, those beneath which nothing changed on screen: nothing added, removed or moved, no text or element property changed (compared by value, functions ignored), and no Suspense or Activity boundary shown or hidden. A component that only draws to a canvas or runs an effect counts here. Equals the sum over areas plus other; never above renders." },
    mounts: { ...renderCount, description: "Components that ran for the first time." },
    walk_ms: { ...ms, description: "Time the counting took." },
    stopped: bool("Counting stopped itself for the rest of the page session: it passed its time budget (1% of visible time), or failed. The event covers the time up to the stop and is the last one counted in that session."),
    areas: {
      type: "array",
      maxItems: 20,
      uniqueItems: true,
      items: strict({
        area: { ...str(128, ID), description: "The data-testid (testID in React Native) of the component's own first element, else of the nearest element above it, when it passed the test ID filter." },
        renders: renderCount,
        unneeded: renderCount,
      }),
      description: "Parts of the screen, most unneeded first. Names are unique.",
    },
    other: { ...strict({ renders: renderCount, unneeded: renderCount }), description: "Rerenders with no recorded test ID, and those of areas past the first 20." },
  }),
  description:
    "Added in 1.7.0. How often each part of a React screen rerendered on one route in one window (a minute or more of visible time, or up to the page being hidden). Sent only with the renders option, and only when something was counted; waits up to 5 minutes for another event to travel with. Counts are cut at 1000000000. Always attribution \"unknown\" with a null interaction_id.",
};
const POSITIONS = ["static", "relative", "absolute", "fixed", "sticky"];
const ElementRef = strict(
  {
    index: { ...int(-1, 49999), description: "Row in the snapshot's element columns; -1 when not in the snapshot." },
    tag: str(64, "^[a-z][a-z0-9-]{0,63}$"),
    role: nullable(str(32, "^[a-z]{1,32}$")),
    test_id: nullable(str(128, ID)),
    stable_id: { ...str(1024, "^[#*A-Za-z0-9_.:/-]{1,1024}$"), description: "Identity used by the fingerprint: the test ID, or a structural tag path from the nearest ancestor with a test ID (#anchor/div/button), from the root, or after * when cut at 8 tags. Not unique: siblings with the same tags share a path." },
    x: num(-1e7, 1e7),
    y: num(-1e7, 1e7),
    width: num(0, 1e7),
    height: num(0, 1e7),
    position: { type: "string", enum: POSITIONS },
    z_index: nullable(int(-2147483648, 2147483647)),
  },
  ["index", "tag", "x", "y", "width", "height"],
);
const FindingData = {
  ...strict(
    {
      check: { ...str(64, "^[a-z][a-z0-9_]*(\\.[a-z][a-z0-9_]*){1,3}$"), description: "Check identifier: layout.overlap, layout.spill, layout.page_h_scroll, layout.offscreen_control, layout.small_tap_target, layout.clipped_text, click.dead_click, click.rage_click, click.slow_feedback, click.silent_failure, click.effect_not_applied (1.3.0: a control declared with data-interaction-removes, -adds, -sets or -saves what a click must leave behind, and it was not there at settle or after a reload in the same tab; subject is null, control_id is the clicked control), click.error_after_click, stability.stuck_busy, layout.active_element_occluded (1.6.0: a snapshot's focused row is outside_visual_viewport or its center hit point is blocked), state.unsubmitted_input_lost (1.6.0: a ui.click.settled or ui.transition.settled with dirty_dropped > 0; subject is null), navigation.context_lost_on_resume (1.6.0: a reload or restart ui.transition.settled with route_fell_back; route_template is the route the page left), stability.transient_flash (1.6.0: a click or transition whose transient_busy_ms is 80 to 1500 with no request, or only requests that finished within 250 ms), stability.layout_shift, stability.slow_input, stability.broken_image, a11y.low_contrast (1.2.0), a11y.unnamed_control (1.2.0), a11y.no_focus_indicator (added in 1.2.0: keyboard focus reached control_id and its outline, box shadow, border colours and background colour, and those of two ancestors, were the same focused and unfocused; evidence kind_focus is true), a11y.hover_only_content (1.2.0: reported by the Playwright sweep only, never sent by the browser SDK; hovering control_id opened an overlay and keyboard focus on it did not), motion.layout_animation, motion.stuck_animation, motion.offscreen_loop, motion.janky_animation or a11y.reduced_motion_ignored (1.2.0: CSS animations and transitions observed in the page; subject is the animated element with index -1)." },
      check_version: int(1, 1000),
      fingerprint: { type: "string", pattern: "^[0-9a-f]{16,64}$", description: "Stable grouping key: SHA-256 (first 32 hex) of check, route_template, viewport width band and the elements' stable_id (or control_id); never coordinates, scroll offsets or text." },
      route_template: nullable(str(256, ROUTE)),
      snapshot_sha256: nullable({ type: "string", pattern: SHA }),
      viewport_width: int(0, 100000),
      viewport_height: int(0, 100000),
      subject: { ...nullable(ElementRef), description: "The element the finding is about; null when it has no element (click and performance findings without a matching snapshot row)." },
      other: nullable(ElementRef),
      control_id: { ...nullable(str(128)), description: "The clicked control's identifier, for click findings." },
      evidence: {
        type: "object",
        description:
          "Measured facts only, never a verdict or text. Keys are snake_case measurement names, e.g. overlap_px, overlap_ratio, text_overlap_px, blocked_points, tested_points, clip_px, first_feedback_ms, same_stacking_context.",
        maxProperties: 32,
        additionalProperties: false,
        patternProperties: {
          "^[a-z][a-z0-9_]{0,47}$": { anyOf: [{ type: "number", minimum: -1e9, maximum: 1e9 }, { type: "boolean" }, { type: "null" }] },
        },
      },
    },
    ["check", "check_version", "fingerprint", "route_template", "snapshot_sha256", "viewport_width", "viewport_height", "subject", "other", "evidence"],
  ),
  description: "A check matched: a pointer with measured evidence, never a verdict. The browser SDK runs the checks in idle time and sends each fingerprint once per page session; tests and services can run the same checks (@codepress/interactions-browser/detect) over stored snapshots and events.",
};

const envelope = (typeSchema, dataRef, attribution) =>
  strict(
    {
      event_id: { type: "string", format: "uuid" },
      schema_version: { const: 2 },
      interaction_id: nullable({ type: "string", format: "uuid" }),
      operation_id: nullable({ type: "string", format: "uuid" }),
      source: { type: "string", enum: ["browser", "server", "worker"] },
      source_instance_id: { type: "string", minLength: 1, maxLength: 128 },
      sequence: int(0, 9223372036854775807),
      occurred_at: { type: "string", format: "date-time" },
      elapsed_ms: nullable(ms),
      type: typeSchema,
      attribution,
      data: { $ref: dataRef },
    },
    ["event_id", "schema_version", "source", "source_instance_id", "sequence", "occurred_at", "type", "attribution", "data"],
  );
const anyAttribution = { type: "string", enum: ["explicit", "inferred", "unknown"] };
const batch = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  $id: base + "v2-batch.schema.json",
  title: "Batch",
  description:
    "Protocol v2 event batch (POST /v2/batches). Retries reuse identical bytes and IDs. operation.* events require operation_id; ui.* and perf.* events cannot have one. No field carries page text, input values, HTML, URLs, queries or user IDs.",
  ...strict(
    {
      batch_id: { type: "string", format: "uuid" },
      schema_version: { const: 2 },
      sdk_version: str(64, "^[0-9A-Za-z.+-]{1,64}$"),
      release: nullable(str(128, "^[A-Za-z0-9][A-Za-z0-9_.+:@/-]{0,127}$")),
      events: { type: "array", minItems: 1, maxItems: 200, items: { $ref: "#/$defs/Event" } },
    },
    ["batch_id", "schema_version", "sdk_version", "events"],
  ),
  $defs: {
    Event: {
      oneOf: [
        { $ref: "#/$defs/LegacyEvent" },
        { $ref: "#/$defs/SnapshotEvent" },
        { $ref: "#/$defs/ClickSettledEvent" },
        { $ref: "#/$defs/HoverSettledEvent" },
        { $ref: "#/$defs/TransitionSettledEvent" },
        { $ref: "#/$defs/FindingEvent" },
        { $ref: "#/$defs/PerfSummaryEvent" },
        { $ref: "#/$defs/PerfRendersEvent" },
      ],
    },
    LegacyEvent: envelope({ type: "string", enum: legacyTypes }, "#/$defs/LegacyData", anyAttribution),
    SnapshotEvent: envelope({ const: "ui.snapshot" }, "#/$defs/SnapshotData", { const: "unknown" }),
    ClickSettledEvent: envelope({ const: "ui.click.settled" }, "#/$defs/ClickSettledData", { const: "inferred" }),
    HoverSettledEvent: envelope({ const: "ui.hover.settled" }, "#/$defs/HoverSettledData", { const: "unknown" }),
    TransitionSettledEvent: envelope({ const: "ui.transition.settled" }, "#/$defs/TransitionSettledData", { const: "inferred" }),
    FindingEvent: envelope({ const: "ui.finding" }, "#/$defs/FindingData", { type: "string", enum: ["inferred", "unknown"] }),
    PerfSummaryEvent: envelope({ const: "perf.summary" }, "#/$defs/PerfSummaryData", { const: "unknown" }),
    PerfRendersEvent: envelope({ const: "perf.renders" }, "#/$defs/PerfRendersData", { const: "unknown" }),
    LegacyData,
    SnapshotData,
    ClickSettledData: ClickData,
    HoverSettledData: HoverData,
    TransitionSettledData: TransitionData,
    FindingData,
    PerfSummaryData: PerfData,
    PerfRendersData: RendersData,
    ElementRef,
  },
};

const col = (items, desc) => ({ type: "array", maxItems: 50000, items, ...(desc ? { description: desc } : {}) });
const coord = num(-1e7, 1e7);
const size = num(0, 1e7);
const idx = int(-1, 49999);
const FLAGS = { visible: 1, interactive: 2, clipped: 4, scrollable: 8, overlay: 16, ignored: 32, pointer_events_none: 64, opaque: 128, clips_content: 256, in_shadow: 512, popover_open: 1024, ellipsis: 2048, broken_image: 4096, aria_hidden: 8192, allow_overlap: 16384 };
/** Flags 0.2.0 bodies do not list in their legend. */
const STATE = { current: 1, selected: 2, expanded: 4, pressed: 8, checked: 16, disabled: 32, invalid: 64, busy: 128, open: 256, links_here: 512, focused: 1024, populated: 2048, dirty: 4096, outside_visual_viewport: 8192 };
/** State bits 1.5.0 bodies do not list in their legend. */
const LATER_STATE = ["focused", "populated", "dirty", "outside_visual_viewport"];
const LATER_FLAGS = ["popover_open", "ellipsis", "broken_image", "aria_hidden", "allow_overlap"];
const snapshot = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  $id: base + "v2-snapshot.schema.json",
  title: "SnapshotBody",
  description:
    "One screen as element boxes (PUT /v2/snapshots/{sha256}, gzip when supported). sha256 is over the exact uncompressed UTF-8 bytes uploaded. Columnar: every array in `elements` has element_count entries and row i describes the same element; rows are in depth-first pre-order of the rendered (flat) tree, so a parent always precedes its children. Coordinates are CSS pixels relative to the viewport (getBoundingClientRect), rounded to 0.01. Geometry and layout facts only: no text, values, attributes other than role and safe test IDs, URLs or HTML.",
  ...strict({
    schema_version: { const: 2 },
    route_template: nullable(str(256, ROUTE)),
    viewport: strict({
      width: int(0, 100000),
      height: int(0, 100000),
      client_width: int(0, 100000),
      client_height: int(0, 100000),
      device_pixel_ratio: num(0, 100),
      scroll_x: coord,
      scroll_y: coord,
      coarse_pointer: { type: "boolean", description: "(pointer: coarse) matched: the primary input is touch. Absent before 0.3.0." },
      theme: { type: "string", enum: THEMES, description: "Color scheme on screen: the host's theme() option when given (anything outside the enum is unknown), else prefers-color-scheme. Absent before 0.3.0." },
      visual_width: { ...int(0, 100000), description: "Added in 1.6.0. visualViewport.width in CSS px, rounded. Absent without the Visual Viewport API." },
      visual_height: { ...int(0, 100000), description: "Added in 1.6.0. visualViewport.height in CSS px, rounded: less than height under an on-screen keyboard or when zoomed in. Absent without the Visual Viewport API." },
      visual_offset_top: { ...coord, description: "Added in 1.6.0. visualViewport.offsetTop in CSS px, to 0.01: where the visual viewport's top is inside the layout viewport. Absent without the Visual Viewport API." },
    }, ["width", "height", "client_width", "client_height", "device_pixel_ratio", "scroll_x", "scroll_y"]),
    document: strict({ width: size, height: size }),
    element_count: int(0, 50000),
    truncated: { type: "boolean", description: "The walk stopped at maxElements or rows were dropped to fit maxSnapshotBytes." },
    torn: { type: "boolean", description: "The DOM, scroll position or viewport changed between slices of a multi-slice walk." },
    legend: {
      ...strict({
        position: { type: "array", prefixItems: POSITIONS.map((p) => ({ const: p })), items: false, minItems: 5 },
        // Flags added after 0.2.0 are optional so older bodies still validate.
        flags: strict(
          Object.fromEntries(Object.entries(FLAGS).map(([k, v]) => [k, { const: v }])),
          Object.keys(FLAGS).filter((k) => !LATER_FLAGS.includes(k)),
        ),
        hit_points: {
          type: "array",
          prefixItems: ["center", "top_left", "top_right", "bottom_left", "bottom_right"].map((p) => ({ const: p })),
          items: false,
          minItems: 5,
        },
        state: {
          // Bits added in 1.6.0 are optional so 1.5.0 bodies still validate.
          ...strict(
            Object.fromEntries(Object.entries(STATE).map(([k, v]) => [k, { const: v }])),
            Object.keys(STATE).filter((k) => !LATER_STATE.includes(k)),
          ),
          description: "Added in 1.5.0. Bit values of state.bits; present only with a state table. focused, populated, dirty and outside_visual_viewport were added in 1.6.0.",
        },
      }, ["position", "flags", "hit_points"]),
      description: "Fixed decoding tables, repeated in every body so a body is self-describing.",
    },
    dictionaries: strict({
      tag: { type: "array", maxItems: 50000, items: str(64, "^[a-z][a-z0-9-]{0,63}$") },
      role: { type: "array", maxItems: 50000, items: str(32, "^[a-z]{1,32}$") },
      test_id: { type: "array", maxItems: 50000, items: str(128, ID), description: "Safe data-interaction-id or data-testid values." },
    }),
    elements: strict({
      parent: col(idx, "Row of the parent element, -1 for the root."),
      tag: col(int(0, 49999), "Index into dictionaries.tag."),
      role: col(idx, "Index into dictionaries.role (explicit role, else implicit role for common tags), -1 when none."),
      test_id: col(idx, "Index into dictionaries.test_id, -1 when none."),
      x: col(coord),
      y: col(coord),
      width: col(size),
      height: col(size),
      z_index: col(nullable(int(-2147483648, 2147483647)), "Computed z-index; null for auto."),
      position: col(int(0, 4), "Index into legend.position (computed CSS position)."),
      flags: col(int(0, 32767), "Bitmask, see legend.flags. visible: has area, visibility visible, effective opacity > 0.01 and not entirely clipped by an ancestor. interactive: focusable/clickable control that is not disabled. clipped: box extends past an ancestor's overflow clip. scrollable: overflow auto/scroll with overflowing content. overlay: position fixed, absolute with z-index > 0, an open dialog/popover, or role dialog/alertdialog/tooltip/menu/listbox. ignored: matched ignoreSelector, [data-layout-ignore] or [data-interactions-exclude]; recorded as one box, never descended. pointer_events_none: computed pointer-events none. opaque: canvas, iframe, embed, object or video; recorded as one box, never descended. clips_content: the element clips its own overflow. in_shadow: the element's own tree is an open shadow root (slotted light-DOM content is not). popover_open: matches :popover-open. ellipsis: computed text-overflow ellipsis or a line clamp. broken_image: an img that finished loading with no image data. aria_hidden: the element or an ancestor has aria-hidden=true. allow_overlap: the element carries a data-layout-allow-overlap marker (added in 1.2.0; see allow_overlap). Bodies before 0.3.0 never set popover_open, ellipsis, broken_image or aria_hidden."),
      text_length: col(count, "Characters in direct, non-whitespace text node children (trimmed). The text itself is never read into the body."),
    }),
    text_boxes: {
      ...strict({
        element: col(int(0, 49999)),
        x: col(coord),
        y: col(coord),
        width: col(size),
        height: col(size),
        lines: col(int(0, 1000), "Distinct line tops among the text's client rects."),
      }),
      description: "For visible elements with direct text: the union box of that text's rendered client rects (from a Range). Geometry only. An element's box can overlap another while its text does not.",
    },
    hit_tests: {
      ...strict({
        element: col(int(0, 49999)),
        tested: col(int(0, 5), "Points inside the viewport that elementFromPoint answered."),
        blocked: col(int(0, 5), "Tested points whose topmost element is not the control, inside it, or its label."),
        points: col(int(0, 31), "Bitmask of blocked points, see legend.hit_points."),
        top: col(idx, "Row of the topmost element at the first blocked point (or its nearest recorded ancestor that does not contain the control); -1 when unknown."),
      }),
      description: "For visible interactive elements only: elementFromPoint at the center and at the four points 25% in from each edge. elementFromPoint is never called for other elements.",
    },
    allow_overlap: {
      ...strict({
        element: col(int(0, 49999), "Row of an element flagged allow_overlap."),
        other: col(idx, "Row of the element its marker allows, or -1 when the marker allows any element (*)."),
      }),
      description: "Added in 1.2.0. Overlaps allowed in the markup with data-layout-allow-overlap, resolved in the page to row pairs: a marker's space-separated names match elements whose data-interaction-id or data-testid has that value (before the test ID filter), and * matches any element. Only pairs whose boxes intersect are listed, at most 10000. The marker's value is never recorded. Absent when no recorded element carries the marker.",
    },
    contrast: {
      ...strict({
        element: col(int(0, 49999)),
        ratio: col(num(1, 21), "WCAG 2.x contrast ratio of the text colour (alpha composited) against the background behind it, rounded down to 2 decimal places."),
        font_px: col(num(0, 100000), "Computed font size in CSS px, rounded to 0.01."),
        bold: col({ type: "boolean" }, "Computed font weight 700 or more."),
      }),
      description: "Text below 4.5:1, the highest WCAG AA threshold (text at or above it meets every size's minimum and is not listed). Visible elements with direct text, not aria-hidden and not a disabled or aria-disabled control (or inside one), whose background could be worked out: background colours composited up the ancestors onto the canvas (white, or black when the root's color-scheme is dark). Text is left out (and counted in perf.summary contrast_unknown) when a background image or gradient or opacity below 1 is on the way up, its colour is not sRGB, or (looked for only around text measuring below 4.5:1) a filter or mix-blend-mode is on the way up or a positioned element that paints its own layer and is not an ancestor overlaps it. Contrast is worked out for at most maxContrastElements (default 2000) text elements per snapshot. Colours are never recorded. Absent before 1.2.0.",
    },
    unnamed_controls: {
      ...strict({
        element: col(int(0, 49999)),
        has_title: col({ type: "boolean" }, "The control has a title attribute (blank, since a non-blank one would name it)."),
        icon_only: col({ type: "boolean" }, "The control holds an svg, img or picture and no text, or is an image input."),
      }),
      description: "Visible, enabled interactive elements with a role, not aria-hidden, whose accessible name is empty: no aria-labelledby target with text, aria-label, associated label with text, alt (image inputs), title, placeholder, own text (for roles named from content: button, link, checkbox, radio, switch, tab, menu items, option, treeitem) or value (button-type inputs; submit and reset without a value have a default name). Worked out in the page; only these booleans are recorded. Absent before 1.2.0.",
    },
    state: {
      ...strict({
        element: col(int(0, 49999), "Row of an element with at least one state bit set, ascending."),
        bits: col(int(1, 16383), "Bitmask, see legend.state. current: aria-current present and not false. selected: aria-selected=true. expanded: aria-expanded=true. pressed: aria-pressed=true. checked: a checked checkbox or radio, or aria-checked=true. disabled: a disabled form control (:disabled, including inside a disabled fieldset) or aria-disabled=true. invalid: aria-invalid present and not false, or :user-invalid. busy: aria-busy=true. open: an open details or dialog, or an open popover. links_here: a same-origin a[href] whose path, trailing slash dropped except for /, equals the page's path. Added in 1.6.0: focused: the element has focus (the deepest document.activeElement). populated: a text input, textarea or editing host holds a non-empty value, or a select is off its default option (only emptiness is read). dirty: the user changed the field (a trusted input event, or change on a select) in this page session and did not submit its form, press Enter in it or empty it by deleting or cutting. populated and dirty are never set on password, hidden or file inputs, autocomplete one-time-code or cc-* fields, or under data-interactions-exclude. outside_visual_viewport: an interactive or editable visible element at least half inside the layout viewport (by height) of which less than half is inside the visual viewport."),
        truncated: { type: "boolean", description: "More than 10000 recorded elements had state; the rest are not listed." },
      }),
      description: "Added in 1.5.0. What the UI claims about each element, as bits read from ARIA and native state in the page; attribute values, hrefs and paths are never recorded. Elements matching the ignore selector are not listed. Absent when no recorded element has state.",
    },
  }, [
    "schema_version", "route_template", "viewport", "document", "element_count", "truncated", "torn",
    "legend", "dictionaries", "elements", "text_boxes", "hit_tests",
  ]),
};
writeFileSync(`${out}/v2-batch.schema.json`, JSON.stringify(batch, null, 2) + "\n");
writeFileSync(`${out}/v2-snapshot.schema.json`, JSON.stringify(snapshot, null, 2) + "\n");
