# Thiết kế: Menu "Video đối thủ" và "Nuôi kênh"

- Ngày: 2026-12-02
- Trạng thái: đã chốt hướng, chờ plan
- Người duyệt: chủ app (đã chọn Cách 1, làm menu 1 trước, menu 2 sau)

## 1. Mục tiêu

Thêm **2 menu riêng** vào app VidMaster:

1. **Video đối thủ** — dán danh sách kênh đối thủ, quét ra các video có view/tương tác cao, cho phép tải về video + thumbnail + mô tả + transcript + audio.
2. **Nuôi kênh** — chọn nhiều GPM profile, chạy đồng loạt (có giới hạn số kênh cùng lúc); mỗi profile tự xem video đối thủ hoặc video theo từ khóa như người thật, có like/dislike/comment.

Mục đích thực tế:

- Menu 1 giúp tìm nhanh video đang ăn view của đối thủ để nghiên cứu/remake nội dung.
- Menu 2 giúp "làm ấm" và nuôi profile kênh bằng hành vi xem tự nhiên, tăng khả năng YouTube gợi ý đúng chủ đề.

## 2. Phạm vi

### Làm trong bản này

- Hai tab mới, dữ liệu và cấu hình độc lập.
- Menu 1 quét kênh bằng YouTube Data API v3, chấm điểm, tải xuống.
- Menu 2 chọn nhiều GPM profile, chạy song song có giới hạn.
- Menu 2 xem video theo 3 nguồn: kênh đối thủ, từ khóa, video được gửi từ menu 1.
- Like/dislike/comment theo tỉ lệ, mặc định thấp; comment chỉ chạy khi đã cấu hình adapter cho extension.
- Nút "Gửi sang Nuôi kênh" ở menu 1 (tuỳ chọn, không bắt buộc).

### Không làm trong bản này

- Không dùng AI viết lại transcript thành kịch bản mới. "Script" = transcript/phụ đề tải từ YouTube.
- Không tự sinh nội dung comment. App chỉ bấm gợi ý comment do extension của người dùng chèn vào trang.
- Không hẹn giờ chạy Nuôi kênh tự động (chỉ chạy tay hàng loạt). Có thể thêm sau.
- Không thêm permission key mới; hai tab mới luôn hiển thị như các tab không bị gate.
- Không cấu hình proxy riêng cho menu 1/menu 2. Menu 1 dùng cấu hình tải chung của app; menu 2 dùng proxy của chính GPM profile.

### Anti-goals

- Không chạy like/comment với tỉ lệ cao hoặc không giới hạn. Mặc định phải an toàn để không bị YouTube gắn cờ.
- Không chặn UI khi quét/tải/xem. Mọi việc dài chạy ở main process, renderer chỉ hiển thị tiến độ.
- Không trả API key xuống renderer.
- Không copy logic xem video thành 2 bản.

## 3. Cách làm đã chọn

**Cách 1 — Hai module độc lập, dùng chung lõi xử lý.**

- Menu 1 dùng module `competitor-*`.
- Menu 2 dùng module `nurture-*`.
- Tách phần xem video trong `sheet/trend-train.js` ra `sheet/watch-session.js`; cả Trend và Nuôi kênh dùng chung.
- Tận dụng các hàm thuần đã có: `sheet/trend-watch.js`, `sheet/trend-metrics.js`, `sheet/trend-api.js`, `sheet/download-options.js`, `sheet/gpm-client.js`, `sheet/gpm-lock.js`.

Đã cân nhắc và loại:

- **Cách 2 — copy logic từ Trend**: nhanh nhưng sinh 2 bản logic xem video, sửa bug phải sửa 2 nơi. Loại.
- **Cách 3 — gộp chung một tab**: trái yêu cầu "menu riêng", khó tách quyền và khó quản lý job dài. Loại.

## 4. Kiến trúc tổng thể

```
Renderer (vanilla JS)
  competitor-ui.js        nurture-ui.js
        │                       │
        ▼                       ▼
  window.electronAPI.competitor   window.electronAPI.nurture
        │                       │
        ▼                       ▼
  electron-main.js (IPC + orchestration)
        │
        ├── sheet/competitor-store.js     JSON storage
        ├── sheet/competitor-scoring.js   pure scoring/filter
        ├── sheet/competitor-scan.js      YouTube API scan
        ├── sheet/competitor-download.js  yt-dlp + ffmpeg
        ├── sheet/nurture-store.js        JSON storage
        ├── sheet/nurture-queue.js        pure queue building
        ├── sheet/nurture-runner.js       multi-profile orchestration
        ├── sheet/watch-session.js        shared human-like watching
        └── sheet/interactions.js         pure rate decisions + click helpers
```

