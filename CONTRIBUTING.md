<!-- 檔案用途：ClavePad 貢獻者指南（5 分鐘快速啟動、模組地圖、核心不變量、AI 協作規範與 PR 檢查清單）。所在層：協作文件。主要關聯：README.md、README.zh-TW.md、AGENTS.md、.github/PULL_REQUEST_TEMPLATE.md。 -->
# Contributing to ClavePad

> **歡迎加入 ClavePad（繁體中文簡短歡迎）**：謝謝你一起幫 Salsa 舞者跟老師把節拍工具做得更順手！不管你是想補一個小功能、修個節拍計算、還是幫忙做台灣手機實測，只要遵守「零後端、不洩漏個人資料、先跑測試再發 PR」就可以一起協作。下面有 5 分鐘上手步驟與清楚的規則。

---

## 5-Minute Quick Start

ClavePad uses **Bun** and **zero npm runtime dependencies** (no `npm install` needed).

```bash
# 1. Fork & clone, then create a feature branch from main
git checkout -b feat/your-scoped-topic

# 2. Install devDependencies (only TypeScript for static typecheck; zero runtime deps)
bun install --frozen-lockfile

# 3. Run static typecheck & unit tests
bun run typecheck
bun test

# 4. Run the local static server (http://localhost:4173; transpiles src/*.ts on the fly)
bun run dev

# 5. Verify the Cloudflare static bundle output
bun run build
ls -la dist
```

> **Plain-language tip（白話說）**: `src/` 裡的 `.ts` 檔案在本地開發與打包時會由 Bun 直接轉成瀏覽器看得懂的 `.js`，完全不需要複雜打包工具，也不會增加上線後的任何外部套件；`bun run build` 只會輸出靜態執行檔到 `dist/`，請勿把 `dist/` 提交進 Git。

---

## Architecture & Module Map

Keep pure logic decoupled from DOM and browser APIs so modules stay easy to unit-test and share:

| File | Layer | Responsibility |
| --- | --- | --- |
| [src/beat-engine.ts](src/beat-engine.ts) | Pure Logic (no DOM) | `parseYouTubeId`, anchor normalization, piecewise linear beat interpolation, 16-step accent maps (`1-5`, `conga`, `son`, `rumba`), `createSmoothClock()`. |
| [src/share-codec.ts](src/share-codec.ts) | Pure Logic (no DOM) | Document whitelist validation, prototype-pollution guards, `z1.`/`j1.` URL hash compression, and non-destructive `mergeDocuments()`. |
| [src/practice-automation.ts](src/practice-automation.ts) | Pure Logic (no DOM) | A-B loop lead-in / BPM count-in, ramp-up rate math, and the explicit `PracticeSessionFSM` discriminated-union state machine (`idle \| playing \| resting \| settling_seek`) returning pure side-effect commands. |
| [src/audio-cue.ts](src/audio-cue.ts) | Web Audio Helper | Synthesized woodblock Clave & Conga cues + off-video rhythm previewer. |
| [src/storage.ts](src/storage.ts) | Local Persistence | IndexedDB (`clavepad-v1`) primary store with `localStorage` fallback + profile storage. |
| [src/songs.ts](src/songs.ts) | Seed Data | 4 preloaded real YouTube songs with `[示範範本]` demo layers (including `OYtHvS7n7ic` for `UNPLAYABLE` fallback testing). |
| [src/store.ts](src/store.ts) | Pure State (no DOM) | Thin topic pub/sub store (`loop`, `speed`, `song`, `doc`, `section`) with monotonic `songLoadGen` and invariant checks. |
| [src/app.ts](src/app.ts) | Web Bootstrap | Thin entry point wiring `store`, `PracticeSessionFSM`, `smoothClock`, global hotkeys, and the 6 DI controllers under [src/ui/](src/ui/). |
| [src/ui/](src/ui/) | UI Controllers | Vertical slices: `dom.ts`, `player-controller.ts`, `visualizer-ui.ts`, `timeline-ui.ts`, `loop-ui.ts`, `notes-ui.ts`, `dialogs-ui.ts`. |
| [src/styles/](src/styles/) | Componentized CSS | Ordered CSS `@layer` partials (`00-reset-tokens.css`–`08-utilities.css`), deterministically concatenated into `/src/style.css` by `scripts/build.ts` and `server.ts`. |

