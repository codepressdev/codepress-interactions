# Changelog

The three npm packages (`@codepress/interactions-browser`, `@codepress/interactions-react`, `@codepress/interactions-playwright`) were released together at 1.0.0; a later release bumps only the packages whose code changed. 1.0.0 is the first release published to npm; earlier versions were developed in this repository only. Versions follow [Semantic Versioning](https://semver.org): within 1.x, options, exports and protocol v2 fields are only added, never removed or changed in meaning. A check whose meaning changes gets a new `check_version`.

The Python SDK in `python/` is versioned separately and is not covered by 1.0.

## 1.7.0

`@codepress/interactions-browser` only; the React and Playwright packages are unchanged and accept it through their `^1.3.0` dependency. No check changed meaning, so `check_version` stays 1. Protocol v2: one new event; 1.6.1 batches still validate. With the new option off, what the SDK sends is unchanged.

### Added

- Option `renders: { surface }`: counts how often each part of a React 19 screen rerenders in production builds, and how many of those rerenders changed nothing on screen. Off by default. The counter's code is a separate chunk, loaded only when it is on. See [React rerenders](packages/browser/README.md#react-rerenders).
- Entry point `@codepress/interactions-browser/renders-boot`, imported before react-dom: it installs React's DevTools hook, or joins the one React DevTools or react-refresh installed. At most 400 bytes gzipped, checked by `pnpm pack:check`.
- Event `perf.renders`: one per route and window (60 seconds of visible time, or up to the page being hidden) with `renders`, `unneeded`, `mounts` and up to 20 `areas` named by test ID. It travels with the next batch, or waits up to five minutes when nothing else is sent. A receiver that validates batches must accept it before an app turns the option on.
- Entry point `@codepress/interactions-browser/renders`: the counter without any DOM access, for React Native, and `recordRenders(counts)` on the handle, which sends counts taken outside the page.
- `node scripts/overhead.mjs --renders-only --engines chromium,webkit` measures what counting adds to a React update.

### Changed

- `package.json` lists the boot module in `sideEffects`, so a bundler keeps an import that uses nothing from it. The other entry points still have none.

## 1.6.1

`@codepress/interactions-browser` only; the React and Playwright packages are unchanged and accept it through their `^1.3.0` dependency. No check changed meaning, so `check_version` stays 1. Protocol v2 is unchanged: 1.6.0 and 1.6.1 batches are the same shape.

Two fixes for evidence that produced false findings.

### Fixed

- A `fetch` answered with HTTP 304 Not Modified (a conditional request revalidating a cached response) counts as a completed request, as it already did for `XMLHttpRequest`: `request.completed` has `outcome: "completed"` (its `phase` is still `http_304`) and it no longer counts in `request_failed_count` of `ui.click.settled` and `ui.transition.settled`, so it no longer raises `click.silent_failure`. Status 0 (an opaque response or `Response.error()`), 4xx, 5xx and a rejected `fetch` are still errors.
- A busy element (`[aria-busy="true"]`), progress indicator (`progress`, `[role="progressbar"]`) or status region (`[role="status"]`) is reported open once, however many mutation records reach it: one mounted together with its container, or both inserted and set busy in the same batch, used to report `appeared` or `active` twice and close once, so `stability.stuck_busy` reported it stuck. Each open indicator closes once with the `control_id` it opened under, even if its test ID or the `testId` hook's answer changed since. Moving an open indicator inside `root` no longer closes and reopens it; moving it outside `root`, removing it or a change that makes it stop matching closes it, also in a batch cut short by `maxMutationRecords`. `shutdown()` releases the elements it tracked.

## 1.6.0

`@codepress/interactions-browser` only; the React and Playwright packages are unchanged and accept it through their `^1.3.0` dependency. No existing check changed meaning, so `check_version` stays 1. Protocol v2: one new event and additive optional fields only; 1.5.0 batches and bodies still validate.

Three general primitives describe what the user went through, so a reader can judge any unexpected sequence across clicks, route changes, reloads, restarts and on-screen keyboards, and four checks are derived from them.

### Added

- Snapshot state bits `focused` (1024), `populated` (2048), `dirty` (4096) and `outside_visual_viewport` (8192), and `visual_width`, `visual_height` and `visual_offset_top` on the snapshot viewport. Only a field's emptiness is read; password, hidden, file, one-time-code and `cc-*` fields and `[data-interactions-exclude]` never get `populated` or `dirty`. The new bits are optional in `legend.state` and never enter a click's `state_changes`.
- Snapshot trigger `visual_viewport`: the visual viewport changed without a window resize (an on-screen keyboard, pinch zoom). Snapshots are also taken when a page comes back from the back-forward cache.
- `ui.transition.settled`: what followed a route change, a reload or restart landing, a return to the tab or a visual viewport change until the page was quiet, with `trigger`, `from_route`, `route_template`, `control_id`, request, error and state counts, transient churn, `dirty_before`, `dirty_dropped`, `route_fell_back`, `active_occluded`, `elapsed_ms` and the snapshot hashes before and after. Attribution `inferred`, with a fresh `interaction_id`. Option `transitionSettleMs` (default 500).
- A continuity record in `localStorage` (`codepress-interactions:continuity`, under 4 KB): route template and `control_id` of fields with unsent input (16 at most, 30 minutes), and one exit record read once by the next load within 2 minutes (the path only as a salted digest compared in the page). No text or text hash is stored or sent. Storage that throws turns it off silently. Dispatch `codepress:prepare-restart` on `window` before the app restarts itself.
- `ui.click.settled` carries `transient_busy_ms`, `transient_mount_count`, `state_oscillations`, `dirty_dropped` and `active_occluded`.
- Checks `layout.active_element_occluded`, `state.unsubmitted_input_lost`, `navigation.context_lost_on_resume` and `stability.transient_flash`, in `CHECK_NAMES`. `experienceEventFindings`, `EXPERIENCE_EVENT_CHECKS` and the `FLASH_*` thresholds in `@codepress/interactions-browser/detect`; `checkEvents` runs the event checks over stored `ui.click.settled` and `ui.transition.settled` events.

### Changed

- A click or transition window that goes quiet while a busy or skeleton indicator it showed is still up stays open until the indicator clears or is 1500 ms old, so a flash is measured whole. `settle_ms` still ends at the last effect; only when the event is sent moves.
- The follow-through observers also watch `data-skeleton`.
- A focused control covered at its center is reported as `layout.active_element_occluded` as well as `layout.overlap`, including by the Playwright sweep, which focuses each control.

## 1.5.0

`@codepress/interactions-browser` only; the React and Playwright packages are unchanged and accept it through their `^1.3.0` dependency. No check changed meaning and no check was added, so `check_version` stays 1. Protocol v2: additive optional fields only.

### Added

- Snapshot bodies record UI state in a sparse `state` table: row and bitmask (`legend.state`) of `current`, `selected`, `expanded`, `pressed`, `checked`, `disabled`, `invalid`, `busy`, `open` and `links_here` (a same-origin link whose path, trailing slash dropped except for `/`, is the page's). Only rows with a bit set, at most 10,000, with `state.truncated`. A page without state has neither the table nor `legend.state`, so its body is shaped exactly as in 1.4.0.
- `ui.click.settled` carries `state_changes`, `clicked_state_changed`, `state_reverted`, `marked_before`, `marked_after` (current or selected items in the control's nearest nav, tablist, menu, menubar, listbox or radiogroup, else landmark; absent outside one), `links_here_after` and `links_here_marked_after`. Counts and booleans only. A nav link that lands on its page with nothing marked current reads as `links_here_after` ≥ 1 and `links_here_marked_after` 0.
- `STATE` export (the bit values). Attribute values, hrefs and paths are read in the page to work out the bits and never leave it.
- The click observer also watches `aria-current`, `aria-invalid`, `aria-disabled` and `checked`, so a change to those is now an effect of the click (it counts in `mutation_count` and `first_feedback_ms`, and keeps the window open until quiet).

## 1.4.0

`@codepress/interactions-browser` only; the React and Playwright packages are unchanged and accept it through their `^1.3.0` dependency. No check changed meaning, so `check_version` stays 1. Protocol v2: no change (`attribution: "inferred"` was already allowed on request events).

### Changed

- A fetch or XHR to an origin in `allowedApiOrigins` that starts while a click is still open, outside any `runAction`, now belongs to that click. Its `request.started` and `request.completed` events carry the click's `interaction_id` with `attribution: "inferred"` (before: `null` and `"unknown"`), and when `propagateHeader` is on (the default) it is sent `X-Interaction-Id`, so a backend can record its requests and jobs under the click. The window is the one that already counts the click's `request_count`: from the click until it settles. An action's explicit ID and a header the page set itself still win. Requests to any other origin are never instrumented or sent the header; requests after the click settles, and polling while no click is open, stay unlinked. An API origin you add to `allowedApiOrigins` must allow `X-Interaction-Id` in its CORS configuration, as the README already asked; set `propagateHeader: false` to keep the old wire behavior.

## 1.3.0

`@codepress/interactions-browser`, `@codepress/interactions-playwright` and `@codepress/interactions-react`, released together. The React and Playwright packages have no code change of their own; they are bumped so their re-exported types (`InteractionOptions`, `CheckName`) carry the new check name and their dependency asks for browser 1.3.0. No existing check changed meaning, so `check_version` stays 1. Pages without the new markup behave as on 1.2.

### Added

- Check `click.effect_not_applied`, opt-in through markup: a control declares what its click must leave behind, and the SDK checks it when the click settles and again on the next load of the same page in the same tab. `data-interaction-removes` (empty for the nearest `data-interaction-item`, or a list of test IDs), `data-interaction-adds="<test id> …"`, `data-interaction-sets="<test id>:<state> …"` (`checked`, `pressed`, `expanded`, `selected` or `data-state=<literal>`) and `data-interaction-saves="<field test id> …"`; `data-interaction-item="<key>"` marks an item, found again by its key so a re-rendered row is still the same item. It catches a Remove whose item is still there, disappears and comes back, or comes back after a reload; an Add that adds nothing; a switch that flips back; and a Save whose field shows another value afterwards. Clicks that navigated, were overlapped, timed out or opened a dialog are not judged. See [Declaring a click's effect](packages/browser/README.md#declaring-a-clicks-effect).
- Evidence, numbers and booleans only: `effect` (1 removes, 2 adds, 3 sets, 4 saves), `expected_removed`, `expected_added`, `state_held`, `fields_saved`, `fields_reverted`, `present_at_settle`, `vanished_then_returned`, `present_after_reload`, `matches`, `request_count`, `request_failed_count`, `first_feedback_ms`, `settle_ms`, `dialog_opened`. `subject` is `null`; the fingerprint is check, route, band and `control_id`.
- On the next load a check is decided only on evidence: it passes as soon as the effect is seen holding, and fails only when the effect still does not hold once the page has been quiet (no DOM change, no observed request in flight) for `clickSettleMs`. Targets that never appear, or a page that never goes quiet, give no finding.
- Test IDs, item keys, state literals and field values never leave the page. What waits for the next load is kept in `sessionStorage` (`codepress-interactions:effects`) as salted SHA-256 hashes, counts and a deadline, and is never sent. Without `sessionStorage` there is no reload check and no error.
- `effectFindings(observation)`, `effectFailed`, `EFFECTS` and the `EffectObservation` type in `@codepress/interactions-browser/detect`; `effect_not_applied` in `CHECK_NAMES`, after `silent_failure`.
- Protocol v2: no change. The check name fits the existing `check` pattern and evidence keys are free; only the batch schema's `check` description names it.

## 1.2.0

`@codepress/interactions-browser`, `@codepress/interactions-playwright` and `@codepress/interactions-react`, released together. The React adapter has no code change of its own; it is bumped with the others so its `InteractionOptions` type, re-exported from the browser package, carries the new options (`hovers`, `hoverDwellMs`, `hoverSettleMs`, `hoverRecordIntervalMs`, `maxHoverRecordsPerMinute`, `maxContrastElements`) and its dependency asks for the browser 1.2.0 it was built against. No existing check changed meaning, so `check_version` stays 1.

### Added

- `data-layout-allow-overlap` allows a designed overlap (an avatar's status badge, a sticky header over content) for one pair and the overlap check only, in the component's markup. Put it on either element; its value is the other element's test IDs (space-separated, matched before the test ID filter) or `*`. It gives way when the cover sits on the centre of a control: then the overlap is reported with `allow_marker_overridden: true`. See [Allowing a designed overlap](packages/browser/README.md#allowing-a-designed-overlap). The Playwright helpers honour it with no change.
- Protocol v2, additive: snapshot flag `allow_overlap` (16384) on elements carrying the marker, an optional `allow_overlap` table of allowed row pairs in the snapshot body (the marker's value is never recorded), and the overlap evidence key `allow_marker_overridden`.
- `@codepress/interactions-browser`: hover and keyboard-focus follow-through. A mouse or pen pointer resting on a control for `hoverDwellMs` (150 ms), or keyboard focus (`:focus-visible`), is followed like a click; when something happens it is sent as a new `ui.hover.settled` event (`kind`, `control_id`, `route_template`, `dwell_ms`, `settle_ms`, booleans `transition_started`, `animation_started`, `nodes_added`, `overlay_opened`, `expanded_changed`, `class_changed`, `style_changed`, `snapshot_sha256`, `has_hover_handler`). Touch is never a hover. Limited to one event per kind, control and route every 30 s and 30 per minute per page. New options `hovers`, `hoverDwellMs`, `hoverSettleMs`, `hoverRecordIntervalMs`, `maxHoverRecordsPerMinute`. See [Hover and focus follow-through](packages/browser/README.md#hover-and-focus-follow-through).
- Snapshot triggers `hover` and `focus`: taken when a hover or keyboard focus opened a dialog, tooltip, menu, listbox or popover, so the layout checks run on it.
- `perf.summary` gains `hovers_silent` and `focus_silent`, the hovers and keyboard focuses that changed nothing. Each is absent when zero, so with `hovers: false` a summary is the same as before.
- Check `a11y.no_focus_indicator`: keyboard focus with no visible change to the outline, box shadow, border or background of the element or its two nearest ancestors. `focusIndicatorFindings` in `@codepress/interactions-browser/detect`.
- Protocol v2, additive: the `ui.hover.settled` event, the two trigger values, the two summary fields and the check name. A receiver must accept them before an SDK that sends them is deployed.
- `a11y.low_contrast`: text below the WCAG 1.4.3 contrast minimum (4.5:1, or 3:1 for large text), measured in the page. Evidence: `contrast_ratio`, `required_ratio`, `font_px`, `bold`, `theme_dark`. Colours never leave the page. See [Accessibility measurements](packages/browser/README.md#accessibility-measurements).
- `a11y.unnamed_control`: a shown control with no accessible name. Evidence: `has_title`, `has_icon_only`. Labels and text never leave the page.
- Snapshot bodies carry two optional tables, `contrast` (element, ratio, font size, bold) and `unnamed_controls` (element, `has_title`, `icon_only`). Older bodies without them still validate and give no a11y findings.
- `perf.summary` carries `contrast_unknown`: text on new screens whose contrast could not be measured (an image or gradient behind it, opacity, or, for text below 4.5:1, a filter, blend mode or overlapping positioned layer).
- `maxContrastElements` caps the text whose contrast is measured per snapshot (default 2000; 0 turns it off). Leaving `low_contrast` or `unnamed_control` out of `detect.checks` skips that measurement in the walk too, and its table is left out of the body.
- The overhead bench (`scripts/overhead.mjs`) takes `--src` (measure another checkout), `--options` (SDK options), `--sizes`, `--throttles` and `--snapshots-only`, and reports walk CPU p95 next to the median.
- `@codepress/interactions-playwright`: `sweepInteractions(page, options?)` hovers and then keyboard-focuses every visible control (up to `maxControls`, 200), runs the checks at rest and after each hover and focus settles, and returns `{ findings, controls, skipped }` with each finding once per fingerprint; `expectNoSweepFindings` fails a test on any of them. New options `maxControls`, `hover`, `focus` and `settleMs`. The package also re-exports `hoverOnlyFindings`. See [Hover and focus sweep](packages/playwright/README.md#hover-and-focus-sweep).
- Check `a11y.hover_only_content`, from a sweep only: hover opened an overlay and keyboard focus on the same control did not. `hoverOnlyFindings` in `@codepress/interactions-browser/detect`. The browser SDK never sends it, so receivers need no change; the check name fits the existing `check` pattern.
- The page script (`@codepress/interactions-browser/page-script`) gains `hook(source)` and `sweep(setup)`, the in-page half of a sweep, built on the hover and focus follow-through.
- Motion checks in `@codepress/interactions-browser`: `motion.layout_animation` (a transition or keyframe animation on a layout property), `motion.stuck_animation` (a finite animation with no end after `stuckAnimationMs`, default 10 s), `motion.offscreen_loop` (an infinite animation running over `offscreenLoopMs`, default 5 s, on an element that is not visible), `motion.janky_animation` (long animation frames over 50 ms of blocking during a visible animation, where `long-animation-frame` is supported) and `a11y.reduced_motion_ignored` (a large move or fade over 200 ms while the user asks for reduced motion). The SDK observes animation and transition events on `document` and sends these as `ui.finding` events; no new event type and no protocol change. See [Motion checks](packages/browser/README.md#motion-checks).
- Start-up cost of the motion checks on a page with 1,000 infinite CSS animations (overhead bench, Apple M1 Max, Chromium 156): the first 5 s after init take 42.6 ms of main-thread time with the SDK, against 10.7 ms for the SDK without the motion checks, and 174.7 ms against 36.9 ms at 4x CPU throttling; the longest task is 12 ms (50.4 ms at 4x). From 10 s after init, the cost is the same as before (3.3 ms and 4.6 ms in 5 s).
- `checkMotion(runs, options)` and the `MotionRun` type in `@codepress/interactions-browser/detect`; `detect()` takes `motion` runs too.
- Detect options `stuckAnimationMs` and `offscreenLoopMs`.

### Changed

- Hover and focus follow-through reads animation and transition starts from the motion checks' listeners, so the page has one set of `animationstart` and `transitionrun` listeners. Hover events are unchanged.
- Click follow-through runs on a follow-through observer shared with hovers and focus (the same mutation observer configuration, settle and timeout timers and dialog detection). Click events are unchanged.

## 1.1.0

`@codepress/interactions-browser` and `@codepress/interactions-playwright`. `@codepress/interactions-react` has no code change and stays at 1.0.0; its `^1.0.0` dependency picks up this browser release, and its `InteractionOptions` type gains `testId`.

### Added

- `testId` option: `(value, element) => string | null` decides which `data-interaction-id` and `data-testid` values are recorded, everywhere one is read. It replaces the default. A hook that throws, or returns anything other than a string or `null`, drops the ID. See [Test IDs and privacy](packages/browser/README.md#test-ids-and-privacy).
- `defaultTestIdFilter` export, to call the default from a hook.
- `@codepress/interactions-playwright`: `testId` option on `captureSnapshot`, `findIssues` and `expectNoFindings`. It runs in the page, so it must be self-contained; a hook that uses a name missing from the page fails the capture. `globalThis.__codepressInteractions.defaultTestIdFilter` is there for a hook to call.

### Changed

- Test IDs that look built from data are no longer recorded. With no hook, a value is dropped when it contains a `.`, or has a segment (split on `-`, `_`, `.` or `:`) that contains a digit or is longer than 32 characters. Values such as `item-42` and `row-example.com` previously left the page in the snapshot dictionary, `control_id` and `stable_id`. The fields keep their shape and are absent more often; there is no protocol change.
- A click's tag path `control_id` is cut to the protocol's 128 characters, keeping the end nearest the control. Long custom element names could exceed it and make a batch invalid.
- `initInteractions` no longer joins a runtime from an older copy of the SDK on the same page, which would ignore options it does not know. The second caller gets an inactive handle.
- Findings on an element whose ID is now dropped use its structural path, so their fingerprint changes. Fingerprints in `ignoreFingerprints` lists for those elements need updating, and elements that shared a per-record pattern now share one finding.

## 1.0.0

First public release.

### Added

- `ui.click.settled` reports `selection_changed`: the click's press, or the page while the click was open, changed the text selection or moved the caret. Positions are compared; selected text is never read.
- Overlap evidence: `subject_content_covered` (whether any of the subject's text, controls, images or opaque boxes lie under the overlap), `subject_interactive` and `other_interactive`.
- `findingTier(finding)` and `involvesControl(finding)` in `@codepress/interactions-browser/detect`.
- Sinks get `context.fetch`, the page's `fetch` without the SDK's wrapper.
- `@codepress/interactions-react` is published, with its own publish workflow.
- A runnable example ([`examples/react-vite`](examples/react-vite)) that writes snapshots and findings to local JSON, and a portable agent skill ([`skills/fix-ui-findings`](skills/fix-ui-findings/SKILL.md)).
- [Protocol guide](protocol/README.md), contributing guide and issue templates.

### Changed

- Sorting: inside the "rest" tier, findings that involve a control come first. An overlap that covers none of the subject's content (a fixed header over a padded `<main>`) sorts with decorative and empty findings. It is still reported.
- `click.rage_click` treats a caret in a focused text field, or a changed selection, as an answer. Repeated clicks in one field, or a triple-click selecting a line, are no longer a rage burst; a dead button still is.
- Sent fingerprints are remembered by recency, up to 2,000. A fingerprint found again is not resent; past the limit, the one unseen for longest is forgotten. A fingerprint found in the current run is never evicted, so a screen that keeps producing more than 2,000 findings does not resend them.
- A sink's own requests are no longer recorded as the app's: requests started before the sink's first `await`, and any made with `context.fetch`. A same-origin sink previously made every flush record requests that caused the next flush.
- When hit tests cannot tell which of two overlapping elements is on top (a `pointer-events: none` cover), a positioned ancestor they share no longer counts for either side. A static button inside a `position: relative` card was treated as positioned, so a badge over it could be reported as covered by the button.
- `involvesControl` is also true when a finding blocks a control inside its subject (`subject_blocked_controls` > 0), such as `main × widget`.
- The React and Playwright publish workflows do not publish until npm has the browser version they depend on; until then they warn and skip.
- `sortFindings`, `formatFinding` and `involvesControl` accept `ui.finding` data as a sink receives it (`FindingData`), not only `Finding`.
- A field joined to a form through the `form` attribute, and any label for it, is recorded on that form. A click on such a field outside any form element was previously not recorded.

## 0.3.0

Not published.

- `@codepress/interactions-browser/detect`: pure checks over snapshots and events (overlap, spill, page horizontal scroll, offscreen controls, small tap targets, clipped text, dead, rage, slow and silently failing clicks, errors after a click, stuck busy states, layout shift, slow input, broken images), with measured evidence, fingerprints and sorting. The SDK runs them in idle time and sends `ui.finding` events.
- `@codepress/interactions-playwright`: `captureSnapshot`, `findIssues`, `expectNoFindings`.
- Snapshots record theme, coarse pointer, open popovers, ellipsis, broken images and `aria-hidden`. Clicks record `target_key`, `target_interactive`, `value_changed`, `field_focused` and `new_context`.

## 0.2.0

Not published.

- Protocol v2: screen snapshots (columnar element boxes, text boxes, hit tests), click follow-through, performance summaries, findings.
- Pluggable sinks (`sink`, `createMemorySink`, `createHttpSink`), route templates with `routeSegments`, `routeTemplate`, `requestLabel`, `propagateHeader` and `release` options.

## 0.1.0

Not published.

- Browser SDK: clicks, submits, navigation, structural UI changes and allowed-origin requests, with explicit `runAction` correlation.
- Python SDK for Django and Celery (protocol v1).
- Optional React adapter.
