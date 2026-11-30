/**
 * Theo dõi kênh đối thủ (hàm THUẦN, không mạng/đĩa).
 *
 * Người dùng dán danh sách kênh. App kiểm tra video mới của từng kênh và báo khi một video cao hơn hẳn mức view
 * THƯỜNG NGÀY của chính kênh đó (dùng lại thước đo "độ đột biến" của phần bắt trend).
 *
 * Nguyên tắc: không đủ video cũ để có mức thường ngày thì KHÔNG báo (không đoán), kênh có mức thường ngày quá thấp
 * thì không báo (tỉ lệ sẽ ảo).
 */

import { baselineFromUploads, outlierRatio } from "./trend-metrics.js";

export const MAX_WATCH = 30;
export const DEFAULT_ALERT_OUTLIER = 3;
export const MIN_WATCH_BASELINE = 200;
const MAX_ALERTS_PER_CHANNEL = 10;
const DAY = 24 * 3600 * 1000;

/**
 * Nhận ra kênh từ thứ người dùng dán. Trả:
 *  { type: "id", value }      mã kênh UC...
 *  { type: "handle", value }  @tên (không kèm @)
 *  { type: "video", value }   mã video 11 ký tự (lấy kênh của video đó)
 *  { type: "unsupported", reason }  dạng link YouTube không tra được qua API (kênh /c/..., /user/...)
 *  null                       không nhận ra
 */
export function parseChannelInput(input) {
  const s = String(input ?? "").trim();
  if (!s) return null;
  if (/^UC[\w-]{22}$/.test(s)) return { type: "id", value: s };
  if (/^@[^\s/@]{2,60}$/u.test(s)) return { type: "handle", value: s.slice(1) };

  let u;
  try { u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(s) ? s : "https://" + s); } catch { return null; }
  if (!/^https?:$/.test(u.protocol)) return null;
  const host = u.hostname.toLowerCase().replace(/^www\.|^m\./, "");
  const parts = u.pathname.split("/").filter(Boolean).map((x) => { try { return decodeURIComponent(x); } catch { return x; } });

  if (host === "youtu.be") return /^[\w-]{11}$/.test(parts[0] || "") ? { type: "video", value: parts[0] } : null;
  if (host !== "youtube.com") return null;

  if (parts[0] && parts[0].startsWith("@") && parts[0].length >= 3) return { type: "handle", value: parts[0].slice(1) };
  if (parts[0] === "channel" && /^UC[\w-]{22}$/.test(parts[1] || "")) return { type: "id", value: parts[1] };
  if (parts[0] === "watch") { const v = u.searchParams.get("v"); return /^[\w-]{11}$/.test(v || "") ? { type: "video", value: v } : null; }
  if ((parts[0] === "shorts" || parts[0] === "embed" || parts[0] === "live") && /^[\w-]{11}$/.test(parts[1] || "")) return { type: "video", value: parts[1] };
  if (parts[0] === "c" || parts[0] === "user") return { type: "unsupported", reason: "Link kênh dạng /c/ hoặc /user/ không tra được. Hãy dán link dạng youtube.com/@tênkênh, hoặc link một video của kênh đó." };
  return null;
}

const t = (v) => new Date(v).getTime();
const round1 = (n) => Math.round(n * 10) / 10;

/**
 * Phân tích danh sách video đăng gần đây của MỘT kênh.
 * uploads: [{ videoId, title, thumbnail, publishedAt, views }].
 * Trả { baseline: {median,n}|null, recent: [...kèm ageDays, outlier], alerts: [...] }.
 * alerts = video đăng trong recentDays ngày, cao gấp >= alertOutlier lần mức thường ngày, và kênh có mức thường ngày >= MIN_WATCH_BASELINE.
 */