---

## Core Invariants (Must Never Break)

1. **$0 Zero-Backend Architecture**: Everything runs statically in the browser (`index.html` + `src/` + IndexedDB/localStorage + `#m=` URL hashes). Do **not** add backend databases, user accounts, telemetry, analytics, ads, or paid APIs.
2. **Dual-Scope Licensing**: Software code is **MIT**; the `v: 1` BeatMap JSON schema specification is **CC0 1.0**. Do not introduce incompatible copyleft dependencies or proprietary SDKs.
3. **Strict `textContent`-Only Rendering (No XSS)**: All user-supplied or URL-imported strings (`title`, `author`, `text`, `id`, error messages) **must** be rendered via `textContent` or safe DOM properties — never `innerHTML` or `insertAdjacentHTML` with untrusted data.
4. **Prototype-Pollution & Payload Guards**: External JSON / `#m=` inputs must pass `validateDocument()` in [src/share-codec.ts](src/share-codec.ts), rejecting `__proto__`, `constructor`, `prototype`, circular refs, oversized payloads (`> 512 KiB`), and out-of-range counts (while `cleanString()` truncates string fields like `text`/`title`/`author`/`id` to their max lengths).
5. **Non-Destructive Layer Merging**: Importing a shared link must never overwrite or delete existing local student notes (`mergeDocuments()` renames incoming `student` layers colliding with `localStudentId` such as `student-local` and deduplicates notes by `note.id`).
6. **Subtractive UI Philosophy**: Show only what helps the dancer's ear right now (filter layers, Peek-to-Check frosted glass). Avoid turning the screen into a noisy DAW timeline.
7. **Privacy — No Private Videos or PII**: Never commit real student/teacher recordings, private class videos, real personal data, local absolute filenames, or secrets to Git, tests, issues, or PRs. Use synthetic fixtures or public YouTube IDs only.
8. **Honest Verification**: Unit tests (`bun test`) verify pure logic, **not** physical mobile browsers or YouTube embed availability in a specific region. Never claim iPhone Safari or real-classroom behavior passed unless actually tested on a real device; mark untested device checks as `未驗證 / Not verified`.

---

## AI-Assisted PR Disclosure & Anti-Slop Guardrails

We welcome AI-assisted contributions when reviewed carefully by a human:

- **One scoped PR per issue**: Do not bundle unrelated refactors, formatting sweeps, or extra dependencies.
- **Disclose AI assistance**: In your PR description, state which AI tool/model helped (if any) and what you manually verified.
- **Verify locally before pushing**: Always run `bun test`, `bun run build`, and `git diff --check`. Read your entire diff line by line to ensure zero hallucinated APIs, dead code, or weakened tests.
- **Mandatory AI Issue Title Rule**: When filing AI-triaged or AI-generated issues, follow the repository convention in [AGENTS.md](AGENTS.md):
  `[AI: <廠商 / 模型>] [建議: <模型層級> / <推理強度>] <原有優先級與摘要>`
  (For example: `[AI: Google / Gemini] [建議: flash / medium] [P1][UX] ...`).
- **Cross-Model Review & Authorized Merge Protocol**: See Section 6 of [AGENTS.md](AGENTS.md) for the repo-tracked independent cross-model review (`pro` ↔ `flash` / Codex) and authorized sequential merge rules.

---

## PR Checklist

Before opening a pull request against `main`:

- [ ] Linked to an existing issue (e.g. `Closes #12`) and scoped strictly to that issue.
- [ ] `bun test` passes with zero failures or skipped assertions.
- [ ] `bun run build` succeeds and `dist/` contains only runtime assets (`index.html`, `src/`, `LICENSE`, `_headers`) — no docs, tests, or `.github/`.
- [ ] `git diff --check` is clean and `dist/` is **not** staged/committed.
- [ ] Any new human-maintained documentation includes both plain-language (ELI5 繁體中文) and technical explanations.
- [ ] Security checks confirmed: no `innerHTML` with untrusted strings, no new third-party network origins outside CSP, no private videos or PII.
- [ ] Honest test/device status documented in the PR body.
