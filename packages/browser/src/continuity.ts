/**
 * Continuity across routes, reloads and restarts (1.6.0): a small,
 * content-free record kept in memory and in `localStorage` so the next route
 * or page load can tell whether the user's context survived.
 *
 * - Dirty anchors: `{ routeTemplate, controlId, updatedAt }` for fields the
 *   user changed and has not sent (at most 16, 30 minutes each). Never the
 *   text, never a hash of it.
 * - One exit envelope: where the page was when it went away
 *   (`{ routeTemplate, pathDigest, exitReason, triggerControlId, savedAt }`),
 *   read once by the next load within 2 minutes and deleted on that read. The
 *   path digest is a SHA-256 of the path with a random salt kept beside it; it
 *   is compared in the page only and never sent.
 *
 * Storage that throws (blocked, full, private mode) or is missing leaves
 * everything working in memory for the page's own routes.
 */
import { sha256HexSync } from "./detect/fingerprint";
import { normalizePath } from "./state";

/** The `localStorage` key. */
export const CONTINUITY_KEY = "codepress-interactions:continuity";
/** The `sessionStorage` key naming this tab, so another tab's exit is not read as this one's. */
export const TAB_KEY = "codepress-interactions:tab";
export const MAX_ANCHORS = 16;
export const ANCHOR_TTL_MS = 30 * 60_000;
export const EXIT_TTL_MS = 2 * 60_000;
/** The stored record stays under this many bytes (oldest anchors go first). */
export const MAX_STORED_BYTES = 4096;

export type ExitReason = "pagehide" | "beforeunload" | "hidden" | "restart";
const EXIT_REASONS: readonly ExitReason[] = ["pagehide", "beforeunload", "hidden", "restart"];

export interface Anchor {
  routeTemplate: string | null;
  controlId: string;
  updatedAt: number;
}

export interface ExitEnvelope {
  routeTemplate: string | null;
  pathDigest: string;
  exitReason: ExitReason;
  triggerControlId: string | null;
  savedAt: number;
}

/** As stored: short keys, bounded strings. */
interface Stored {
  v: 1;
  /** Salt for path digests. */
  s: string;
  /** Anchors: [route, control, updatedAt]. */
  a: [string | null, string, number][];
  /** The exit envelope and the tab that wrote it. */
  e?: { r: string | null; p: string; x: ExitReason; c: string | null; t: number; k: string | null };
}

