/**
 * Lưu trữ dữ liệu trend research.
 * Dùng JSON file để đơn giản, sau có thể chuyển SQLite nếu cần.
 */

import fs from "fs";
import path from "path";
import crypto from "crypto";
import { outlierRatio, computeVelocity } from "./trend-metrics.js";
import { matchesRule, hasConditions, defaultRules } from "./trend-rules.js";
import { usesFixedHours, nextScanByHours, normalizeScheduleFields, autoScanEnabled } from "./trend-schedule.js";

// Lấy electron app nếu chạy trong main process.
// Dùng dynamic import trong function để không throw khi chạy trong plain Node (tests).
let _electronApp = null;
let _electronChecked = false;

function getElectronApp() {
  if (_electronChecked) return _electronApp;
  _electronChecked = true;
  try {
    // Chỉ kiểm tra khi chạy trong Electron (process.versions.electron tồn tại)
    if (process.versions && process.versions.electron) {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      _electronApp = require("electron").app;
    }
  } catch {
    // Không phải electron environment hoặc không require được
  }
  return _electronApp;
}

// Thư mục lưu data. Env TREND_DATA_DIR override cho tests.
function getDataDir() {
  // Cho phép test override bằng env
  if (process.env.TREND_DATA_DIR) {
    const dir = process.env.TREND_DATA_DIR;
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    return dir;
  }

  let base = process.cwd();
  const electronApp = getElectronApp();
  if (electronApp) {
    base = electronApp.isPackaged ? electronApp.getPath("userData") : process.cwd();
  }
  const dir = path.join(base, ".trend-research");
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  return dir;
}

// ============================================================================
// PROFILES - Các profile dùng để research
// ============================================================================

const PROFILES_FILE = () => path.join(getDataDir(), "profiles.json");

/**
 * Profile structure:
 * {
 *   id: string,           // UUID
 *   name: string,         // Tên hiển thị
 *   gpmProfileId: string, // ID profile trong GPM
 *   country: string,      // Mã quốc gia (US, VN, JP...)
 *   proxy: string,        // Proxy (optional)
 *   apiKey: string,       // YouTube Data API v3 key (encrypted)
 *   scansPerDay: number,  // Số lần quét mỗi ngày
 *   categories: string[], // Danh mục quan tâm (optional filter)
 *   createdAt: string,
 *   lastScanAt: string,
 * }
 */

export function loadProfiles() {
  try {
    if (fs.existsSync(PROFILES_FILE())) {
      return JSON.parse(fs.readFileSync(PROFILES_FILE(), "utf8"));
    }
  } catch (e) {
    console.error("loadProfiles error:", e);
  }
  return [];
}

export function saveProfiles(profiles) {
  fs.writeFileSync(PROFILES_FILE(), JSON.stringify(profiles, null, 2));
}

export function addProfile(profile) {
  const profiles = loadProfiles();
  profiles.push({
    ...normalizeScheduleFields(profile),
    id: profile.id || crypto.randomUUID(),
    createdAt: new Date().toISOString(),
    lastScanAt: null,
  });
  saveProfiles(profiles);
  return profiles[profiles.length - 1];
}

export function updateProfile(id, updates) {
  const profiles = loadProfiles();
  const idx = profiles.findIndex((p) => p.id === id);
  if (idx >= 0) {
    profiles[idx] = { ...profiles[idx], ...normalizeScheduleFields(updates) };
    saveProfiles(profiles);
    return profiles[idx];
  }
  return null;
}

// ---- Kênh đối thủ đang theo dõi của từng profile ----
function watchFile(profileId) {
  if (!/^[\w-]{1,80}$/.test(String(profileId))) throw new Error("Profile ID không hợp lệ");
  return path.join(getDataDir(), `watch-${profileId}.json`);
}
export function loadWatch(profileId) {
  try {
    const f = watchFile(profileId);
    if (!fs.existsSync(f)) return [];
    const v = JSON.parse(fs.readFileSync(f, "utf8"));
    return Array.isArray(v) ? v : [];
  } catch { return []; }
}
export function saveWatch(profileId, list) {
  fs.writeFileSync(watchFile(profileId), JSON.stringify(Array.isArray(list) ? list : [], null, 2));
}

/** File lưu bộ đếm hạn mức YouTube API (nằm cùng thư mục dữ liệu trend, không chứa key gốc). */
export function quotaFilePath() { return path.join(getDataDir(), "yt-quota.json"); }

