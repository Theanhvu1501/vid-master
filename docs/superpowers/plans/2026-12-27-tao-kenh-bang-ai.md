# Tạo kênh hàng loạt từ kênh đối thủ bằng AI — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Một tab cho phép gán profile GPM cho kênh đối thủ, để AI (Claude CLI / OpenCode CLI / khóa API kiểu OpenAI) soạn tên, handle, mô tả, tag cho từng kênh, người dùng duyệt bảng rồi app điền vào YouTube Studio và (tùy chọn) thêm vào danh sách Kênh.

**Architecture:** Thư mục `assistant/` chứa bộ nối AI chuyển thể từ OmniSeller (app gọi CLI ngầm, CLI nộp kết quả qua cổng MCP nội bộ 127.0.0.1). Luật kiểm tra bản soạn là hàm thuần UMD dùng chung cho giao diện và tiến trình chính. Việc ghi lên Studio đi qua `guardedHandler` sẵn có của nhóm automation.

**Tech Stack:** Electron 28, Node ESM, `node --test`, không thêm gói npm.

**Spec:** `docs/superpowers/specs/2026-12-27-tro-ly-ai-design.md`

**Nguồn chuyển thể:** `D:\Code\omni-seller\src\main\assistant\{mcp-local,config,provider-cli,provider-opencode,provider-openai}.js`

## Global Constraints

- ESM (`import`), trừ `assistant/channel-plan.cjs` viết UMD như `sheet/channel-clone.cjs`.
- Không thêm gói npm.
- Kênh IPC mới của nhóm nạp trễ phải khai trong `ipc/lazy-groups.js`.
- Giao diện: IIFE, DOM + `textContent`, không `innerHTML` với dữ liệu ngoài.
- Tên máy chủ MCP: `vidmaster`. CLI chỉ được dùng `mcp__vidmaster*`.
- CLI chỉ hiện khi `!app.isPackaged` hoặc `allowCli: true` trong `assistant-config.json`.
- Giới hạn: tên 3–50; 3 handle, mỗi cái 3–30 ký tự `[A-Za-z0-9._-]`; mô tả ≤1000; mô tả video ≤1000; tag ≤500.
- Khóa API không bao giờ trả về giao diện; proxy/tài khoản không bao giờ vào nội dung gửi AI.
- Chú thích mã và chuỗi giao diện bằng tiếng Việt có dấu.

## Review Focus

- AI nộp số bản khác số profile → báo lỗi rõ, không cắt/độn âm thầm. (Task 1, 4)
- Hai nhóm khác đối thủ sinh trùng tên/handle → nhóm sau phải bị từ chối bản trùng. (Task 1, 4)
- CLI chưa cài / chưa đăng nhập → câu lỗi tiếng Việt, tab không treo. (Task 3)
- Người dùng sửa ô trong bảng thành giá trị sai luật rồi bấm chạy → tiến trình chính từ chối, không mở profile. (Task 5)
- Thêm vào danh sách Kênh hỏng sau khi Studio đã xong → dòng báo lỗi riêng, thử lại được, không chạy lại Studio. (Task 6)

---

### Task 1: Luật kiểm tra bản soạn — `assistant/channel-plan.cjs`

**Files:** Create `assistant/channel-plan.cjs`, `tests/ai-channel-plan.test.js`

**Interfaces — Produces** (`window.ChannelPlan` / `require`):
- `LIMITS = { titleMin: 3, titleMax: 50, handleMin: 3, handleMax: 30, handleCount: 3, description: 1000, videoDescription: 1000, tags: 500 }`
- `normalizePlan(raw) -> { title, handles: string[], description, videoDescription, tags }` — cắt khoảng trắng, bỏ `@` đầu handle, `tags` nhận mảng hoặc chuỗi (nối bằng `, `).
- `validatePlan(plan, { taken? : { titles: string[], handles: string[] } }) -> string[]` — danh sách lỗi tiếng Việt, rỗng là hợp lệ. So trùng không phân biệt hoa thường.
- `validatePlans(plans, { count, taken }) -> { ok, plans, errors: string[] }` — kiểm số bản, từng bản, và trùng lẫn nhau; lỗi ghi "Bản 2: …".
- `splitEvenly(profileIds, competitorIds) -> Map-like object { [competitorId]: profileId[] }` — chia theo thứ tự, phần dư dồn cho các đối thủ đầu.
- `uniqueName(base, takenNames) -> string` — ≤60 ký tự, trùng thì thêm ` 2`, ` 3`…
- `buildChannelBody({ cloneBody, name, profileId, channelId, sourceHandle, enable }) -> object` — chép `cloneBody`, đặt `name`, `gpmProfileId`, `channelUrl = https://www.youtube.com/channel/<channelId>` (bỏ nếu không có), `sourceHandle`, `enabled`/`uploadEnabled = !!enable`.

