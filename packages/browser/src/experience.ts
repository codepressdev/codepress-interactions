/**
 * Experience state (1.6.0): the snapshot state bits that describe the user's
 * own situation rather than what the markup claims: which element has focus,
 * which fields hold something, which the user changed and has not sent, and
 * what an on-screen keyboard (the visual viewport) hides. Values are read only
 * for emptiness and never leave the page; nothing here records text or hashes.
 */
import { STATE } from "./format";

/** Input types that are not text entry. Password, hidden and file are private as well. */
const NON_TEXT_INPUT = new Set([
  "button", "submit", "reset", "image", "checkbox", "radio", "range", "color", "hidden", "file",
]);
const EDITABLE_HOST = '[contenteditable=""],[contenteditable="true"],[contenteditable="plaintext-only"]';
/** Candidates for a control a continuity anchor names. */
export const FIELD_SELECTOR = `input,textarea,select,${EDITABLE_HOST}`;

/**
 * A field the SDK never reads, even for emptiness: password, hidden and file
 * inputs, one-time codes and payment card fields (`autocomplete` one-time-code
 * or cc-*), and anything under `[data-interactions-exclude]`.
 */
export function privateField(element: Element): boolean {
  try {
    if (element.tagName === "INPUT") {
      const type = (element as HTMLInputElement).type.toLowerCase();
      if (type === "password" || type === "hidden" || type === "file") return true;
    }
    const tokens = (element.getAttribute("autocomplete") ?? "").toLowerCase().split(/\s+/);
    if (tokens.some((token) => token === "one-time-code" || token.startsWith("cc-"))) return true;
    return element.closest("[data-interactions-exclude]") !== null;
  } catch {
    return true;
  }
}

/** A field the user types into or picks in: a text-entry input, a textarea, a select or an editing host. */
export function editableField(element: Element): boolean {
  const tag = element.tagName;
  if (tag === "TEXTAREA" || tag === "SELECT") return true;
  if (tag === "INPUT") return !NON_TEXT_INPUT.has((element as HTMLInputElement).type.toLowerCase());
  try {
    // The editing host only: its editable descendants are part of it.
    return element.matches(EDITABLE_HOST) && !element.parentElement?.closest(EDITABLE_HOST);
  } catch {
    return false;
  }
}

/** An editable, non-private field that holds something. Only emptiness is read. */
export function populated(element: Element): boolean {
  if (!editableField(element) || privateField(element)) return false;
  try {
    if (element instanceof HTMLSelectElement) {
      for (const option of Array.from(element.options).slice(0, 1000))
        if (option.selected !== option.defaultSelected) return true;
      // No option marked default: a single select defaults to its first option.
      const hasDefault = Array.from(element.options).some((option) => option.defaultSelected);
      return !element.multiple && !hasDefault && element.selectedIndex > 0;
    }
    if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) return element.value.length > 0;
    return (element.textContent ?? "").trim().length > 0;
  } catch {
    return false;
  }
}

/** The deepest focused element, through open shadow roots; null when focus is on the body or nowhere. */
export function deepActive(): Element | null {
  let active: Element | null = document.activeElement;
  for (let depth = 0; active && depth < 32; depth++) {
    const inner = (active as HTMLElement).shadowRoot?.activeElement;
    if (!inner) break;
    active = inner;
  }
  return active && active !== document.body && active !== document.documentElement ? active : null;
}

/** The visual viewport's band inside the layout viewport, in CSS px, when it differs from the layout viewport. */
export interface VisualBand {
  top: number;
  bottom: number;
  /** Height of the layout viewport without scrollbars. */
  layoutHeight: number;
}

/** The visual viewport, when the browser has the API and it is not the whole layout viewport; else null. */
export function visualBand(): VisualBand | null {
  try {
    const vv = window.visualViewport;
    if (!vv) return null;
    const layoutHeight = document.documentElement.clientHeight || window.innerHeight;
    const top = Number(vv.offsetTop) || 0;
    const height = Number(vv.height);
    if (!Number.isFinite(height) || !(layoutHeight > 0)) return null;
    if (top <= 0.5 && height >= layoutHeight - 1) return null;
    return { top, bottom: top + height, layoutHeight };
  } catch {
    return null;
  }
}