Nguyên tắc:

- Hàm thuần (chấm điểm, lọc, dựng queue, quyết định like/comment) tách riêng để test không cần mạng/trình duyệt.
- Phần chạm mạng/trình duyệt nằm trong `*-scan.js`, `*-download.js`, `nurture-runner.js`, `watch-session.js`.
- Store chỉ đọc/ghi JSON, không gọi mạng.
- UI chỉ gọi IPC, không tự tính điểm hay tự quyết định hành vi.

## 5. Menu 1 — Video đối thủ

### 5.1. Dữ liệu

Thư mục dữ liệu: `.competitor-research/` (env `COMPETITOR_DATA_DIR` cho test).

`settings.json`:

```json
{
  "apiKey": "",
  "recentDays": 30,
  "maxVideos": 20,
  "minViews": 1000,
  "minOutlier": 1.5,
  "minEngagementRate": 0.01,
  "download": {
    "folder": "",
    "video": true,
    "thumbnail": true,
    "description": true,
    "transcript": true,
    "audio": true,
    "concurrency": 1
  }
}
```

`channels.json`:

```json
[
  {
    "channelId": "UC...",
    "title": "...",
    "handle": "...",
    "subscriberCount": 12345,
    "input": "https://youtube.com/@...",
    "addedAt": "ISO",
    "lastCheckedAt": "ISO"
  }
]
```

`videos.json` (một mảng, tối đa 2000 video, prune video cũ > 90 ngày):

```json
[
  {
    "videoId": "abc123",
    "channelId": "UC...",
    "channelTitle": "...",
    "title": "...",
    "thumbnail": "https://...",
    "publishedAt": "ISO",
    "durationSec": 600,
    "views": 120000,
    "likes": 3400,
    "comments": 210,
    "ageDays": 6.2,
    "baselineViews": 40000,
    "outlierRatio": 3.0,
    "engagementRate": 0.03,
    "score": 3.9,
    "scannedAt": "ISO",
    "downloadedAt": null,
    "downloadDir": null,
    "files": []
  }
]
```

Quy tắc:

- API key chỉ nằm trong `settings.json`; IPC chỉ trả `hasApiKey: true/false`.
- `channels.json` chống trùng theo `channelId`.
- Tối đa 50 kênh (quota). Vượt thì báo lỗi rõ, không tự cắt âm thầm.

### 5.2. Nhận kênh

Dùng lại `parseChannelInput()` từ `sheet/trend-watch.js`:

- `@handle`, mã `UC...`, link kênh, link video, youtu.be.
- `/c/...` và `/user/...` báo lỗi như Trend.
- Tra kênh bằng `resolveChannel()` từ `sheet/trend-api.js` (1 đơn vị quota).
- Lưu `channelId`, `title`, `handle`, `subscriberCount`, `input`.

### 5.3. Quét

`sheet/competitor-scan.js`:

1. Với từng kênh: gọi `getChannelRecentUploads(apiKey, channelId, 50)` (2 đơn vị quota). Mở rộng hàm này trả thêm `likes`, `comments`, `durationSec` từ `statistics` + `contentDetails.duration` (vẫn một lệnh `videos.list`, không tăng quota). Các caller Trend cũ bỏ qua trường mới nên không đổi hành vi.
2. Tính baseline bằng `baselineFromUploads()` (bỏ video < 3 ngày, lấy tối đa 10 video cũ; dưới 3 video thì baseline = null).
3. Với từng video:
   - `outlierRatio = outlierRatio(views, baseline.median)` (null nếu không có baseline).
   - `engagementRate = (likes + comments) / max(views, 1)`.
   - `score`:
     - Có baseline: `outlierRatio * (1 + min(engagementRate, 0.2) * 10)`.
     - Không baseline: `log10(views + 1) * (1 + min(engagementRate, 0.2) * 10) / 5`.
     - Làm tròn 2 chữ số.
4. Lọc:
   - `ageDays <= recentDays`.
   - `views >= minViews`.
   - `outlierRatio == null || outlierRatio >= minOutlier` (video không baseline vẫn có thể vào nếu đạt view; UI ghi rõ "chưa có baseline").
   - `engagementRate >= minEngagementRate`.
