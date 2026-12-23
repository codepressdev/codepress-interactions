# Wire protocol

What the browser SDK sends, as JSON Schema (draft 2020-12) with a real sample of each. Anything that receives the SDK's output reads these: a sink you write, a service, or an agent reading files on disk.

| File | What it is |
| --- | --- |
| [`v2-batch.schema.json`](v2-batch.schema.json), [`v2-batch.json`](v2-batch.json) | An event batch: clicks, click, hover and focus follow-through, snapshots taken, findings, performance summaries, React rerender counts, requests. |
| [`v2-snapshot.schema.json`](v2-snapshot.schema.json), [`v2-snapshot.json`](v2-snapshot.json) | One screen as element boxes (a snapshot body). |
| [`v1-batch.schema.json`](v1-batch.schema.json), [`v1-batch.json`](v1-batch.json) | The v1 batch, still sent by the Python SDK. |
| [`generate-v2.mjs`](generate-v2.mjs) | Source of the v2 schemas. Edit this, then run `node protocol/generate-v2.mjs protocol`. Never edit the generated `.schema.json` files by hand. |

The two samples come from a real browser run (`UPDATE_GOLDEN=1 pnpm --filter @codepress/interactions-browser test:browser golden`); only IDs and timestamps are fixed.

## Batches

A batch is `{ batch_id, schema_version: 2, sdk_version, release, events }` with 1 to 200 events. A retry sends the same bytes with the same IDs, so a receiver can deduplicate on `batch_id` and on each `event_id`.

Every event has the same envelope: `event_id`, `interaction_id` (the click or action it belongs to, or `null`), `source`, `source_instance_id` (one per page session), `sequence`, `occurred_at`, `type`, `attribution` and `data`. `attribution` says how the event was tied to an interaction: `explicit` (inside `runAction`), `inferred` (by timing, such as click follow-through) or `unknown`.

