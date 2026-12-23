/**
 * Import this before react-dom (1.7.0). React looks for a DevTools hook once,
 * as react-dom loads, and calls its `onCommitFiberRoot` after every commit, in
 * production too. This puts a hook there, or joins one that already is, and
 * gives the render counter (`./renders`) a set to listen on. With nothing
 * listening a commit costs one function call. Keep it free of imports and exports
 * (exports would add helpers to the CommonJS build) and at most 400 bytes
 * gzipped: `pnpm pack:check` measures it.
 */
try {
  type Commit = (this: unknown, ...args: unknown[]) => unknown;
  const key = Symbol.for("@codepress/interactions-browser/renders");
  const host = globalThis as any;
  const renderers = new Map<number, unknown>();
  const hook = (host.__REACT_DEVTOOLS_GLOBAL_HOOK__ ||= {
    renderers,
    supportsFiber: true,
    inject: (renderer: unknown) => renderers.set(renderers.size + 1, renderer).size,
  });
  if (!hook[key]) {
    const listeners: Set<(root: unknown) => void> = new Set();
    let busy = false;
    // Whatever method the hook has, or is given later (react-refresh wraps it),
    // runs inside ours. A wrapper that calls the method it replaced comes back
    // through here, so only the outermost call tells the listeners.
    const wrap = (method?: Commit): Commit =>
      function (...args) {
        const outer = !busy;
        busy = true;
        try {
          if (outer)
            for (const listener of listeners)
              try {
                listener(args[1]);
              } catch {
                /* Counting must never reach React. */
              }
          return method?.apply(this, args);
        } finally {
          if (outer) busy = false;
        }
      };
    let current = wrap(hook.onCommitFiberRoot);
    Object.defineProperty(hook, "onCommitFiberRoot", {
      configurable: true,
      enumerable: true,
      get: () => current,
      set: (method) => (current = wrap(method)),
    });
    hook[key] = listeners;
  }
} catch {
  /* A hook that cannot be joined (frozen): no counts, no error. */
}
