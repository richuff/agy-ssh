# Performance review — consolidation and stopping point

Reviewed on 2026-12-01. This closes the current source-level optimization round; it is **not** a claim that every possible optimization or bug has been eliminated. Further speculative micro-optimization is not a standing task. A new performance change should start with a reproducible user-visible bottleneck or a representative profile.

**本轮性能优化在此收尾。** 已将剩余有明确验证依据的排序、控件刷新和搜索改动合并处理，不再为理论上还能修改的小点持续拆分 PR。下面的限制不是自动待办清单；只有出现可复现的真实卡顿或性能采样依据时，再决定是否值得改动架构。

## Targeted bug follow-up after the closing review

The closing measurements below are a historical PR29 snapshot (442 Node tests / 11 browser comparisons, panel v22). Subsequent user-requested bug hunts are separate from that performance review:

- Delayed-response boundaries: file mutation completions no longer refresh a newly selected server; log responses arriving after the dialog closes do not mutate rows/prompt/cursor. Panel v23 adds 10 Node tests (six fail against PR29) and a full-panel delayed-transport comparison: **452/452 Node tests / 12 browser comparisons**. See `tests/browser/panel-async-boundaries.mjs` and the browser README for limits.
- Credential IDs: UUID generation and explicit collision rejection prevent an ID-less create from overwriting an existing timestamp-ID account: **464/464 Node tests / 12 browser comparisons**.
- History persistence: delayed filesystem errors retain a bounded dirty snapshot for the next command/normal shutdown; failed final writes do not skip SSH/HTTP cleanup. Twelve additional regressions include a real child-process event-loop failure: **476/476 Node tests / 12 browser comparisons**.
- One-shot ssh2 lifecycle: stdout/stderr channel errors and synchronous exec setup errors settle as failed results rather than unhandled exceptions; premature connection close settles immediately. Late ready events after timeout do not dispatch commands; channels returned after expiry are closed. Twelve additional regressions include an asynchronous child-process channel error: that follow-up validated **488/488 Node tests / 12 browser comparisons**. See `tests/oneshot-lifecycle.test.mjs`. This does not guarantee cancellation of a remote command already dispatched before a timeout.
- Persistent-shell lifecycle: initialization failures clear deadlines/listeners; channel/connection errors are contained; dispatched tasks fail once with captured output rather than waiting for timeout or being replayed. Queued successors reconnect with stale-transport event isolation, and a closed task cannot resume after awaited readiness. Twenty new regressions include the actual exec route's no-fallback path and a real child-process asynchronous channel error; current validation is **508/508 Node tests / 12 browser comparisons passing**. See `tests/persistent-transport.test.mjs`. Fixtures use controlled ssh2 clients, not remote SSH E2E. A new transport may lose remote cwd/environment and cannot guarantee cancellation of an already-started process.

- New session/preview feature stabilization (panel v24): explicit-session/identity-checked commands, session-tagged MCP logs and SFTP context, stale-response containment, server-enforced 512 KiB previews, a 3,000-line DOM cap and Blob URL release. Local Node validation: **550/550 LF and CRLF**. The cap bounds line DOM, not elapsed rendering time or image decode cost; copy/download does not truncate accepted content. No new FPS/CPU claim. Browser coverage and deliberate compatibility normalization are documented in the browser README.

These targeted fixes do not change the historical performance measurements below or turn the prior architecture boundaries into an automatic backlog.

## Reviewed paths and decisions

| Area | Result / decision |
| --- | --- |
| Typing, server search, credentials and connection indicators | Command input updates only command availability; search/resize bursts are frame-coalesced. Equivalent rows retain focus. Credential lookup is indexed per render. This closing change short-circuits name/group matches before address formatting. |
| Full control refresh and pagination | This closing change compares actual DOM properties before assigning disabled/hidden/status values, avoiding repeated writes without caching model state. Availability, activity, loading, host-key warnings and save-credential offers still update immediately. |
| Terminal logs | Incremental sequence cursors, unread-tail selection, pre-render retention/deduplication, detached batch insertion, unchanged-prompt guards and long plain-text fast paths are in place. ANSI and literal-output behavior remain covered. No further renderer redesign without layout/paint profiles. |
| Large remote directories | Local 200-entry pagination already bounds mounted rows. This closing change reuses one `Intl.Collator` per sort, retaining directories-first, natural numeric ordering, case/accent sensitivity and stable ties. Both SFTP and shell-fallback listing paths share this sorter. |
| Hidden/closed panels and sidebar recovery | Hidden-document log/menu maintenance intervals are cancelled and resume without duplicates. Closed panels do not poll logs. Menu observation narrows to navigation ancestors. Discovery/recovery behavior remains tested; no removal of recovery checks solely to reduce a counter. |
| History and file transport | Compact recent-command responses and bounded/yielding Base64 decoding already avoid unnecessary payload/rendering or long conversion tasks. Complete file/list JSON payloads remain; changing these to streaming/server pagination is a protocol change, not a free optimization. |
| Storage and session lifecycle | Fail-closed configuration reads, credential semantics, operation deadlines, session reuse, bounded SFTP reads and cleanup are retained. Do not introduce configuration/credential caches or parallel transfers solely on theoretical grounds: external edits, ordering and safety need to remain correct. |
| Injector / bridge | The injector already caches the panel script by modification time, performs lightweight healthy probes at 15-second intervals and backs off failures. MCP keeps its existing response/framing and request deadlines. No additional speculative scheduler or response-cache changes in this round. |

