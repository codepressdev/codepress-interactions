// What the render counter tests load as an app's bundle: the boot module first,
// then a production React, and helpers on `window[NAME]`. The tests define their
// components in the page. Built once per React version (see renders.spec.ts).
import "../../src/renders-boot";
import * as React from "react";
import { createPortal, flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { createRenderCounter } from "../../src/renders";

// The clock stands still, so a slow machine never makes counting go over its
// budget and stop. The budget is tested with a clock of its own (renders.test.ts).
const start = (options) => createRenderCounter({ now: () => 0, ...options });

const kit = {
  React,
  h: React.createElement,
  createPortal,
  createRenderCounter: start,
  createRoot,
  flushSync,
  counter: null,
  /** Counts kept by the components themselves. */
  ran: {},
  /** State setters the components leave for the tests. */
  set: {},
  hit(name) {
    kit.ran[name] = (kit.ran[name] ?? 0) + 1;
  },
  mount(node, element = document.body.appendChild(document.createElement("div"))) {
    const root = createRoot(element);
    flushSync(() => root.render(node));
    return root;
  },
  /** Runs `act` `times` times, each in its own commit; returns the counter's data and the components' own counts. */
  step(times, act) {
    kit.counter ??= start({ surface: "web", route: "/test" });
    kit.counter.take();
    kit.ran = {};
    for (let i = 0; i < times; i++) flushSync(() => act(i));
    const [data = null] = kit.counter.take();
    return { data, ran: kit.ran, total: Object.values(kit.ran).reduce((a, b) => a + b, 0) };
  },
};
window[NAME] = kit;
