<!-- 檔案用途：ClavePad Pull Request 雙語範本（摘要、關聯票券、本地檢查、真機驗證狀態與 AI 揭露）。所在層：GitHub 協作範本。主要關聯：CONTRIBUTING.md、AGENTS.md。 -->
## Summary / 變更摘要

<!-- English & 繁體中文（簡述這筆修改對使用者或開發者的幫助） -->
- **What changed / 改了什麼**:
- **Why (ELI5 / 白話說)**:

## Linked Issue / 關聯 Issue

Closes #

## Verification / 驗證紀錄

### Automated Checks / 自動化檢查
- [ ] `bun test` passed (paste pass/fail summary below)
- [ ] `bun run build` passed and `dist/` contains only `index.html`, `src/`, `LICENSE`, `_headers`
- [ ] `git diff --check` is clean and `dist/` is not committed

### Real-Device / Browser QA / 真機或瀏覽器實測
- Status: `Not run (unit/build only)` / `Verified on <device/browser>` (請誠實勾選或註明「未驗證」)
- Notes:

## Security & Privacy Checklist / 安全與隱私確認

- [ ] Zero backend / no new paid APIs, tracking, or telemetry added
- [ ] No `innerHTML` / `insertAdjacentHTML` with untrusted strings (`textContent` used)
- [ ] No private student videos, real PII, local file paths, or secrets in code/tests/attachments

## AI Assistance Disclosure / AI 協作揭露

- AI tool/model used (if any): e.g. `None` or `Google / Gemini` / `Anthropic / Claude`
- Human review confirmed (diff reviewed line-by-line, tests not weakened): [ ] Yes