// ---- Lịch sử phân tích AI của từng profile (để xem lại sau) ----
const MAX_ANALYSES = 30;
const MAX_INSIGHTS_CHARS = 30000;
const SAFE_ID = /^[\w-]{1,80}$/;
function analysesFile(profileId) {
  if (!SAFE_ID.test(String(profileId))) throw new Error("Profile ID không hợp lệ");
  return path.join(getDataDir(), `analyses-${profileId}.json`);
}

/** Các lần phân tích đã lưu, mới nhất trước. File hỏng/không có thì trả mảng rỗng. */
export function loadAnalyses(profileId) {
  try {
    const f = analysesFile(profileId);
    if (!fs.existsSync(f)) return [];
    const v = JSON.parse(fs.readFileSync(f, "utf8"));
    return Array.isArray(v) ? v : [];
  } catch { return []; }
}

/** Lưu một lần phân tích. Giữ tối đa 30 lần gần nhất. Trả bản ghi vừa lưu. */
export function addAnalysis(profileId, { scopeLabel = "", basis = null, insights = "" } = {}) {
  const text = String(insights || "").slice(0, MAX_INSIGHTS_CHARS);
  if (!text.trim()) throw new Error("Kết quả phân tích rỗng");
  const rec = { id: crypto.randomUUID(), createdAt: new Date().toISOString(), scopeLabel: String(scopeLabel || "").slice(0, 80), basis: basis && typeof basis === "object" ? basis : null, insights: text };
  const list = [rec, ...loadAnalyses(profileId)].slice(0, MAX_ANALYSES);
  fs.writeFileSync(analysesFile(profileId), JSON.stringify(list, null, 2));
  return rec;
}

/** Xóa một lần phân tích. Trả true nếu có xóa. */
export function deleteAnalysis(profileId, analysisId) {
  const list = loadAnalyses(profileId);
  const next = list.filter((a) => a.id !== analysisId);
  if (next.length === list.length) return false;
  fs.writeFileSync(analysesFile(profileId), JSON.stringify(next, null, 2));
  return true;
}

export function deleteProfile(id) {
  const profiles = loadProfiles();
  const filtered = profiles.filter((p) => p.id !== id);
  saveProfiles(filtered);
  // Xóa luôn data videos của profile này
  const videosFile = path.join(getDataDir(), `videos-${id}.json`);
  if (fs.existsSync(videosFile)) fs.unlinkSync(videosFile);
  try { const af = analysesFile(id); if (fs.existsSync(af)) fs.unlinkSync(af); } catch { /* id lạ thì không có file phân tích */ }
  try { const wf = watchFile(id); if (fs.existsSync(wf)) fs.unlinkSync(wf); } catch { /* id lạ thì không có danh sách theo dõi */ }
}

/**
 * Gắn bộ rule mặc định cho profile CHƯA TỪNG có trường rules (profile mới hoặc tạo từ trước khi có tính năng rule).
 * Đã có trường rules (kể cả mảng rỗng do người dùng xóa hết) thì giữ nguyên: không tự thêm lại thứ người dùng đã xóa.
 * Trả true nếu có gắn.
 */
export function ensureDefaultRules(profileId) {
  const profiles = loadProfiles();
  const idx = profiles.findIndex((p) => p.id === profileId);
  if (idx < 0 || Array.isArray(profiles[idx].rules)) return false;
  profiles[idx] = { ...profiles[idx], rules: defaultRules() };
  saveProfiles(profiles);
  return true;
}

/** Gắn rule mặc định cho mọi profile chưa có. Trả số profile được gắn. */
export function ensureDefaultRulesForAll() {
  return loadProfiles().filter((p) => ensureDefaultRules(p.id)).length;
}

// Key YouTube dùng chung (sheet/shared-settings.js gắn vào lúc nạp). Profile không có key riêng thì dùng key này.
let fallbackApiKey = () => "";
export function setFallbackApiKey(fn) { fallbackApiKey = typeof fn === "function" ? fn : () => ""; }
function sharedKey() { try { return String(fallbackApiKey() || "").trim(); } catch { return ""; } }

/**
 * Profile theo id. Profile không có key riêng được điền key chung vào `apiKey` (và `usesSharedKey: true`)
 * để mọi chỗ đọc `profile.apiKey` chạy được. Bản trên đĩa KHÔNG bị đổi: updateProfile tự nạp lại danh sách.
 */
