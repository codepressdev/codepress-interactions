/**
 * `@codepress/interactions-browser/detect`: checks that turn snapshots and
 * click events into findings. Pure functions over data: no `document`, no
 * `window`, the same results in a browser, in Node and in a test runner.
 *
 * A finding is a pointer, not a verdict: it says these facts were measured
 * here, with evidence. Deciding whether it is a bug is left to whoever reads it.
 */
import type { SnapshotBody } from "../format";
import { layoutFindings } from "./layout";
import { motionFindings, type MotionRun } from "./motion";
import { timelineFindings, type TimelineEvent } from "./timeline";
import { CHECK_NAMES, resolveOptions, type DetectOptions, type Finding, type FindingData } from "./types";

export { focusIndicatorFindings, hoverOnlyFindings, type FocusObservation, type HoverFocusObservation } from "./a11y";
export { EFFECTS, effectFailed, effectFindings, type EffectKind, type EffectObservation } from "./effect";
export { CHECK_IDS, CHECK_NAMES, CHECK_VERSION, EXPERIENCE_EVENT_CHECKS, toFindingData } from "./types";
export { experienceEventFindings, FLASH_MAX_MS, FLASH_MIN_MS, FLASH_REQUEST_MS, type ExperiencePlace } from "./experience";
export type { CheckName, DetectOptions, ElementRef, Evidence, Finding, FindingData } from "./types";
export type { TimelineEvent } from "./timeline";
export type { MotionRun } from "./motion";
export { fingerprint, sha256HexSync, viewportBand } from "./fingerprint";
export type { SnapshotBody } from "../format";

export interface SnapshotInput {
  body: SnapshotBody;
  /** The body's SHA-256, recorded on each finding. */
  sha256?: string | null;
}

/** Layout and image checks for one snapshot body, sorted. */
export function checkSnapshot(
  body: SnapshotBody,
  options: DetectOptions & { sha256?: string | null } = {},
): Finding[] {
  if (!body || typeof body !== "object" || !body.elements) return [];
  return sortFindings(layoutFindings(body, options.sha256 ?? null, resolveOptions(options)));
}

/**
 * Click and stability checks over a timeline of protocol v2 events (for example
 * every batch's `events`, concatenated in order), sorted. Pass `snapshots` to
 * attach the clicked element's box when its before-screen is known.
 */
export function checkEvents(
  events: readonly TimelineEvent[],
  options: DetectOptions & { snapshots?: readonly SnapshotInput[] } = {},
): Finding[] {
  const bodies = new Map<string, SnapshotBody>();
  for (const snapshot of options.snapshots ?? []) if (snapshot.sha256) bodies.set(snapshot.sha256, snapshot.body);
  return sortFindings(timelineFindings(Array.isArray(events) ? events : [], resolveOptions(options), bodies));
}

/**
 * Motion checks (CSS animations and transitions) over observed runs, sorted.
 * The SDK observes runs in the page and runs these itself; a test or a
 * service can pass runs it built.
 */
export function checkMotion(runs: readonly MotionRun[], options: DetectOptions = {}): Finding[] {
  return sortFindings(motionFindings(Array.isArray(runs) ? runs : [], resolveOptions(options)));
}

/** Every check over snapshots, a timeline and motion runs together, sorted. */
export function detect(
  input: { snapshots?: readonly SnapshotInput[]; events?: readonly TimelineEvent[]; motion?: readonly MotionRun[] },
  options: DetectOptions = {},
): Finding[] {
  const resolved = resolveOptions(options);
  const findings: Finding[] = [];
  for (const snapshot of input.snapshots ?? [])
    if (snapshot?.body?.elements) findings.push(...layoutFindings(snapshot.body, snapshot.sha256 ?? null, resolved));
  const bodies = new Map<string, SnapshotBody>();
  for (const snapshot of input.snapshots ?? []) if (snapshot?.sha256) bodies.set(snapshot.sha256, snapshot.body);
  findings.push(...timelineFindings(input.events ?? [], resolved, bodies));
  findings.push(...motionFindings(Array.isArray(input.motion) ? input.motion : [], resolved));
  return sortFindings(findings);
}