5. Sắp theo `score` giảm dần, lấy tối đa `maxVideos` để hiển thị. Vẫn lưu toàn bộ video đạt điều kiện vào `videos.json` để lần sau không phải quét lại ngay.
6. Nếu hết quota giữa chừng: dừng, giữ kết quả đã quét, trả `stoppedByQuota: true` và lỗi rõ.
7. Progress event sau mỗi kênh: `{ type: "scan", channel, done, total, found, error }`.

Ước tính quota: `channels.list` 1/kênh (chỉ kênh mới) + `playlistItems.list` 1/kênh + `videos.list` 1/50 video. UI hiển thị ước tính trước khi quét.

### 5.4. Tải xuống

`sheet/competitor-download.js`:

- Dùng `youtube-dl-exec` với `bin/yt-dlp.exe` (đường dẫn truyền từ main).
- Tái dùng `buildYtdlOptions()` mở rộng thêm:
  - `writeSubs`, `writeAutoSubs`, `subLangs`, `convertSubs: "srt"`.
  - `writeDescription`.
  - `outputTemplate` tuỳ biến.
- Cấu hình tải chung (cookie, proxy, js runtime, PO token) lấy từ `loadDownloadConfig()` + `resolveSheetCookieSource()` như luồng Sheet; không tạo cấu hình cookie riêng trong bản này.
- Output:

```
<folder>/<channelTitle>/<title> [<videoId>].<ext>
```

Ví dụ:

```
D:\Competitor\Kenh-A\Bi-mat-kinh-doanh [abc123].mp4
D:\Competitor\Kenh-A\Bi-mat-kinh-doanh [abc123].jpg
D:\Competitor\Kenh-A\Bi-mat-kinh-doanh [abc123].description
D:\Competitor\Kenh-A\Bi-mat-kinh-doanh [abc123].srt
D:\Competitor\Kenh-A\Bi-mat-kinh-doanh [abc123].txt
D:\Competitor\Kenh-A\Bi-mat-kinh-doanh [abc123].mp3
```

**Phụ thuộc giữa các tuỳ chọn tải:** `video` là công tắc chính. Nếu `video = false` thì bỏ qua **toàn bộ** video đó (không tải thumbnail/description/transcript/audio), vì mọi phần đều đi kèm một lần tải video. UI disable các ô còn lại khi tắt video. Bản này không hỗ trợ tải description/transcript đơn lẻ.

- Transcript:
  - Ưu tiên sub người làm; nếu không có thì `--write-auto-subs`.
  - `--sub-langs "vi.*,en.*"`, `--convert-subs srt`.
  - Tạo thêm `.txt` bằng hàm thuần `srtToText()` (bỏ số thứ tự và timestamp).
  - Không có sub: ghi log "không có transcript", không tạo file rỗng.
- Audio:
  - Sau khi có video, chạy ffmpeg `-vn -acodec libmp3lame -q:a 2` ra `.mp3`.
  - ffmpeg lỗi không làm hỏng video đã tải; chỉ ghi lỗi vào kết quả.
- Tải tuần tự hoặc concurrency 1–2 (mặc định 1) để tránh bị chặn.
- Retry bot-check bằng `downloadWithRetry()` + `createCookiePool()`.
- Bổ sung `page needs to be reloaded` vào `BOT_CHECK_PATTERNS` để lần sau gặp lỗi này còn xoay cookie/retry; đồng thời plan có bước cập nhật `bin/yt-dlp.exe` lên bản mới (bản 2026.08.19 đang dính lỗi YouTube).
- Kết quả trả về: `{ videoId, ok, files: [...], error }`.

### 5.5. IPC

Namespace `competitor`:

| Kênh | Input | Output |
|---|---|---|
| `competitor:get-state` | — | `{ settings: public, channels, videos, quota }` |
| `competitor:save-settings` | `{ settings }` | `{ settings: public, quota }` |
| `competitor:add-channel` | `{ input }` | `{ channel, channels }` |
| `competitor:remove-channel` | `{ channelId }` | `{ channels }` |
| `competitor:scan` | — | `{ ok, scanned, found, stoppedByQuota, errors }` |
| `competitor:scan-channel` | `{ channelId }` | `{ ok, found, error }` |
| `competitor:download` | `{ videoIds, options }` | `{ ok, results }` |
| `competitor:choose-folder` | — | `{ folder }` |
| `competitor:open-video` | `{ videoId }` | `{ ok }` |
| `competitor:send-to-nurture` | `{ videoIds, gpmProfileIds }` | `{ ok, added }` |
| `competitor:on-progress` | callback | unsubscribe |