export function getProfile(id) {
  const p = loadProfiles().find((x) => x.id === id);
  if (!p || p.apiKey) return p;
  const key = sharedKey();
  return key ? { ...p, apiKey: key, usesSharedKey: true } : p;
}

/**
 * Convert a profile to a "public" version safe to send to the renderer.
 * Strips apiKey and seenHotIds, adds hasApiKey boolean.
 * Returns null if input is null/undefined.
 * Does not mutate the input.
 *
 * @param {object|null} profile - Full profile object from store
 * @returns {object|null} Public profile without secrets, or null
 */
export function toPublicProfile(profile) {
  if (!profile) return null;
  const { apiKey, seenHotIds, usesSharedKey, ...rest } = profile;
  const own = !!apiKey && !usesSharedKey;
  return {
    ...rest,
    hasApiKey: own || !!sharedKey(),
    hasOwnApiKey: own,
  };
}

// ============================================================================
// VIDEOS - Video thu thập được từ mỗi profile
// ============================================================================

/**
 * Video structure:
 * {
 *   videoId: string,
 *   title: string,
 *   channelId: string,
 *   channelTitle: string,
 *   thumbnail: string,       // URL thumbnail
 *   publishedAt: string,     // ISO date
 *   categoryId: string,
 *
 *   // Stats (từ API)
 *   viewCount: number,
 *   likeCount: number,
 *   commentCount: number,
 *   subscriberCount: number, // Của channel
 *
 *   // Computed
 *   potentialScore: number,  // Điểm tiềm năng
 *   viewSubRatio: number,    // view / sub
 *   viewsPerDay: number,     // view / số ngày từ khi đăng
 *
 *   // Metadata
 *   collectedAt: string,     // Lần đầu thu thập
 *   updatedAt: string,       // Lần cập nhật cuối
 *   sourceType: string,      // "homepage" | "trending" | "search"
 * }
 */

function getVideosFile(profileId) {
  return path.join(getDataDir(), `videos-${profileId}.json`);
}

export function loadVideos(profileId) {
  try {
    const file = getVideosFile(profileId);
    if (fs.existsSync(file)) {
      return JSON.parse(fs.readFileSync(file, "utf8"));
    }
  } catch (e) {
    console.error("loadVideos error:", e);
  }
  return [];
}

export function saveVideos(profileId, videos) {
  fs.writeFileSync(getVideosFile(profileId), JSON.stringify(videos, null, 2));
}

// Nguồn "được YouTube đề xuất cho kênh trắng": trang chủ và cột gợi ý bên phải. Chỉ các nguồn này mới tính "số lần xuất hiện".
const RECOMMENDED_SOURCES = new Set(["homepage", "suggested"]);
const HISTORY_MIN_GAP_MS = 30 * 60 * 1000;
const MAX_HISTORY = 40;
const MAX_SEEN_DAYS = 60;

/** Thêm 1 điểm đo view. Hai lần đo cách nhau dưới 30 phút thì ghi đè điểm cuối (quét dồn dập không làm lịch sử toàn điểm trùng, tốc độ tăng không bị nhiễu). */
export function pushViewHistory(history, at, views) {
  const h = Array.isArray(history) ? history.slice() : [];
  const last = h[h.length - 1];
  if (last && new Date(at).getTime() - new Date(last.at).getTime() < HISTORY_MIN_GAP_MS) h[h.length - 1] = { at, views };
  else h.push({ at, views });
  return h.slice(-MAX_HISTORY);
}

/**
 * Thêm hoặc cập nhật video. Nếu videoId đã tồn tại thì cập nhật số liệu, giữ ngày thu thập đầu tiên.
 * Mỗi video theo dõi thêm: seenCount (số lần YouTube đề xuất, cộng dồn qua mọi lần quét), seenDays (những ngày nào thấy),
 * velocity (view/giờ), outlierRatio (cao gấp mấy lần mức thường ngày của kênh). v.seenCount là số lần thấy TRONG lần quét này (mặc định 1).
 */