## Closing comparison

Baseline: PR28 merge `e85a33a`. Run:

```sh
node tests/browser/performance-wrapup.mjs
```

This uses the complete injected panel, Chromium 158.0.8127.0, a mocked panel API, and the actual backend sorting helper. The deterministic directory contains 5,000 entries; server-search tests contain 200 servers.

| Workload | Baseline | Closing change |
| --- | ---: | ---: |
| 100 unchanged full-control refreshes: disabled-property assignments | 1,500 | 0 |
| Same refreshes: observed DOM mutation records | 500 | 0 |
| 100 name-matching searches: address formatter calls | 40,000 | 20,000 |
| 100 group-matching searches: address formatter calls | 40,000 | 20,000 |
| Directory sort: name comparisons | 52,186 | 52,186 |
| Directory sort: options-bearing `localeCompare` calls | 52,186 | 0 |
| Directory sort: explicit reusable `Intl.Collator` construction | 0 | 1 |

The baseline's zero in the last row means no **explicit** `Intl.Collator` construction in application code; it does not measure internal localeCompare initialization or browser/ICU allocations. The new comparator still performs the same number of comparisons and the sort is still synchronous O(n log n).

One isolated local run, with warm-up and seven uninstrumented Node sorting samples per version, reported median sort time **210.588 ms → 7.860 ms**. Treat this as a diagnostic for this data/runtime/machine, not a production latency ratio or FPS/battery/CPU guarantee. Timing samples are emitted for reproduction, never asserted as a test threshold. Operation counts are not frame measurements.

Exact sorted-record, rendered directory, server-search and mixed-control-state hashes match the baseline. Real keyboard pagination, unchanged input focus/text selection, and loading/availability/activity/host-key/save-offer transitions pass. Unit regressions also compare default locale plus English, Swedish, German, Turkish and Chinese sorting, including numeric names and stable equal-key ties, and exercise 256 control-state combinations.

## Validation and completion criteria

- `npm test`: **442/442** tests pass, including 16 new closing regressions.
- **11 Chromium comparisons** pass: ten existing drag/log, pagination, server-control, download, plain-output, menu-observation, history, visibility, log-tail and credential-index checks, plus the consolidated closing comparison.
- Changed/new JavaScript passes `node --check`; `git diff --check` is clean.
- Shipped dependencies, API schemas, poll cadence, retention, SSH command/transfer behavior and file security limits are unchanged. Injected panel version is `20261201-v22`.

All optional browser comparisons can now be run together:

```sh
# Linux x64 runtime setup and baseline-history requirements: tests/browser/README.md
npm install --prefix .cache/perf --no-save --package-lock=false playwright-core@1.65.1 @sparticuz/chromium@158.0.0
npm run test:browser
```

The runner stops on the first failure. Browser dependencies remain optional and outside shipped dependencies. `npm test` does not install or launch Chromium.

## Known boundaries — not an automatic follow-up backlog

- Long retained terminal output can still require substantial layout/paint; there is no log virtualization. No production Antigravity/GPU frame-time profile or real remote SSH end-to-end benchmark has been collected here.
- File pagination still holds the complete directory snapshot; browser Find searches mounted rows only. Full large-directory transport and JSON parsing are not bounded by local pagination.
- File upload/download still uses complete Base64 JSON buffers within existing limits; bounded decoding is not streaming. Peak memory has not been measured.
- A per-render credential Map costs O(credentials) temporary space/work and can cost more than a direct search for tiny lists or early matches.
- Actual hidden-tab throttling, OS wakeups, network/remote execution latency, memory pressure and battery life are not inferred from mocked-operation counts.
- Real SSH/Antigravity performance depends on host hardware, output volume, plugins and network conditions. Passing tests is not proof of zero bugs.

If a real scenario is still slow, capture its server/file/log counts, reproduction steps, and a representative DevTools Performance trace before selecting a change. Until then, the current optimization round is complete rather than an open-ended series of small PRs.