- [ ] Viết test: mỗi luật một ca (tên ngắn/dài, 2 handle, handle có dấu cách, mô tả 1001, tag 501), trùng với `taken`, trùng trong mẻ, sai số bản, `splitEvenly(20 id, 5 id)` ra 4 mỗi nhóm và `splitEvenly(7, 3)` ra 3/2/2, `uniqueName`, `buildChannelBody` tắt sẵn khi `enable` sai.
- [ ] Chạy thấy đỏ, viết mã, chạy xanh: `node --test tests/ai-channel-plan.test.js`

### Task 2: Cổng MCP nội bộ và cấu hình

**Files:** Create `assistant/mcp-local.js`, `assistant/config.js`, `tests/ai-mcp-local.test.js`, `tests/ai-assistant-config.test.js`

**Interfaces — Produces:**
- `mcp-local.js`: `ensure(tools) -> Promise<{ url, token }>`, `setOnCall(fn)`, `close()`. Tool: `{ name, description, schema, label(input), run(input) }`. `serverInfo.name = "vidmaster"`. Không gắn `readOnlyHint`.
- `config.js`: `createConfig({ file, crypto: { available, encrypt, decrypt }, isPackaged, cliProviders }) -> { getPrivate(), getPublic(), set(patch), setFetched(p, ids) }`. Nhà cung cấp: `gemini` (mặc định), `deepseek`, `openai`, `openrouter`, `custom`, `claude-cli`, `opencode-cli`. `cliProviders = { id: { findCli(), listModels?() } }` tiêm vào để test không cần Electron.

- [ ] Test MCP: `initialize`, `tools/list`, `tools/call` (kết quả và lỗi công cụ → `isError`), thiếu/sai Bearer → 401, GET → 405, phương thức lạ → -32601, thông báo không có `id` → 202.
- [ ] Test config: `getPublic()` không chứa khóa, chỉ `hasKey` + `keyHint`; `isPackaged: true` không `allowCli` thì danh sách không có CLI và `set({provider:"claude-cli"})` bị bỏ qua; `custom` nhận `baseUrl`, cắt `/chat/completions`.
- [ ] Viết mã (chuyển thể), chạy xanh.

### Task 3: Ba bộ nối

**Files:** Create `assistant/provider-cli.js`, `assistant/provider-opencode.js`, `assistant/provider-openai.js`, `tests/ai-providers.test.js`

**Interfaces — Produces:** mỗi file export `createSession()`, `runTurn({ session, config, system, tools, userText, emit, signal, workDir })`, `explain(err)`; hai file CLI thêm `findCli()`; tách hàm thuần:
- `provider-cli.js`: `buildArgs({ system, cfgFile, model, sessionId }) -> string[]`, `mcpConfig({ url, token }) -> object`, `childEnv(env) -> object`.
- `provider-opencode.js`: `opencodeConfig({ url, token, system }) -> object`, `buildArgs({ model, sessionId, userText })`, `childEnv(env)`, `listModels()`.
- `workDir` do người gọi truyền (thư mục dưới userData), bộ nối không import `electron`.

- [ ] Test: `buildArgs` Claude có `--tools ""`, `--strict-mcp-config`, `--allowedTools mcp__vidmaster`; `childEnv` gỡ `CLAUDECODE`, `CLAUDE_CODE_X`, `ELECTRON_RUN_AS_NODE`; `opencodeConfig` có `permission["*"] = "deny"` và `"vidmaster*": "allow"`; `explain` cho ENOENT, chưa đăng nhập, 401, 429; `provider-openai.runTurn` với `fetch` giả: một lượt gọi công cụ rồi kết thúc.
- [ ] Viết mã (chuyển thể), chạy xanh.

