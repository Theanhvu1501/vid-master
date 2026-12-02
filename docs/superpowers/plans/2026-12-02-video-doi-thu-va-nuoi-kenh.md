# Video đối thủ + Nuôi kênh Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Thêm 2 menu độc lập: quét/tải video đối thủ và nuôi nhiều kênh GPM bằng hành vi xem/like/comment như người thật.

**Architecture:** Hai module `competitor-*` và `nurture-*` độc lập, dùng chung các hàm thuần/tiện ích đã có trong `sheet/`; tách phần xem video khỏi `trend-train.js` thành `sheet/watch-session.js`. Renderer vanilla JS gọi IPC qua preload; mọi việc dài chạy ở main process và báo tiến độ.

**Tech Stack:** Electron 28, Node ESM, vanilla JS renderer, `googleapis` (YouTube Data API v3), `youtube-dl-exec` + `bin/yt-dlp.exe`, `playwright-core` qua GPM CDP, `node:test`.

**Spec:** `docs/superpowers/specs/2026-12-02-video-doi-thu-va-nuoi-kenh-design.md`

## Global Constraints

- Không trả API key YouTube xuống renderer; chỉ trả `hasApiKey`.
- Menu 1 tối đa 50 kênh; menu 2 concurrency 1–10, mặc định 2.
- Menu 2 không dùng YouTube API; lấy video qua trình duyệt GPM.
- Mọi thao tác mở GPM profile phải đi qua `withGpmProfileLock`.
- Like/dislike/comment mặc định thấp: like 20%, dislike 0%, comment 10%; comment chỉ chạy khi adapter bật.
- Không nội suy HTML từ dữ liệu YouTube; dùng `textContent`/DOM helper.
- UI mới là classic script, mount một lần rồi `.reload()`.
- Test chạy bằng `npm test` (Node test runner).
- Commit sau mỗi task.

## Review Focus

- Kênh dán dạng `/c/...` hoặc `/user/...`: phải báo lỗi tiếng Việt rõ, không crash hay thêm kênh rác.
- Kênh mới chưa đủ video cũ: không được bịa outlier; hoặc dùng view tuyệt đối, hoặc đánh dấu “chưa có baseline”.
- Hết quota giữa lúc quét: giữ kết quả đã quét, dừng sạch, báo rõ.
- Video không có phụ đề hoặc không có audio: vẫn tải được video, danh sách file trả về đúng, không tạo file rỗng.
- GPM profile đang bận/không còn trong GPM: profile đó lỗi nhưng các profile khác trong lượt chạy vẫn chạy tiếp.
- Selector extension comment sai/không có gợi ý: bỏ qua comment, không làm hỏng video và không retry vô hạn.

---

### Task 1: Chấm điểm và lọc video đối thủ

**Files:**
- Create: `sheet/competitor-scoring.js`
- Test: `tests/competitor-scoring.test.js`

**Interfaces:**
- Consumes: `outlierRatio` từ `sheet/trend-metrics.js`.
- Produces:
  - `DEFAULT_COMPETITOR_FILTERS = { recentDays: 30, maxVideos: 20, minViews: 1000, minOutlier: 1.5, minEngagementRate: 0.01 }`
  - `engagementRate({ views, likes, comments }) -> number`
  - `competitorScore({ views, likes, comments, baselineViews }) -> number`
  - `qualifiesCompetitorVideo(video, filters) -> boolean`
  - `rankCompetitorVideos(videos, filters) -> array`

- [ ] **Step 1: Write the failing test**

```js
import test from "node:test";
import assert from "node:assert/strict";
import { engagementRate, competitorScore, qualifiesCompetitorVideo, rankCompetitorVideos, DEFAULT_COMPETITOR_FILTERS } from "../sheet/competitor-scoring.js";

test("engagementRate = (like + comment) / view, view 0 -> 0", () => {
  assert.equal(engagementRate({ views: 10000, likes: 100, comments: 50 }), 0.015);
  assert.equal(engagementRate({ views: 0, likes: 10, comments: 5 }), 0);
});

test("competitorScore có baseline = outlier * (1 + er*10)", () => {
  assert.equal(competitorScore({ views: 30000, likes: 300, comments: 150, baselineViews: 10000 }), 3.45);
});

test("competitorScore không baseline dùng log10(view)", () => {
  assert.equal(competitorScore({ views: 9999, likes: 100, comments: 50, baselineViews: null }), 0.92);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/competitor-scoring.test.js`
Expected: FAIL vì `sheet/competitor-scoring.js` chưa tồn tại.

- [ ] **Step 3: Implement `sheet/competitor-scoring.js`**

Công thức đúng như spec mục 5.3. `rankCompetitorVideos` chống trùng `videoId`, lọc bằng `qualifiesCompetitorVideo`, sắp `score` giảm dần, cắt `maxVideos`.

- [ ] **Step 4: Thêm test cho lọc/rank**

Thêm vào cùng file test:

```js
const v = (id, ageDays, views, baselineViews, likes = 0, comments = 0) => ({ videoId: id, ageDays, views, baselineViews, likes, comments });
const f = { ...DEFAULT_COMPETITOR_FILTERS, recentDays: 30, maxVideos: 2, minViews: 1000, minOutlier: 1.5, minEngagementRate: 0.01 };

test("qualifies: tuổi, view, outlier, tương tác", () => {
  assert.equal(qualifiesCompetitorVideo(v("ok", 10, 5000, 2000, 100, 50), f), true);
  assert.equal(qualifiesCompetitorVideo(v("old", 40, 5000, 2000, 100, 50), f), false);
  assert.equal(qualifiesCompetitorVideo(v("low", 10, 500, 200, 50, 10), f), false);
  assert.equal(qualifiesCompetitorVideo(v("flat", 10, 2000, 2000, 100, 50), f), false);
  assert.equal(qualifiesCompetitorVideo(v("quiet", 10, 5000, 2000, 10, 5), f), false);
});

test("video chưa có baseline vẫn qua nếu đủ view/tương tác", () => {
  assert.equal(qualifiesCompetitorVideo(v("new", 2, 5000, null, 100, 50), f), true);
});

test("rank chống trùng, sắp giảm dần, cắt maxVideos", () => {
  const out = rankCompetitorVideos([v("a", 5, 5000, 1000, 100, 50), v("b", 5, 9000, 1000, 100, 50), v("a", 5, 9000, 1000, 100, 50)], f);
  assert.deepEqual(out.map((x) => x.videoId), ["b", "a"]);
});
```

- [ ] **Step 5: Run test to verify it passes**

Run: `node --test tests/competitor-scoring.test.js`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add sheet/competitor-scoring.js tests/competitor-scoring.test.js
git commit -m "feat(competitor): cham diem va loc video doi thu"
```

---

### Task 2: Kho dữ liệu menu Video đối thủ

**Files:**
- Create: `sheet/competitor-store.js`
- Test: `tests/competitor-store.test.js`

**Interfaces:**
- Produces:
  - `getDataDir() -> string` (env `COMPETITOR_DATA_DIR` override)
  - `DEFAULT_COMPETITOR_SETTINGS`
  - `loadSettings() -> object`, `saveSettings(patch) -> object`, `publicSettings(settings) -> object`
  - `loadChannels() -> array`, `saveChannels(list)`
  - `addChannel(info) -> { list, added, reason }`
  - `removeChannel(channelId) -> array`
  - `loadVideos() -> array`, `saveVideos(list)`, `upsertVideos(list) -> array`, `pruneVideos(list, now) -> array`

- [ ] **Step 1: Write the failing test**

```js
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const testDir = path.join(os.tmpdir(), `competitor-store-${Date.now()}`);
process.env.COMPETITOR_DATA_DIR = testDir;
const store = await import("../sheet/competitor-store.js");

