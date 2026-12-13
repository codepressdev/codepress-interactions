/**
 * Experience checks (1.6.0), derived from the generalized primitives rather
 * than written for one bug each:
 *
 * - `layout.active_element_occluded` (snapshot): the focused control is
 *   mostly outside the visual viewport (under an on-screen keyboard) or
 *   something covers its center.
 * - `state.unsubmitted_input_lost` (click or transition): input the user
 *   typed and never sent was found again empty (`dirty_dropped > 0`).
 * - `navigation.context_lost_on_resume` (reload or restart): the page landed
 *   on another path than the one it left (`route_fell_back`).
 * - `stability.transient_flash` (click or transition): a busy or skeleton
 *   indicator showed for 80 to 1500 ms and cleared, with no request, or only
 *   requests that finished within 250 ms, to explain it.
 *
 * Pure functions over snapshot bodies and event data.
 */
import { STATE } from "../format";
import { fingerprint, viewportBand } from "./fingerprint";
import type { Context } from "./layout";
import { emit } from "./layout";
import { CHECK_IDS, CHECK_VERSION, boundEvidence, type CheckName, type Evidence, type Finding, type ResolvedOptions } from "./types";

/** A transient flash: shortest and longest busy time that counts. */
export const FLASH_MIN_MS = 80;
export const FLASH_MAX_MS = 1500;
/** Requests that finished within this many ms do not explain a flash: the indicator was not needed. */
export const FLASH_REQUEST_MS = 250;

const num = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) ? value : null);
const str = (value: unknown): string | null => (typeof value === "string" && value ? value : null);

/** `layout.active_element_occluded` over one snapshot body. */
export function occludedFocus(ctx: Context): void {
  const { body, view } = ctx;
  const state = body.state;
  if (!state || !Array.isArray(state.element) || !Array.isArray(state.bits)) return;
  const n = Math.min(state.element.length, state.bits.length);
  for (let i = 0; i < n; i++) {
    const row = state.element[i];
    const bits = state.bits[i];
    if (!Number.isInteger(row) || row < 0 || row >= view.n || !(bits & STATE.focused)) continue;
    const outside = (bits & STATE.outside_visual_viewport) !== 0;
    const hit = view.hitRows.get(row);
    const points = hit === undefined ? 0 : body.hit_tests.points[hit] ?? 0;
    const centerBlocked = (points & 1) !== 0;
    if (!outside && !centerBlocked) continue;
    const top = centerBlocked && hit !== undefined ? body.hit_tests.top[hit] : -1;
    const other = Number.isInteger(top) && top >= 0 && top < view.n && top !== row ? top : null;
    const box = view.box[row];
    const vp = body.viewport ?? ({} as typeof body.viewport);
    const visualTop = num(vp.visual_offset_top) ?? 0;
    const visualHeight = num(vp.visual_height);
    const height = box.bottom - box.top;
    const inside =
      visualHeight === null || !(height > 0)
        ? null
        : Math.round((Math.max(0, Math.min(box.bottom, visualTop + visualHeight) - Math.max(box.top, visualTop)) / height) * 10000) / 10000;
    emit(ctx, "active_element_occluded", row, other, {
      outside_visual_viewport: outside,
      center_blocked: centerBlocked,
      hit_blocked_points: hit === undefined ? null : body.hit_tests.blocked[hit] ?? null,
      visual_ratio: inside,
      populated: (bits & STATE.populated) !== 0,
      dirty: (bits & STATE.dirty) !== 0,
      viewport_height: num(vp.height),
      visual_height: visualHeight,
      visual_offset_top: num(vp.visual_offset_top),
      subject_interactive: view.has(row, 2),
    });
  }
}

/** Where an event-derived finding is placed. */
export interface ExperiencePlace {
  route: string | null;
  width: number;
  height: number;
  sha256: string | null;
}

/**
 * The event checks for one `ui.click.settled` or `ui.transition.settled`
 * event's data. `requestMaxMs` (the slowest request the window waited for) is
 * known only in the page; without it a flash needs `request_count` 0.
 */
export function experienceEventFindings(
  type: string,
  data: Record<string, unknown>,
  place: ExperiencePlace,
  options: ResolvedOptions,
  interactionId: string | null = null,
  requestMaxMs?: number,
): Finding[] {
  const out: Finding[] = [];
  if (type !== "ui.click.settled" && type !== "ui.transition.settled") return out;
  const transition = type === "ui.transition.settled";
  const trigger = transition ? str(data.trigger) : "click";
  const controlId = str(data.control_id);
  const build = (check: CheckName, route: string | null, identity: string | null, evidence: Evidence) =>
    out.push({
      type: check,
      check: CHECK_IDS[check],
      check_version: CHECK_VERSION,
      fingerprint: fingerprint(check, route, viewportBand(place.width, options.viewportBands), [identity]),
      route_template: route,
      snapshot_sha256: place.sha256,
      viewport_width: Math.max(0, Math.round(place.width)),
      viewport_height: Math.max(0, Math.round(place.height)),
      subject: null,
      other: null,
      control_id: controlId,
      interaction_id: interactionId,
      evidence: boundEvidence(evidence),
    });
  const route = data.route_template === undefined ? place.route : str(data.route_template);
  const requests = num(data.request_count) ?? 0;
  const dropped = num(data.dirty_dropped) ?? 0;
  if (options.checks.has("unsubmitted_input_lost") && dropped > 0)
    build("unsubmitted_input_lost", route, controlId ?? trigger, {
      dirty_dropped: dropped,
      dirty_before: num(data.dirty_before),
      transition: transition,
      reload: trigger === "reload" || trigger === "restart",
      request_count: requests,
      elapsed_ms: num(data.elapsed_ms),
    });
  if (
    options.checks.has("context_lost_on_resume") &&
    transition &&
    (trigger === "reload" || trigger === "restart") &&
    data.route_fell_back === true
  ) {
    // Placed on the route the user was on: that is the page that did not survive.
    const from = str(data.from_route);
    build("context_lost_on_resume", from ?? route, trigger, {
      restart: trigger === "restart",
      elapsed_ms: num(data.elapsed_ms),
      settle_ms: num(data.settle_ms),
      request_count: requests,
      request_failed_count: num(data.request_failed_count),
      dirty_before: num(data.dirty_before),
    });
  }
  const busy = num(data.transient_busy_ms) ?? 0;
  const quickRequests = requests === 0 || (requestMaxMs !== undefined && requestMaxMs <= FLASH_REQUEST_MS);
  if (
    options.checks.has("transient_flash") &&
    busy >= FLASH_MIN_MS &&
    busy <= FLASH_MAX_MS &&
    quickRequests &&
    data.end_reason !== "page_hidden"
  )
    build("transient_flash", route, controlId ?? trigger, {
      transient_busy_ms: busy,
      transient_mount_count: num(data.transient_mount_count),
      state_oscillations: num(data.state_oscillations),
      request_count: requests,
      request_max_ms: requestMaxMs === undefined ? null : Math.round(requestMaxMs),
      settle_ms: num(data.settle_ms),
      transition: transition,
    });
  return out;
}
