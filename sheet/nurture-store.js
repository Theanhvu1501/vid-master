/**
 * Kho dữ liệu cho menu "Nuôi kênh" (spec §6.1).
 *
 * Năm file JSON trong thư mục dữ liệu `.channel-nurture/`:
 *   - settings.json : cấu hình chạy (số luồng, ngân sách like/comment, adapter bình luận)
 *   - profiles.json : một bản ghi cho mỗi GPM profile (nguồn video, kết quả lần chạy gần nhất)
 *   - runs.json     : lịch sử 50 lần chạy gần nhất (dùng tính ngân sách theo ngày)
 *   - daily.json    : số like/bình luận mỗi profile đã làm theo từng ngày (ngân sách ngày; không bị cắt như runs.json)
 *   - comments.json : các bình luận đã đăng (để xem lại, và để không bình luận hai lần dưới một video)
 *
 * Thư mục dữ liệu: `.channel-nurture/` (env NURTURE_DATA_DIR để test).
 * Module này chỉ đọc/ghi đĩa, không gọi mạng.
 */

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { createRequire } from "node:module";
import { normalizeAuto } from "./nurture-schedule.js";
import { normalizeGroupSources } from "./nurture-groups.js";

// Lịch sử chạy chỉ giữ 50 lần gần nhất (spec §6.1).
export const MAX_RUNS = 50;
// Lịch sử bình luận giữ 2000 câu gần nhất.
export const MAX_COMMENTS = 2000;

/** Cấu hình mặc định (spec §6.1). */
export const DEFAULT_NURTURE_SETTINGS = {
  concurrency: 2,
  videosPerRun: 5,
  watchMinSec: 45,
  watchMaxSec: 120,
  skipAds: true,
  seekChance: 0.3,
  suggestedChance: 0.2,
  likeRate: 0.2,
  dislikeRate: 0,
  commentRate: 0.1,
  maxLikesPerRun: 3,
  maxCommentsPerRun: 1,
  maxLikesPerDay: 10,
  maxCommentsPerDay: 3,
  maxSuggestedPerRun: 1,
  // Profile mới thêm vào Nuôi kênh chỉ xem và like trong N ngày đầu, sau đó mới bình luận (0 = bình luận ngay).
  commentAfterDays: 3,
  keepBrowserOpen: false,
  // Tự chạy theo lịch (sheet/nurture-schedule.js): mỗi profile có nguồn chạy N lần mỗi ngày trong khung giờ, giờ cụ thể rải ngẫu nhiên.
  autoRun: false,
  autoRunsPerDay: 1,
  autoStartHour: 8,
  autoEndHour: 23,
  // Nguồn video mặc định theo nhóm GPM: { [groupId]: { channels:[], keywords:[] } } (sheet/nurture-groups.js).
  groupSources: {},
  // Bình luận do AI viết theo nội dung video (nguồn AI ở Cài đặt chung). Tắt thì quay về cách bấm câu gợi ý (commentAdapter).
  aiComment: true,
  gpmHost: "127.0.0.1:19995",
  commentAdapter: {
    enabled: false,
    openSelector: "",
    suggestionSelector: "",
    sendSelector: "",
    waitMs: 4000,
  },
};

// ---- thư mục dữ liệu ----

// Lấy electron app nếu chạy trong main process (dynamic require để không throw khi chạy trong plain Node).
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
 * Thư mục lưu data. Env NURTURE_DATA_DIR override cho tests.
 * Tính lại mỗi lần gọi (lazy) để test đổi env giữa chừng vẫn đúng.
 */
export function getDataDir() {
  const override = process.env.NURTURE_DATA_DIR;
  let dir;
  if (override) {
    dir = path.resolve(override);
  } else {
    let base = process.cwd();
    const electronApp = getElectronApp();
    if (electronApp) {
      base = electronApp.isPackaged ? electronApp.getPath("userData") : process.cwd();
    }
    dir = path.join(base, ".channel-nurture");
  }
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  return dir;
}

const settingsFile = () => path.join(getDataDir(), "settings.json");
const profilesFile = () => path.join(getDataDir(), "profiles.json");
const runsFile = () => path.join(getDataDir(), "runs.json");
const dailyFile = () => path.join(getDataDir(), "daily.json");
const aiHealthFile = () => path.join(getDataDir(), "ai-health.json");
const commentsFile = () => path.join(getDataDir(), "comments.json");

// ---- đọc/ghi JSON ----