test("settings mặc định; publicSettings ẩn apiKey", () => {
  const s = store.loadSettings();
  assert.equal(s.maxVideos, 20);
  assert.equal(store.publicSettings({ ...s, apiKey: "secret" }).apiKey, undefined);
  assert.equal(store.publicSettings({ ...s, apiKey: "secret" }).hasApiKey, true);
});

test("addChannel chống trùng và chặn quá 50 kênh", () => {
  const a = store.addChannel({ channelId: "UC1", title: "A" });
  assert.equal(a.added, true);
  assert.equal(store.addChannel({ channelId: "UC1", title: "A" }).added, false);
  for (let i = 0; i < 60; i++) store.addChannel({ channelId: "UC" + (100 + i), title: "T" + i });
  assert.equal(store.loadChannels().length, 50);
});

test("upsertVideos cập nhật theo videoId; prune bỏ video cũ > 90 ngày", () => {
  store.saveVideos([]);
  const now = Date.parse("2026-12-02T00:00:00Z");
  const old = { videoId: "old", scannedAt: new Date(now - 91 * 86400000).toISOString() };
  const fresh = { videoId: "new", scannedAt: new Date(now).toISOString(), views: 1 };
  store.upsertVideos([old, fresh]);
  assert.deepEqual(store.pruneVideos(store.loadVideos(), now).map((v) => v.videoId), ["new"]);
  store.upsertVideos([{ videoId: "new", views: 2 }]);
  assert.equal(store.loadVideos().find((v) => v.videoId === "new").views, 2);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/competitor-store.test.js`
Expected: FAIL vì module chưa có.

- [ ] **Step 3: Implement store**

Theo spec mục 5.1. File `settings.json`, `channels.json`, `videos.json`. Ghi bằng `fs.writeFileSync`. Hàm đọc lỗi/hỏng trả mặc định. `upsertVideos` giữ trường cũ nếu trường mới không có. `pruneVideos` bỏ `scannedAt` cũ hơn 90 ngày và cắt còn 2000 video mới nhất.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test tests/competitor-store.test.js`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add sheet/competitor-store.js tests/competitor-store.test.js
git commit -m "feat(competitor): kho du lieu kenh va video doi thu"
```

---

### Task 3: Mở rộng bộ cờ tải yt-dlp

**Files:**
- Modify: `sheet/download-options.js`
- Test: `tests/download-options.test.js`

**Interfaces:**
- `buildYtdlOptions(input)` nhận thêm:
  - `writeSubs?: boolean`
  - `writeAutoSubs?: boolean`
  - `subLangs?: string | null`
  - `convertSubs?: string | null`
  - `outputTemplate?: string | null`
  - `windowsFilenames?: boolean`
- Giữ nguyên hành vi cũ khi các cờ mới không được truyền.

- [ ] **Step 1: Write the failing test**

Thêm vào `tests/download-options.test.js`:

```js
test("buildYtdlOptions thêm phụ đề và output template khi được yêu cầu", () => {
  const o = buildYtdlOptions({
    outputDir: "C:\\out",
    outputTemplate: "C:\\out\\%(title)s [%(id)s].%(ext)s",
    writeSubs: true,
    writeAutoSubs: true,
    subLangs: "vi.*,en.*",
    convertSubs: "srt",
    windowsFilenames: true,
  });
  assert.equal(o.output, "C:\\out\\%(title)s [%(id)s].%(ext)s");
  assert.equal(o.writeSubs, true);
  assert.equal(o.writeAutoSubs, true);
  assert.equal(o.subLangs, "vi.*,en.*");
  assert.equal(o.convertSubs, "srt");
  assert.equal(o.windowsFilenames, true);
});

test("buildYtdlOptions không thêm cờ phụ đề khi không yêu cầu", () => {
  const o = buildYtdlOptions({ outputDir: "C:\\out" });
  assert.equal(o.writeSubs, undefined);
  assert.equal(o.writeAutoSubs, undefined);
  assert.equal(o.subLangs, undefined);
  assert.equal(o.convertSubs, undefined);
  assert.equal(o.windowsFilenames, undefined);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/download-options.test.js`
Expected: FAIL ở 2 test mới.

- [ ] **Step 3: Implement**

Trong `buildYtdlOptions`, dùng `outputTemplate` nếu có; chỉ gắn các cờ khi giá trị truthy. Không đổi `buildOutputTemplate` hiện tại.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test tests/download-options.test.js`
Expected: PASS toàn bộ.

- [ ] **Step 5: Commit**

```bash
git add sheet/download-options.js tests/download-options.test.js
git commit -m "feat(download): co phu de va output template cho yt-dlp"
```

---

### Task 4: Tải video đối thủ kèm transcript/audio

**Files:**
- Create: `sheet/competitor-download.js`
- Test: `tests/competitor-download.test.js`

**Interfaces:**
- Produces:
  - `sanitizeFilePart(name, max = 150) -> string`
  - `buildCompetitorOutputTemplate(outputDir, channelTitle) -> string`
  - `srtToText(srt) -> string`
  - `buildAudioArgs(videoPath, audioPath) -> string[]`
  - `downloadCompetitorVideo({ video, settings, paths, deps }) -> Promise<{ videoId, ok, files, errors }>`

  `paths` = `{ ytdlpPath, ffmpegPath, cookiesFile?, cookiePool?, extractorArgs?, pluginDirs?, potBaseUrl?, potScriptPath?, jsRuntime?, proxyUrl? }`.
  `deps` = `{ ytdlFactory?, spawnFn?, fs? }`.

- [ ] **Step 1: Write the failing test**

```js
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { sanitizeFilePart, buildCompetitorOutputTemplate, srtToText, buildAudioArgs, downloadCompetitorVideo } from "../sheet/competitor-download.js";

test("srtToText bỏ số thứ tự và timestamp", () => {
  assert.equal(srtToText("1\n00:00:01,000 --> 00:00:03,000\nXin chào\n\n2\n00:00:04,000 --> 00:00:05,000\nTạm biệt\n"), "Xin chào\nTạm biệt");
});

test("sanitizeFilePart bỏ ký tự Windows cấm", () => {
  assert.equal(sanitizeFilePart('a<b>c:d"e/f\\g|h?i*j'), "a b c d e f g h i j");
});

test("output template có thư mục kênh và mã video", () => {
  assert.match(buildCompetitorOutputTemplate("C:\\out", "Kênh A"), /Kênh A/);
  assert.match(buildCompetitorOutputTemplate("C:\\out", "Kênh A"), /%\(id\)s/);
});

test("buildAudioArgs tách audio mp3", () => {
  assert.deepEqual(buildAudioArgs("v.mp4", "a.mp3"), ["-y", "-i", "v.mp4", "-vn", "-acodec", "libmp3lame", "-q:a", "2", "a.mp3"]);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/competitor-download.test.js`
Expected: FAIL vì module chưa có.

- [ ] **Step 3: Implement downloader**

Theo spec mục 5.4. Nếu `settings.download.video === false`, trả ngay `{ videoId, ok: true, skipped: true, files: [], errors: [] }` và không gọi yt-dlp. Dùng `buildYtdlOptions` với `outputTemplate`, `writeSubs`, `writeAutoSubs`, `subLangs: "vi.*,en.*"`, `convertSubs: "srt"`, `writeDescription`, `windowsFilenames: true`. Gọi `downloadWithRetry`. Sau khi tải:

- Tìm file video theo `[videoId]` + `.mp4`.
- Tìm thumbnail `.jpg`, description `.description`.
- Tìm `.srt`; ưu tiên `.vi.srt`, rồi `.en.srt`, rồi file `.srt` đầu tiên. Copy thành `<base>.srt`, tạo `<base>.txt` bằng `srtToText`.
- Nếu `settings.download.audio`, chạy ffmpeg bằng `spawnFn` với `buildAudioArgs`; lỗi audio ghi vào `errors`, không làm `ok = false`.
- Trả `files` chỉ gồm file thực sự tồn tại.

- [ ] **Step 4: Thêm test với ytdl giả**

```js
test("downloadCompetitorVideo truyền cờ phụ đề và trả file thực tế", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "comp-dl-"));
  const seen = [];
  const ytdlFactory = () => async (url, options) => {
    seen.push(options);
    const base = path.join(dir, "Kênh A", "T [abc123]");
    fs.mkdirSync(path.dirname(base), { recursive: true });
    fs.writeFileSync(base + ".mp4", "v");
    fs.writeFileSync(base + ".jpg", "i");
    fs.writeFileSync(base + ".description", "d");
    fs.writeFileSync(base + ".vi.srt", "1\n00:00:01,000 --> 00:00:02,000\nHi\n");
  };
  const r = await downloadCompetitorVideo({
    video: { videoId: "abc123", title: "T", channelTitle: "Kênh A" },
    settings: { download: { folder: dir, video: true, thumbnail: true, description: true, transcript: true, audio: false, concurrency: 1 } },
    paths: { ytdlpPath: "yt-dlp.exe", ffmpegPath: "ffmpeg.exe" },
    deps: { ytdlFactory, spawnFn: () => { throw new Error("không gọi audio"); } },
  });
  assert.equal(seen[0].writeSubs, true);
  assert.equal(seen[0].writeAutoSubs, true);
  assert.equal(seen[0].subLangs, "vi.*,en.*");
  assert.equal(r.ok, true);
  assert.ok(r.files.some((f) => f.endsWith(".txt")));
});
```

- [ ] **Step 5: Thêm test video=false và không có phụ đề**

```js
test("video=false thì bỏ qua toàn bộ, không gọi yt-dlp", async () => {
  let called = 0;
  const r = await downloadCompetitorVideo({
    video: { videoId: "abc123", title: "T", channelTitle: "Kênh A" },
    settings: { download: { folder: "C:\\out", video: false, thumbnail: true, description: true, transcript: true, audio: true, concurrency: 1 } },
    paths: { ytdlpPath: "yt-dlp.exe", ffmpegPath: "ffmpeg.exe" },
    deps: { ytdlFactory: () => async () => { called++; } },
  });
  assert.equal(called, 0);
  assert.equal(r.skipped, true);
});

test("không có phụ đề thì vẫn tải xong, không tạo file transcript rỗng", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "comp-dl-nosub-"));
  const ytdlFactory = () => async () => {
    const base = path.join(dir, "Kênh A", "T [abc123]");
    fs.mkdirSync(path.dirname(base), { recursive: true });
    fs.writeFileSync(base + ".mp4", "v");
  };
  const r = await downloadCompetitorVideo({
    video: { videoId: "abc123", title: "T", channelTitle: "Kênh A" },
    settings: { download: { folder: dir, video: true, thumbnail: false, description: false, transcript: true, audio: false, concurrency: 1 } },
    paths: { ytdlpPath: "yt-dlp.exe", ffmpegPath: "ffmpeg.exe" },
    deps: { ytdlFactory },
  });
  assert.equal(r.ok, true);
  assert.equal(r.files.some((f) => f.endsWith(".txt")), false);
  assert.equal(r.files.some((f) => f.endsWith(".mp4")), true);
});
```

- [ ] **Step 6: Run test to verify it passes**

Run: `node --test tests/competitor-download.test.js`
Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add sheet/competitor-download.js tests/competitor-download.test.js
git commit -m "feat(competitor): tai video kem transcript va audio"
```

---

### Task 5: Quét kênh đối thủ

**Files:**
- Create: `sheet/competitor-scan.js`
- Modify: `sheet/trend-api.js` (mở rộng `getChannelRecentUploads` trả thêm like/comment/duration)
- Test: `tests/competitor-scan.test.js`
- Test: `tests/trend-api-recent.test.js`

**Interfaces:**
- Produces:
  - `estimateScanUnits(channelCount) -> number`
  - `scanCompetitorChannels({ apiKey, channels, settings, deps, onProgress, signal }) -> Promise<{ videos, scanned, found, stoppedByQuota, errors }>`
  - `mapRecentUploadItems(items) -> [{ videoId, title, thumbnail, publishedAt, views, likes, comments, durationSec }]` (trong `sheet/trend-api.js`)

  `deps` = `{ getChannelRecentUploads, now? }`.

- [ ] **Step 1: Viết test cho mapping like/comment/duration**

`tests/trend-api-recent.test.js`:

```js
import test from "node:test";
import assert from "node:assert/strict";
import { mapRecentUploadItems } from "../sheet/trend-api.js";

test("mapRecentUploadItems giữ like/comment/duration", () => {
  const out = mapRecentUploadItems([{
    id: "abc123",
    snippet: { title: "T", thumbnails: { medium: { url: "u" } }, publishedAt: "2026-12-01T00:00:00Z" },
    statistics: { viewCount: "1000", likeCount: "50", commentCount: "10" },
    contentDetails: { duration: "PT1M30S" },
  }]);
  assert.deepEqual(out[0], { videoId: "abc123", title: "T", thumbnail: "u", publishedAt: "2026-12-01T00:00:00Z", views: 1000, likes: 50, comments: 10, durationSec: 90 });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/trend-api-recent.test.js`
Expected: FAIL vì `mapRecentUploadItems` chưa có.

- [ ] **Step 3: Mở rộng `getChannelRecentUploads`**

Trong `sheet/trend-api.js`, request `part: "snippet,statistics,contentDetails"`, tách hàm thuần `mapRecentUploadItems(items)` (dùng `parseDuration` từ `sheet/trend-digest.js`), và để `getChannelRecentUploads` trả về kết quả của hàm này. Giữ nguyên các trường cũ để caller Trend không đổi.

- [ ] **Step 4: Viết test scan**

```js
import test from "node:test";
import assert from "node:assert/strict";
import { scanCompetitorChannels, estimateScanUnits } from "../sheet/competitor-scan.js";

const NOW = Date.parse("2026-12-02T00:00:00Z");
const up = (id, daysAgo, views, likes = 0, comments = 0) => ({ videoId: id, title: "T " + id, thumbnail: "", publishedAt: new Date(NOW - daysAgo * 86400000).toISOString(), views, likes, comments });

test("estimateScanUnits = 2/kênh + 1/50 video", () => {
  assert.equal(estimateScanUnits(10), 20);
});

test("quét tính baseline, outlier, score và lọc", async () => {
  const olds = Array.from({ length: 8 }, (_, i) => up("old" + i, 20 + i, 2000));
  const r = await scanCompetitorChannels({
    apiKey: "k",
    channels: [{ channelId: "UC1", title: "A" }],
    settings: { recentDays: 30, maxVideos: 20, minViews: 1000, minOutlier: 1.5, minEngagementRate: 0.01 },
    deps: { getChannelRecentUploads: async () => [up("hot", 5, 20000, 400, 200), ...olds], now: NOW },
  });
  assert.equal(r.found, 1);
  assert.equal(r.videos[0].videoId, "hot");
  assert.ok(r.videos[0].outlierRatio >= 9);
});
```

- [ ] **Step 5: Run test to verify it fails**

Run: `node --test tests/competitor-scan.test.js`
Expected: FAIL vì module chưa có.

- [ ] **Step 6: Implement scan**

Theo spec mục 5.3. Với mỗi kênh gọi `getChannelRecentUploads(apiKey, channelId, 50)`; tính `ageDays`, baseline, `outlierRatio`, `engagementRate`, `score`; gọi `rankCompetitorVideos`. Lỗi một kênh ghi `errors` và tiếp tục. Lỗi quota dừng sớm, `stoppedByQuota = true`. `signal.aborted` dừng trước kênh kế tiếp. `onProgress({ type: "scan", channel, done, total, found, error })` sau mỗi kênh.

- [ ] **Step 7: Thêm test cho quota và lỗi từng kênh**

```js
test("hết quota giữa chừng thì dừng và giữ kết quả", async () => {
  const quota = Object.assign(new Error("quota"), { response: { data: { error: { errors: [{ reason: "quotaExceeded" }] } } } });
  const r = await scanCompetitorChannels({
    apiKey: "k",
    channels: [{ channelId: "UC1" }, { channelId: "UC2" }],
    settings: { recentDays: 30, maxVideos: 20, minViews: 1, minOutlier: 1, minEngagementRate: 0 },
    deps: { getChannelRecentUploads: async (k, id) => { if (id === "UC2") throw quota; return []; } },
  });
  assert.equal(r.stoppedByQuota, true);
  assert.equal(r.scanned, 1);
});

test("lỗi một kênh không làm hỏng kênh khác", async () => {
  const r = await scanCompetitorChannels({
    apiKey: "k",
    channels: [{ channelId: "UC1" }, { channelId: "UC2" }],
    settings: { recentDays: 30, maxVideos: 20, minViews: 1, minOutlier: 1, minEngagementRate: 0 },
    deps: { getChannelRecentUploads: async (k, id) => { if (id === "UC1") throw new Error("lỗi mạng"); return []; } },
  });
  assert.equal(r.scanned, 1);
  assert.equal(r.errors.length, 1);
});
```

- [ ] **Step 8: Run test to verify it passes**

Run: `node --test tests/competitor-scan.test.js tests/trend-api-recent.test.js`
Expected: PASS.

- [ ] **Step 9: Commit**

```bash
git add sheet/competitor-scan.js sheet/trend-api.js tests/competitor-scan.test.js tests/trend-api-recent.test.js
git commit -m "feat(competitor): quet kenh va cham diem video"
```

---

### Task 6: IPC + preload cho menu Video đối thủ

**Files:**
- Modify: `preload.cjs`
- Modify: `electron-main.js`

**Interfaces:**
- Consumes: Task 1–5 stores/services; existing `trendApi`, `ytQuota`, `loadDownloadConfig`, `resolveSheetCookieSource`, `getCookiePool`, `potOptions`, `loadYtdlpSettings`, `getNodeExecutable`, `getAppPath`, `YTDLP_PATH`.
- Produces: `window.electronAPI.competitor` với các hàm trong spec mục 5.5.

- [ ] **Step 1: Thêm namespace preload**

Trong `preload.cjs`, trước `trend: {`, thêm:

```js
competitor: {
  getState: () => ipcRenderer.invoke("competitor:get-state"),
  saveSettings: (settings) => ipcRenderer.invoke("competitor:save-settings", { settings }),
  addChannel: (input) => ipcRenderer.invoke("competitor:add-channel", { input }),
  removeChannel: (channelId) => ipcRenderer.invoke("competitor:remove-channel", { channelId }),
  scan: () => ipcRenderer.invoke("competitor:scan"),
  scanChannel: (channelId) => ipcRenderer.invoke("competitor:scan-channel", { channelId }),
  download: (videoIds, options) => ipcRenderer.invoke("competitor:download", { videoIds, options }),
  chooseFolder: () => ipcRenderer.invoke("competitor:choose-folder"),
  openVideo: (videoId) => ipcRenderer.invoke("competitor:open-video", { videoId }),
  sendToNurture: (videoIds, gpmProfileIds) => ipcRenderer.invoke("competitor:send-to-nurture", { videoIds, gpmProfileIds }),
  testApiKey: (apiKey) => ipcRenderer.invoke("competitor:test-api-key", { apiKey }),
  onProgress: (cb) => { const h = (_e, d) => cb(d); ipcRenderer.on("competitor:progress", h); return () => ipcRenderer.removeListener("competitor:progress", h); },
},
```

- [ ] **Step 2: Thêm import ở đầu `electron-main.js`**

```js
import * as competitorStore from "./sheet/competitor-store.js";
import { rankCompetitorVideos } from "./sheet/competitor-scoring.js";
import { scanCompetitorChannels } from "./sheet/competitor-scan.js";
import { downloadCompetitorVideo } from "./sheet/competitor-download.js";
```

- [ ] **Step 3: Đăng ký IPC sau khối `trend:open-video`**

Handlers:

- `competitor:get-state`: `settings = publicSettings(loadSettings())`, `channels`, `videos = rankCompetitorVideos(store.loadVideos(), s).slice(0, s.maxVideos)`, quota từ `ytQuota.status(apiKey)` nếu có key.
- `competitor:save-settings`: merge; nếu `apiKey` rỗng thì giữ key cũ; clamp `maxVideos` 1–100, `recentDays` 1–365, `minViews >= 0`, `minOutlier >= 0`, `minEngagementRate 0–1`.
- `competitor:add-channel`: `parseChannelInput` + `trendApi.resolveChannel`; `addChannel`; lỗi tiếng Việt rõ.
- `competitor:remove-channel`.
- `competitor:scan`: nếu chưa có key báo lỗi; kiểm tra quota ước tính; gọi scan; `competitorStore.upsertVideos(result.videos)`; trả kết quả.
- `competitor:scan-channel`: lọc 1 kênh rồi gọi scan.
- `competitor:download`: lấy video theo IDs; dựng `paths` từ `YTDLP_PATH`, `resolveFfmpegPaths().ffmpegPath`, cookie pool, PO token, js runtime, extractor args; chạy tuần tự/concurrency từ settings; cập nhật `downloadedAt`, `downloadDir`, `files`; gửi progress `competitor:progress`.
- `competitor:choose-folder`: `dialog.showOpenDialog(mainWindow, { properties: ["openDirectory", "createDirectory"] })`.
- `competitor:open-video`: `shell.openExternal("https://www.youtube.com/watch?v=" + id)` sau khi validate 11 ký tự.
- `competitor:test-api-key`: `trendApi.testApiKey(apiKey)`.
- `competitor:send-to-nurture`: tạm thời trả `{ ok: false, error: "sẽ nối ở Task 15" }` (Task 15 hoàn thiện sau khi có nurture store).

- [ ] **Step 4: Kiểm tra cú pháp và tên chưa khai báo**

Run: `node --check electron-main.js` (nếu package type module cho phép) và `node --test tests/no-undefined-names.test.js`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add preload.cjs electron-main.js
git commit -m "feat(competitor): IPC va preload cho menu video doi thu"
```

---

### Task 7: UI menu Video đối thủ

**Files:**
- Create: `competitor-ui.js`
- Modify: `renderer.html`
- Modify: `renderer.js`
- Test: `tests/renderer-syntax.test.js`

**Interfaces:**
- Consumes: `window.electronAPI.competitor`, `window.appToast`, `window.appConfirm`.
- Produces: `window.CompetitorUI = { mount(root) -> { reload() } }`.

- [ ] **Step 1: Viết UI**

`competitor-ui.js` là IIFE, dùng DOM helper như `trend-ui.js`. State:

```js
{ settings: null, channels: [], videos: [], quota: null, busy: false, scanning: false, downloading: false, progress: "", error: null, selected: new Set() }
```

`mount(root)`:
- `load()` gọi `api().getState()`.
- `paint()` dựng toolbar, form cài đặt, danh sách kênh, bảng video, log.
- Nút "Quét tất cả": `api().scan()`, hiển thị progress.
- Nút "Tải đã chọn": kiểm tra thư mục, gọi `api().download([...selected], settings.download)`.
- Nút "Gửi sang Nuôi kênh": mở dialog DOM chọn GPM profile (lấy từ `window.electronAPI.sheet.gpmListProfilesFull(settings.gpmHost || "127.0.0.1:19995")`), gọi `sendToNurture`.
- Cài đặt: API key, recentDays, maxVideos, minViews, minOutlier, minEngagementRate, folder, checkbox video/thumbnail/description/transcript/audio, concurrency.
- Khi bỏ tick `video`, disable các ô thumbnail/description/transcript/audio và hiển thị ghi chú "Tắt video = không tải gì".
- Hiển thị `hasApiKey`, quota; không hiển thị key.
- Dùng `textContent` cho title/channel; không `innerHTML` với dữ liệu ngoài.

- [ ] **Step 2: Thêm tab vào `renderer.html`**

- Sau nút `data-tab="trend-research"` (dòng ~2911), thêm nút `data-tab="competitor-video"` với icon `search`/`users`, label "Video đối thủ".
- Sau `<div id="trend-research" ...>` (dòng ~4994), thêm `<div id="competitor-video" class="tab-content"><div id="competitor-root"></div></div>`.
- Trước `<script src="renderer.js"></script>` (dòng ~5496), thêm `<script src="competitor-ui.js"></script>`.
- Thêm CSS tối thiểu vào khối `<style>` (dùng lại class `tr-*`, `cv-*` nếu được).

- [ ] **Step 3: Nối tab trong `renderer.js`**

Gần `openTrendResearch`, thêm:

```js
let competitorView = null;
function openCompetitor() {
  const root = document.getElementById("competitor-root");
  if (!root || !window.CompetitorUI) return;
  if (!competitorView) competitorView = window.CompetitorUI.mount(root);
  else competitorView.reload();
}
```

Trong handler click tab, thêm `if (tabId === "competitor-video") openCompetitor();`.

- [ ] **Step 4: Thêm file vào test cú pháp**

Sửa `tests/renderer-syntax.test.js`:

```js
for (const file of ["renderer.js", "account-badge.js", "competitor-ui.js"]) {
```

Task 14 sẽ thêm `nurture-ui.js` vào danh sách này.

- [ ] **Step 5: Chạy test**

Run: `node --test tests/renderer-syntax.test.js tests/no-undefined-names.test.js`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add competitor-ui.js renderer.html renderer.js tests/renderer-syntax.test.js
git commit -m "feat(competitor): giao dien menu video doi thu"
```

---

### Task 8: Kho dữ liệu menu Nuôi kênh

**Files:**
- Create: `sheet/nurture-store.js`
- Test: `tests/nurture-store.test.js`

**Interfaces:**
- Produces:
  - `getDataDir() -> string` (env `NURTURE_DATA_DIR`)
  - `DEFAULT_NURTURE_SETTINGS`
  - `loadSettings()`, `saveSettings(patch)`, `normalizeSettings(settings)`
  - `loadProfiles()`, `saveProfiles(list)`, `upsertProfile(profile) -> { profile, profiles }`, `removeProfile(id) -> array`
  - `loadRuns()`, `appendRun(run) -> array`
  - `totalsForDay(runs, profileId, dayKey) -> { liked, commented }` (dùng cho ngân sách ngày)

- [ ] **Step 1: Write the failing test**

```js
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const testDir = path.join(os.tmpdir(), `nurture-store-${Date.now()}`);
process.env.NURTURE_DATA_DIR = testDir;
const store = await import("../sheet/nurture-store.js");

test("settings mặc định và clamp concurrency 1..10", () => {
  assert.equal(store.loadSettings().concurrency, 2);
  assert.equal(store.normalizeSettings({ concurrency: 0 }).concurrency, 1);
  assert.equal(store.normalizeSettings({ concurrency: 99 }).concurrency, 10);
});

test("upsertProfile theo gpmProfileId, không tạo trùng", () => {
  const a = store.upsertProfile({ gpmProfileId: "g1", name: "A", source: { type: "keywords", keywords: ["x"] } });
  const b = store.upsertProfile({ gpmProfileId: "g1", name: "A2" });
  assert.equal(a.profile.id, b.profile.id);
  assert.equal(store.loadProfiles().length, 1);
  assert.equal(store.loadProfiles()[0].name, "A2");
});

test("appendRun giữ tối đa 50 lần", () => {
  for (let i = 0; i < 55; i++) store.appendRun({ at: new Date().toISOString(), profileId: "p" + i });
  assert.equal(store.loadRuns().length, 50);
});

test("totalsForDay chỉ cộng đúng profile và đúng ngày", () => {
  const runs = [
    { at: "2026-12-02T01:00:00", profileId: "p", liked: 1, commented: 0 },
    { at: "2026-12-02T02:00:00", profileId: "p", liked: 2, commented: 1 },
    { at: "2026-12-01T23:00:00", profileId: "p", liked: 9, commented: 9 },
    { at: "2026-12-02T03:00:00", profileId: "q", liked: 9, commented: 9 },
  ];
  assert.deepEqual(store.totalsForDay(runs, "p", "2026-12-02"), { liked: 3, commented: 1 });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/nurture-store.test.js`
Expected: FAIL.

- [ ] **Step 3: Implement store**

Theo spec mục 6.1. `normalizeSettings` clamp các số và thêm mặc định `maxLikesPerDay: 10`, `maxCommentsPerDay: 3`, `maxSuggestedPerRun: 1`, `commentAdapter.openSelector: ""`. `upsertProfile` tạo `id` bằng `crypto.randomUUID()` nếu chưa có, giữ `createdAt`. `appendRun` cắt còn 50 mới nhất. `totalsForDay` so khớp `at.slice(0, 10) === dayKey`.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test tests/nurture-store.test.js`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add sheet/nurture-store.js tests/nurture-store.test.js
git commit -m "feat(nurture): kho du lieu profile va lich su chay"
```

---

### Task 9: Dựng queue video cho Nuôi kênh

**Files:**
- Create: `sheet/nurture-queue.js`
- Test: `tests/nurture-queue.test.js`

**Interfaces:**
- Produces:
  - `normalizeSource(source) -> { type, channels, keywords, videos }`
  - `buildNurtureQueue({ source, channelVideos, keywordVideos, videosPerRun, rng }) -> { videos, warnings }`

  `videos` = `[{ videoId, title?, url? }]`.

- [ ] **Step 1: Write the failing test**

```js
import test from "node:test";
import assert from "node:assert/strict";
import { normalizeSource, buildNurtureQueue } from "../sheet/nurture-queue.js";

test("normalizeSource chống trùng và mặc định type", () => {
  assert.deepEqual(normalizeSource({ channels: ["a", "a"], keywords: ["k", "k"], videos: ["v", "v"] }), {
    type: "channels", channels: ["a"], keywords: ["k"], videos: ["v"],
  });
});

test("video import được ưu tiên trước", () => {
  const r = buildNurtureQueue({
    source: { type: "mixed", channels: ["c"], keywords: ["k"], videos: ["imp"] },
    channelVideos: { c: [{ videoId: "ch1" }] },
    keywordVideos: { k: [{ videoId: "kw1" }] },
    videosPerRun: 3,
    rng: () => 0,
  });
  assert.deepEqual(r.videos.map((v) => v.videoId), ["imp", "ch1", "kw1"]);
});

test("mixed luân phiên kênh/từ khóa, chống trùng, cắt đúng số", () => {
  const r = buildNurtureQueue({
    source: { type: "mixed", channels: ["c"], keywords: ["k"], videos: ["imp"] },
    channelVideos: { c: [{ videoId: "ch1" }, { videoId: "ch2" }] },
    keywordVideos: { k: [{ videoId: "kw1" }, { videoId: "kw2" }] },
    videosPerRun: 4,
    rng: () => 0,
  });
  assert.deepEqual(r.videos.map((v) => v.videoId), ["imp", "ch1", "kw1", "ch2"]);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/nurture-queue.test.js`
Expected: FAIL.

- [ ] **Step 3: Implement queue**

Theo spec mục 6.3. `type` mặc định `channels` nếu có kênh, ngược lại `keywords`; nếu có `videos` thì `mixed`. Xáo trộn nhẹ trong từng nhóm bằng `rng` (Fisher–Yates), nhưng video import giữ nguyên thứ tự. Chống trùng theo `videoId`. Cảnh báo khi không đủ video.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test tests/nurture-queue.test.js`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add sheet/nurture-queue.js tests/nurture-queue.test.js
git commit -m "feat(nurture): dung queue video theo kenh/tu khoa/import"
```

---

### Task 10: Tách watch-session dùng chung

**Files:**
- Create: `sheet/watch-session.js`
- Modify: `sheet/trend-train.js`
- Test: `tests/watch-session.test.js`

**Interfaces:**
- Produces:
  - `DEFAULT_WATCH_OPTIONS = { watchMinSec: 45, watchMaxSec: 120, skipAds: true, seekChance: 0.3, suggestedChance: 0.2 }`
  - `normalizeWatchOptions(options) -> object`
  - `clampWatchDuration(videoDurationSec, minSec, maxSec) -> number`
  - `planWatchSegments(totalMs, rng) -> number[]`
  - `interruptibleSleep(ms, signal) -> Promise<void>`
  - `searchYouTube(page, keyword)`
  - `skipAdsIfAny(page)`, `seekVideoRandomly(page)`, `moveMouseRandomly(page)`, `scrollByPx(page, dy)`, `openSuggestedVideo(page)`
  - `watchVideo(page, options, rng) -> { suggestedClicked }` (tối đa 1 lần gợi ý/lần gọi; runner quyết định tổng số run)

- [ ] **Step 1: Write failing tests**

```js
import test from "node:test";
import assert from "node:assert/strict";
import { normalizeWatchOptions, clampWatchDuration, planWatchSegments, interruptibleSleep } from "../sheet/watch-session.js";

test("normalizeWatchOptions clamp và mặc định", () => {
  const o = normalizeWatchOptions({ watchMinSec: 10, watchMaxSec: 5, seekChance: 2 });
  assert.equal(o.watchMinSec, 10);
  assert.equal(o.watchMaxSec, 10);
  assert.equal(o.seekChance, 1);
});

test("clampWatchDuration không vượt 90% video", () => {
  assert.equal(clampWatchDuration(60, 45, 120), 54);
  assert.equal(clampWatchDuration(600, 45, 120), 120);
});

test("planWatchSegments chia tổng thời gian thành 2..4 đoạn", () => {
  const segs = planWatchSegments(10000, () => 0);
  assert.equal(segs.length, 2);
  assert.equal(segs.reduce((a, b) => a + b, 0), 10000);
});

test("interruptibleSleep dừng khi signal aborted", async () => {
  const ac = new AbortController();
  ac.abort();
  await assert.rejects(() => interruptibleSleep(10000, ac.signal), /Abort/);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/watch-session.test.js`
Expected: FAIL.

- [ ] **Step 3: Chuyển code từ `trend-train.js`**

Chuyển nguyên các hàm `searchYouTube`, `skipAdsIfAny`, `seekVideoRandomly`, `moveMouseRandomly`, `scrollByPx`, `openSuggestedVideo`, `watchVideo` sang `watch-session.js`. `watchVideo` nhận `options` thay vì hằng số; trả `{ suggestedClicked }`; chỉ bấm tối đa 1 video gợi ý mỗi lần gọi. Giữ hành vi cũ khi gọi với mặc định. `trend-train.js` import lại các hàm và bỏ bản sao, nhưng bỏ qua giá trị trả về (tương thích cũ).

- [ ] **Step 4: Chạy test**

Run: `node --test tests/watch-session.test.js`
Expected: PASS.

- [ ] **Step 5: Chạy lại test trend và toàn bộ test liên quan**

Run: `node --test tests/trend-watch.test.js tests/trend-watch-integration.test.js tests/watch-session.test.js`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add sheet/watch-session.js sheet/trend-train.js tests/watch-session.test.js
git commit -m "refactor(watch): tach watch-session dung chung cho trend va nuoi kenh"
```

---

### Task 11: Quyết định và thực hiện like/dislike/comment

**Files:**
- Create: `sheet/interactions.js`
- Test: `tests/interactions.test.js`

**Interfaces:**
- Produces:
  - `planInteractions({ likeRate, dislikeRate, commentRate, maxLikes, maxComments, remainingLikesToday, remainingCommentsToday, state }, rng) -> { like, dislike, comment }`
  - `likeVideo(page, rng)`, `dislikeVideo(page, rng)`
  - `trySuggestionComment(page, adapter, rng) -> { ok, clickedSuggestion, sent, message }`

- [ ] **Step 1: Write failing tests**

```js
import test from "node:test";
import assert from "node:assert/strict";
import { planInteractions, trySuggestionComment } from "../sheet/interactions.js";

test("không bao giờ like và dislike cùng lúc", () => {
  for (let i = 0; i < 100; i++) {
    const p = planInteractions({ likeRate: 1, dislikeRate: 1, commentRate: 0, maxLikes: 9, maxComments: 9, state: {} }, () => 0.5);
    assert.equal(p.like !== p.dislike, true);
  }
});

test("tôn trọng maxLikes/maxComments", () => {
  const p = planInteractions({ likeRate: 1, dislikeRate: 0, commentRate: 1, maxLikes: 1, maxComments: 1, state: { likes: 1, comments: 1 } }, () => 0);
  assert.deepEqual(p, { like: false, dislike: false, comment: false });
});

test("tôn trọng ngân sách ngày còn lại", () => {
  const p = planInteractions({ likeRate: 1, dislikeRate: 0, commentRate: 1, maxLikes: 9, maxComments: 9, remainingLikesToday: 0, remainingCommentsToday: 0, state: {} }, () => 0);
  assert.deepEqual(p, { like: false, dislike: false, comment: false });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/interactions.test.js`
Expected: FAIL.

- [ ] **Step 3: Implement pure planner và browser helpers**

`planInteractions` chỉ trả `like/comment = true` khi còn cả ngân sách run (`maxLikes - state.likes`, `maxComments - state.comments`) và ngân sách ngày (`remainingLikesToday`, `remainingCommentsToday`).

Like/dislike selectors theo spec mục 6.6. `trySuggestionComment`:

- Nếu `!adapter?.enabled` trả `{ ok: false, message: "adapter tắt" }`.
- Nếu có `openSelector`, click nếu thấy.
- Đợi `adapter.waitMs || 4000`.
- Tìm `suggestionSelector`, chọn ngẫu nhiên, click.
- Nếu `sendSelector`, đợi 0.5–1.5s rồi click.
- Bắt mọi lỗi, trả `{ ok: false, message }`, không ném.

- [ ] **Step 4: Thêm test adapter tắt/thiếu selector**

```js
test("adapter comment tắt thì bỏ qua an toàn", async () => {
  const r = await trySuggestionComment({}, { enabled: false }, () => 0);
  assert.equal(r.ok, false);
  assert.match(r.message, /tắt/i);
});
```

- [ ] **Step 5: Run test to verify it passes**

Run: `node --test tests/interactions.test.js`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add sheet/interactions.js tests/interactions.test.js
git commit -m "feat(nurture): tuong tac like dislike comment co gioi han"
```

---

### Task 12: Thu thập video và chạy nuôi kênh

**Files:**
- Create: `sheet/nurture-collect.js`
- Create: `sheet/nurture-runner.js`
- Test: `tests/nurture-runner.test.js`

**Interfaces:**
- `normalizeChannelRef(input) -> string | null` (URL kênh chuẩn hoặc link video)
- `collectChannelVideos(page, input, max = 20) -> Promise<[{ videoId, url }]>`
- `collectKeywordVideos(page, keyword, max = 10) -> Promise<[{ videoId, url }]>`
- `collectCandidates({ page, source, need, deps, onProgress }) -> Promise<{ channelVideos, keywordVideos, imported }>` (dừng khi đủ `need`)
- `runNurture({ profiles, settings, gpmHost, deps, onProgress, signal }) -> Promise<{ results, stopped }>`

  `deps` = `{ connectProfile, closeProfile, withProfileLock, collectCandidates, watchVideo, planInteractions, likeVideo, dislikeVideo, trySuggestionComment, totalsForDay, loadRuns, now? }`.

- [ ] **Step 1: Write failing tests**

```js
import test from "node:test";
import assert from "node:assert/strict";
import { runNurture } from "../sheet/nurture-runner.js";

const settings = { concurrency: 2, videosPerRun: 1, keepBrowserOpen: true, commentAdapter: { enabled: false } };
const profile = (id) => ({ id, gpmProfileId: id, source: { type: "mixed", channels: [], keywords: [], videos: ["v1"] } });

test("một profile lỗi không dừng profile khác", async () => {
  const events = [];
  const r = await runNurture({
    profiles: [profile("a"), profile("b")],
    settings,
    gpmHost: "h",
    deps: {
      withProfileLock: (id, fn) => fn(),
      connectProfile: async (h, id) => { if (id === "a") throw new Error("bận"); return { browser: {}, page: {} }; },
      closeProfile: async () => {},
      collectCandidates: async () => ({ imported: [{ videoId: "v1" }], channelVideos: {}, keywordVideos: {} }),
      watchVideo: async () => {},
      planInteractions: () => ({ like: false, dislike: false, comment: false }),
      likeVideo: async () => {},
      dislikeVideo: async () => {},
      trySuggestionComment: async () => ({ ok: false }),
      totalsForDay: () => ({ liked: 0, commented: 0 }),
    },
    onProgress: (e) => events.push(e),
  });
  assert.equal(r.results.length, 2);
  assert.equal(r.results.find((x) => x.profileId === "a").ok, false);
  assert.equal(r.results.find((x) => x.profileId === "b").ok, true);
});

test("signal aborted dừng sạch", async () => {
  const ac = new AbortController();
  ac.abort();
  const r = await runNurture({ profiles: [profile("a")], settings, gpmHost: "h", signal: ac.signal, deps: {} });
  assert.equal(r.stopped, true);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/nurture-runner.test.js`
Expected: FAIL.

- [ ] **Step 3: Implement collect**

`normalizeChannelRef(input)`:
- `parseChannelInput(input)`; `id` → `https://www.youtube.com/channel/<id>`; `handle` → `https://www.youtube.com/@<handle>`; `video` → `https://www.youtube.com/watch?v=<id>`; không nhận ra → null.

`collectChannelVideos`:
- Chuẩn hoá ref; nếu là link video thì trả luôn video đó (không mở trang kênh).
- Nếu là URL kênh: mở `<url>/videos`; scroll 2–3 lần, lấy `a[href*="/watch?v="]`, tối đa `max`, chống trùng.

`collectKeywordVideos`:
- Dùng `searchYouTube(page, keyword)`; lấy link watch, tối đa `max`, chống trùng.

`collectCandidates`:
- `need = max(0, settings.videosPerRun - source.videos.length)`.
- Với `mixed`: lấy lần lượt 1 video từ kênh tiếp theo, 1 video từ từ khóa tiếp theo, cho đến khi đủ `need` hoặc hết nguồn. Không tải hết 20/kênh trước khi cắt.
- Với `channels`/`keywords`: lấy lần lượt từng nguồn, mỗi nguồn tối đa `need` còn thiếu.
- Trả map `channelVideos`/`keywordVideos` chỉ chứa các mục đã thu.

- [ ] **Step 4: Implement runner**

Theo spec mục 6.4. Trước khi chạy, gọi `deps.totalsForDay(deps.loadRuns(), profile.id, todayKey)` để tính ngân sách ngày còn lại. Dùng `pLimit(settings.concurrency)`, `withProfileLock`, stagger 3–10s, `connectProfile`; `collectCandidates`; dựng queue bằng `buildNurtureQueue` (video import đứng đầu); với mỗi video gọi `watchVideo`, `planInteractions` (truyền ngân sách run + ngày), like/dislike/comment; tăng bộ đếm run/ngày khi thành công; ghi progress. Nếu `suggestedChance` bật, `watchVideo` trả `suggestedClicked`; runner chỉ cho tối đa `settings.maxSuggestedPerRun` lần và vẫn trừ ngân sách tương tác. Nếu `keepBrowserOpen = false` gọi `closeProfile`. Bắt lỗi từng profile. Trả `{ results, stopped }`.

- [ ] **Step 5: Run test to verify it passes**

Run: `node --test tests/nurture-runner.test.js`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add sheet/nurture-collect.js sheet/nurture-runner.js tests/nurture-runner.test.js
git commit -m "feat(nurture): thu thap video va chay nhieu profile GPM"
```

---

### Task 13: IPC + preload cho menu Nuôi kênh

**Files:**
- Modify: `preload.cjs`
- Modify: `electron-main.js`

**Interfaces:**
- Consumes: Task 8–12; `getTrendGpmHost`, `listGpmProfilesFull`; `mainWindow`.
- Produces: `window.electronAPI.nurture` như spec mục 6.8.

- [ ] **Step 1: Thêm namespace preload**

```js
nurture: {
  getState: () => ipcRenderer.invoke("nurture:get-state"),
  saveSettings: (settings) => ipcRenderer.invoke("nurture:save-settings", { settings }),
  saveProfile: (profile) => ipcRenderer.invoke("nurture:save-profile", { profile }),
  removeProfile: (id) => ipcRenderer.invoke("nurture:remove-profile", { id }),
  run: (profileIds) => ipcRenderer.invoke("nurture:run", { profileIds }),
  stop: () => ipcRenderer.invoke("nurture:stop"),
  onProgress: (cb) => { const h = (_e, d) => cb(d); ipcRenderer.on("nurture:progress", h); return () => ipcRenderer.removeListener("nurture:progress", h); },
},
```

- [ ] **Step 2: Import và đăng ký IPC**

Thêm import:

```js
import * as nurtureStore from "./sheet/nurture-store.js";
import { runNurture } from "./sheet/nurture-runner.js";
```

Handlers:

- `nurture:get-state`: settings, profiles, runs.
- `nurture:save-settings`: normalize và lưu.
- `nurture:save-profile`: `upsertProfile`.
- `nurture:remove-profile`.
- `nurture:run`: nếu đang chạy báo lỗi; tạo `AbortController`; gọi `runNurture` với deps thật (`connectProfile`, `closeProfile`, `withProfileLock`, `collectCandidates`, `watchVideo`, `planInteractions`, `likeVideo`, `dislikeVideo`, `trySuggestionComment`, `totalsForDay`, `loadRuns`); gửi `nurture:progress`; lưu runs.
- `nurture:stop`: abort controller.

- [ ] **Step 3: Kiểm tra cú pháp và undefined names**

Run: `node --test tests/no-undefined-names.test.js`
Expected: PASS.

- [ ] **Step 4: Commit**

```bash
git add preload.cjs electron-main.js
git commit -m "feat(nurture): IPC va preload cho menu nuoi kenh"
```

---

### Task 14: UI menu Nuôi kênh

**Files:**
- Create: `nurture-ui.js`
- Modify: `renderer.html`
- Modify: `renderer.js`
- Test: `tests/renderer-syntax.test.js`

**Interfaces:**
- Consumes: `window.electronAPI.nurture`, `window.electronAPI.sheet.gpmListProfilesFull`, `window.appToast`, `window.appConfirm`.
- Produces: `window.NurtureUI = { mount(root) -> { reload() } }`.

- [ ] **Step 1: Viết UI**

State:

```js
{ settings: null, profiles: [], runs: [], gpm: [], groups: [], selected: new Set(), curGpmId: null, busy: false, log: [] }
```

`mount(root)`:
- `load()` gọi `nurture.getState()` và `sheet.gpmListProfilesFull(host)`.
- Bên trái: danh sách GPM profile có search/lọc group/checkbox (giống tab Automation).
- Bên phải: editor cho profile đang chọn:
  - Nguồn: kênh đối thủ / từ khóa / cả hai.
  - Textarea kênh, textarea từ khóa; hiển thị số video import.
  - Watch min/max, skip ads, seek chance, like/dislike/comment rates, max likes/comments theo run và theo ngày, max suggested/run.
  - Comment adapter: enabled, openSelector, suggestionSelector, sendSelector, waitMs.
- Thanh trên: concurrency, videosPerRun, maxSuggestedPerRun, "Chạy đã chọn", "Dừng".
- Log realtime qua `nurture.onProgress`.
- Lưu cấu hình khi blur/change; lưu profile khi sửa nguồn.
- Không nội suy HTML từ tên GPM.

- [ ] **Step 2: Thêm tab vào `renderer.html`**

- Trong group "Tự động hóa", sau nút `data-sub="changega"` (dòng ~2947), thêm nút `data-tab="channel-nurture"`, label "Nuôi kênh".
- Thêm `<div id="channel-nurture" class="tab-content"><div id="nurture-root"></div></div>` cạnh các tab content khác.
- Thêm `<script src="nurture-ui.js"></script>` trước `renderer.js`.
- Thêm CSS tối thiểu (dùng lại `.auto-sidebar`, `.auto-profile-*`, `.sw-log`).

- [ ] **Step 3: Nối tab trong `renderer.js`**

Thêm `openNurture()` giống `openCompetitor()`; gọi khi `tabId === "channel-nurture"`.

- [ ] **Step 4: Thêm `nurture-ui.js` vào test cú pháp**

Sửa danh sách file trong `tests/renderer-syntax.test.js` thành:

```js
["renderer.js", "account-badge.js", "competitor-ui.js", "nurture-ui.js"]
```

- [ ] **Step 5: Run test**

Run: `node --test tests/renderer-syntax.test.js tests/no-undefined-names.test.js`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add nurture-ui.js renderer.html renderer.js tests/renderer-syntax.test.js
git commit -m "feat(nurture): giao dien menu nuoi kenh"
```

---

### Task 15: Nối "Gửi sang Nuôi kênh", hardening và kiểm tra cuối

**Files:**
- Modify: `electron-main.js`
- Modify: `sheet/cookie-pool.js`
- Modify: `tests/cookie-pool.test.js`
- Modify: `BUILD_INSTRUCTIONS.md` (ghi chú cập nhật yt-dlp)

**Interfaces:**
- Consumes: `competitorStore`, `nurtureStore`, `parseChannelInput`.
- Produces: `competitor:send-to-nurture` hoạt động thật; `BOT_CHECK_PATTERNS` nhận `page needs to be reloaded`.

- [ ] **Step 1: Viết test cho bot-check pattern**

Thêm vào `tests/cookie-pool.test.js`:

```js
test("coi 'page needs to be reloaded' là bot-check để còn xoay cookie", () => {
  assert.equal(isBotCheckError({ stderr: "ERROR: [youtube] abc: The page needs to be reloaded." }), true);
});
```

- [ ] **Step 2: Chạy test để thấy fail**

Run: `node --test tests/cookie-pool.test.js`
Expected: FAIL.

- [ ] **Step 3: Thêm pattern**

Trong `sheet/cookie-pool.js`, thêm `/page needs to be reloaded/i` vào `BOT_CHECK_PATTERNS`.

- [ ] **Step 4: Hoàn thiện send-to-nurture**

Trong handler `competitor:send-to-nurture`:

- Validate `videoIds` (11 ký tự), `gpmProfileIds` không rỗng.
- Lấy video từ `competitorStore.loadVideos()`.
- Với mỗi GPM profile:
  - `nurtureStore.upsertProfile({ gpmProfileId, name: gpm profile name nếu lấy được, source: { type: "mixed", channels: [], keywords: [], videos: [] } })`.
  - Thêm URL kênh chuẩn `https://www.youtube.com/channel/<channelId>` vào `source.channels` và `videoId` vào `source.videos`, chống trùng. Không lưu link video trong `channels`.
- Trả `{ ok: true, added: number }`.

- [ ] **Step 5: Ghi chú yt-dlp**

Thêm vào `BUILD_INSTRUCTIONS.md` một mục ngắn: bản build phải kèm `bin/yt-dlp.exe` >= 2026.11.23; nếu gặp `The page needs to be reloaded`, bấm "Tải yt-dlp mới nhất" trong tab Tải video.

- [ ] **Step 6: Chạy toàn bộ test**

Run: `npm test`
Expected: PASS toàn bộ.

- [ ] **Step 7: Kiểm tra cú pháp main/preload**

Run: `node --test tests/no-undefined-names.test.js tests/renderer-syntax.test.js`
Expected: PASS.

- [ ] **Step 8: Commit**

```bash
git add electron-main.js sheet/cookie-pool.js tests/cookie-pool.test.js BUILD_INSTRUCTIONS.md
git commit -m "feat: noi gui video sang nuoi kenh va hardening yt-dlp"
```

---

## Kế hoạch kiểm tra thủ công sau khi code xong

Không chạy được GUI trong test tự động, nên sau khi tất cả task xong cần:

1. Cập nhật `bin/yt-dlp.exe` lên bản mới nhất (>= 2026.11.23) nếu chưa.
2. Mở app, vào tab **Video đối thủ**:
   - Nhập API key, thêm 2 kênh nhỏ, quét, kiểm tra điểm/outlier.
   - Tải 1 video với đủ video/description/transcript/audio; mở thư mục kiểm tra file.
   - Thử kênh dán dạng `/c/...` để thấy lỗi rõ.
3. Vào tab **Nuôi kênh**:
   - Chọn 1 GPM profile, đặt nguồn từ khóa, chạy 1 video, xem log.
   - Chọn 2 GPM profile, concurrency 2, chạy 1 video/kênh, kiểm tra cả hai chạy và log đúng.
   - Bật comment adapter với selector giả để thấy nó bỏ qua an toàn, không crash.
4. Kiểm tra tab Trend cũ vẫn train bình thường sau khi tách `watch-session.js`.
