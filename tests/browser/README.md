# Optional panel browser performance check

This comparison runs the complete injected panel in headless Chromium with its real CSS/DOM, a minimal host navigation fixture, and a mocked API. It does not require Antigravity, an SSH host, a running backend, or changes to the shipped panel. Test-only accessors are inserted into an in-memory copy of the script.

## Run (Linux x64)

From the repository root, with Node.js 22+ and `tar` available:

```sh
npm install --prefix .cache/perf --no-save --package-lock=false playwright-core@1.65.1 @sparticuz/chromium@158.0.0
node tests/browser/panel-performance.mjs
# Or run every comparison, stopping on the first failure:
npm run test:browser
# Optional alternative baseline, which must implement the same panel functions:
node tests/browser/panel-performance.mjs be418c2
```

The baseline commits must exist locally. If a shallow checkout reports `invalid object name`, fetch enough main-branch history first, for example `git fetch --deepen=60 origin main` (increase the depth if needed). This does not switch branches or change working-tree files.

The npm browser package includes the executable and Linux runtime libraries, avoiding a separate browser download. Dependencies remain under `.cache/perf/node_modules`; no production dependency is added. The script temporarily extracts the bundled NSS/NSPR libraries for minimal Linux images. Ordinary `npm test` does not install or execute a browser.

The default baseline is `be418c2`, the revision before these optimizations. The working-tree version is compared against it. Browser exceptions fail the run. Assertions verify optimized operation counts, rendering all 100 log entries, and persisting the same final dragged width as the baseline. Deterministic Node regressions separately cover pointerup-before-frame flushing, stale directory responses, background polling/resume, and log auto-scroll behavior.

## Observed operation counts

Measured on 2026-12-01 with Chromium 158.0.8127.0:

| Local synthetic workload | Baseline | Optimized |
| --- | ---: | ---: |
| 100 unchanged prompt updates: HTML writes | 100 | 0 |
| 100 new log entries: DOM insertion calls | 100 | 1 |
| Empty log poll: scrollHeight/clientHeight reads | 2 | 0 |
| 10 simultaneous identical directory loads: API requests | 10 | 1 |
| 100 pointer moves in one task/frame: resize style writes | 100 | 1 |

### Log retention budget follow-up

To isolate the next optimization from the frame/batch changes above:

```sh
node tests/browser/panel-performance.mjs 9aca74e
```