`competitor:get-state` không trả `apiKey`; chỉ `hasApiKey`.

### 5.6. UI

Tab mới `competitor-video`, group "Nghiên cứu", cạnh "Nghiên cứu Trend".

Bố cục:

```
┌ Video đối thủ ─────────────────────────────────────────────┐
│ [API key ✓] [Quota 9.850/10.000] [⚙ Cài đặt]               │
│ Dán link kênh...                              [Thêm kênh]  │
│ [Quét tất cả kênh]  [Chọn thư mục tải: ...]                │
├──────────────────┬──────────────────────────────────────────┤
│ Kênh đối thủ (12)│ Kết quả (top 20)                         │
│ ☑ @kenh-a        │ ☐ [thumb] Tiêu đề  120K view  3.4K like  │
│ ☑ @kenh-b        │           3.0x kênh · 3% tương tác · 4.1  │
│ ☐ @kenh-c        │                              [Tải] [Mở]  │
│ ...              │ ...                                      │
├──────────────────┴──────────────────────────────────────────┤
│ [Tải video đã chọn] [Gửi sang Nuôi kênh]   Log...          │
└─────────────────────────────────────────────────────────────┘
```

- Cài đặt trong modal/card: API key, recentDays, maxVideos, minViews, minOutlier, minEngagementRate, thư mục tải, các phần tải (video/thumbnail/description/transcript/audio), concurrency.
- Kiểm tra API key bằng `trend:test-api-key` (dùng lại handler) hoặc handler riêng `competitor:test-api-key`.
- Danh sách video có checkbox chọn nhiều; nút tải chọn tất cả.
- Hiển thị `hasApiKey`, quota, lỗi quota rõ ràng.
- Dùng lại CSS `tr-*`, `cv-*`, `card-section`, `form-group`, `btn` đã có; chỉ thêm CSS cho bảng chọn video nếu cần.
- Không nội suy HTML từ dữ liệu YouTube; dùng `textContent`/DOM helper như `trend-ui.js`.

### 5.7. Gửi sang Nuôi kênh

- Mở dialog chọn một hoặc nhiều GPM profile (danh sách lấy từ `sheet.gpmListProfilesFull`).
- Với mỗi GPM profile:
  - Nếu chưa có bản ghi nurture: tạo mới.
  - Thêm **URL kênh chuẩn** `https://www.youtube.com/channel/<channelId>` vào `source.channels` (chống trùng). Không lưu link video vào `channels`; link video chỉ nằm trong `source.videos`.
  - Thêm `videoId` đã chọn vào `source.videos` (chống trùng).
  - Nếu profile đang để `source.type = "keywords"` thì đổi thành `"mixed"`.
- `collectChannelVideos()` chấp nhận cả URL kênh chuẩn, `@handle`, mã `UC...`, và link video; tự chuẩn hoá trước khi mở trang.
- Không tự chạy nuôi kênh; chỉ thêm dữ liệu.

## 6. Menu 2 — Nuôi kênh

### 6.1. Dữ liệu

Thư mục dữ liệu: `.channel-nurture/` (env `NURTURE_DATA_DIR` cho test).

`settings.json`:

```json
{
  "concurrency": 2,
  "videosPerRun": 5,
  "watchMinSec": 45,
  "watchMaxSec": 120,
  "skipAds": true,
  "seekChance": 0.3,
  "suggestedChance": 0.2,
  "likeRate": 0.2,
  "dislikeRate": 0.0,
  "commentRate": 0.1,
  "maxLikesPerRun": 3,
  "maxCommentsPerRun": 1,
  "maxLikesPerDay": 10,
  "maxCommentsPerDay": 3,
  "maxSuggestedPerRun": 1,
  "keepBrowserOpen": false,
  "commentAdapter": {
    "enabled": false,
    "openSelector": "",
    "suggestionSelector": "",
    "sendSelector": "",
    "waitMs": 4000
  }
}
```

`profiles.json`:

```json
[
  {
    "id": "uuid",
    "gpmProfileId": "gpm-id",
    "name": "Kênh A",
    "groupId": "gpm-group-id",
    "source": {
      "type": "channels",
      "channels": ["https://youtube.com/@kenh-a"],
      "keywords": [],
      "videos": ["abc123"]
    },
    "createdAt": "ISO",
    "lastRunAt": "ISO",
    "lastResult": { "watched": 5, "likes": 1, "comments": 0, "errors": [] }
  }
]
```

`source.type`: `channels` | `keywords` | `mixed`.

`runs.json` (giữ 50 lần gần nhất):

```json
[
  {
    "at": "ISO",
    "profileId": "uuid",
    "gpmProfileId": "gpm-id",
    "watched": 5,
    "liked": 1,
    "disliked": 0,
    "commented": 0,
    "errors": []
  }
]
```

### 6.2. Danh sách GPM profile

- Lấy từ `sheet.gpmListProfilesFull(gpmHost)` (đã có).
- Hiển thị tên, group, cảnh báo chưa có proxy (giống tab Automation).
- Tick nhiều profile để chạy.
- Mỗi GPM profile có một bản ghi nurture (tạo khi lưu cấu hình hoặc khi gửi từ menu 1). Nếu GPM profile bị xóa khỏi GPM, UI đánh dấu "không còn trong GPM" và không cho chạy.

### 6.3. Dựng queue video

`sheet/nurture-queue.js` (hàm thuần, nhận dữ liệu đã thu thập):

- Input: `{ source, candidates }`.
- `candidates` có thể đến từ:
  - `source.videos` (videoId cụ thể).
  - Kênh: danh sách video lấy từ trang `/videos` của kênh (tối đa 20/kênh).
  - Từ khóa: danh sách video lấy từ trang kết quả tìm kiếm (tối đa 10/từ khóa).
- Quy tắc:
  - Chống trùng videoId.
  - **Video import luôn đứng đầu**, sau đó mới đến video từ kênh/từ khóa.
  - `mixed`: sau phần import, luân phiên một video kênh → một video từ khóa → lặp lại.
  - Xáo trộn nhẹ trong từng nhóm, không đổi thứ tự import.
  - Cắt còn `videosPerRun`.
  - Nếu không đủ video: trả những gì có, kèm cảnh báo.

**Thu thập vừa đủ:** `nurture-collect` chỉ lấy tối đa `videosPerRun` ứng viên (trừ số video import đã có), dừng ngay khi đủ. Với `mixed`, thu theo thứ tự luân phiên kênh/từ khóa. Không tải hết 20 video/kênh rồi mới cắt, để giảm số trang phải mở.

Phần thu thập video từ trang (browser) nằm trong `sheet/nurture-collect.js`:

- `collectChannelVideos(page, input)`: mở `https://www.youtube.com/@handle/videos` hoặc `/channel/UC.../videos`, scroll 2–3 lần, lấy link `/watch?v=`, tối đa 20.
- `collectKeywordVideos(page, keyword)`: gõ từ khóa vào ô tìm kiếm như người thật (dùng lại logic `searchYouTube` từ `trend-train.js`, chuyển vào `watch-session.js` hoặc module dùng chung), lấy tối đa 10 link.
- Không dùng YouTube API cho menu 2, nên không tốn quota và không cần API key.

### 6.4. Chạy nuôi kênh

`sheet/nurture-runner.js`:

```js
runNurture({ profiles, settings, gpmHost, onProgress, signal })
```

Luồng:

1. Kiểm tra `concurrency` (1–10, mặc định 2).
2. Với mỗi profile, dùng `pLimit` và `withGpmProfileLock`.
3. Stagger ngẫu nhiên 3–10 giây giữa các lần bắt đầu để không mở nhiều Chrome cùng lúc.
4. `connectProfile(gpmHost, gpmProfileId)` (đã có).
5. Mở YouTube, thu thập queue theo `source`.
6. Trước khi chạy, tính ngân sách tương tác còn lại trong NGÀY của từng profile bằng cách cộng `liked`/`commented` trong `runs.json` của ngày hôm đó; trừ vào `maxLikesPerDay`/`maxCommentsPerDay`.
7. Với từng video trong queue:
   - `watchVideo(page, config)`.
   - Quyết định like/dislike/comment bằng `interactions.js`, dùng ngân sách còn lại của cả run và của ngày.
   - Ghi log + progress; tăng bộ đếm run/ngày ngay khi hành động thành công.
   - Nghỉ 3–8 giây giữa các video.
