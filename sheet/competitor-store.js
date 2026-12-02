/**
 * Kho dữ liệu cho menu "Video đối thủ" (spec §5.1).
 *
 * Ba file JSON trong thư mục dữ liệu:
 *   - settings.json : cấu hình (chứa apiKey — KHÔNG bao giờ trả xuống renderer)
 *   - channels.json : danh sách kênh đối thủ (tối đa 50, chống trùng theo channelId)
 *   - videos.json   : video đã quét (tối đa 2000, bỏ video quét cách đây hơn 90 ngày)
 *
 * Thư mục dữ liệu: `.competitor-research/` (env COMPETITOR_DATA_DIR để test).
 * Module này chỉ đọc/ghi đĩa, không gọi mạng.
 */

import fs from "fs";
import path from "path";
import { createRequire } from "node:module";

// Tối đa 50 kênh (quota YouTube API), tối đa 2000 video, video quét quá 90 ngày thì bỏ.
export const MAX_CHANNELS = 50;
export const MAX_VIDEOS = 2000;
export const VIDEO_MAX_AGE_DAYS = 90;

const DAY_MS = 86400000;

/** Cấu hình mặc định (spec §5.1). `apiKey` chỉ nằm ở settings.json. */
export const DEFAULT_COMPETITOR_SETTINGS = {
  apiKey: "",
  recentDays: 30,
  maxVideos: 20,
  minViews: 1000,
  minOutlier: 1.5,
  minEngagementRate: 0.01,
  download: {
    folder: "",
    video: true,
    thumbnail: true,
    description: true,
    transcript: true,
    audio: true,
    concurrency: 1,
  },
};

// ---- thư mục dữ liệu ----

// Lấy electron app nếu chạy trong main process (dynamic import để không throw khi chạy trong plain Node).
const nodeRequire = createRequire(import.meta.url);
let _electronApp = null;
let _electronChecked = false;

function getElectronApp() {
  if (_electronChecked) return _electronApp;
  _electronChecked = true;
  try {
    if (process.versions && process.versions.electron) {
      _electronApp = nodeRequire("electron").app;
    }
  } catch {
    // Không phải electron environment hoặc không require được -> dùng process.cwd()
  }
  return _electronApp;
}

/**
 * Thư mục lưu data. Env COMPETITOR_DATA_DIR override cho tests.
 * Tính lại mỗi lần gọi (lazy) để test đổi env giữa chừng vẫn đúng.
 */
export function getDataDir() {
  const override = process.env.COMPETITOR_DATA_DIR;
  let dir;
  if (override) {
    dir = path.resolve(override);
  } else {
    let base = process.cwd();
    const electronApp = getElectronApp();
    if (electronApp) {
      base = electronApp.isPackaged ? electronApp.getPath("userData") : process.cwd();
    }
    dir = path.join(base, ".competitor-research");
  }
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  return dir;
}

const settingsFile = () => path.join(getDataDir(), "settings.json");
const channelsFile = () => path.join(getDataDir(), "channels.json");
const videosFile = () => path.join(getDataDir(), "videos.json");

// ---- đọc/ghi JSON ----