Measured with the same browser on 2026-12-01, using a 500-entry response (the backend's maximum configurable retention), each with 100 ANSI-colored output lines:

| Display retention setting | Before budget optimization | After | Final visible entries |
| --- | ---: | ---: | ---: |
| 10 entries | 500 render calls | 10 render calls | 10 in both |
| Default 100 entries | 500 render calls | 100 render calls | 100 in both |

The browser harness counts calls to the actual log renderer, checks exact retained IDs for the 10-entry setting (`burst-490` through `burst-499`), compares the trim notice with the baseline, and verifies that the default setting displays 100 entries. The backend retention and API response are not changed. Responses at or below the panel's retention limit do not avoid any render calls; the benefit applies when new unique entries exceed the chosen display budget. Node tests also cover duplicates, incremental history, resets, forced refresh, limit changes, and render failures leaving the cursor/IDs retryable.

The pointer test starts with a real browser pointerdown/capture and then dispatches a synthetic burst of moves. The final width is checked after release. The prompt is already rendered before counting begins. The log counter counts calls to the output element's insertion methods, not all browser-internal mutations. Scroll counters track DOM property reads, not actual layout/reflow events.

### Large-directory local paging

With the same optional dependencies installed:

```sh
node tests/browser/panel-file-pagination.mjs
# Default baseline is the PR19 merge, before directory paging:
node tests/browser/panel-file-pagination.mjs bab53fe
```

This separate harness uses a 5,000-entry mixed directory (500 folders and 4,500 files). Observed on 2026-12-01 with Chromium 158.0.8127.0:

| Initial mounted listing | Before paging | After paging |
| --- | ---: | ---: |
| Rows (including parent navigation) | 5,001 | 201 |
| Descendant DOM elements | 68,007 | 2,727 |
| File-size formatting calls | 4,500 | 180 |

The full directory totals match in both versions. The harness traverses all 25 pages, verifies that page turns do not make API requests, tests keyboard activation/focus and boundary buttons, and exercises page-2 download, delete cancellation/confirmation, and directory navigation with whitespace/HTML-sensitive paths. Narrow side-pane and bottom-dock layouts, loading/error states, and small/empty directory behavior are also checked. It runs the real panel event handlers against a mocked API, not a real remote filesystem. Both harnesses share `runtime.mjs` for browser setup/cleanup.

This is **local paging, not virtual scrolling or backend pagination**: lists up to 200 items need no paging UI; larger lists mount up to 200 items plus a parent row. The entire API response stays in memory, original order and full totals are preserved, and every new listing/refresh resets to page one. Browser Find only searches the currently mounted page. This limits row formatting/DOM size, not payload size, SSH listing time, or the synchronous scan for full-directory counts.

### Command typing and server-list rendering

```sh
node tests/browser/panel-server-rendering.mjs
# Default baseline is the PR20 merge:
node tests/browser/panel-server-rendering.mjs 4d4ff4c
```

Using 200 configured servers in Chromium 158.0.8127.0 on 2026-12-01:

| Local synthetic workload | Before | After |
| --- | ---: | ---: |
| 100 command input events: disabled-property setter calls | 1,700 | 1 |
| Same command events: observed DOM mutations | 501 | 1 |
| 100 unchanged connection-state passes: observed DOM mutations | 80,200 | 0 |
| 100 search inputs in one task/frame: server-list HTML writes | 100 | 1 |
| 100 identical list/state renders: server-list HTML writes | 100 | 0 |
| Focused row after identical renders | Lost | Preserved |

The input counter instruments native input/button `disabled` setters for elements inside the panel. Mutation counts use a `MutationObserver` for subtree attributes/child lists (not layout/reflow or paint counts); redundant property assignments do not necessarily generate mutations. Search and repeat-render counts instrument the actual list's HTML setter. Query results/order match the baseline. Real browser interactions also verify whitespace/clear input, busy/offline transitions, server address and connection-indicator updates, row selection/connection tests, and execution of a command against the selected server, using a mocked API.

Search waits at most for the next scheduled animation frame rather than using a fixed debounce. Events occurring in different frames still render separately. The list cache avoids replacing identical HTML, not building the HTML string or fetching configurations; state rendering still scans the mounted rows. No connection tests or API results are cached by this optimization. All browser harnesses use the same optional `runtime.mjs`.

### Bounded download Base64 conversion

```sh
node tests/browser/panel-download-decoding.mjs
# Default baseline is the PR21 merge:
node tests/browser/panel-download-decoding.mjs dc77a99
```

The harness downloads an 8 MiB + 2 byte binary fixture through the real panel action and browser download mechanism, with a mocked API. It tests native `Uint8Array.fromBase64`, forced `atob` fallback, and forced `atob` plus timer fallback. Observed with Chromium 158.0.8127.0 on 2026-12-01:

| Decode workload | Before | Native path | atob fallback | Timer fallback |
| --- | ---: | ---: | ---: | ---: |
| Maximum encoded characters per decode call | 11,184,816 | 1,048,576 | 1,048,576 | 1,048,576 |
| Native decode calls | 0 | 11 | 0 | 0 |
| atob calls | 1 | 0 | 11 | 11 |
| JS charCodeAt calls | 8,388,610 | 0 | 8,388,610 | 8,388,610 |
| Between-chunk task yields | 0 | 10 | 10 | 10 |

All downloaded files match the original SHA-256 (`8a4e31022a71fb19402875fb7f314e2988492a899af1071aef8d7b7f334d9291`). Each mode also verifies empty downloads, malformed-response failure without a partial download, and literal request paths. Native/legacy methods are instrumented for operation counts, not throughput timing. Node regressions cover all byte values, padded/unpadded and whitespace-compatible data, chunk boundaries, invalid data/padding, scheduler/timer paths, concurrent buffers, and legacy endpoint fallback.

The chunk size bounds conversion work (up to 768 KiB of decoded bytes per full chunk), **not elapsed task duration or frame rate**. The fallback still copies all bytes, but in separate tasks. Yielding may increase total latency, particularly with timer clamping or a background tab. Full response fetching/JSON parsing, whitespace normalization, output allocation, and Blob construction are not streamed or eliminated; there is no total-memory claim. The API and remote file limits are unchanged. All browser downloads use the synthetic fixture, not a real SSH/SFTP server.

### Long plain-text terminal output

```sh
node tests/browser/panel-plain-output.mjs
# Default baseline is the PR22 merge:
node tests/browser/panel-plain-output.mjs 1052b27
```

A full-panel Chromium 158.0.8127.0 fixture on 2026-12-01 renders a long plain stdout/stderr entry containing Unicode, linefeeds, literal entities and HTML-like text:

| Work for the same retained entry | Before | After |
| --- | ---: | ---: |
| UTF-16 characters sent to innerHTML setters | 1,946,512 | 448 |
| Body characters written via textContent | 0 | 1,167,998 |
| ANSI converter calls | 2 | 0 |

The 448 HTML characters are the unchanged prompt/command/metadata header. This avoids routing plain bodies through escaping, ANSI conversion and HTML parsing; it does **not** reduce the amount of displayed text or the final DOM. The complete serialized entry and separate stdout/stderr text hashes match the baseline. Literal script/image text creates no active elements and executes no code. Fifteen additional differential cases compare serialized DOM/text hashes across small messages, the 4,096-character threshold, split stdout/stderr, ANSI, CR/CRLF, NUL, Unicode, whitespace and unclosed SGR sequences. Node tests separately cover branch selection, metadata, escaping and non-truncation.

The optimization applies only when cleaned stdout/stderr total at least 4,096 characters and neither stream contains ESC, CR or NUL. Small entries and any such control-containing entry keep the original combined HTML path, preserving parser normalization and ANSI behavior. Existing edge-newline trimming remains. The bodies are still constructed synchronously, fully retained and laid out/painted normally; no task-duration, memory, virtual-scroll or ANSI-heavy-output speedup is claimed.

### Scoped host-menu recovery observation

```sh
node tests/browser/panel-menu-observer.mjs
# Default baseline is the PR23 merge:
node tests/browser/panel-menu-observer.mjs 811176b
```

With Chromium 158.0.8127.0 on 2026-12-01, a host fixture performs 5,000 deep editor/log append/remove pairs, producing 10,000 unrelated child-list mutations:

| Delivered to the production menu observer | Before | After |
| --- | ---: | ---: |
| Mutation records | 10,000 | 0 |
| Callback deliveries | 1 | 0 |
| Steady-state subtree registrations | 1 | 0 |

The harness instruments the **specific production menu observer**, excluding browser/test-runner observers. Steady-state scoped registrations cover the nav plus its ancestors (five targets in the initial fixture), rather than one broad body subtree. The raw DOM workload still occurs; this does not claim removal of browser-wide mutation processing or all observer overhead.

Both versions must recover a removed menu with a working open-panel click handler, survive complete sidebar replacement and reparenting, recover after the nav disappears and returns at a new nested location, avoid duplicate menu items, and discard queued repairs/observations on cleanup. The optimized path additionally verifies broad discovery when missing and renewed narrow observation after recovery. Node tests cover scoped target identity, unrelated deep changes, batching (including timer ID zero), hidden/visibility behavior, scope re-registration, and cleanup.

Structural changes to observed ancestors can still schedule a scope check, and a missing sidebar still requires temporary full-body subtree discovery. Initial/periodic retries remain; this is not elimination of all timers or background work. No real Antigravity host/E2E, timing, total-memory or FPS claim is made.

### Compact recent-command history

```sh
node tests/browser/panel-history-summary.mjs
# Default baseline is the PR24 merge:
node tests/browser/panel-history-summary.mjs 75508fb
```

The harness runs the full panel against an intercepted API response generated by the actual backend history route/selector code. A 100-record history fixture includes command output (500 characters per record) and metadata. It compares old panel/backend, new panel/backend, and new panel/old backend. Observed on 2026-12-01 with Chromium 158.0.8127.0:

| 100 unchanged history reloads after initial render | Old panel/backend | New panel/backend | New panel/old backend |
| --- | ---: | ---: | ---: |
| Requests (excluding preflights) | 100 | 100 | 100 |
| JSON body bytes per response | 60,195 | 454 | 60,195 |
| Total JSON body bytes | 6,019,500 | 45,400 | 6,019,500 |
| History-list HTML writes | 100 | 0 | 0 |
| Focused history button preserved | No | Yes | Yes |

All three display the same 20 commands in the same order. Fresh changed commands still update, literal command selection still populates/enables the run input, request failures preserve committed buttons, and empty results close/hide the menu. The old backend ignores the new view query and returns full history; the new panel accepts that format without another request. Unit/real-TCP HTTP tests verify default full-history preservation, compact contents, error handling, unchanged unknown-view behavior, early exit at 20 distinct commands, no output access/serialization by the selector, and stale-response protection.

This reduces JSON response payload and repeated DOM replacement, **not request count**. Byte counts exclude HTTP headers, preflights and protocol overhead, and depend on the fixture's command/output lengths. The default history endpoint and MCP consumer remain unchanged. The backend still loads/parses the original stored history on its initial read, and no API-response cache or history-retention change is introduced. No real remote SSH/Antigravity E2E or FPS/memory claim is made.

### Visibility-aware maintenance timer lifecycle

```sh
node tests/browser/panel-timer-lifecycle.mjs
# Default baseline is the PR25 merge:
node tests/browser/panel-timer-lifecycle.mjs c9ef929
```

This full-panel Chromium check uses Playwright's controlled clock, a mocked API, and synthetic `document.hidden`/visibility-change events. After opening the panel and finishing initial refresh, it advances 60 simulated seconds while hidden:

| Scheduled panel maintenance | Before | After |
| --- | ---: | ---: |
| Active log/menu intervals while hidden | 2 | 0 |
| Log timer callbacks in simulated 60 seconds | 50 | 0 |
| Menu keepalive callbacks in simulated 60 seconds | 30 | 0 |
| Log API requests while hidden | 0 | 0 |

Both versions sync immediately on visibility restore. The subsequent six simulated visible seconds still produce five log timer ticks/requests and three menu keepalive ticks. The check exercises 20 rapid hide/show cycles, closing the panel and restoring visibility without reopening it, opening while hidden, cleanup, and the optimized guard against re-arming disposed maintenance. Node tests also cover timer ID zero, paused/bounded missing-nav retry budgets, successful retry cancellation, and visible menu recovery with the panel closed. A ready menu no longer needs an initial 400ms retry interval.

**These are controlled-clock callback/registration counts, not real background-tab or OS wakeup measurements.** Actual Chromium hidden-tab throttling differs, so do not infer CPU, battery or FPS improvements from the 50/30 counts. Only log/menu maintenance intervals and queued menu-repair timers are paused; the scoped mutation observer remains registered, and API deadlines, downloads, SSH work and other one-shot callbacks are not generally cancelled. The foreground cadence and backend/API behavior are unchanged.

### Backend incremental log tail selection

```sh
node tests/browser/panel-log-tail-selection.mjs
# Default baseline is the PR26 merge:
node tests/browser/panel-log-tail-selection.mjs 8e398f9
```

This comparison uses the complete panel and the actual backend log storage, page selector and terminal-log HTTP route extracted into a Node VM. A mocked fetch bridge transports their JSON responses to Chromium. Both versions retain 500 entries (the configurable maximum); the panel displays its normal 100-entry tail. Instrumented sequence getters count reads during **selection only**, excluding accesses by JSON serialization.

| Local fixture workload | Before | After |
| --- | ---: | ---: |
| 100 idle queries: selector sequence reads | 50,000 | 100 |
| 100 queries each after one append: selector sequence reads | 50,000 | 200 |
| Requests in each workload | 100 | 100 |
| Idle workload JSON body bytes | 13,000 | 13,000 |
| Single-append workload JSON body bytes | 34,370 | 34,370 |

Exact response hashes match the baseline in both workloads. Complete panel DOM hashes also match after initial loading, incremental updates, switching back to the server, external clearing/epoch reset, and panel-initiated clearing followed by a new log. Another server advancing the global sequence produces no duplicate entries. The data fixture uses deterministic timestamps/epochs so the responses can be compared byte for byte.

Twelve Node regressions additionally cover a multi-entry tail, a cursor older than retained history, full reset without sequence checks, future cursors, interleaved servers, empty/cleared streams, returned-array isolation, legacy timestamp handling, real TCP HTTP metadata/status, and 2,200 deterministic mixed appends across two servers with periodic clears and queries compared against the former filter implementation.

The optimization relies on the existing invariant that appends assign increasing sequence numbers and retention only removes entries from the front; it introduces no extra per-server index/cache. A valid cursor inspects at most the unread entries plus one already-read boundary (or the entire list if all entries are unread), and copies only the matching tail. Full/legacy queries and reset payloads keep their existing semantics. This is **not** a reduction in API requests, JSON payload, serialization work, or a measurement of wall time, backend CPU, memory, real remote SSH/Antigravity behavior or FPS.

### Render-scoped credential lookup index

```sh
node tests/browser/panel-credential-index.mjs
# Default baseline is the PR27 merge:
node tests/browser/panel-credential-index.mjs cab6f31
```

The complete-panel comparison uses 200 servers and 200 saved credentials, with each server referencing the credential at the corresponding position. Read-only credential-ID getters count lookup work, and both versions execute the same renders with the same fixture:

| Workload | Before | After |
| --- | ---: | ---: |
| 100 list renders, no query: credential-ID reads | 2,010,000 | 20,000 |
| 100 list renders with a username query matching all rows: credential-ID reads | 4,020,000 | 20,000 |
| One render where all servers have session username overrides: credential-ID reads | 0 | 0 |

Initial and username-query list DOM hashes match exactly, and unchanged renders preserve the focused row in both versions. Additional matching DOM snapshots cover a replaced credential snapshot with a real username search event, an in-place username edit containing literal markup, and credential deletion/fallback. Real row selection sends the same connection-test server and displays the correct current address. Duplicate-ID precedence, session overrides and their removal are checked in the full panel. Fourteen Node regressions also cover lazy index construction, empty lists, stale-index prevention across object/ID edits, missing/empty usernames, IPv6/ports, strict ID matching (including NaN), prototype-like IDs and 50 deterministic varied snapshots compared with standalone address formatting.

The lazy Map lives only within one synchronous `renderServers()` call. It keeps the first duplicate credential ID, is shared between filtering and row construction, and is skipped when no saved-credential lookup is needed. Current-server address formatting outside the list retains direct lookup. This changes lookup complexity for a large list from repeated linear scans towards O(credentials + servers), but still generates markup/scans servers each render and allocates an O(credentials) temporary Map when used. With few servers or matches near the start, Map construction can cost more than the former searches; no universal speedup is claimed. No API/cross-render credential cache, response change, wall-time, allocation/total-memory, CPU or production FPS measurement is introduced.

### Consolidated closing review

```sh
node tests/browser/performance-wrapup.mjs
# Default baseline is the PR28 merge:
node tests/browser/performance-wrapup.mjs 48c3c5d
# All 11 comparisons, including this one:
npm run test:browser
```

This closing check compares the actual backend directory sorter and complete panel against the baseline. A 5,000-entry deterministic directory preserves exact ordering/record and rendered-page hashes, while replacing 52,186 options-bearing `localeCompare` calls with one explicitly constructed collator used for the same number of name comparisons. Seven warmed, uninstrumented Node sort timings are printed as diagnostics, not asserted. There is no claim that the baseline constructs zero internal ICU objects merely because the application explicitly constructs no collator.

In Chromium, 100 unchanged full-control refreshes produce disabled-property assignments **1,500 → 0** and observed mutation records **500 → 0**, preserving input focus and text selection. For 200 servers, 100 name/group-matching searches each format addresses **40,000 → 20,000** times, with identical list HTML. Address-only filtering remains unchanged. Actual keyboard pagination and control snapshots across availability, activity, loading, host-key warnings and credential-save offers match. Sixteen new Node regressions cover six locale settings, stable natural-sort ties, empty/single lists, 256 control-state combinations, repeated pagination refreshes, correcting externally changed DOM state, nullable optional controls and all search fields.

See [PERFORMANCE.md](../../PERFORMANCE.md) for the complete review/stopping point and boundaries. This closes the current source-level optimization round, not all theoretical optimization opportunities. The sort remains synchronous, full payloads/retention are unchanged, guards still read the current DOM, and neither mocked operation counts nor isolated local sort timings measure production frame rate or real SSH end-to-end performance.

### Delayed-response / selection and close boundaries

```sh
node tests/browser/panel-async-boundaries.mjs
# Default baseline: PR29 merge
node tests/browser/panel-async-boundaries.mjs e114071
# Runner discovers this check automatically (12 comparisons total):
npm run test:browser
```

This full-panel mocked-transport check holds a mutation response until the selection changes from server A to B. Before the fix, successful upload and mkdir responses list B using A's `/A` path; delete completion unnecessarily lists B's current `/B` directory. After the fix none of those completions issues a B directory request. The already-issued mutation remains directed to A and is allowed to finish. The upload's initial legitimate A directory load is not counted as an unwanted B refresh.

A second fixture holds a log response, closes the actual panel dialog and then releases it. The old panel inserts a row and consumes its cursor despite being closed; the fixed panel leaves both untouched. Reopening retries that entry and inserts it once. A subsequent delayed reset response after closing used to clear the retained row/advance to the reset cursor; it now leaves them unchanged for the next open sync. Ten Node regressions also verify normal same-server refreshes, same-server navigation during delete, and a two-file upload staying bound to its original server across a selection change. Six of those tests fail against the baseline and all ten pass after the fix.

This is a targeted bug/performance follow-up to the closed optimization review, not a claim to have removed all asynchronous races. Guards compare the selected server's name at completion; they do not add operation cancellation, full navigation-generation tracking or durable server identity. Closed-panel response discard does not abort the network request or cancel SSH work. Mocked delays reproduce unnecessary directory requests/DOM updates, not real SSH latency, CPU, memory or FPS measurements.

**Limits:** these are reproducible reductions in redundant work, not end-user FPS measurements. Headless rendering, synthetic event bursts, instantaneous API replies, host hardware, GPU settings, remote output volume, and the actual Antigravity DOM differ from production. The emitted single-sample log timing is diagnostic only; do not derive a percentage speedup or FPS claim from it. Virtualized file/log lists and real remote SSH end-to-end profiling are not part of this change.


### Session tabs / file preview stabilization

`npm run test:browser` now discovers **13 checks**, including `panel-session-preview.mjs`. That new full-panel mocked-API check exercises real tab clicks, explicit-session commands, start failure without fallback, preview responses after server/dialog changes, escaped source markup, the 3,000-line view cap, and image object URL replacement/close/disposal. Preview copy/download/close remain title-bar actions from the latest UI update; no footer buttons are restored. This is not real Antigravity/SSH E2E.

The older comparisons intentionally normalize only new-feature differences: log-tail responses omit empty session/alias fields for compatibility hashes while recording their actual byte overhead; log-tail/plain-output DOM hashes unwrap only `as-hl-*` spans while preserving all other DOM and exact text. The control transition corpus excludes only the newly added session-add button, which has separate feature coverage. No selector/request-count, escaping, text-integrity or legacy control assertions are disabled. The server-rendering mock now returns valid start/list session responses; it no longer relies on unsafe failed-start fallback. Controlled-clock tests wait for the native queued dialog-close event before checking that polling stopped.

All twelve historical baseline refs were updated to corresponding commits reachable from current main after repository history rewriting. Both panel.js and server.mjs bytes were verified identical to their previous referenced baseline; performance baselines were not advanced to the optimized implementation. The historical counts above describe their original runs and do not include the new metadata or syntax markup.