/** What changed in the visual viewport, coarse enough that a plain window resize does not count. */
export function visualKey(): string {
  try {
    const vv = window.visualViewport;
    if (!vv) return "";
    const layoutHeight = document.documentElement.clientHeight || window.innerHeight;
    return `${Math.round(layoutHeight - vv.height)}:${Math.round(vv.offsetTop)}:${Math.round((vv.scale || 1) * 100)}`;
  } catch {
    return "";
  }
}

const overlap = (a0: number, a1: number, b0: number, b1: number): number => Math.max(0, Math.min(a1, b1) - Math.max(a0, b0));

/**
 * At least half of the box's height is inside the layout viewport and less
 * than half is inside the visual viewport: the user cannot see it (an
 * on-screen keyboard covers it, or the page is zoomed away from it).
 */
export function outsideVisual(top: number, height: number, band: VisualBand | null): boolean {
  if (!band || !(height > 0)) return false;
  const bottom = top + height;
  if (overlap(top, bottom, 0, band.layoutHeight) < height / 2) return false;
  return overlap(top, bottom, band.top, band.bottom) < height / 2;
}

export interface ExperienceContext {
  active: Element | null;
  band: VisualBand | null;
  /** Whether the user changed a field and has not sent it; absent outside the SDK runtime. */
  dirty?: (element: Element) => boolean;
}

/** The context the snapshot walk reads once per walk. */
export function experienceContext(dirty?: (element: Element) => boolean): ExperienceContext {
  return { active: deepActive(), band: visualBand(), dirty };
}

/** The 1.6.0 state bits of one element (focused, populated, dirty, outside_visual_viewport); `visible` is the snapshot's visible flag. */
export function experienceBits(
  element: Element,
  top: number,
  height: number,
  interactive: boolean,
  visible: boolean,
  ctx: ExperienceContext,
): number {
  let bits = 0;
  if (element === ctx.active) bits |= STATE.focused;
  const editable = editableField(element);
  if (editable && !privateField(element)) {
    if (populated(element)) bits |= STATE.populated;
    if (ctx.dirty?.(element)) bits |= STATE.dirty;
  }
  if (visible && (interactive || editable) && outsideVisual(top, height, ctx.band)) bits |= STATE.outside_visual_viewport;
  return bits;
}

/** Most dirty fields remembered in memory. */
const MAX_DIRTY = 64;

export interface DirtyHost {
  root: Element;
  /** A field became dirty (true) or was sent or emptied by the user (false). */
  changed(field: Element, dirty: boolean): void;
  /** Accept untrusted (script-dispatched) events: for tests only. */
  acceptUntrusted?: boolean;
}

/**
 * Fields the user changed and has not sent. A trusted input event on a
 * non-private editable field (or change on a select) marks it; submitting its
 * form, pressing Enter in it (a sent message; a line break marks it again) or
 * emptying it by deleting or cutting clears it.
 */
export class DirtyTracker {
  private fields = new Set<Element>();
  private removals: (() => void)[] = [];

  constructor(private host: DirtyHost) {}

  start(): void {
    const on = (type: string, listener: (event: Event) => void) => {
      const guarded = (event: Event) => {
        try {
          if (!event.isTrusted && !this.host.acceptUntrusted) return;
          listener(event);
        } catch {
          /* Never affect the page. */
        }
      };
      document.addEventListener(type, guarded, true);
      this.removals.push(() => document.removeEventListener(type, guarded, true));
    };
    on("input", (event) => {
      const field = this.fieldOf(event);
      if (!field) return;
      const inputType = (event as InputEvent).inputType ?? "";
      if (!populated(field) && (inputType.startsWith("delete") || inputType === "historyUndo")) this.clear(field);
      else this.mark(field);
    });
    on("change", (event) => {
      const field = this.fieldOf(event);
      // Text fields had their input events; a select's change is its edit.
      if (field instanceof HTMLSelectElement) this.mark(field);
    });
    on("submit", (event) => {
      const form = event.target;
      if (!(form instanceof HTMLFormElement)) return;
      for (const field of [...this.fields])
        if ((field as HTMLInputElement).form === form || form.contains(field)) this.clear(field);
    });
    on("keydown", (event) => {
      const key = event as KeyboardEvent;
      if (key.key !== "Enter" || key.shiftKey || key.altKey || key.isComposing) return;
      const field = this.fieldOf(event);
      if (field && this.fields.has(field) && !(field instanceof HTMLSelectElement)) this.clear(field);
    });
  }