8. Video gợi ý (nếu bật `suggestedChance`) là **watch thêm**, không thay video trong queue và không cộng vào `total`. Tối đa `maxSuggestedPerRun` lần/run, không bấm gợi ý từ video gợi ý (không chain). Like/comment trên video gợi ý vẫn tính vào ngân sách run/ngày.
9. Cuối run:
   - Nếu `keepBrowserOpen = false`: `closeProfile(gpmHost, gpmProfileId)`.
   - Lưu `runs.json` và `lastResult`.
10. Lỗi một profile không dừng profile khác; ghi vào `errors`.
11. `signal.aborted` dừng giữa các video và trong lúc chờ (interruptible sleep).

Progress event:

```json
{
  "type": "nurture",
  "profileId": "uuid",
  "gpmProfileId": "gpm-id",
  "status": "connecting|collecting|watching|liking|commenting|done|error|stopped",
  "videoId": "abc123",
  "watched": 2,
  "total": 5,
  "message": "..."
}
```

### 6.5. Xem video như người thật

Tách từ `sheet/trend-train.js` sang `sheet/watch-session.js`:

- `skipAdsIfAny(page)` — giữ nguyên, tối đa 3 lần, đợi 0.5–1.5s mới bấm.
- `seekVideoRandomly(page)` — giữ nguyên, chỉ tua khi video > 60s, tua 10–70%.
- `moveMouseRandomly(page)`, `scrollByPx(page, dy)`.
- `openSuggestedVideo(page)` — bấm video gợi ý bên phải.
- `watchVideo(page, options)` — nhận config:
  - `durationSec` ngẫu nhiên trong `[watchMinSec, watchMaxSec]`, nhưng không vượt 90% thời lượng video.
  - `skipAds`, `seekChance`, `suggestedChance`.
  - Chia watch time thành 2–4 đoạn, giữa chừng có hành động ngẫu nhiên (chuột, scroll, seek, pause/play).
- `searchYouTube(page, keyword)` — chuyển từ `trend-train.js` sang dùng chung.
- `collectSuggestedVideos(page)` / `parseRelatedColumn` — giữ ở `trend-scraper.js`.

`trend-train.js` sau khi tách sẽ import từ `watch-session.js`; hành vi cũ giữ nguyên.

### 6.6. Like / dislike / comment

`sheet/interactions.js`:

- Hàm thuần `planInteractions({ likeRate, dislikeRate, commentRate, maxLikes, maxComments, watched }, rng)` trả `{ like, dislike, comment }`.
- Quy tắc:
  - Không bao giờ like và dislike cùng một video.
  - Đã đạt `maxLikesPerRun`/`maxCommentsPerRun` **hoặc** `maxLikesPerDay`/`maxCommentsPerDay` thì bỏ qua.
  - Tỉ lệ mặc định: like 20%, dislike 0%, comment 10%.
  - Hành động trên video gợi ý cũng trừ vào cùng ngân sách run/ngày.
- Like/dislike bằng click nút trên player:
  - Selector ưu tiên: `like-button-view-model button`, `#segmented-like-button button`, `button[aria-label*="like"]`; dislike tương tự.
  - Kiểm tra `aria-pressed` để không bấm lại.
  - Nghỉ 1–3 giây trước khi bấm.
- Comment adapter:
  - Chỉ chạy khi `commentAdapter.enabled = true`.
  - Cuộn xuống khu comment, đợi `waitMs`.
  - Tìm phần tử gợi ý bằng `suggestionSelector`; chọn ngẫu nhiên một phần tử đang hiển thị; scroll vào, click.
  - Nếu `sendSelector` có giá trị: đợi 0.5–1.5s rồi click Gửi.
  - Nếu không có suggestion/send: bỏ qua, ghi log, không làm hỏng video.
  - Không tự gõ comment; chỉ bấm gợi ý do extension chèn.
  - Giới hạn `maxCommentsPerRun` (mặc định 1).

### 6.7. UI

Tab mới `channel-nurture`, group "Tự động hóa".

Bố cục:

```
┌ Nuôi kênh ──────────────────────────────────────────────────┐
│ [Chạy đã chọn] [Dừng]  Concurrency: [2]  Videos/kênh: [5]   │
├──────────────────┬──────────────────────────────────────────┤
│ GPM profile (34) │ Cấu hình profile đang chọn               │
│ ☑ Kênh A         │ Nguồn: (•) Kênh đối thủ ( ) Từ khóa ( ) Cả hai
│ ☑ Kênh B         │ Kênh: [textarea]                         │
│ ☐ Kênh C         │ Từ khóa: [textarea]                      │
│ ...              │ Video import: 3                          │
│                  │ Xem: 45–120s  ☑ Bỏ quảng cáo  Tua 30%    │
│                  │ Like 20%  Dislike 0%  Comment 10%        │
│                  │ Tối đa/run: 3 like, 1 comment            │
│                  │ Tối đa/ngày: 10 like, 3 comment          │
│                  │ Comment adapter: [ ] bật                 │
│                  │   selector mở ô:  [........]             │
│                  │   selector gợi ý: [........]             │
│                  │   selector gửi:   [........]             │
├──────────────────┴──────────────────────────────────────────┤
│ Log: [12:00] Kênh A: xem abc123 (2/5)...                    │
└─────────────────────────────────────────────────────────────┘
```

- Danh sách GPM bên trái có search + lọc group, giống tab Automation.
- Chọn một profile để sửa nguồn; tick để đưa vào lượt chạy.
- Cấu hình chung (concurrency, videosPerRun, watch time, rates) lưu ở `settings.json`.
- Nguồn (kênh/từ khóa/video import) lưu theo từng profile.
- Log realtime qua `nurture:on-progress`.
- Nút "Dừng" gửi `nurture:stop`.
- Không cho chạy nếu chưa chọn profile nào hoặc tổng video = 0.

### 6.8. IPC

Namespace `nurture`:

| Kênh | Input | Output |
|---|---|---|
| `nurture:get-state` | — | `{ settings, profiles, runs }` |
| `nurture:save-settings` | `{ settings }` | `{ settings }` |
| `nurture:save-profile` | `{ profile }` | `{ profile, profiles }` |
| `nurture:remove-profile` | `{ id }` | `{ profiles }` |
| `nurture:run` | `{ profileIds }` | `{ ok, results }` |
| `nurture:stop` | — | `{ ok }` |
| `nurture:on-progress` | callback | unsubscribe |
| `nurture:test-comment` | `{ gpmProfileId, videoId? }` | `{ ok, message }` |

`nurture:test-comment` (tuỳ chọn, nếu kịp): mở một video bằng GPM profile, thử adapter comment, trả kết quả để người dùng biết selector đúng chưa.

## 7. Tích hợp app

### 7.1. Tab và renderer

- `renderer.html`:
  - Thêm nút tab `competitor-video` vào group "Nghiên cứu".
  - Thêm nút tab `channel-nurture` vào group "Tự động hóa".
  - Thêm `<div id="competitor-video" class="tab-content"><div id="competitor-root"></div></div>`.
  - Thêm `<div id="channel-nurture" class="tab-content"><div id="nurture-root"></div></div>`.
  - Thêm `<script src="competitor-ui.js"></script>` và `<script src="nurture-ui.js"></script>`.
  - Thêm CSS cần thiết (ưu tiên dùng lại class có sẵn).
- `renderer.js`:
  - `openCompetitor()` / `openNurture()` giống `openTrendResearch()`: mount một lần, các lần sau `.reload()`.
  - Gọi trong handler click tab.
- `preload.cjs`:
  - Thêm namespace `competitor` và `nurture`.
  - Không trả API key thô.
- `sheet/app-features.cjs`:
  - Không thêm 2 tab vào `TAB_PERMISSIONS` (luôn hiển thị). Ghi chú để sau này gate nếu cần.

### 7.2. Electron main

- Import store/service mới ở đầu `electron-main.js`.
- Đăng ký IPC theo bảng trên.
- Dùng chung `gpmHost` lấy từ `getTrendGpmHost()` hoặc cấu hình hiện có.
- Dùng chung `ytQuota` cho menu 1.
- Menu 2 không dùng YouTube API.
- Tất cả handler dài phải bắt lỗi và trả `{ ok: false, error }`, không ném lỗi thô qua IPC.
- Trạng thái chạy nurture là biến module trong main: `nurtureRun = { running, stop }`.

## 8. An toàn và giới hạn