/** Đọc file JSON. File thiếu/hỏng thì trả về `fallback` (không ném lỗi ra ngoài). */
function readJson(file, fallback) {
  try {
    if (!fs.existsSync(file)) return fallback;
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (e) {
    console.error(`competitor-store: đọc ${path.basename(file)} lỗi, dùng giá trị mặc định:`, e && e.message);
    return fallback;
  }
}

/** Ghi file JSON (đè). */
function writeJson(file, value) {
  fs.writeFileSync(file, JSON.stringify(value, null, 2), "utf8");
}

// ---- settings ----

/** Số hợp lệ trong khoảng [min, max]; sai kiểu thì lấy `fallback`. */
function numIn(v, fallback, { min = -Infinity, max = Infinity, integer = false } = {}) {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  let x = integer ? Math.floor(n) : n;
  if (x < min) x = min;
  if (x > max) x = max;
  return x;
}

/**
 * Chuẩn hóa settings: bù trường thiếu bằng mặc định, ép kiểu số về khoảng hợp lý.
 * Không mutate input và không chia sẻ object lồng với DEFAULT_COMPETITOR_SETTINGS.
 */
export function normalizeSettings(settings) {
  const s = settings && typeof settings === "object" ? settings : {};
  const d = DEFAULT_COMPETITOR_SETTINGS;
  const dl = s.download && typeof s.download === "object" ? s.download : {};
  return {
    apiKey: typeof s.apiKey === "string" ? s.apiKey : "",
    recentDays: numIn(s.recentDays, d.recentDays, { min: 1, max: 365, integer: true }),
    maxVideos: numIn(s.maxVideos, d.maxVideos, { min: 1, max: 100, integer: true }),
    minViews: numIn(s.minViews, d.minViews, { min: 0, integer: true }),
    minOutlier: numIn(s.minOutlier, d.minOutlier, { min: 0 }),
    minEngagementRate: numIn(s.minEngagementRate, d.minEngagementRate, { min: 0, max: 1 }),
    download: {
      folder: typeof dl.folder === "string" ? dl.folder : "",
      video: dl.video !== false,
      thumbnail: dl.thumbnail !== false,
      description: dl.description !== false,
      transcript: dl.transcript !== false,
      audio: dl.audio !== false,
      concurrency: numIn(dl.concurrency, d.download.concurrency, { min: 1, max: 2, integer: true }),
    },
  };
}

/** Đọc settings (file thiếu/hỏng -> mặc định). */
export function loadSettings() {
  const raw = readJson(settingsFile(), null);
  return normalizeSettings(raw && typeof raw === "object" ? raw : {});
}

/**
 * Lưu settings: gộp `patch` vào settings hiện có rồi ghi xuống. Trả settings đã lưu.
 * Lưu ý: `patch.apiKey = ""` sẽ XOÁ key — caller (IPC) tự quyết định có giữ key cũ hay không.
 */
export function saveSettings(patch) {
  const current = loadSettings();
  const p = patch && typeof patch === "object" ? patch : {};
  const merged = { ...current, ...p };
  merged.download = { ...current.download, ...(p.download && typeof p.download === "object" ? p.download : {}) };
  const next = normalizeSettings(merged);
  writeJson(settingsFile(), next);
  return next;
}

/**
 * Bản settings an toàn để gửi xuống renderer: bỏ `apiKey`, thêm `hasApiKey`.
 * Không mutate input.
 */
export function publicSettings(settings) {
  const s = normalizeSettings(settings);
  const { apiKey, ...rest } = s;
  return { ...rest, hasApiKey: typeof apiKey === "string" && apiKey.trim() !== "" };
}

// ---- channels ----

/** Danh sách kênh đối thủ (file thiếu/hỏng -> mảng rỗng). */
export function loadChannels() {
  const raw = readJson(channelsFile(), []);
  return Array.isArray(raw) ? raw.filter((c) => c && typeof c === "object") : [];
}

/** Ghi danh sách kênh. Trả về danh sách đã ghi. */
export function saveChannels(list) {
  const arr = Array.isArray(list) ? list : [];
  writeJson(channelsFile(), arr);
  return arr;
}

/**
 * Thêm một kênh đối thủ.
 * Trả `{ list, added, reason }`:
 *   - `added: true`  -> kênh mới đã được thêm.
 *   - `added: false` -> không thêm; `reason` nói rõ lý do (trùng / hết quota / thiếu channelId).
 * Không tự cắt âm thầm danh sách: vượt 50 kênh thì báo lý do, giữ nguyên danh sách cũ.
 */
export function addChannel(info) {
  const list = loadChannels();
  const src = info && typeof info === "object" ? info : {};
  const channelId = String(src.channelId || "").trim();
  if (!channelId) {
    return { list, added: false, reason: "Thiếu mã kênh (channelId)" };
  }
  const dup = list.find((c) => c && String(c.channelId) === channelId);
  if (dup) {
    return { list, added: false, reason: `Kênh "${dup.title || channelId}" đã có trong danh sách` };
  }
  if (list.length >= MAX_CHANNELS) {
    return { list, added: false, reason: `Đã đạt giới hạn ${MAX_CHANNELS} kênh` };
  }
  const sub = src.subscriberCount === null || src.subscriberCount === undefined || src.subscriberCount === ""
    ? null
    : Number(src.subscriberCount);
  const rec = {
    channelId,
    title: String(src.title || "").trim(),
    handle: String(src.handle || "").trim(),
    subscriberCount: Number.isFinite(sub) ? sub : null,
    input: String(src.input || "").trim(),
    addedAt: src.addedAt || new Date().toISOString(),
    lastCheckedAt: src.lastCheckedAt || null,
  };
  const next = [...list, rec];
  saveChannels(next);
  return { list: next, added: true, reason: null };
}

/** Xoá một kênh theo channelId. Trả danh sách còn lại (đã lưu). */
export function removeChannel(channelId) {
  const list = loadChannels();
  const id = String(channelId || "").trim();
  const next = list.filter((c) => !c || String(c.channelId) !== id);
  if (next.length !== list.length) saveChannels(next);
  return next;
}

// ---- videos ----

/** Danh sách video đã quét (file thiếu/hỏng -> mảng rỗng). */
export function loadVideos() {
  const raw = readJson(videosFile(), []);
  return Array.isArray(raw) ? raw.filter((v) => v && typeof v === "object") : [];
}

/** Ghi danh sách video. Trả về danh sách đã ghi. */
export function saveVideos(list) {
  const arr = Array.isArray(list) ? list : [];
  writeJson(videosFile(), arr);
  return arr;
}

/** Bỏ các trường có giá trị `undefined` (để không xoá nhầm dữ liệu cũ khi gộp). */
function definedOnly(obj) {
  const out = {};
  for (const key of Object.keys(obj)) {
    if (obj[key] !== undefined) out[key] = obj[key];
  }
  return out;
}

/** Thời điểm quét của video (ms). null = chưa biết. */
function scannedMs(video) {
  const raw = video && typeof video === "object" ? video.scannedAt : null;
  if (!raw) return null;
  const t = Date.parse(raw);
  return Number.isFinite(t) ? t : null;
}

/**
 * Bỏ video quét cách đây hơn 90 ngày và cắt còn 2000 video mới nhất.
 * Hàm thuần: không ghi đĩa. Thứ tự của các video còn lại được giữ nguyên.
 *
 * @param {Array} list - danh sách video
 * @param {number} now - mốc thời gian (ms). Mặc định Date.now()
 */
export function pruneVideos(list, now = Date.now()) {
  const arr = Array.isArray(list) ? list.filter((v) => v && typeof v === "object") : [];
  const base = Number.isFinite(Number(now)) ? Number(now) : Date.now();
  const cutoff = base - VIDEO_MAX_AGE_DAYS * DAY_MS;
  // Video chưa biết lúc quét (thiếu scannedAt) thì giữ lại — không đoán.
  const fresh = arr.filter((v) => {
    const t = scannedMs(v);
    if (t === null) return true;
    return t >= cutoff;
  });
  if (fresh.length <= MAX_VIDEOS) return fresh;
  const newest = [...fresh]
    .sort((a, b) => (scannedMs(b) ?? -Infinity) - (scannedMs(a) ?? -Infinity))
    .slice(0, MAX_VIDEOS);
  // So sánh theo chính object (không so theo videoId) để không lẫn khi thiếu/trùng id.
  const keep = new Set(newest);
  return fresh.filter((v) => keep.has(v));
}

/**
 * Thêm/cập nhật video theo `videoId`.
 * Trường cũ được giữ khi bản mới không có trường đó (ví dụ lần quét sau không gửi `title`).
 * Video MỚI mà không có `scannedAt` thì gán thời điểm lưu làm `scannedAt` (để prune theo tuổi hoạt động được).
 * Trước khi ghi, danh sách được prune (bỏ video > 90 ngày, cắt còn 2000 video mới nhất).
 */
export function upsertVideos(list) {
  const map = new Map();
  for (const v of loadVideos()) {
    const id = v && v.videoId !== null && v.videoId !== undefined && v.videoId !== "" ? String(v.videoId) : null;
    if (id) map.set(id, v);
  }
  for (const v of Array.isArray(list) ? list : []) {
    if (!v || typeof v !== "object") continue;
    const id = v.videoId !== null && v.videoId !== undefined && v.videoId !== "" ? String(v.videoId) : null;
    if (!id) continue;
    const old = map.get(id);
    if (old) {
      map.set(id, { ...old, ...definedOnly(v) });
    } else {
      const rec = definedOnly(v);
      if (!rec.scannedAt) rec.scannedAt = new Date().toISOString();
      map.set(id, rec);
    }
  }
  const pruned = pruneVideos(Array.from(map.values()), Date.now());
  saveVideos(pruned);
  return pruned;
}