/**
 * Priority tier, from measured evidence only:
 * 0: a control's hit test is blocked;
 * 1: text is covered or clipped;
 * 2: everything else;
 * 3: decorative or empty: an element in the finding is a decorative layer (no
 *    text, no control, and `pointer-events: none` or `aria-hidden`), none of
 *    its elements holds text or a control (image stacks, cropped images), or
 *    an overlap covers none of the subject's content (a fixed header over the
 *    top padding of `<main>`).
 * Earlier tiers win: a decorative layer that covers text is tier 1.
 */
export function findingTier(finding: Pick<FindingData, "evidence">): 0 | 1 | 2 | 3 {
  const evidence = finding.evidence ?? {};
  for (const [key, value] of Object.entries(evidence))
    if (key.endsWith("blocked_points") && typeof value === "number" && value > 0) return 0;
  if (evidence.subject_text_covered === true || evidence.text_clipped === true) return 1;
  if (evidence.subject_decorative === true || evidence.other_decorative === true) return 3;
  if (evidence.subject_content_covered === false) return 3;
  const sides = ["subject_has_content", "other_has_content"].filter((key) => key in evidence);
  if (sides.length > 0 && sides.every((key) => evidence[key] === false)) return 3;
  return 2;
}

/** A finding's short check name: `type` on a `Finding`, else the last part of `check` (wire data). */
const nameOf = (finding: Pick<FindingData, "check"> & { type?: string }): string =>
  finding.type ?? finding.check.slice(finding.check.lastIndexOf(".") + 1);

/** Checks whose subject is always a control. */
const CONTROL_CHECKS = new Set<string>(["offscreen_control", "small_tap_target", "unnamed_control"]);

/**
 * The finding is about a control: one of its elements is a control (a button,
 * link, field or control role), it blocks a control inside its subject (an
 * outer pair such as main × widget), or it is a click finding on one.
 */
export function involvesControl(
  finding: Pick<FindingData, "check" | "evidence" | "control_id"> & { type?: string },
): boolean {
  const evidence = finding.evidence ?? {};
  return (
    CONTROL_CHECKS.has(nameOf(finding)) ||
    evidence.subject_interactive === true ||
    evidence.other_interactive === true ||
    (typeof evidence.subject_blocked_controls === "number" && evidence.subject_blocked_controls > 0) ||
    (typeof finding.control_id === "string" && finding.control_id !== "")
  );
}

/**
 * Default order: blocked controls first, then covered text, then the rest, then
 * decorative findings (see `findingTier`). Inside "the rest", findings that
 * involve a control come first (see `involvesControl`). Then by check (in
 * `CHECK_NAMES` order), then as found. Never drops a finding. Takes `Finding`s
 * or `ui.finding` event data as a sink receives it.
 */
export function sortFindings<T extends FindingData>(findings: readonly T[]): T[] {
  const order = (finding: T) => {
    const index = (CHECK_NAMES as readonly string[]).indexOf(nameOf(finding));
    return index < 0 ? CHECK_NAMES.length : index;
  };
  return findings
    .map((finding, index) => {
      const tier = findingTier(finding);
      return { finding, index, tier, control: tier === 2 && !involvesControl(finding) ? 1 : 0, check: order(finding) };
    })
    .sort((a, b) => a.tier - b.tier || a.control - b.control || a.check - b.check || a.index - b.index)
    .map((entry) => entry.finding);
}

const label = (ref: FindingData["subject"]): string => (ref ? ref.stable_id : "?");

/** One readable line per finding (a `Finding` or `ui.finding` data): check, elements, the evidence that ranks it, fingerprint. */
export function formatFinding(finding: FindingData): string {
  const who = finding.subject
    ? `${label(finding.subject)}${finding.other ? ` × ${label(finding.other)}` : ""}`
    : (finding.control_id ?? "(page)");
  const facts = Object.entries(finding.evidence)
    .filter(([key, value]) => value !== null && value !== false && !key.endsWith("structural_id"))
    .map(([key, value]) => (value === true ? key : `${key}=${value}`))
    .join(" ");
  return `${finding.check} ${who} on ${finding.route_template ?? "?"} @${finding.viewport_width}x${finding.viewport_height}: ${facts} [${finding.fingerprint}]`;
}