export function analyzeChannelUploads(uploads, { now = Date.now(), alertOutlier = DEFAULT_ALERT_OUTLIER, recentDays = 14 } = {}) {
  const list = (Array.isArray(uploads) ? uploads : [])
    .filter((u) => u && u.videoId && Number.isFinite(t(u.publishedAt)))
    .map((u) => ({ ...u, views: Number(u.views) || 0 }))
    .sort((a, b) => t(b.publishedAt) - t(a.publishedAt));
  const baseline = baselineFromUploads(list.map((u) => ({ publishedAt: u.publishedAt, views: u.views })), now);
  const recent = list.filter((u) => now - t(u.publishedAt) <= recentDays * DAY && t(u.publishedAt) <= now + DAY)
    .map((u) => ({ ...u, ageDays: round1(Math.max(0, now - t(u.publishedAt)) / DAY), outlier: baseline ? outlierRatio(u.views, baseline.median) : null }));
  const usable = !!baseline && baseline.median >= MIN_WATCH_BASELINE;
  const alerts = usable ? recent.filter((u) => u.outlier != null && u.outlier >= alertOutlier).sort((a, b) => b.outlier - a.outlier) : [];
  return { baseline, recent, alerts };
}

/**
 * Ghép kết quả kiểm tra mới vào bản ghi kênh cũ. Video đã báo từ trước giữ nguyên firstFlaggedAt; video mới báo lần này được đánh dấu bằng firstFlaggedAt = now.
 * Trả bản ghi kênh mới + newCount (số video mới được báo lần này).
 */
export function mergeWatchResult(prev, info, analysis, now = Date.now()) {
  const before = new Map(((prev && prev.alerts) || []).map((a) => [a.videoId, a]));
  const alerts = analysis.alerts.slice(0, MAX_ALERTS_PER_CHANNEL).map((a) => ({
    videoId: a.videoId, title: String(a.title || "").slice(0, 200), thumbnail: a.thumbnail || "", publishedAt: a.publishedAt,
    views: a.views, outlier: a.outlier, ageDays: a.ageDays,
    firstFlaggedAt: (before.get(a.videoId) || {}).firstFlaggedAt || new Date(now).toISOString(),
  }));
  const newCount = alerts.filter((a) => !before.has(a.videoId)).length;
  const channel = {
    channelId: (prev && prev.channelId) || info.channelId,
    title: info.title || (prev && prev.title) || "",
    handle: info.handle || (prev && prev.handle) || "",
    subscriberCount: Number.isFinite(info.subscriberCount) ? info.subscriberCount : ((prev && prev.subscriberCount) || 0),
    addedAt: (prev && prev.addedAt) || new Date(now).toISOString(),
    lastCheckedAt: new Date(now).toISOString(),
    baselineViews: analysis.baseline ? analysis.baseline.median : null,
    baselineN: analysis.baseline ? analysis.baseline.n : null,
    recentCount: analysis.recent.length,
    alerts,
  };
  return { channel, newCount };
}

/** Thêm kênh vào danh sách. Trả { list, added, reason }. Không sửa mảng vào. */
export function addToWatch(list, info, now = Date.now()) {
  const cur = Array.isArray(list) ? list : [];
  if (!info || !/^UC[\w-]{22}$/.test(String(info.channelId || ""))) return { list: cur, added: false, reason: "Không xác định được kênh." };
  if (cur.some((c) => c.channelId === info.channelId)) return { list: cur, added: false, reason: "Kênh này đã có trong danh sách theo dõi." };
  if (cur.length >= MAX_WATCH) return { list: cur, added: false, reason: "Tối đa " + MAX_WATCH + " kênh mỗi profile (mỗi kênh tốn hạn mức YouTube API mỗi lần kiểm tra)." };
  const rec = {
    channelId: info.channelId, title: String(info.title || "").slice(0, 120), handle: String(info.handle || "").slice(0, 60),
    subscriberCount: Number.isFinite(info.subscriberCount) ? info.subscriberCount : 0,
    addedAt: new Date(now).toISOString(), lastCheckedAt: null, baselineViews: null, baselineN: null, recentCount: 0, alerts: [],
  };
  return { list: [...cur, rec], added: true, reason: null };
}

export const removeFromWatch = (list, channelId) => (Array.isArray(list) ? list : []).filter((c) => c.channelId !== channelId);

/** Lượt kiểm tra tốn bao nhiêu đơn vị hạn mức: mỗi kênh 2 (danh sách đăng + chi tiết video) + 1 mỗi 50 kênh để lấy số sub. */
export const estimateWatchUnits = (n) => (n > 0 ? n * 2 + Math.ceil(n / 50) : 0);