function randomId(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

const shortString = (value: unknown, max: number): value is string => typeof value === "string" && value.length <= max;
const routeOrNull = (value: unknown): value is string | null => value === null || shortString(value, 256);

function local(): Storage | null {
  try {
    return window.localStorage ?? null;
  } catch {
    return null;
  }
}

/**
 * This tab's id, kept in sessionStorage so it survives a reload; null when
 * sessionStorage is unusable, or when there is none yet and `create` is false
 * (a page that never leaves an exit record stores nothing).
 */
function tabId(create: boolean): string | null {
  try {
    const store = window.sessionStorage;
    if (!store) return null;
    let id = store.getItem(TAB_KEY);
    if (!id || !/^[0-9a-f]{32}$/.test(id)) {
      if (!create) return null;
      id = randomId();
      store.setItem(TAB_KEY, id);
    }
    return id;
  } catch {
    return null;
  }
}

function parse(raw: string | null): Stored | null {
  if (!raw || raw.length > MAX_STORED_BYTES * 2) return null;
  try {
    const value = JSON.parse(raw) as Stored;
    if (!value || value.v !== 1 || !shortString(value.s, 64) || !Array.isArray(value.a)) return null;
    const anchors = value.a
      .filter(
        (entry) =>
          Array.isArray(entry) && routeOrNull(entry[0]) && shortString(entry[1], 128) && Number.isFinite(entry[2]),
      )
      .slice(-MAX_ANCHORS);
    const e = value.e;
    const exit =
      e &&
      routeOrNull(e.r) &&
      shortString(e.p, 64) &&
      EXIT_REASONS.includes(e.x) &&
      (e.c === null || shortString(e.c, 128)) &&
      Number.isFinite(e.t) &&
      (e.k === null || shortString(e.k, 64))
        ? e
        : undefined;
    return { v: 1, s: value.s, a: anchors, ...(exit ? { e: exit } : {}) };
  } catch {
    return null;
  }
}

/** A path's digest under a salt: compared in the page, never sent. */
const digest = (salt: string, path: string): string => sha256HexSync(`${salt}\u0000${normalizePath(path)}`).slice(0, 32);

export class ContinuityStore {
  /** The record as last read or written; the only copy when storage is unusable. */
  private memory: Stored;
  private tab: string | null;

  constructor(private now: () => number = Date.now) {
    this.tab = tabId(false);
    this.memory = this.read() ?? { v: 1, s: randomId(), a: [] };
    this.prune(this.memory);
  }


  anchors(): Anchor[] {
    return this.memory.a.map(([routeTemplate, controlId, updatedAt]) => ({ routeTemplate, controlId, updatedAt }));
  }

  anchorsFor(route: string | null): Anchor[] {
    return this.anchors().filter((anchor) => anchor.routeTemplate === route);
  }

  /** Records (or refreshes) an anchor; the oldest goes past the limit. */
  upsert(route: string | null, controlId: string): void {
    // Typing refreshes an anchor at most every 10 s: not one storage write per keystroke.
    const known = this.memory.a.find(([r, c]) => r === route && c === controlId);
    if (known && this.now() - known[2] < 10_000) return;
    this.update((record) => {
      record.a = record.a.filter(([r, c]) => !(r === route && c === controlId));
      record.a.push([route, controlId.slice(0, 128), this.now()]);
      if (record.a.length > MAX_ANCHORS) record.a.splice(0, record.a.length - MAX_ANCHORS);
    });
  }

  remove(route: string | null, controlId: string): void {
    if (!this.memory.a.some(([r, c]) => r === route && c === controlId)) return;
    this.update((record) => {
      record.a = record.a.filter(([r, c]) => !(r === route && c === controlId));
    });
  }

  /** Writes the exit envelope. A restart reason, once written by this page, is not replaced by a later exit. */
  writeExit(
    envelope: Omit<ExitEnvelope, "savedAt" | "pathDigest"> & { path: string },
    keepRestart: boolean,
  ): void {
    this.tab ??= tabId(true);
    this.update((record) => {
      const reason = keepRestart && record.e?.x === "restart" && record.e.k === this.tab ? "restart" : envelope.exitReason;
      record.e = {
        r: envelope.routeTemplate,
        p: digest(record.s, envelope.path),
        x: reason,
        c: envelope.triggerControlId,
        t: this.now(),
        k: this.tab,
      };
    });
  }

  /**
   * The exit envelope this tab (or any tab, for a restart) left, deleted on
   * this read. `expired` is true when one was there but older than 2 minutes.
   * `samePath` compares a path with the one the envelope recorded.
   */
  takeExit(): { envelope: ExitEnvelope | null; expired: boolean; samePath: (path: string) => boolean } {
    const fresh = this.read() ?? this.memory;
    const e = fresh.e;
    const samePath = (path: string) => !!e && digest(fresh.s, path) === e.p;
    if (!e || (e.x !== "restart" && e.k !== this.tab)) return { envelope: null, expired: false, samePath };
    this.update((record) => {
      delete record.e;
    });
    const age = this.now() - e.t;
    if (age > EXIT_TTL_MS || age < -EXIT_TTL_MS) return { envelope: null, expired: true, samePath };
    return {
      envelope: { routeTemplate: e.r, pathDigest: e.p, exitReason: e.x, triggerControlId: e.c, savedAt: e.t },
      expired: false,
      samePath,
    };
  }

  /** The page came back without unloading: its exit envelope no longer describes a departure. */
  clearExit(): void {
    if (!this.memory.e || this.memory.e.k !== this.tab) return;
    this.update((record) => {
      if (record.e?.k === this.tab) delete record.e;
    });
  }

  private read(): Stored | null {
    try {
      return parse(local()?.getItem(CONTINUITY_KEY) ?? null);
    } catch {
      return null;
    }
  }

  private prune(record: Stored): void {
    const cutoff = this.now() - ANCHOR_TTL_MS;
    record.a = record.a.filter(([, , at]) => at >= cutoff);
  }

  /** Read, change, write: another tab's anchors are kept. Storage failures leave the change in memory. */
  private update(change: (record: Stored) => void): void {
    const record = this.read() ?? this.memory;
    change(record);
    this.prune(record);
    let serialized = JSON.stringify(record);
    while (serialized.length > MAX_STORED_BYTES && record.a.length) {
      record.a.shift();
      serialized = JSON.stringify(record);
    }
    this.memory = record;
    try {
      const store = local();
      if (!store) return;
      // The salt stays with the record, so a digest written now still compares on the next load.
      store.setItem(CONTINUITY_KEY, serialized);
    } catch {
      /* Full or blocked storage: memory only. */
    }
  }
}