/** Đọc file JSON. File thiếu/hỏng thì trả về `fallback` (không ném lỗi ra ngoài). */
function readJson(file, fallback) {
  try {
    if (!fs.existsSync(file)) return fallback;
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (e) {
    console.error(`nurture-store: đọc ${path.basename(file)} lỗi, dùng giá trị mặc định:`, e && e.message);
    return fallback;
  }
}

/** Ghi file JSON (đè). */
function writeJson(file, value) {
  fs.writeFileSync(file, JSON.stringify(value, null, 2), "utf8");
}

// ---- helpers ----

/** Số hợp lệ trong khoảng [min, max]; sai kiểu thì lấy `fallback`. */
function numIn(v, fallback, { min = -Infinity, max = Infinity, integer = false } = {}) {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  let x = integer ? Math.floor(n) : n;
  if (x < min) x = min;
  if (x > max) x = max;
  return x;
}

/** Bỏ các trường có giá trị `undefined` (để không xoá nhầm dữ liệu cũ khi gộp). */
function definedOnly(obj) {
  const out = {};
  for (const key of Object.keys(obj)) {
    if (obj[key] !== undefined) out[key] = obj[key];
  }
  return out;
}

/** Bộ đếm là số nguyên >= 0 (thiếu/sai thì 0). */
function count(v) {
  const n = Math.floor(Number(v));
  if (!Number.isFinite(n) || n < 0) return 0;
  return n;
}

// ---- settings ----

/**
 * Chuẩn hóa settings: bù trường thiếu bằng mặc định, ép kiểu số về khoảng hợp lý.
 * - `concurrency` kẹp trong 1..10.
 * - Tỉ lệ (seek/suggested/like/dislike/comment) kẹp trong 0..1.
 * - Ngân sách (maxLikes..., maxComments..., maxSuggested...) là số nguyên >= 0.
 * Không mutate input và không chia sẻ object lồng với DEFAULT_NURTURE_SETTINGS.
 */
export function normalizeSettings(settings) {
  const s = settings && typeof settings === "object" ? settings : {};
  const d = DEFAULT_NURTURE_SETTINGS;
  const auto = normalizeAuto(s);
  const ca = s.commentAdapter && typeof s.commentAdapter === "object" ? s.commentAdapter : {};
  const watchMinSec = numIn(s.watchMinSec, d.watchMinSec, { min: 0, max: 3600, integer: true });
  const watchMaxSec = Math.max(
    watchMinSec,
    numIn(s.watchMaxSec, d.watchMaxSec, { min: 0, max: 3600, integer: true })
  );
  return {
    concurrency: numIn(s.concurrency, d.concurrency, { min: 1, max: 10, integer: true }),
    videosPerRun: numIn(s.videosPerRun, d.videosPerRun, { min: 1, max: 100, integer: true }),
    watchMinSec,
    watchMaxSec,
    skipAds: s.skipAds !== false,
    seekChance: numIn(s.seekChance, d.seekChance, { min: 0, max: 1 }),
    suggestedChance: numIn(s.suggestedChance, d.suggestedChance, { min: 0, max: 1 }),
    likeRate: numIn(s.likeRate, d.likeRate, { min: 0, max: 1 }),
    dislikeRate: numIn(s.dislikeRate, d.dislikeRate, { min: 0, max: 1 }),
    commentRate: numIn(s.commentRate, d.commentRate, { min: 0, max: 1 }),
    maxLikesPerRun: numIn(s.maxLikesPerRun, d.maxLikesPerRun, { min: 0, integer: true }),
    maxCommentsPerRun: numIn(s.maxCommentsPerRun, d.maxCommentsPerRun, { min: 0, integer: true }),
    maxLikesPerDay: numIn(s.maxLikesPerDay, d.maxLikesPerDay, { min: 0, integer: true }),
    maxCommentsPerDay: numIn(s.maxCommentsPerDay, d.maxCommentsPerDay, { min: 0, integer: true }),
    maxSuggestedPerRun: numIn(s.maxSuggestedPerRun, d.maxSuggestedPerRun, { min: 0, integer: true }),
    commentAfterDays: numIn(s.commentAfterDays, d.commentAfterDays, { min: 0, max: 365, integer: true }),
    keepBrowserOpen: s.keepBrowserOpen === true,
    autoRun: auto.enabled,
    autoRunsPerDay: auto.runsPerDay,
    autoStartHour: auto.startHour,
    autoEndHour: auto.endHour,
    groupSources: normalizeGroupSources(s.groupSources),
    aiComment: s.aiComment !== false,
    gpmHost: typeof s.gpmHost === "string" && s.gpmHost.trim() ? s.gpmHost.trim() : d.gpmHost,
    commentAdapter: {
      enabled: ca.enabled === true,
      openSelector: typeof ca.openSelector === "string" ? ca.openSelector : d.commentAdapter.openSelector,
      suggestionSelector: typeof ca.suggestionSelector === "string" ? ca.suggestionSelector : d.commentAdapter.suggestionSelector,
      sendSelector: typeof ca.sendSelector === "string" ? ca.sendSelector : d.commentAdapter.sendSelector,
      waitMs: numIn(ca.waitMs, d.commentAdapter.waitMs, { min: 0, max: 120000, integer: true }),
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
 * `commentAdapter` được gộp sâu (giữ các selector không nhắc tới).
 */
export function saveSettings(patch) {
  const current = loadSettings();
  const p = patch && typeof patch === "object" ? patch : {};
  const merged = { ...current, ...p };
  merged.commentAdapter = {
    ...current.commentAdapter,
    ...(p.commentAdapter && typeof p.commentAdapter === "object" ? p.commentAdapter : {}),
  };
  const next = normalizeSettings(merged);
  writeJson(settingsFile(), next);
  return next;
}

// ---- profiles ----

/** Danh sách profile nuôi kênh (file thiếu/hỏng -> mảng rỗng). */
export function loadProfiles() {
  const raw = readJson(profilesFile(), []);
  return Array.isArray(raw) ? raw.filter((p) => p && typeof p === "object") : [];
}

/** Ghi danh sách profile. Trả về danh sách đã ghi. */
export function saveProfiles(list) {
  const arr = Array.isArray(list) ? list.filter((p) => p && typeof p === "object") : [];
  writeJson(profilesFile(), arr);
  return arr;
}

/**
 * Thêm/cập nhật một profile, khoá theo `gpmProfileId` (mỗi GPM profile chỉ có một bản ghi).
 * Trả `{ profile, profiles }`:
 *   - profile  : bản ghi vừa lưu.
 *   - profiles : toàn bộ danh sách sau khi lưu.
 * Profile mới tự sinh `id` (uuid) và `createdAt`; khi cập nhật thì giữ nguyên `id`/`createdAt`
 * và các trường không được nhắc tới.
 */
export function upsertProfile(profile) {
  const src = profile && typeof profile === "object" ? profile : {};
  const gpmProfileId = String(src.gpmProfileId || "").trim();
  const profiles = loadProfiles();
  const now = new Date().toISOString();

  // Khoá theo gpmProfileId; nếu không có gpmProfileId thì thử khoá theo id của bản ghi cũ.
  const idx = gpmProfileId
    ? profiles.findIndex((p) => String(p.gpmProfileId || "").trim() === gpmProfileId)
    : src.id
      ? profiles.findIndex((p) => String(p.id || "") === String(src.id))
      : -1;

  if (idx >= 0) {
    const old = profiles[idx];
    const merged = {
      ...old,
      ...definedOnly(src),
      id: old.id,
      gpmProfileId: old.gpmProfileId,
      createdAt: old.createdAt || src.createdAt || now,
    };
    if (merged.source !== undefined && (merged.source === null || typeof merged.source !== "object")) {
      merged.source = {};
    }
    profiles[idx] = merged;
    saveProfiles(profiles);
    return { profile: merged, profiles };
  }

  const rec = {
    id: src.id || crypto.randomUUID(),
    gpmProfileId,
    name: String(src.name || "").trim(),
    groupId: src.groupId === undefined ? null : src.groupId,
    source: src.source && typeof src.source === "object" ? src.source : {},
    sourceFromGroup: src.sourceFromGroup === true,
    createdAt: src.createdAt || now,
    lastRunAt: src.lastRunAt || null,
    lastResult: src.lastResult || null,
  };
  const next = [...profiles, rec];
  saveProfiles(next);
  return { profile: rec, profiles: next };
}

/**
 * Xoá một profile theo `id` (uuid của bản ghi nuôi kênh; cũng chấp nhận `gpmProfileId`).
 * Trả về danh sách còn lại (đã lưu).
 */
export function removeProfile(id) {
  const profiles = loadProfiles();
  const target = String(id === undefined || id === null ? "" : id).trim();
  const next = profiles.filter(
    (p) => String(p.id || "") !== target && String(p.gpmProfileId || "") !== target
  );
  if (next.length !== profiles.length) saveProfiles(next);
  return next;
}

// ---- runs ----

/** Lịch sử chạy (file thiếu/hỏng -> mảng rỗng). */
export function loadRuns() {
  const raw = readJson(runsFile(), []);
  return Array.isArray(raw) ? raw.filter((r) => r && typeof r === "object") : [];
}

/** Ghi danh sách lần chạy. Trả về danh sách đã ghi. */
export function saveRuns(list) {
  const arr = Array.isArray(list) ? list.filter((r) => r && typeof r === "object") : [];
  writeJson(runsFile(), arr);
  return arr;
}

/**
 * Ghi thêm một lần chạy vào lịch sử (mới nhất nối đuôi) và chỉ giữ 50 lần gần nhất.
 * Bộ đếm thiếu/sai thì coi như 0; `at` thiếu thì lấy thời điểm hiện tại.
 * Trả về danh sách lần chạy sau khi ghi.
 */
export function appendRun(run) {
  const src = run && typeof run === "object" ? run : {};
  const rec = {
    ...src,
    at: typeof src.at === "string" && src.at ? src.at : new Date().toISOString(),
    profileId: src.profileId === undefined ? null : src.profileId,
    gpmProfileId: src.gpmProfileId === undefined ? null : src.gpmProfileId,
    watched: count(src.watched),
    liked: count(src.liked),
    disliked: count(src.disliked),
    commented: count(src.commented),
    errors: Array.isArray(src.errors) ? src.errors : [],
  };
  const next = [...loadRuns(), rec].slice(-MAX_RUNS);
  saveRuns(next);
  // Sổ ngày ghi riêng: runs.json chỉ giữ 50 lần chạy của MỌI profile nên không đủ để đếm ngân sách khi chạy nhiều profile.
  // Chỉ lượt chạy trọn (có xem video, không lỗi, không bị dừng) mới tính là "đã chạy" trong ngày; like/bình luận thì luôn cộng.
  try { addDaily(rec.profileId, { liked: rec.liked, commented: rec.commented, runs: rec.watched > 0 && !rec.errors.length && !rec.stopped ? 1 : 0 }, rec.at); } catch (e) { console.error("nurture-store: ghi sổ ngày lỗi:", e && e.message); }
  return next;
}

/**
 * Ngày `YYYY-MM-DD` theo GIỜ MÁY (không phải UTC) của một thời điểm (Date, số ms, hoặc chuỗi ISO).
 * Ngân sách "mỗi ngày" phải sang ngày mới lúc nửa đêm ở chỗ người dùng, không phải 7 giờ sáng giờ Việt Nam.
 */
export function dayKeyOf(when = Date.now()) {
  const d = when instanceof Date ? when : new Date(when);
  if (Number.isNaN(d.getTime())) return String(when || "").slice(0, 10);
  const p = (n) => String(n).padStart(2, "0");
  return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate());
}

// Sổ ngày giữ 14 ngày gần nhất.
const DAILY_KEEP_DAYS = 14;

function loadDaily() {
  const raw = readJson(dailyFile(), {});
  return raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
}

/** Cộng số like/bình luận một profile vừa làm vào sổ của ngày chứa `at`. */
export function addDaily(profileId, { liked = 0, commented = 0, runs = 0 } = {}, at = Date.now()) {
  const pid = String(profileId === undefined || profileId === null ? "" : profileId).trim();
  if (!pid || (!count(liked) && !count(commented) && !count(runs))) return;
  const all = loadDaily(), day = dayKeyOf(at);
  const dayRec = all[day] && typeof all[day] === "object" ? all[day] : (all[day] = {});
  const cur = dayRec[pid] && typeof dayRec[pid] === "object" ? dayRec[pid] : {};
  dayRec[pid] = { runs: count(cur.runs) + count(runs), liked: count(cur.liked) + count(liked), commented: count(cur.commented) + count(commented) };
  const keep = Object.keys(all).sort().slice(-DAILY_KEEP_DAYS);
  writeJson(dailyFile(), Object.fromEntries(keep.map((k) => [k, all[k]])));
}

/** Sổ của một ngày: { [profileId]: { runs, liked, commented } }. */
export function dailyRecord(dayKey = dayKeyOf()) {
  const rec = loadDaily()[String(dayKey || "").slice(0, 10)];
  return rec && typeof rec === "object" ? rec : {};
}

/**
 * Số like/bình luận một profile đã làm trong ngày `dayKey` — nguồn tính ngân sách ngày.
 * Lấy số lớn hơn giữa sổ ngày và runs.json, để những lần chạy có trước khi có sổ ngày vẫn được tính.
 * @returns {{ liked: number, commented: number }}
 */
export function budgetUsed(profileId, dayKey) {
  const pid = String(profileId === undefined || profileId === null ? "" : profileId).trim();
  const fromRuns = totalsForDay(loadRuns(), pid, dayKey);
  const rec = (loadDaily()[String(dayKey || "").slice(0, 10)] || {})[pid] || {};
  return { liked: Math.max(fromRuns.liked, count(rec.liked)), commented: Math.max(fromRuns.commented, count(rec.commented)) };
}

/**
 * Tổng số like/comment của một profile trong một ngày, tính từ danh sách lần chạy.
 * Ngày lấy theo giờ máy (`dayKeyOf(at)`), so khớp `profileId`.
 *
 * @param {Array} runs - danh sách lần chạy (thường là kết quả `loadRuns()`)
 * @param {string} profileId - id profile cần tính
 * @param {string} dayKey - ngày dạng "YYYY-MM-DD"
 * @returns {{ liked: number, commented: number }}
 */
export function totalsForDay(runs, profileId, dayKey) {
  const pid = String(profileId === undefined || profileId === null ? "" : profileId).trim();
  const day = String(dayKey === undefined || dayKey === null ? "" : dayKey).slice(0, 10);
  if (!pid || !day) return { liked: 0, commented: 0 };
  let liked = 0;
  let commented = 0;
  for (const r of Array.isArray(runs) ? runs : []) {
    if (!r || typeof r !== "object") continue;
    if (String(r.profileId === undefined || r.profileId === null ? "" : r.profileId).trim() !== pid) continue;
    if (dayKeyOf(r.at) !== day) continue;
    liked += count(r.liked);
    commented += count(r.commented);
  }
  return { liked, commented };
}

// ---- comments ----

/** Các bình luận đã đăng, cũ trước mới sau (file thiếu/hỏng -> mảng rỗng). */
export function loadComments() {
  const raw = readJson(commentsFile(), []);
  return Array.isArray(raw) ? raw.filter((c) => c && typeof c === "object") : [];
}

/**
 * Ghi thêm một bình luận vừa đăng; chỉ giữ MAX_COMMENTS câu gần nhất. Trả về bản ghi đã lưu.
 * @param {{profileId?:string, gpmProfileId?:string, profileName?:string, videoId?:string, title?:string, channel?:string, text?:string, style?:string, commentId?:string, confirmed?:boolean, at?:string}} comment
 */
export function appendComment(comment) {
  const src = comment && typeof comment === "object" ? comment : {};
  const str = (v, n) => String(v === undefined || v === null ? "" : v).slice(0, n);
  const rec = {
    at: typeof src.at === "string" && src.at ? src.at : new Date().toISOString(),
    profileId: str(src.profileId, 80),
    gpmProfileId: str(src.gpmProfileId, 80),
    profileName: str(src.profileName, 120),
    videoId: str(src.videoId, 20),
    title: str(src.title, 300),
    channel: str(src.channel, 120),
    text: str(src.text, 500),
    style: str(src.style, 40),
    // id bình luận trên YouTube (mở bằng link ...&lc=<id>) và việc đã thấy nó hiện ra ngay sau khi gửi hay chưa
    commentId: str(src.commentId, 80),
    confirmed: src.confirmed === true,
  };
  writeJson(commentsFile(), [...loadComments(), rec].slice(-MAX_COMMENTS));
  return rec;
}

/** Id các video đã có profile của mình bình luận. */
export function commentedVideoIds() {
  return [...new Set(loadComments().map((c) => String(c.videoId || "")).filter(Boolean))];
}

// ---- sức khỏe nguồn AI ----

/** Tình trạng nguồn AI viết bình luận: số lần hỏng liên tiếp và lý do gần nhất. */
export function loadAiHealth() {
  const r = readJson(aiHealthFile(), {});
  const o = r && typeof r === "object" ? r : {};
  return { failStreak: count(o.failStreak), lastError: String(o.lastError || ""), lastErrorAt: String(o.lastErrorAt || ""), lastOkAt: String(o.lastOkAt || "") };
}

/**
 * Ghi kết quả một lần nhờ AI viết bình luận. Chỉ tính là "hỏng" khi NGUỒN AI có vấn đề (chưa cấu hình, chưa đăng nhập,
 * hết hạn mức, lỗi mạng) — AI viết ra câu bị bộ lọc loại thì nguồn vẫn sống, không tính.
 */
export function noteAiResult({ ok, fault, message } = {}, at = new Date().toISOString()) {
  const h = loadAiHealth();
  if (ok) { h.failStreak = 0; h.lastOkAt = at; }
  else if (fault) { h.failStreak += 1; h.lastError = String(message || "").slice(0, 300); h.lastErrorAt = at; }
  else return h;
  writeJson(aiHealthFile(), h);
  return h;
}