export function upsertVideos(profileId, newVideos) {
  const existing = loadVideos(profileId);
  const map = new Map(existing.map((v) => [v.videoId, v]));

  const now = new Date().toISOString();
  const today = now.slice(0, 10);
  for (const v of newVideos) {
    const old = map.get(v.videoId);
    // countSeen:false = chỉ làm mới số liệu (không phải lần được đề xuất mới) nên không cộng seenCount
    const rec = RECOMMENDED_SOURCES.has(v.sourceType) && v.countSeen !== false;
    const seenNow = rec ? Math.max(1, Math.floor(Number(v.seenCount)) || 1) : 0;
    const base = old ? { ...old, ...v, collectedAt: old.collectedAt, updatedAt: now } : { ...v, collectedAt: now, updatedAt: now };

    base.viewHistory = pushViewHistory(old && old.viewHistory, now, v.viewCount);
    base.seenCount = (old && old.seenCount || 0) + seenNow;
    base.seenDays = (old && Array.isArray(old.seenDays) ? old.seenDays : []).slice();
    if (rec) {
      if (!base.seenDays.includes(today)) base.seenDays.push(today);
      base.lastSeenAt = now;
    }
    base.seenDays = base.seenDays.slice(-MAX_SEEN_DAYS);
    base.baselineViews = v.baselineViews ?? (old && old.baselineViews) ?? null;
    base.baselineN = v.baselineN ?? (old && old.baselineN) ?? null;
    base.outlierRatio = outlierRatio(base.viewCount, base.baselineViews);
    base.velocity = computeVelocity(base.viewHistory);
    delete base.countSeen;
    map.set(v.videoId, base);
  }

  const all = Array.from(map.values());
  saveVideos(profileId, all);
  return all;
}

// ============================================================================
// QUERY & ANALYSIS
// ============================================================================

// ---- Chủ đề: thống kê theo TAG và từ khóa trong tiêu đề của chính các video đã thu thập (không theo thể loại YouTube) ----
const STOP = new Set(("the a an and or of to in on at for with from by is are was were be been it its this that these those my your our his her their " +
  "i you he she we they me him them as but not no so if then than too very just about into over after before when what who why how all one two " +
  "full part new video videos official youtube shorts story stories").split(" "));

/** Các "thuật ngữ" mô tả chủ đề của 1 video: ưu tiên tag; thiếu tag thì lấy từ trong tiêu đề. Đã chuẩn hóa chữ thường, không trùng. */
export function videoTerms(v) {
  const out = new Set();
  for (const t of Array.isArray(v?.tags) ? v.tags : []) {
    const x = String(t || "").toLowerCase().replace(/\s+/g, " ").trim();
    if (x.length >= 3 && x.length <= 40) out.add(x);
  }
  if (out.size < 3) {
    const words = String(v?.title || "").toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, " ").split(/\s+/)
      .filter((w) => w.length >= 4 && !STOP.has(w) && !/^\d+$/.test(w));
    for (const w of words) out.add(w);
  }
  return [...out];
}

/** Gom chủ đề nổi bật từ danh sách video: [{ topic, count, avgScore }], nhiều video nhất trước. Bỏ chủ đề chỉ có 1 video khi đủ dữ liệu. */
export function topicsFromVideos(videos, { limit = 15 } = {}) {
  const map = new Map();
  for (const v of videos || []) {
    for (const t of videoTerms(v)) {
      const e = map.get(t) || { topic: t, count: 0, totalScore: 0 };
      e.count++; e.totalScore += v.potentialScore || 0; map.set(t, e);
    }
  }
  let list = [...map.values()];
  if ((videos || []).length >= 10) list = list.filter((e) => e.count >= 2);
  return list.map((e) => ({ topic: e.topic, count: e.count, avgScore: Math.round((e.totalScore / e.count) * 100) / 100 }))
    .sort((a, b) => b.count - a.count || b.avgScore - a.avgScore || a.topic.localeCompare(b.topic)).slice(0, limit);
}

/** Thống kê chủ đề của 1 profile theo bộ lọc (bỏ lọc "topic" để chip chủ đề không tự thu hẹp chính nó). */
export function analyzeTopics(profileId, filters = {}) {
  const { topic, ...rest } = filters;
  return topicsFromVideos(queryVideos(profileId, { ...rest, limit: 1000 }));
}

/**
 * Lọc video theo tiêu chí
 */
