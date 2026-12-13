/**
 * When to take snapshots: route settled (including the first load), resize
 * settled, visual viewport settled (1.6.0: an on-screen keyboard or pinch zoom
 * without a window resize) and tab visible again (including a page restored
 * from the back-forward cache). Click-settled snapshots are requested by click
 * follow-through. Nothing runs while the tab is hidden.
 */
import { visualKey } from "./experience";
import type { SnapshotTrigger } from "./types";

export interface TriggerHost {
  routeSettleMs: number;
  resizeSettleMs: number;
  visibleSettleMs: number;
  run(trigger: SnapshotTrigger): void;
}

export class SnapshotTriggers {
  private routeTimer?: ReturnType<typeof setTimeout>;
  private resizeTimer?: ReturnType<typeof setTimeout>;
  private visibleTimer?: ReturnType<typeof setTimeout>;
  private visualTimer?: ReturnType<typeof setTimeout>;
  private removals: (() => void)[] = [];

  constructor(private host: TriggerHost) {}

  start(): void {
    const onResize = () => {
      clearTimeout(this.resizeTimer);
      if (hidden()) return;
      this.resizeTimer = setTimeout(() => this.fire("resize"), this.host.resizeSettleMs);
    };
    const onVisibility = () => {
      if (hidden()) {
        this.cancel();
        return;
      }
      clearTimeout(this.visibleTimer);
      this.visibleTimer = setTimeout(() => this.fire("visible"), this.host.visibleSettleMs);
    };
    // A page restored from the back-forward cache is a screen again.
    const onPageShow = (event: Event) => {
      if ((event as PageTransitionEvent).persisted) onVisibility();
    };
    // The visual viewport alone: a window resize moves both viewports together and keeps the key.
    let lastVisual = visualKey();
    const onVisual = () => {
      const key = visualKey();
      if (key === lastVisual) return;
      lastVisual = key;
      clearTimeout(this.visualTimer);
      if (hidden()) return;
      this.visualTimer = setTimeout(() => this.fire("visual_viewport"), this.host.resizeSettleMs);
    };
    window.addEventListener("resize", onResize);
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pageshow", onPageShow);
    this.removals.push(
      () => window.removeEventListener("resize", onResize),
      () => document.removeEventListener("visibilitychange", onVisibility),
      () => window.removeEventListener("pageshow", onPageShow),
    );
    try {
      const vv = window.visualViewport;
      if (vv) {
        vv.addEventListener("resize", onVisual);
        vv.addEventListener("scroll", onVisual);
        this.removals.push(
          () => vv.removeEventListener("resize", onVisual),
          () => vv.removeEventListener("scroll", onVisual),
        );
      }
    } catch {
      /* No visual viewport: nothing to follow. */
    }
    // The first screen is a settled route.
    this.routeChanged();
  }

  /** A route changed: snapshot after routeSettleMs without another route change. */
  routeChanged(): void {
    clearTimeout(this.routeTimer);
    if (hidden()) return;
    this.routeTimer = setTimeout(() => this.fire("route"), this.host.routeSettleMs);
  }

  private fire(trigger: SnapshotTrigger): void {
    if (hidden()) return;
    try {
      this.host.run(trigger);
    } catch {
      /* Never affect the page. */
    }
  }

  private cancel(): void {
    clearTimeout(this.routeTimer);
    clearTimeout(this.resizeTimer);
    clearTimeout(this.visibleTimer);
    clearTimeout(this.visualTimer);
  }

  stop(): void {
    this.cancel();
    for (const remove of this.removals) remove();
    this.removals = [];
  }
}

const hidden = (): boolean => document.visibilityState === "hidden";
