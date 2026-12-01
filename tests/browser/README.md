# Optional panel browser performance check

This comparison runs the complete injected panel in headless Chromium with its real CSS/DOM, a minimal host navigation fixture, and a mocked API. It does not require Antigravity, an SSH host, a running backend, or changes to the shipped panel. Test-only accessors are inserted into an in-memory copy of the script.

## Run (Linux x64)

From the repository root, with Node.js 22+ and `tar` available:

```sh
npm install --prefix .cache/perf --no-save --package-lock=false playwright-core@1.65.1 @sparticuz/chromium@158.0.0
node tests/browser/panel-performance.mjs
# Optional alternative baseline, which must implement the same panel functions:
node tests/browser/panel-performance.mjs a55abfb
```

The npm browser package includes the executable and Linux runtime libraries, avoiding a separate browser download. Dependencies remain under `.cache/perf/node_modules`; no production dependency is added. The script temporarily extracts the bundled NSS/NSPR libraries for minimal Linux images. Ordinary `npm test` does not install or execute a browser.

The default baseline is `a55abfb`, the revision before these optimizations. The working-tree version is compared against it. Browser exceptions fail the run. Assertions verify optimized operation counts, rendering all 100 log entries, and persisting the same final dragged width as the baseline. Deterministic Node regressions separately cover pointerup-before-frame flushing, stale directory responses, background polling/resume, and log auto-scroll behavior.

## Observed operation counts

Measured on 2026-12-01 with Chromium 158.0.8127.0:

| Local synthetic workload | Baseline | Optimized |
| --- | ---: | ---: |
| 100 unchanged prompt updates: HTML writes | 100 | 0 |
| 100 new log entries: DOM insertion calls | 100 | 1 |
| Empty log poll: scrollHeight/clientHeight reads | 2 | 0 |
| 10 simultaneous identical directory loads: API requests | 10 | 1 |
| 100 pointer moves in one task/frame: resize style writes | 100 | 1 |

The pointer test starts with a real browser pointerdown/capture and then dispatches a synthetic burst of moves. The final width is checked after release. The prompt is already rendered before counting begins. The log counter counts calls to the output element's insertion methods, not all browser-internal mutations. Scroll counters track DOM property reads, not actual layout/reflow events.

**Limits:** these are reproducible reductions in redundant work, not end-user FPS measurements. Headless rendering, synthetic event bursts, instantaneous API replies, host hardware, GPU settings, remote output volume, and the actual Antigravity DOM differ from production. The emitted single-sample log timing is diagnostic only; do not derive a percentage speedup or FPS claim from it. Virtualized file/log lists and real remote SSH end-to-end profiling are not part of this change.