- Like/dislike/comment mặc định thấp; có giới hạn **cả theo run và theo ngày**. Giới hạn ngày tính bằng cách cộng `liked`/`commented` trong `runs.json` của ngày hiện tại, trước khi chạy.
- Comment chỉ hoạt động khi adapter được bật và selector đúng; nếu extension đổi UI, log lỗi và bỏ qua, không thử lại liên tục.
- Không chạy 2 tác vụ trên cùng GPM profile nhờ `gpm-lock`.
- Concurrency mặc định 2, tối đa 10; cảnh báo nếu chọn > 5.
- Stagger giữa các profile.
- Menu 1: tối đa 50 kênh; cảnh báo quota trước khi quét.
- Không lưu API key vào log, không gửi xuống renderer.

## 9. Kiểm thử

Hàm thuần:

- `tests/competitor-scoring.test.js`: baseline/outlier, engagement, score, filter, top K, video không baseline.
- `tests/competitor-store.test.js`: env data dir, CRUD kênh, prune video, không lộ API key.
- `tests/competitor-download.test.js`: build options có sub/audio/description, output template, `srtToText`.
- `tests/nurture-store.test.js`: CRUD profile, normalize source, lịch sử run.
- `tests/nurture-queue.test.js`: chống trùng, mixed, ưu tiên video import, cắt theo videosPerRun.
- `tests/watch-session.test.js`: normalize config, clamp thời lượng, chia đoạn, quyết định hành động với RNG cố định.
- `tests/interactions.test.js`: không like+dislike cùng lúc, tôn trọng max, tỉ lệ.

Tích hợp nhẹ (không cần mạng):

- `tests/nurture-runner.test.js`: dùng page giả (stub) để kiểm tra queue, dừng giữa chừng, lỗi một profile không dừng profile khác.
- Chạy lại toàn bộ `npm test`.

## 10. Thứ tự triển khai

1. **Nền tảng dùng chung**: store, scoring, `watch-session` (tách từ trend-train), `interactions`, test.
2. **Menu 1 backend**: scan, download, IPC.
3. **Menu 1 UI**: tab, form, danh sách, tải xuống, bridge.
4. **Menu 2 backend**: queue, collect, runner, IPC.
5. **Menu 2 UI**: tab, chọn GPM, cấu hình, log, chạy/dừng.
6. **Hoàn thiện**: cập nhật yt-dlp, kiểm tra toàn bộ test, build thử, tài liệu ngắn trong README/BUILD nếu cần.

## 11. Rủi ro và cách xử lý

| Rủi ro | Cách xử lý |
|---|---|
| YouTube đổi DOM (like/comment/ad/seek) | Selector tập trung trong `interactions.js`/`watch-session.js`; log lỗi rõ; không làm hỏng video khác. |
| Extension comment đổi UI | Adapter dùng selector cấu hình; mặc định tắt; có nút test. |
| Hết quota YouTube API | Kiểm tra trước, dừng sớm, báo rõ, giữ kết quả đã quét. |
| yt-dlp cũ báo "page needs to be reloaded" | Plan có bước cập nhật `bin/yt-dlp.exe`; thêm pattern vào bot-check; cho phép extractor args. |
| Nhiều Chrome làm nặng máy | Concurrency mặc định 2, stagger, đóng profile sau run. |
| GPM profile đang được tab khác dùng | `gpm-lock` từ chối ngay, log rõ. |
| File tải trùng tên | Tên file có `[videoId]`; `noOverwrites`. |
| Transcript không có | Ghi log, không tạo file rỗng; UI hiển thị "không có". |

## 12. Quyết định đã chốt

- Hai menu độc lập; bridge "Gửi sang Nuôi kênh" là tuỳ chọn.
- "Script" = transcript/phụ đề.
- Menu 2 chọn danh sách GPM profile, chạy đồng loạt, có concurrency.
- Menu 2 hỗ trợ cả kênh đối thủ, từ khóa và video import.
- Comment qua adapter selector, không tự sinh nội dung.
- Chạy tay hàng loạt trong bản này; chưa hẹn giờ.
- Like/comment có giới hạn theo run **và** theo ngày; ngân sách ngày tính từ `runs.json`.
- Video gợi ý là watch thêm, tối đa `maxSuggestedPerRun` lần/run, không chain.
- `video` là công tắc chính của tải xuống; tắt video thì bỏ toàn bộ video đó.
- `source.channels` lưu URL kênh chuẩn; video cụ thể nằm ở `source.videos`.
- Thu thập video dừng ngay khi đủ `videosPerRun`; video import luôn đứng đầu queue.
