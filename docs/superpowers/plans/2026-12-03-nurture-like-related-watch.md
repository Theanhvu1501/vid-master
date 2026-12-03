# Nuôi kênh: Like thật + xem video liên quan Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Like chỉ được tính khi nút Like thật sự bật, log rõ lý do khi không like được, và video gợi ý được xem đủ thời lượng trước khi tương tác.

**Architecture:** Sửa `likeVideo` để kiểm tra trạng thái `aria-pressed` trước/sau click và trả lỗi có lý do. Runner dùng kết quả đó để phát event `liked`/`like-skipped`/`like-failed` kèm `videoId`, và gọi lại `watchVideo` với `suggestedChance: 0` khi đã mở video gợi ý.

**Tech Stack:** Node.js ESM, Playwright page, `node:test`.

**Spec:** `docs/superpowers/specs/2026-12-03-nurture-like-related-watch-design.md`

> **Post-review correction (commit `d603687`):** `watchVideo` now accepts an optional `onWatched` hook and calls it after the main video finishes, before any suggested-video navigation. The runner interacts with the main video through that hook, gates `suggestedChance` by `maxSuggestedPerRun`, and skips the second watch if aborted. Task 2/3 steps below show the original sequencing; the committed code and spec use the corrected order.

## Global Constraints

- `likeVideo` không ném lỗi; luôn trả `{ ok, already?, message? }`.
- Không đổi hành vi mặc định của `watchVideo` cho các module khác.
- Không thêm setting mới; dùng `watchMinSec`, `watchMaxSec`, `skipAds`, `seekChance`, `suggestedChance`, `maxSuggestedPerRun` hiện có.
- `result.watched` chỉ đếm video chính, không đếm video gợi ý.
- Không like/dislike cùng một video.

## Review Focus

- Profile chưa đăng nhập YouTube: click Like không bật `aria-pressed`; phải trả lỗi và không tăng `liked`.
- Nút Like bị YouTube render lại sau click: phải tìm lại nút trước khi đọc trạng thái.
- Video gợi ý mở sang trang mới nhưng chưa load xong: lần `watchVideo` thứ hai phải chờ player như video thường.
- `maxSuggestedPerRun = 0`: không được gọi `watchVideo` lần hai.
- Nút Like đã bật sẵn: không click (tránh unlike) và không trừ ngân sách.

---

### Task 1: `likeVideo` xác minh like thật

**Files:**
- Modify: `sheet/interactions.js` (selector, helper, `likeVideo`)
- Test: `tests/interactions.test.js`

**Interfaces:**
- Produces: `likeVideo(page, rng = Math.random, sleepFn = sleep) => Promise<{ ok: boolean, already?: boolean, message?: string }>`
- Consumes: Playwright-like `page` with `$(selector)`; element with `getAttribute(name)`, `click()`.

- [ ] **Step 1: Write failing tests**

Add to `tests/interactions.test.js`:

```js
import { planInteractions, trySuggestionComment, likeVideo } from "../sheet/interactions.js";

function fakeButton(pressed, nextPressed = pressed) {
  let p = pressed;
  return {
    clicks: 0,
    async getAttribute(name) { return name === "aria-pressed" ? String(p) : null; },
    async click() { this.clicks++; p = nextPressed; },
  };
}
const fakePage = (btn) => ({ async $() { return btn; } });
const noSleep = async () => {};

test("likeVideo: đã like sẵn thì không click, trả already", async () => {
  const btn = fakeButton(true);
  const r = await likeVideo(fakePage(btn), () => 0, noSleep);
  assert.equal(r.ok, true); assert.equal(r.already, true); assert.equal(btn.clicks, 0);
});

test("likeVideo: click thành công, aria-pressed bật true", async () => {
  const btn = fakeButton(false, true);
  const r = await likeVideo(fakePage(btn), () => 0, noSleep);
  assert.equal(r.ok, true); assert.equal(btn.clicks, 1);
});

test("likeVideo: click nhưng aria-pressed vẫn false -> lỗi rõ lý do", async () => {
  const btn = fakeButton(false, false);
  const r = await likeVideo(fakePage(btn), () => 0, noSleep);
  assert.equal(r.ok, false); assert.match(r.message, /không bật/); assert.equal(btn.clicks, 1);
});

test("likeVideo: không tìm thấy nút -> lỗi, không ném", async () => {
  const r = await likeVideo(fakePage(null), () => 0, noSleep);
  assert.equal(r.ok, false); assert.match(r.message, /không tìm thấy/);
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `node --test tests/interactions.test.js`
Expected: FAIL because `likeVideo` chưa có kiểm tra `aria-pressed` sau click (hoặc chưa nhận `sleepFn`).

- [ ] **Step 3: Implement selector + verify state in `sheet/interactions.js`**

- Thêm selector đầu tiên: `#top-level-buttons-computed like-button-view-model button`.
- Thêm fallback XPath: `xpath=//*[@id="top-level-buttons-computed"]//like-button-view-model//button`.
- Đổi `likeVideo` thành `likeVideo(page, rng = Math.random, sleepFn = sleep)`.
- Giữ logic tìm nút, kiểm tra `aria-pressed` trước khi click.
- Sau click, tìm lại nút bằng cùng danh sách selector, kiểm tra `aria-pressed` tối đa 10 lần, mỗi lần `await sleepFn(150)`.
- Chỉ trả `{ ok: true }` khi thấy `aria-pressed="true"`; nếu không trả `{ ok: false, message: "nút like không bật — có thể chưa đăng nhập hoặc YouTube chặn" }`.
- Giữ `catch` trả `{ ok: false, message }`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `node --test tests/interactions.test.js`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add sheet/interactions.js tests/interactions.test.js docs/superpowers/specs/2026-12-03-nurture-like-related-watch-design.md docs/superpowers/plans/2026-12-03-nurture-like-related-watch.md
git commit -m "fix(nurture): xac minh like that su va bao loi ro rang"
```

---

### Task 2: Runner log like thật/lỗi kèm videoId

**Files:**
- Modify: `sheet/nurture-runner.js`
- Test: `tests/nurture-runner.test.js`

**Interfaces:**
- Consumes: `likeVideo` result from Task 1.
- Produces events qua `onProgress`: `{ type: "nurture", status: "liked" | "like-skipped" | "like-failed", videoId, message? }`.
- Internal: `interact(video = {})` với `video.videoId`.

- [ ] **Step 1: Write failing tests**

Add to `tests/nurture-runner.test.js`:

```js
test("like lỗi được log like-failed kèm videoId và không tính liked", async () => {
  const events = [];
  const r = await runNurture({
    profiles: [profileWith("a", ["v1"])],
    settings: { ...settings, videosPerRun: 1 },
    gpmHost: "h",
    deps: baseDeps({
      planInteractions: () => ({ like: true, dislike: false, comment: false }),
      likeVideo: async () => ({ ok: false, message: "chưa đăng nhập" }),
    }),
    onProgress: (e) => events.push(e),
  });
  assert.equal(r.results[0].liked, 0);
  const ev = events.find((e) => e.status === "like-failed");
  assert.ok(ev, JSON.stringify(events));
  assert.equal(ev.videoId, "v1");
  assert.equal(ev.message, "chưa đăng nhập");
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/nurture-runner.test.js`
Expected: FAIL vì chưa có event `like-failed`.

- [ ] **Step 3: Implement `interact(video)` and events**

- Đổi `const interact = async () => {` thành `const interact = async (video = {}) => {`.
- Trong nhánh like:
  - `emitStatus("liking", { videoId: video.videoId || "" });`
  - Nếu `r.ok && !r.already`: tăng `result.liked`/`runLikes`/`remainingLikesToday`, rồi `emitStatus("liked", { videoId: video.videoId || "", liked: result.liked });`
  - Nếu `r.already`: `emitStatus("like-skipped", { videoId: video.videoId || "", message: r.message || "đã like rồi" });`
  - Nếu lỗi: `emitStatus("like-failed", { videoId: video.videoId || "", message: (r && r.message) || "không like được" });`
- Đổi lời gọi trong vòng lặp chính thành `await interact(video);`.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test tests/nurture-runner.test.js`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add sheet/nurture-runner.js tests/nurture-runner.test.js
git commit -m "feat(nurture): log ket qua like theo tung video"
```

---

### Task 3: Xem đủ video gợi ý rồi mới tương tác

**Files:**
- Modify: `sheet/nurture-runner.js`
- Test: `tests/nurture-runner.test.js`

**Interfaces:**
- Consumes: `watchVideo(page, options, rng)` từ `watch-session`; options có `suggestedChance: 0`.
- Produces: `videoIdFromUrl(url) => string` (helper nội bộ).

- [ ] **Step 1: Write failing test**

Add to `tests/nurture-runner.test.js`:

```js
test("video gợi ý được xem đủ bằng watchVideo lần hai với suggestedChance 0", async () => {
  const calls = [];
  let interacts = 0;
  const r = await runNurture({
    profiles: [profileWith("a", ["v1"])],
    settings: { ...settings, videosPerRun: 1, maxSuggestedPerRun: 1, watchMinSec: 30, watchMaxSec: 60 },
    gpmHost: "h",
    deps: baseDeps({
      watchVideo: async (page, opts) => { calls.push(opts); return calls.length === 1 ? { suggestedClicked: true } : {}; },
      planInteractions: () => { interacts++; return { like: false, dislike: false, comment: false }; },
    }),
  });
  assert.equal(calls.length, 2);
  assert.equal(calls[1].suggestedChance, 0);
  assert.equal(calls[1].watchMinSec, 30);
  assert.equal(calls[1].watchMaxSec, 60);
  assert.equal(interacts, 2); // video chính + video gợi ý
  assert.equal(r.results[0].watched, 1); // không đếm video gợi ý
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/nurture-runner.test.js`
Expected: FAIL vì hiện tại chỉ gọi `interact()` trên video gợi ý, không gọi `watchVideo` lần hai.

- [ ] **Step 3: Implement suggested watch**

- Thêm helper:
  ```js
  const videoIdFromUrl = (url) => { const m = /[?&]v=([\w-]{11})/.exec(String(url || "")); return m ? m[1] : ""; };
  ```
- Trong khối `if (watchRes && watchRes.suggestedClicked && runSuggested < cfg.maxSuggestedPerRun)`:
  - `runSuggested++;`
  - Lấy `videoId` hiện tại: `const suggestedId = videoIdFromUrl(typeof page?.url === "function" ? page.url() : "");`
  - `emitStatus("watching", { videoId: suggestedId, suggested: true, watched: result.watched, total: videos.length });`
  - `await deps.watchVideo(page, { watchMinSec: cfg.watchMinSec, watchMaxSec: cfg.watchMaxSec, skipAds: cfg.skipAds, seekChance: cfg.seekChance, suggestedChance: 0 }, Math.random);`
  - `await interact({ videoId: suggestedId, suggested: true });`
- Không tăng `result.watched` cho video gợi ý.

- [ ] **Step 4: Run tests to verify they pass**

Run: `node --test tests/nurture-runner.test.js`
Expected: PASS (bao gồm các test `maxSuggestedPerRun` cũ).

- [ ] **Step 5: Commit**

```bash
git add sheet/nurture-runner.js tests/nurture-runner.test.js
git commit -m "feat(nurture): xem du video goi y truoc khi tuong tac"
```

---

### Task 4: Kiểm tra toàn bộ

**Files:** none (chỉ chạy kiểm tra)

- [ ] **Step 1: Run targeted tests**

Run: `node --test tests/interactions.test.js tests/nurture-runner.test.js`
Expected: PASS.

- [ ] **Step 2: Run full suite**

Run: `node --test --test-reporter=dot (Get-ChildItem tests/*.test.js | ForEach-Object { $_.FullName })`
Expected: exit code 0.

- [ ] **Step 3: Commit any remaining docs**

```bash
git add docs/superpowers
git commit -m "docs: ke hoach nuoi kenh like va video lien quan"
```