| `type` | `data` |
| --- | --- |
| `interaction.started` | A click or submit: `action`, `control_id` (a test ID that passed the SDK's filter, or a short tag path) and, for clicks, `target_key` (an opaque per-session number for the element clicked; only equality means anything). |
| `ui.click.settled` | What followed a click until the page went quiet: time to first feedback, settle time, mutation, request, failure, error and long task counts, layout shift, whether the route changed, a dialog opened, focus moved, a value changed, a field took focus, the selection changed or a new tab opened, and the screen hashes before and after. Since 1.5.0, counts and booleans about UI state: how many elements' state changed, whether the clicked control's did, whether a change reverted, how many items were marked current or selected in the control's group before and after, and how many links point at the page and are marked. Since 1.6.0, `transient_busy_ms`, `transient_mount_count`, `state_oscillations`, `dirty_dropped` and `active_occluded`. |
| `ui.hover.settled` | Added in 1.2.0. What followed a mouse or pen pointer resting on a control (`kind: "pointer"`, never touch) or keyboard focus reaching one (`kind: "focus"`) until the page went quiet: dwell and settle time, whether a transition or animation started, elements were added, an overlay (dialog, tooltip, menu, listbox, popover) opened, `aria-expanded` changed, or a class or inline style changed, whether the control has a React hover handler (`null` on non-React pages), and the hash of the snapshot taken when an overlay opened. Sent only when something happened; silent hovers and focuses are counted in `perf.summary`. |
| `ui.transition.settled` | Added in 1.6.0. What followed a change the user did not make with a click until the page went quiet: `trigger` (`route`, `reload`, `restart`, `visibility`, `visual_viewport`), the route before and after, request, error and state counts, transient churn (`transient_busy_ms`, `transient_mount_count`, `state_oscillations`), unsent input before and lost (`dirty_before`, `dirty_dropped`), whether a reload or restart landed elsewhere (`route_fell_back`), whether the focused control is hidden (`active_occluded`), time away and the screen hashes before and after. Attribution `inferred` with a fresh `interaction_id`. |
| `ui.snapshot` | A snapshot was taken: its `sha256`, trigger (`route`, `click`, `resize`, `visible`, `manual`, since 1.2.0 `hover` and `focus`, and since 1.6.0 `visual_viewport`), route template, viewport, theme, element count, size, and walk timing. The body itself travels separately. |
| `ui.finding` | A check matched (see below). |
| `perf.summary` | Layout shifts, event timing, long tasks, image and script errors since the last summary, and (since 1.2.0) `hovers_silent` and `focus_silent`, the hovers and keyboard focuses that changed nothing, and `contrast_unknown`, text on new screens whose contrast could not be measured (each absent when zero). A signal the browser does not support is `null` and listed in `unavailable`, never `0`. |
| `perf.renders` | Added in 1.7.0, sent only with the `renders` option. React rerenders on one route in one window: `window_ms` (visible time that was counted), `surface` (`web`, `desktop`, `phone_web`, `phone_shell`), `route_template`, `commits`, `renders` (components that ran again), `unneeded` (those beneath which nothing changed on screen), `mounts`, `walk_ms` (what counting took), `stopped` (the counter stopped itself; this is its last event in the page session), up to 20 `areas` named by test ID with their `renders` and `unneeded`, most unneeded first, and `other` for the rest. Every field is required. `renders` and `unneeded` equal the sum of `areas` and `other`, and counts go up to 1,000,000,000. Attribution `unknown` with a `null` `interaction_id`. |
| `ui.state.changed`, `request.started`, `request.completed`, `capture.*`, `operation.*` | The v1 events, unchanged. |

## Snapshot bodies

A body is columnar: every array under `elements` has `element_count` entries, and row `i` of each array describes the same element. Rows are in depth-first order, so a parent always comes before its children. Strings (tags, roles, test IDs) are indexes into `dictionaries`. `legend` repeats the decoding tables in every body, so a body can be read on its own.

- `elements`: parent row, tag, role, test ID, `x`/`y`/`width`/`height` in viewport CSS pixels, z-index, CSS position, a flags bitmask (see `legend.flags`) and the length of the element's own text.
- `text_boxes`: for elements with direct text, the box the rendered text occupies and its line count. Geometry only.
- `hit_tests`: for visible controls, how many of five points (center and four inset points) land on something else, which ones, and the row on top.
- `allow_overlap` (optional, since 1.2.0): overlaps the page allows with `data-layout-allow-overlap`, as row pairs (`other` is `-1` for any element). The marker's value is resolved in the page and never recorded. Absent when no element carries the marker.
- `contrast` (since 1.2.0): for visible text below 4.5:1 that is not hidden from assistive technology, the WCAG contrast ratio against the background measured in the page, the font size and whether it is bold. Colours are never recorded; text whose background is unknown is left out.
- `unnamed_controls` (since 1.2.0): shown controls whose accessible name is empty, with whether they have a blank `title` and whether they hold only an icon. Labels are never recorded.
- `state` (optional, since 1.5.0): rows with UI state and their bitmask (see `legend.state`): current, selected, expanded, pressed, checked, disabled, invalid, busy, open and links here. At most 10,000 rows, with `truncated` when more had state. Attribute values and hrefs are never recorded. Absent, with no `legend.state`, when no element has state. Since 1.6.0 also `focused`, `populated`, `dirty` and `outside_visual_viewport` (optional in `legend.state`, so 1.5.0 bodies still validate); the viewport adds `visual_width`, `visual_height` and `visual_offset_top`.
- `truncated`: the walk stopped at its element or byte limit. `torn`: the page changed between slices of the walk, so positions may not belong to one moment.

The body's `sha256` is over its exact uncompressed UTF-8 bytes. A body is identified by that hash and sent once per page session.

## Findings

`ui.finding` data is `{ check, check_version, fingerprint, route_template, snapshot_sha256, viewport_width, viewport_height, subject, other, control_id, evidence }`.

- `subject` and `other` point at rows of the snapshot (`index`) and carry the element's tag, role, test ID, `stable_id` and box, so a finding can be read without the body.
- `evidence` holds measured facts only: numbers, booleans, or `null` for unknown, at most 32 keys. It never holds text or a verdict.
- `fingerprint` is 32 hex characters of SHA-256 over the check, the route template, the viewport width band and the elements' `stable_id`s (or the `control_id`). It never includes coordinates, scroll offsets or text, so the same problem has the same fingerprint across sessions and machines.

The checks themselves, their evidence keys and their thresholds are documented in the [browser package README](../packages/browser/README.md#ui-checks).

## Privacy

No field carries page text, input values, HTML, attribute values (other than roles and safe test IDs), full URLs, query strings, request or response bodies, cookies or user identifiers. Route templates replace every path segment with `:id` unless the app lists it as a static word. The schemas enforce this with patterns and bounds, so a receiver can reject anything else.

## HTTP

With `endpoint`, the SDK sends:

- `POST {endpoint}/v2/batches` with a batch as the JSON body.
- `HEAD {endpoint}/v2/snapshots/{sha256}`, and only on `404` a `PUT` of the body to the same URL, gzip-compressed (`Content-Encoding: gzip`) when the browser has `CompressionStream`.

`Authorization: Bearer <projectKey>` goes on each request. `401` or `403` stops capture. With a `sink` there is no HTTP at all: the SDK calls `sendBatch(batch, serialized)` and `sendSnapshot({ sha256, body, serialized })`, and the sink stores them however it likes.

## Compatibility

Within `schema_version: 2`, changes are additive: new optional fields, new optional flags, new evidence keys. A body or batch written by an older SDK still validates (the 0.2.0 fixtures in `packages/browser/test/fixtures` are checked in the tests). Fields added after 0.2.0 say in their schema description which version added them. A check whose meaning changes gets a new `check_version`, so old and new findings are never mixed. A change that would reject older data needs a new `schema_version`.
