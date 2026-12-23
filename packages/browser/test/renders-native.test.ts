// @vitest-environment node
/**
 * The counter outside a browser: a production React renderer without a DOM, in
 * a context that has no window or document, as in a React Native app.
 */
import { buildSync } from "esbuild";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createContext, runInContext } from "node:vm";
import { expect, it } from "vitest";

const packageDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const code = buildSync({
  stdin: {
    contents: `
      import "./src/renders-boot";
      import * as React from "react";
      import { create } from "react-test-renderer";
      import { createRenderCounter } from "./src/renders";
      const h = React.createElement;
      const Row = ({ label }) => h("Text", null, label);
      const Chat = () => {
        const [state, setState] = React.useState({ text: "", redraw: 0 });
        globalThis.setChat = setState;
        // A React Native style: new arrays and objects every time, equal by value.
        return h("View", { testID: "chat", style: [{ flex: 1 }, [{ transform: [{ scale: 1 }] }]], onLayout() {} },
          h(Row, { label: state.text }), h(Row, { label: "fixed" }));
      };
      globalThis.rendered = create(h(Chat));
      globalThis.counter = createRenderCounter({ surface: "phone_shell", route: "/chat", now: () => 0 });`,
    resolveDir: packageDir,
    loader: "js",
  },
  bundle: true,
  format: "iife",
  define: { "process.env.NODE_ENV": '"production"' },
  write: false,
}).outputFiles[0].text;

it("counts in React Native terms: testID names, array styles, no DOM", async () => {
  const context: any = createContext({ performance, setTimeout, clearTimeout, setImmediate, clearImmediate, console });
  context.global = context; // React Native has it
  runInContext(code, context);
  expect(runInContext("typeof window + typeof document", context)).toBe("undefinedundefined");
  const settled = () => new Promise((done) => setTimeout(done, 20));
  await settled(); // the first render
  context.counter.take();
  for (const state of [{ text: "a" }, { text: "ab" }, { text: "ab", redraw: 1 }]) {
    context.setChat(state);
    await settled();
  }
  expect(JSON.stringify(context.rendered.toJSON())).toContain('"ab"');
  const [data] = JSON.parse(JSON.stringify(context.counter.take()));
  // Chat and two rows, three times. New text changes Chat and the first row; the third time changes nothing.
  expect(data).toMatchObject({
    surface: "phone_shell", route_template: "/chat", commits: 3, renders: 9, unneeded: 5, mounts: 0,
    areas: [{ area: "chat", renders: 9, unneeded: 5 }], other: { renders: 0, unneeded: 0 },
  });
});
