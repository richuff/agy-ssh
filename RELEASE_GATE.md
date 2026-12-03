# Release gate — freeze scope, verify, then release

**Status: not release-approved.** This checklist is the stopping condition for the current stabilization effort, not another optimization backlog. A green Linux test count is not Windows acceptance and mocked transport tests are not real SSH/Antigravity E2E.

## Scope freeze

- In scope until release: reproducible regressions in supported workflows, data integrity/security defects, failing release checks, and test-fixture portability problems.
- Out of scope: speculative micro-optimizations, new features, API redesign, and splitting the large panel/backend files simply to reduce line counts. File size is maintainability debt, not by itself proof of a runtime defect. Plan extraction separately, after a release candidate passes acceptance.
- Source slicing remains test debt. This change normalizes source fixtures, fixes the concrete CRLF-sensitive boundary and reports missing start/end boundaries separately; it does **not** claim to have replaced every VM/source-slicing test with an imported module or end-to-end test.
- Do not weaken host-key/revocation/identity assertions, blanket-skip Windows tests, disable failures with `continue-on-error`, or treat a retry as proof of a fix.
- No automatic tag/release in this change. Agree on a version only after checking existing tags/releases and signing off the exact candidate commit below.

## 1. Automated gates (must pass on the candidate commit)

Workflow: `.github/workflows/validation.yml` (`Release validation`).

| Required check | What it verifies |
| --- | --- |
| Node 22 / ubuntu-latest | Full Node suite, including Linux/POSIX filesystem/shell/signal fixtures |
| Node 24 / ubuntu-latest | Same suite on the other candidate runtime |
| Node 22 / windows-latest | Full suite on real Windows, not only injected Win32 path behavior |
| Node 24 / windows-latest | Same Windows suite on the other candidate runtime |
| Chromium comparisons / Linux | All 13 complete-panel browser checks with the documented optional Linux browser runtime |

Run locally:

```sh
npm ci
npm test
# Optional Linux x64 browser runtime only:
npm install --prefix .cache/perf --no-save --package-lock=false playwright-core@1.65.1 @sparticuz/chromium@158.0.0
npm run test:browser
```

Review **failures, cancellations and skips**, not just the exit code. POSIX-specific signal, symlink/literal-path, permission and local `sh` fixtures have explicit platform/capability constraints. They run on Linux; their absence on Windows is not Windows coverage of those behaviors. In particular, discovering Git Bash `sh.exe` does not make Windows paths valid POSIX fixture paths. Portable mocked transport, host-trust/revocation, storage, HTTP and UI logic tests must still run on Windows. A supported real Windows + remote POSIX SSH workflow is checked separately below.

`readSource()` normalizes CRLF only for test source text; it never rewrites user data or expected command output. Virtual trust stores use the same POSIX/Win32 path dialect as the code under test. `.gitattributes` specifies LF checkout for executable source. These are fixture fixes, not changes to production host trust.

### Local evidence before CI

- On the merged PR34 baseline, injecting Win32 path handling and CRLF source reproduced the reported 13 host-trust/reset/panel extraction failures.
- With fixture fixes: **516/516** Node tests pass on Linux using LF source, and **516/516** pass with the actual production source files temporarily converted to CRLF (restored after the run).
- POSIX and Win32 trust-store/revocation fixtures run explicitly on every OS. These are portability regression checks, **not** a substitute for a real Windows CI run.
- Real Windows/Node 24 and browser CI outcomes must be read from the workflow checks on the submitted commit. Merely adding a workflow does not make those gates green.

### New-feature stabilization evidence (candidate PR)

- Latest reviewed main baseline: `3eca3e7` (title-bar preview actions and session-start deduplication retained).
- The 31 dedicated preview/session tests yield **27 failures / 4 passes** on that baseline, and pass after the fixes; these are cases, not 27 distinct bugs. Three more session-aware file-mutation regressions bring the full suite to **550 tests**.
- Local Linux LF and actual temporary CRLF production source: **550/550 passed** each; files restored afterward. This is not a Windows run.
- Browser checks cover selected-session commands, failed-start containment, native tab/header UI, preview races/escaping/line cap, Blob URL release, and the historical comparisons. Historical baselines now reference byte-identical panel/backend revisions reachable from current main after history rewriting.
- CI on the submitted SHA must still pass all five checks. Real Windows Antigravity + remote SSH acceptance remains pending; do not infer release approval from these counts.

## 2. Manual acceptance (must be recorded; currently not performed here)

Use a disposable test server/account and temporary directories, never production files. Run on the actual Windows Antigravity host and the intended SSH server platform. Do not attach passwords/tokens/private keys to logs.

- [ ] Start/restart the plugin and confirm one functional sidebar entry, panel open/close, reinjection, and backend discovery after restart.
- [ ] Connect with the intended key/agent authentication and password flow; create/edit/delete credentials without overwriting other accounts. Check success/error reporting and deliberate wrong-password behavior.
- [ ] Run commands with stdout, stderr, Unicode and nonzero exits. Confirm sequential commands retain `cd`/environment on a healthy persistent session.
- [ ] Queue commands, interrupt the connection, reconnect and confirm a dispatched failed command is not replayed; verify the documented loss of context after a fresh connection is acceptable.
- [ ] Switch servers/close the panel while requests are pending; verify the selected server, directory and logs are not replaced by stale responses.
- [ ] Create two tabs on one server, give them different cwd/environment, and confirm commands, MCP logs, file operations and clear affect the intended session. Test failed session creation without command dispatch; switch tabs/servers during pending requests.
- [ ] Preview small/empty text, escaped markup, an image, newline-heavy text and a file over 512 KiB. Check title-bar copy/download/close, full copied/downloaded contents versus the 3,000-line display cap, and stale responses after changing selection.
- [ ] Browse a large directory, page with keyboard, create/delete a disposable folder and round-trip an ordinary and empty file. Compare downloaded bytes. Check spaces/Unicode in the supported remote filenames.
- [ ] On an isolated test trust store, verify changed/revoked host keys are rejected and reset affects only the selected host/port, preserving unrelated aliases/revocation records.
- [ ] Call the MCP server's core list/start/send/close/upload/download tools from Antigravity; confirm responses and session identity match panel actions.
- [ ] Stop/restart the plugin and verify its direct API/injector processes stop; repeat with no active commands and with an interrupted command.

## 3. Sign-off record

Record the candidate commit SHA, CI run URLs (all five checks), OS/Node/Antigravity/remote SSH versions, manual checklist results and any accepted known limitation. Do not mark unexecuted steps as passed.

- Candidate commit: **pending CI/manual sign-off**
- Automated evidence: **pending workflow results on the PR commit**
- Windows Antigravity + remote SSH manual evidence: **not performed in this sandbox**
- Release/tag approval: **pending**

Once these gates pass and blocking findings are resolved, stop stabilization changes and prepare the agreed release. Deferred architectural/performance ideas do not reopen the gate without a concrete blocking regression.

---

本轮先修复可复现的测试／功能阻塞，冻结新增优化和大规模重构。Linux 全绿、模拟 Win32 路径和真实 Windows CI 是三种不同证据，不能互相替代。正式版还需要在真实 Windows Antigravity + SSH 环境完成上面的功能验收并记录候选提交、CI 链接与结果；未执行的项目保持待验收，不自动打 tag。