export function queryVideos(profileId, filters = {}) {
  let videos = loadVideos(profileId);

  const {
    timeRange = "7d",      // "24h" | "48h" | "7d" | "30d" | "all"
    maxSubs = null,        // Lọc kênh < X subscribers
    minViews = null,       // Lọc video >= X views
    categoryId = null,     // Lọc theo category
    topic = null,          // Lọc theo chủ đề (tag/từ khóa)
    minOutlier = null,     // Chỉ video cao gấp >= X lần mức thường ngày của kênh
    minSeen = null,        // Chỉ video được đề xuất >= X lần
    ruleId = null,         // Chỉ video khớp rule (đã lưu trong profile)
    sortBy = "potentialScore", // "potentialScore" | "viewSubRatio" | "viewsPerDay" | "viewCount"
    limit = 100,
  } = filters;

  const now = Date.now();
  const ranges = {
    "24h": 24 * 60 * 60 * 1000,
    "48h": 48 * 60 * 60 * 1000,
    "7d": 7 * 24 * 60 * 60 * 1000,
    "30d": 30 * 24 * 60 * 60 * 1000,
  };

  // Filter by time
  if (timeRange !== "all" && ranges[timeRange]) {
    const cutoff = now - ranges[timeRange];
    videos = videos.filter((v) => new Date(v.publishedAt).getTime() >= cutoff);
  }

  // Filter by max subscribers
  if (maxSubs !== null) {
    videos = videos.filter((v) => (v.subscriberCount || 0) <= maxSubs);
  }

  // Filter by min views
  if (minViews !== null) {
    videos = videos.filter((v) => (v.viewCount || 0) >= minViews);
  }

  // Filter by category
  if (categoryId) {
    videos = videos.filter((v) => v.categoryId === categoryId);
  }

  // Filter by rule (rule đã bị xóa thì bỏ qua bộ lọc này)
  if (ruleId) {
    const rule = ((getProfile(profileId) || {}).rules || []).find((r) => r.id === ruleId);
    if (rule) videos = videos.filter((v) => matchesRule(v, rule));
  }

  // Filter by outlier / số lần đề xuất
  if (minOutlier !== null) videos = videos.filter((v) => (v.outlierRatio || 0) >= minOutlier);
  if (minSeen !== null) videos = videos.filter((v) => (v.seenCount || 0) >= minSeen);

  // Filter by topic
  if (topic) {
    const t = String(topic).toLowerCase();
    videos = videos.filter((v) => videoTerms(v).includes(t));
  }

  // Sort
  videos.sort((a, b) => (b[sortBy] || 0) - (a[sortBy] || 0));

  return videos.slice(0, limit);
}

/**
 * Phân tích ngách trending: đếm video tiềm năng theo category
 */
export function analyzeNiches(profileId, filters = {}) {
  const videos = queryVideos(profileId, { ...filters, limit: 1000 });

  const byCategory = {};
  for (const v of videos) {
    const cat = v.categoryId || "unknown";
    if (!byCategory[cat]) {
      byCategory[cat] = { categoryId: cat, categoryName: v.categoryName || cat, count: 0, totalScore: 0, videos: [] };
    }
    byCategory[cat].count++;
    byCategory[cat].totalScore += v.potentialScore || 0;
    byCategory[cat].videos.push(v);
  }

  // Sắp xếp theo số lượng video tiềm năng
  return Object.values(byCategory)
    .map((c) => ({ ...c, avgScore: c.totalScore / c.count }))
    .sort((a, b) => b.count - a.count);
}

/**
 * Lấy thống kê tổng quan
 */
export function getStats(profileId) {
  const videos = loadVideos(profileId);
  const now = Date.now();
  const day = 24 * 60 * 60 * 1000;

  return {
    total: videos.length,
    last24h: videos.filter((v) => now - new Date(v.collectedAt).getTime() < day).length,
    last7d: videos.filter((v) => now - new Date(v.collectedAt).getTime() < 7 * day).length,
    avgPotentialScore: videos.length ? videos.reduce((s, v) => s + (v.potentialScore || 0), 0) / videos.length : 0,
    topCategories: analyzeNiches(profileId, { limit: 500 }).slice(0, 5),
  };
}

// ============================================================================
// SCAN SCHEDULE
// ============================================================================

const SCHEDULE_FILE = () => path.join(getDataDir(), "scan-schedule.json");

export function loadSchedule() {
  try {
    if (fs.existsSync(SCHEDULE_FILE())) {
      return JSON.parse(fs.readFileSync(SCHEDULE_FILE(), "utf8"));
    }
  } catch (e) {
    console.error("loadSchedule error:", e);
  }
  return { lastRun: {}, nextRun: {} };
}