### Task 4: Soạn nội dung cho một nhóm — `assistant/generate.js`

**Files:** Create `assistant/generate.js`, `tests/ai-generate.test.js`

**Interfaces:**
- Consumes: `ChannelPlan.validatePlans`, bộ nối (`runTurn`).
- Produces: `SYSTEM` (chuỗi), `buildPrompt({ competitor, videos, count, taken }) -> string`, `generateGroup({ provider, config, competitor, videos, count, taken, emit, signal, workDir }) -> Promise<{ ok, plans?, error? }>`.
- `competitor = { title, handle, subscriberCount }`; `videos` lấy tối đa 30, chỉ `title` và `viewCount`.

- [ ] Test với bộ nối giả gọi thẳng `tools[0].run`: nộp đúng → `ok`; nộp sai rồi nộp đúng → `ok`, lần đầu trả chuỗi lỗi có "Bản"; không nộp → `ok: false` kèm lý do; `buildPrompt` không chứa khóa `proxy`/`account` dù đầu vào có; nộp trùng `taken` bị từ chối.
- [ ] Viết mã, chạy xanh.

### Task 5: IPC

**Files:** Create `ipc/assistant.js`; Modify `ipc/lazy-groups.js`, `ipc/automation.js`, `sheet/create-channel.js`, `sheet/youtube-automation.js` (forEachProfile chuyển `channelId`, `handle`), `preload.cjs`, `sheet/task-monitor.js` (thêm `automation:create-channel-plan` vào `UNTRACKED_TASKS`); Test: `tests/create-channel.test.js` (bổ sung), `tests/ai-create-plan.test.js`

**Interfaces — Produces:**
- Kênh `assistant:get-config`, `assistant:set-config`, `assistant:generate-plans` `{ groups: [{ competitorId, count }], takenTitles }` → `{ ok, groups: [{ competitorId, ok, plans?, error? }] }`, `assistant:stop`. Sự kiện `assistant:event` `{ type: "group-start"|"group-done"|"tool"|"text", competitorId, ... }`.
- `automation:create-channel-plan` `{ gpmHost, profiles: [{ id, name, label, plan }] }`; sự kiện `automation:channel-result` `{ profileId, status, message, channelId, handle }`.
- `sheet/create-channel.js`: `channelIdFromUrl(url) -> string`, `preparePlanProfiles(profiles) -> { profiles, errors }` (hàm thuần dùng `ChannelPlan`), `createChannelOne` nhận `plan.handles`, trả `{ message, channelId, handle }`.
- `preload.cjs`: `electronAPI.assistant = { getConfig, setConfig, generatePlans, stop, onEvent }`, `electronAPI.automation.createChannelPlan`, `electronAPI.automation.onChannelResult`.

- [ ] Test `channelIdFromUrl`, `preparePlanProfiles` từ chối bản sai, `createChannelOne` với trang giả thử handle thứ hai khi cái đầu bị từ chối.
- [ ] Viết mã, chạy `npm test` xanh (gồm `ipc-lazy-groups`).

### Task 6: Giao diện — `ai-channel-ui.js`

**Files:** Create `ai-channel-ui.js`; Modify `renderer.html` (nút tab, vùng nội dung, thẻ script cho `assistant/channel-plan.cjs` và `ai-channel-ui.js`, CSS), `renderer.js` (mount khi mở tab)

- [ ] Dựng 5 phần theo spec, dùng `electronAPI.sheet.gpmListProfilesFull`, `sheet.channelsList`, `competitor.getState`, `assistant.*`, `automation.createChannelPlan`, `sheet.channelsCreate`, `ChannelClone.buildCloneBody`, `ChannelPlan.*`.
- [ ] Mở app, kiểm tra tab hiện đúng ở giao diện sáng và tối, soạn thử bằng một nguồn AI có sẵn trên máy.

### Task 7: Chạy toàn bộ test, rà lại

- [ ] `npm test` xanh toàn bộ.
