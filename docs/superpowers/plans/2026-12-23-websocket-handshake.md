# WebSocket Handshake and Socket.IO Polling Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add privacy-preserving WebSocket handshake and Socket.IO polling failure diagnostics as LocalSwitch 2.4.0.

**Architecture:** Extend the existing webRequest pipeline rather than adding a second monitor. Normalize request kind at the diagnostics boundary, keep existing lifecycle/write barriers, and add a dedicated real-Chrome protocol fixture.

**Tech Stack:** Chrome MV3, native ES modules, Node 22+, Playwright 1.58.2.

**Spec:** `docs/superpowers/specs/2026-12-23-websocket-handshake-design.md`

## Global Constraints

- No message frames, request headers, bodies, page-main-world injection, WebTransport, WebRTC, or generic XHR HTTP errors.
- Preserve all current tests, cleanup semantics, redaction and per-tab limits.
- No commit, push, PR or merge until separately requested.

## Review Focus

- `wss` must work in classification even though the local real-browser fixture uses plain `ws`; unit tests must pin both schemes.
- Socket.IO classification may inspect `transport=polling` only in memory; tokens, sid and query strings must never persist.
- HTTP 101 and ordinary API 4xx must remain non-failures; handshake 4xx/5xx must be recorded.
- Slow handshake/polling cleanup and monitor close must use existing flush/cancel barriers.

---

### Task 1: Protocol classification unit tests

**Files:** `extension/diagnostics.js`, `extension/manifest.json`, `extension/popup-messages.js`, `tests/model.test.js`, `tests/monitor.test.js`

- [ ] Add failing tests for `siteHost()` accepting ws/wss and rejecting other schemes; `responseFailure()` recording WebSocket/Socket.IO HTTP 500 but not 101 or ordinary XHR; `failureOf()` preserving protocol labels and stripping query secrets.
- [ ] Run `node --test tests/model.test.js tests/monitor.test.js`; confirm current code returns empty hosts/null failures and lacks expected manifest permissions.
- [ ] Implement the minimal `requestKind()` classifier, four-scheme host/permission support, resource labels, and pending `resourceType` propagation. Do not alter other resource types.
- [ ] Update the local-only manifest test expectations and run `npm test`.

### Task 2: Real Chrome protocol fixture

**Files:** `tests/protocols.cjs`, `package.json`

- [ ] Create a Playwright fixture with a local page server, an upgrade-capable WebSocket server, and Socket.IO polling endpoints. Pregrant permissions only in a temporary extension copy.
- [ ] Add scenarios for 101 success, WebSocket 500, slow handshake cleanup, Socket.IO 500, ordinary API exclusion, query redaction, badge and monitor close. Run `npm run test:protocols` before production changes are complete and record the expected missing-permission/protocol failures.
- [ ] Register `test:protocols` in package scripts and keep all test hosts local.

### Task 3: Documentation and final verification

**Files:** `extension/manifest.json`, `README*.md`, `PRIVACY.md`

- [ ] Update version to 2.4.0 and document exactly the P0 scope and exclusions in four languages and the bilingual privacy notice.
- [ ] Run `npm test`, `npm run test:browser`, `npm run test:diagnostics`, `npm run test:loading`, `npm run test:languages`, and `npm run test:protocols`.
- [ ] Run `git diff --check`, inspect status for generated files, and request one read-only K3.1 Pro review of the actual diff. Fix Critical/Important findings with RED→GREEN tests and rerun all suites.