export function saveSchedule(schedule) {
  fs.writeFileSync(SCHEDULE_FILE(), JSON.stringify(schedule, null, 2));
}

export function updateLastScan(profileId) {
  const schedule = loadSchedule();
  schedule.lastRun[profileId] = new Date().toISOString();
  saveSchedule(schedule);

  // Cập nhật cả profile
  updateProfile(profileId, { lastScanAt: schedule.lastRun[profileId] });
}

/**
 * Tính thời gian quét tiếp theo cho profile
 */
export function getNextScanTime(profileId) {
  const profile = getProfile(profileId);
  if (!profile) return null;
  if (!autoScanEnabled(profile)) return null; // tắt tự động quét

  const schedule = loadSchedule();
  const lastRun = schedule.lastRun[profileId];
  if (!lastRun) return new Date(); // Chưa chạy lần nào -> chạy ngay
  if (usesFixedHours(profile)) return nextScanByHours(profile, lastRun, Date.now());

  const intervalMs = (24 * 60 * 60 * 1000) / (profile.scansPerDay || 1);
  return new Date(new Date(lastRun).getTime() + intervalMs);
}

/**
 * Lấy danh sách profile cần quét
 */
export function getProfilesDueForScan() {
  const profiles = loadProfiles();
  const now = Date.now();

  return profiles.filter((p) => {
    const next = getNextScanTime(p.id);
    return next && next.getTime() <= now;
  });
}

// ============================================================================
// HOT VIDEO TRACKING
// ============================================================================

/** Score threshold for a video to be considered "hot" */
const HOT_SCORE_THRESHOLD = 10;

/** Maximum number of seen hot video IDs to keep per profile */
const MAX_SEEN_HOT_IDS = 500;

/**
 * Mark hot videos from a scan and update the profile's hotCount and seenHotIds.
 * "New hot" = videos with potentialScore >= HOT_SCORE_THRESHOLD whose videoId
 * is not already in the profile's seenHotIds.
 *
 * @param {string} profileId - Profile ID
 * @param {Array} newVideos - Videos from the scan
 * @returns {number} Number of NEW hot videos from this scan
 */
export function markHotVideos(profileId, newVideos) {
  const profile = getProfile(profileId);
  if (!profile) return 0;
  if (!newVideos || newVideos.length === 0) return 0;

  // Filter hot videos (potentialScore must be a number >= threshold)
  // Profile có rule đang bật thì "hot" = khớp ít nhất một rule; chưa có rule thì dùng điểm tiềm năng như cũ
  const activeRules = (profile.rules || []).filter((r) => r.enabled !== false && hasConditions(r));
  const hot = newVideos.filter((v) => {
    if (activeRules.length) return activeRules.some((r) => matchesRule(v, r));
    const score = v.potentialScore;
    return typeof score === "number" && Number.isFinite(score) && score >= HOT_SCORE_THRESHOLD;
  });

  if (hot.length === 0) return 0;

  const seenIds = new Set(profile.seenHotIds || []);
  const newHot = hot.filter((v) => !seenIds.has(v.videoId));

  if (newHot.length === 0) return 0;

  // Add new hot video IDs to seen list
  for (const v of newHot) {
    seenIds.add(v.videoId);
  }

  // Cap seenHotIds at the last MAX_SEEN_HOT_IDS
  const allSeenIds = Array.from(seenIds);
  const cappedSeenIds = allSeenIds.slice(-MAX_SEEN_HOT_IDS);

  updateProfile(profileId, {
    hotCount: (profile.hotCount || 0) + newHot.length,
    seenHotIds: cappedSeenIds,
  });

  return newHot.length;
}

/**
 * Get the current hot count for a profile.
 * @param {string} profileId - Profile ID
 * @returns {number} Hot count (0 if profile not found or no hot videos)
 */
export function getHotCount(profileId) {
  const profile = getProfile(profileId);
  return profile?.hotCount || 0;
}

/**
 * Clear the hot count for a profile but KEEP seenHotIds.
 * This prevents cleared videos from re-alerting on the next scan.
 * @param {string} profileId - Profile ID
 */
export function clearHotCount(profileId) {
  const profile = getProfile(profileId);
  if (!profile) return;

  updateProfile(profileId, { hotCount: 0 });
}
