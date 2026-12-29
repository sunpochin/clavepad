<!-- 檔案用途：ClavePad 英文主說明書（首頁入口、功能概覽、5 分鐘快速啟動與新手入門票券索引）。所在層：專案文件。主要關聯：README.zh-TW.md、CONTRIBUTING.md、AGENTS.md、LICENSE。 -->
**English** · [繁體中文](README.zh-TW.md) · [Contributing](CONTRIBUTING.md)

# ClavePad — Zero-Backend Salsa YouTube Beat & Accent Notes

> **Plain-language summary（白話說）**: ClavePad puts **three transparent stickers** on top of any Salsa YouTube song (or a local MP3/MP4 file): (1) a **Beat Map** tapped by the teacher so live-band tempo drift never throws off the count, (2) a **Teacher Notes** layer with Conga double-hits, Clave flips, and step cues, and (3) a **Student Notes** layer saved locally in your browser that compresses into a short share link (`#m=...`) for non-destructive layering in class chats.

---

## Why ClavePad?

Learning to hear **1 & 5**, **Conga Tumbao**, **Son Clave**, and **Rumba Clave** in real Salsa music is hard when players only give you a fixed BPM or clutter the screen with ten blinking lights.

ClavePad is intentionally **subtractive and zero-backend**:

- **Three Transparent Layers (`v: 1` JSON Schema)**:
  1. **Beat Map (`anchors`)** — Piecewise linear phrase anchors (`8`-beat phrases or `4`-beat bridge flips) tapped by ear so live band tempo drift and `3-2 ↔ 2-3` clave flips stay accurate.
  2. **Teacher Layer (`role: "teacher"`)** — Cue notes and timing ranges (`conga`, `clave`, `move`, `break`, `tip`) protected from accidental student edits.
  3. **Student Layer (`role: "student"`)** — Local personal notes stored in IndexedDB (`localStorage` fallback), shareable via `#m=z1.<deflate-raw>` URLs and merged non-destructively without overwriting anyone else's notes.
- **Subtractive Teaching Filters**: Focus on one layer at a time — `1 & 5`, `Conga Tumbao (2, 4, 4&, 6, 8, 8&)`, `Son Clave`, `Rumba Clave`, or `All`.
- **Peek-to-Check Frosted Glass**: Cover the visual grid with frosted glass so dancers train their ears first; press and hold the screen (or hold the `P` key) to peek and verify, then release to return to blind listening.
- **Lightweight Web Audio Cues**: Synthesized Clave woodblock and Conga cues for ear training and off-video rhythm preview.
- **Dual-Engine Playback**: Plays YouTube via the IFrame API, and switches with one click to a local MP3/MP4 file when YouTube embed restrictions (`Error 150 / 101`) or ads get in the way—keeping the exact same BeatMap, `0.85×` slow-down, and seamless A-B loop.
- **Fine-Grained Playback Speed Control**: Local media supports a native `0.25×–2.00×` slider (`0.05×` steps, `preservesPitch = true`) unlocking the `0.85× / 0.90×` Salsa sweet spot, with `Shift+,` / `Shift+.` stepping and `0` to reset to `1.00×`; YouTube mode honestly reports discrete snapped playback rates (`src/speed-control.js`).
- **Precision A-B Loop Trimming**: Draggable scrubber flags (`±1s` / `±0.1s` nudge buttons, arrow keys `±1s` / `Shift ±50ms` / `Alt ±5s`), IME-safe `m:ss.cc` inputs, snap-to-downbeat-anchor (filtered to actual media duration), and `+1 phrase` (8-beat) expansion (`src/loop-trim.js`).
- **Practice Automation**: Hands-free A-B loop training with fixed (`0.5/1/2s`) or local-BPM-scaled Salsa lead-in (`2/4` beats), inter-loop rest countdown, target rep counter/auto-stop, and engine-aware speed ramping (`src/practice-automation.js`).
- **Saved Loop Sections & `1–9` Hotkeys**: Save multiple independent A-B loop bookmarks per song (`name`, range, playback speed, optional Clave hint) in `localStorage` without altering the `v: 1` share schema, press `S` to save and `1–9` to jump (keeping `4` reserved for 4-beat bridge flips while the tapper is open or fewer than 4 sections exist), with IME-safe inline rename, reordering, and JSON export/non-destructive merge (`src/loop-sections.js`).

---

## Dual-Scope Licensing

ClavePad separates code and data-format licensing intentionally (see [LICENSE](LICENSE)):

| Scope | License | Why |
| --- | --- | --- |
| **Software Code** (`index.html`, `src/*`, `scripts/*`, `server.ts`, `tests/*`) | **MIT License** | Free for anyone to study, fork, modify, and ship. |
| **BeatMap JSON Schema** (`v: 1` anchor/layer specification) | **CC0 1.0 Universal** | Public domain so dance teachers, DJs, commercial studios, and non-commercial tools can freely interoperate and share beat maps. |