  stop(): void {
    for (const remove of this.removals) remove();
    this.removals = [];
    this.fields.clear();
  }

  has(field: Element): boolean {
    return this.fields.has(field);
  }

  /** Dirty fields still in the page. */
  connected(): Element[] {
    return [...this.fields].filter((field) => field.isConnected);
  }

  /** Marks a field the page restored with the user's unsent input, so sending it clears its anchor. */
  adopt(field: Element): void {
    if (this.fields.has(field) || this.fields.size >= MAX_DIRTY) return;
    this.fields.add(field);
  }

  /** Forgets a field: sent, emptied, or reported as dropped. */
  clear(field: Element): void {
    if (!this.fields.delete(field)) return;
    this.host.changed(field, false);
  }

  /** Forgets fields that left the page, without telling the host: their anchors wait for the user's return. */
  prune(): void {
    for (const field of this.fields) if (!field.isConnected) this.fields.delete(field);
  }

  private mark(field: Element): void {
    if (!this.fields.has(field)) {
      if (this.fields.size >= MAX_DIRTY) this.prune();
      if (this.fields.size >= MAX_DIRTY) return;
      this.fields.add(field);
    }
    this.host.changed(field, true);
  }

  private fieldOf(event: Event): Element | null {
    const path = typeof event.composedPath === "function" ? event.composedPath() : [];
    let target = (path[0] ?? event.target) as Element | null;
    if (!(target instanceof Element)) return null;
    // Typing inside an editing host: the host is the field.
    if (!editableField(target)) target = target.closest(EDITABLE_HOST);
    if (!target || !editableField(target) || privateField(target)) return null;
    // A field in a shadow tree is inside the root when its host is.
    let anchor: Element = target;
    for (let depth = 0; depth < 32; depth++) {
      const scope = anchor.getRootNode();
      if (!(scope instanceof ShadowRoot)) break;
      anchor = scope.host;
    }
    const root = this.host.root;
    return root === anchor || root.contains(anchor) ? target : null;
  }
}

/**
 * The focused control is hidden from the user: at least half inside the
 * layout viewport, yet mostly outside the visual viewport, or something else
 * is on top at its center. `interactive` is the selector of controls besides
 * editable fields.
 */
export function activeOccluded(interactive: string): boolean {
  try {
    const active = deepActive();
    if (!active || (!editableField(active) && !active.matches(interactive))) return false;
    const rect = active.getBoundingClientRect();
    if (!(rect.width > 0 && rect.height > 0)) return false;
    const view = document.documentElement;
    const layoutHeight = view.clientHeight || window.innerHeight;
    const layoutWidth = view.clientWidth || window.innerWidth;
    // Scrolled out of the page's own viewport is off screen, not covered.
    if (overlap(rect.top, rect.bottom, 0, layoutHeight) < rect.height / 2) return false;
    if (outsideVisual(rect.top, rect.height, visualBand())) return true;
    const x = rect.left + rect.width / 2;
    const y = rect.top + rect.height / 2;
    if (x < 0 || y < 0 || x >= layoutWidth || y >= layoutHeight) return false;
    const scope = active.getRootNode() as Document | ShadowRoot;
    if (typeof scope.elementFromPoint !== "function") return false;
    const hit = scope.elementFromPoint(x, y);
    if (!hit) return false;
    return !(hit === active || active.contains(hit) || (hit instanceof HTMLLabelElement && hit.control === active));
  } catch {
    return false;
  }
}
