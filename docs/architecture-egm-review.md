# MVP App Architecture — Elephant-Goldfish Model (EGM) Review (`QA-007`)

## Context
Human QA review note on `QA-007`:
> *"run through app architecture design with elephant goldfish. consider storage to be local (in-browser) for mvp"*

## 3-Lens EGM Review Summary

| EGM Lens | Core Diagnosis | Key Mandate |
| :--- | :--- | :--- |
| **`egm-design`** (Hostile Design Critic) | Singleton `data/learner-state.json` causes `QA-007` iframe bleed, multi-iPad collisions, and blocks offline Apple Pencil usage. | Adopt pure isomorphic client ES modules + `localStorage` primary store + `MemoryStateStore` for `embed=1`/`preview=1`, with strict static allowlist & `O(1)` item map. |
| **`egm-zoom-out`** (Skeptical Architect) | 5/6 domain modules are already browser-safe pure ESM; only `fs.readFileSync` in `curriculum.js` and `applyCommand` in `createAppServer.js` couple domain to Node. | Emit `.js` ESM data modules (`mextGrades.js`, `kanjiStrokes.js`) from `build-curriculum-data.mjs` so `curriculum.js` stays 100% synchronous with zero bundler and zero Safari JSON-import issues. |
| **`egm-codebase-details`** (Pedantic Codebase Auditor) | Same-origin `localStorage` still collides if `embed=1` / fullscreen preview touches it; corrupted `localStorage` needs strict hydration; `design-selection.json` disk persistence must stay intact. | Add pure `hydrateLearnerState()` sanitizer, tag fullscreen previews with `preview=1`, keep `FileStateStore` scoped solely to `design-selection.json` (with unique `.tmp` filenames), and sync design choice to `localStorage`. |

## Adopted MVP Architecture (Zero-Bundler Isomorphic Client-Local SDUI)

1. **Zero-FS Synchronous Domain Engine (`src/domain/*.js`)**:
   - `scripts/build-curriculum-data.mjs` generates both `.json` and browser-ready ESM `.js` modules (`src/data/mextGrades.js`, `src/data/kanjiStrokes.js`).
   - `src/domain/curriculum.js` imports those ESM modules directly (zero `node:fs`) and uses an `O(1)` `ITEMS_BY_ID` Map.
   - `src/domain/stateHydrator.js` validates and sanitizes untrusted `localStorage` / request state safely.
   - `src/domain/commandDispatcher.js` extracts pure `applyCommand(state, command, payload)` out of HTTP transport.
2. **In-Browser Storage (`public/js/clientStateStore.js`)**:
   - **Normal `/` usage**: `createLocalStateStore()` persists compact versioned state (`jyouyou_kanji_learner.state.v1`) in `window.localStorage` with `try/catch` memory fallback and cross-tab `storage` sync. Raw Apple Pencil polylines are never serialized to storage.
   - **Prototype Isolation (`embed=1` or `preview=1`)**: `createMemoryStateStore()` keeps state strictly in memory per iframe/tab — zero `localStorage` reads/writes, zero server writes, solving `QA-007` completely.
3. **Thin Static + Design-Studio Server (`src/server/createAppServer.js`, `src/server/stateStore.js`)**:
   - Narrowed `FileStateStore` persists **only** `data/design-selection.json` (never creates `learner-state.json`, uses unique `.tmp` filenames).
   - Serves `public/` plus explicit read-only allowlisted `/src/domain/*.js` and `/src/data/*.js` (strictly blocking `/src/server/*` and `/data/*`).
   - Keeps `/api/health`, `/api/design-candidates`, `POST /api/design-selection`, and stateless `/api/state` + `/api/command` (delegating to `hydrateLearnerState` + `applyCommand` without disk writes) for clean contract testing.