> **Why a standalone repo (not coupled to Dance Stamp)?** Dance Stamp enforces zero third-party network connections (strict offline CSP) and PolyForm Noncommercial licensing. ClavePad needs live YouTube IFrame embedding and open MIT + CC0 interoperability, while sharing zero-dependency Vanilla ES Modules (`src/beat-engine.js`, `src/share-codec.js`) cleanly if needed.

---

## 5-Minute Quick Start (Bun)

Only [Bun](https://bun.sh/) is required — **no `npm install` or build toolchain setup needed**:

```bash
git clone https://github.com/sunpochin/clavepad.git
cd clavepad

bun test        # Run pure-logic and share-codec unit tests
bun run dev     # Start local static dev server (default http://localhost:4173)
bun run build   # Build static bundle + Cloudflare _headers into dist/
```

---

## Architecture & Module Map

ClavePad has **zero runtime npm dependencies** and uses pure Vanilla ES Modules:

| Path | Role | Details |
| --- | --- | --- |
| [index.html](index.html) | App shell | Single-page layout, YouTube/local player stage, controls, Peek-to-Check overlay, note composer. |
| [src/beat-engine.js](src/beat-engine.js) | Pure engine | YouTube URL/ID parser, piecewise linear anchor interpolation, 16-step half-beat accent map (`1-5`, `conga`, `son`, `rumba`), and PLL-like `createSmoothClock()`. Zero external dependencies. |
| [src/share-codec.js](src/share-codec.js) | Pure codec & merge | Schema whitelist validator (rejects `__proto__`/`constructor`/`prototype`, enforces size/count limits), `deflate-raw` + Base64URL (`z1.` / `j1.`) `#m=` codec, and idempotent `mergeDocuments()`. Zero external dependencies. |
| [src/audio-cue.js](src/audio-cue.js) | Web Audio synth | Lightweight synthesized Clave & Conga cues and off-video beat previewer. |
| [src/storage.js](src/storage.js) | Local persistence | Browser IndexedDB primary store (`clavepad-v1`) with `localStorage` fallback and profile persistence. |
| [src/songs.js](src/songs.js) | Preset seed data | 4 preloaded real Salsa YouTube tracks with `[示範範本]` demo templates (including `OYtHvS7n7ic`, which returned `UNPLAYABLE` in the VM check environment—may vary by region/IP—serving as a fallback test case). |
| [src/app.js](src/app.js) | UI controller | Dual-engine playback (YouTube IFrame + local `<audio>`/`<video>`), smooth clock loop, tapper, subtractive filters, Peek-to-Check, and `textContent`-safe DOM rendering. |
| [src/style.css](src/style.css) | Stylesheet | Responsive layout and frosted-glass overlay styles. |
| [tests/beat-engine.test.ts](tests/beat-engine.test.ts) | Unit tests | Tests for YouTube parsing, anchor interpolation, bridge flips, accent maps, and smooth clock. |
| [tests/share-codec.test.ts](tests/share-codec.test.ts) | Unit tests | Tests for `#m=` round-trip compression, prototype-pollution guards, and non-destructive merge. |
| [server.ts](server.ts) | Local dev server | Serves static files with `Referrer-Policy: strict-origin-when-cross-origin` (required by YouTube embeds) and CSP headers. |
| [scripts/build.ts](scripts/build.ts) | Static bundler | Copies `index.html`, `LICENSE`, `src/` and writes `dist/_headers` (excludes `tests/`, `server.ts`, docs, and `.github/`). |
| [wrangler.jsonc](wrangler.jsonc) | Cloudflare config | Workers Static Assets configuration pointing to `./dist`. |

---

## Technical Highlights (`v: 1` Schema & Sync)

1. **Piecewise Linear Beat Anchors**: Live Salsa recordings drift in tempo and flip clave on 4-beat bridges. Anchors (`{ ms, beats, clave }`) interpolate within each phrase instead of assuming one static BPM; with 2+ anchors, extrapolation only extends 1 phrase past the edges before honestly reporting `outOfRange`.
2. **16-Step Half-Beat Grid (`0..15`)**: Captures eighth-note (`&`) off-beats:
   - `1-5`: `1` (`0`), `5` (`8`)
   - `conga`: Slap `2` (`2`), `6` (`10`); Open Tone double-hits `4` (`6`), `4&` (`7`), `8` (`14`), `8&` (`15`)
   - `son-clave`: `3-2` = `1, 2&, 4, 6, 7`; `2-3` = `2, 3, 5, 6&, 8`
   - `rumba-clave`: `3-2` = `1, 2&, 4&, 6, 7`; `2-3` = `2, 3, 5, 6&, 8&`
3. **PLL-like Smooth Clock**: YouTube's `getCurrentTime()` updates at ~4–10 Hz. `createSmoothClock()` interpolates locally with `performance.now()` and `playbackRate`, gently correcting `< 280ms` drift by 25%, hard-snapping on `>= 280ms` seeks, and freezing immediately on pause/buffering.
4. **Zero-Backend `#m=` Sharing & Security**: Uses native `CompressionStream('deflate-raw')` (`z1.` prefix, with `j1.` JSON Base64URL fallback), strict whitelist validation (rejecting `__proto__`, `constructor`, `prototype`, >512 KiB, >200 anchors, >20 layers, and >500 notes/layer, while truncating string fields like `text` to 1000 chars), and `textContent`-only rendering to eliminate XSS.

---

## Deploying to Cloudflare Workers Static Assets

> **白話說（小朋友也懂）**：就像把裝好箱的靜態網頁放到全世界都連得到的免費書架上，學生點網址就能開，不用開著老師的電腦。

[wrangler.jsonc](wrangler.jsonc) and [scripts/build.ts](scripts/build.ts) emit **only** runtime files into `dist/` (`index.html`, `src/`, `LICENSE`, and `dist/_headers` with `Referrer-Policy: strict-origin-when-cross-origin`, `Content-Security-Policy`, `X-Content-Type-Options: nosniff`, and `Permissions-Policy`), excluding `tests/`, `server.ts`, docs, and `.github/`.

1. **CLI deploy**: Set `CLOUDFLARE_API_TOKEN` (with Edit Cloudflare Workers permission) and run:
   ```bash
   bun run deploy:cf
   ```
2. **Git auto-deploy (no token required in repo)**: Connect your fork/repo in the Cloudflare Dashboard; Workers Builds automatically reads `wrangler.jsonc`, runs `bun run build`, and publishes `./dist`.

---

## Open Starter Tickets & How to Contribute

Browse open starter issues directly on GitHub:
- **[Good First Issues](https://github.com/sunpochin/clavepad/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22)**
- **[Help Wanted Issues](https://github.com/sunpochin/clavepad/issues?q=is%3Aissue+is%3Aopen+label%3A%22help+wanted%22)**

Current roadmap tickets (`#1`–`#8`):
- `#1` — Docs, English README, `CONTRIBUTING.md`, `AGENTS.md`, templates & CI
- `#2` — Physical iPhone Safari & real classroom QA (`人工 / 真機`)
- `#3` — Horizontal 8-beat mini timeline bar
- `#4` — LA On1 / NY On2 footwork guide (`good first issue`)
- `#5` — Chrome MV3 floating overlay extension (Error 150 workaround)
- `#6` — Static CC0 BeatMap catalog & auto-base suggestion
- `#7` — Zero-backend weekly class setlist handout page
- `#8` — One-tap instant timestamp tagging (`good first issue` candidate / `flash / medium`)

Before opening a PR, please read [CONTRIBUTING.md](CONTRIBUTING.md) and [AGENTS.md](AGENTS.md).

---

## Comparison & Launch Resources

| Aspect | ClavePad (MIT code + CC0 1.0 schema) | Generic Free YouTube Looper (e.g. TubeRepeat) |
| --- | --- | --- |
| Primary focus | Salsa musicality visualization & teacher/student notes | Generic A-B looping (instruments, languages, general choreography) |
| Subtractive accent grid | 16-step half-beat grid (`1 & 5`, Conga, Son/Rumba Clave) | None |
| Blind-listening check | Peek-to-Check frosted glass veil (hold screen or `P`) | None |
| Drift-proof tapper | `T` marks beat `1`, `4` marks 4-beat bridge/clave flips; piecewise linear | None |
| Notes & sharing | 3-layer notes (IndexedDB with `localStorage` fallback), `#m=z1.` share URL & non-destructive merge | Single A-B loop range URL sharing |
| Embed-block fallback | One-click local MP3/MP4 switch keeping notes & `0.85×` speed | None (does not load local files) |

> **Fairness note**: [TubeRepeat](https://tuberepeat.app/) is also free, ad-free (no extra site ads), and requires no account — it is great for generic A-B looping. ClavePad is licensed **MIT** for code and **CC0 1.0 Universal** for the `v: 1` BeatMap JSON schema, storing notes locally in IndexedDB (with `localStorage` fallback). See honest limitations (no AI auto-beat-detection, YouTube native speed steps, ongoing phone/WebView QA) and full details below:
> - Competitor comparison & honest limitations (Traditional Chinese): [docs/COMPARISON.md](docs/COMPARISON.md)
> - Bilingual launch copy templates (incl. `r/Salsa` & `Show HN` drafts) & 20s Demo GIF storyboard: [docs/LAUNCH_COPY.md](docs/LAUNCH_COPY.md)
