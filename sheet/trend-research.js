/**
 * Trend Research - Logic chính điều phối scrape + API + lưu trữ.
 */

import * as store from "./trend-store.js";
import * as api from "./trend-api.js";
import { countMatches, missingPresets, sanitizeRules } from "./trend-rules.js";
import { scrapeHomepage, scrapeTrending } from "./trend-scraper.js";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ============================================================================
// PER-PROFILE SCAN LOCK
// Prevents concurrent scans of the same profile (manual + scheduled).
// ============================================================================

/** Set of profile IDs currently being scanned. */
const scanningProfiles = new Set();

/**
 * Check if a profile is currently being scanned.
 * Exported for tests/UI.
 * @param {string} profileId
 * @returns {boolean}
 */
export function isProfileScanning(profileId) {
  return scanningProfiles.has(profileId);
}

/**
 * Error class for "already scanning" condition.
 * Used to distinguish from other errors (scheduler should skip without recording attempt).
 */
export class ProfileAlreadyScanningError extends Error {
  constructor(profileId) {
    super("Profile đang được quét, vui lòng đợi");
    this.name = "ProfileAlreadyScanningError";
    this.profileId = profileId;
  }
}

/**
 * Chạy quét đầy đủ cho một profile:
 * 1. Scrape trang chủ YouTube (nếu có GPM profile)
 * 2. Gọi API lấy trending videos
 * 3. Enrich với channel info
 * 4. Tính điểm tiềm năng
 * 5. Lưu vào store
 *
 * @param {string} profileId - Profile ID trong trend-store
 * @param {object} options
 * @param {string} options.gpmHost - GPM host
 * @param {function} options.log - Log function
 * @param {function} options.onProgress - Progress callback
 * @throws {ProfileAlreadyScanningError} if profile is already being scanned
 */
export async function runScan(profileId, { gpmHost = "127.0.0.1:19995", log = console.log, onProgress } = {}) {
  // Check per-profile lock FIRST
  if (scanningProfiles.has(profileId)) {
    throw new ProfileAlreadyScanningError(profileId);
  }

  // Acquire lock
  scanningProfiles.add(profileId);

  try {
    const profile = store.getProfile(profileId);
    if (!profile) throw new Error(`Profile không tồn tại: ${profileId}`);

    const { gpmProfileId, country, apiKey } = profile;
    if (!apiKey) throw new Error("Profile chưa có YouTube API Key. Vui lòng cập nhật API Key trong cài đặt profile.");

    const allVideos = [];
    let step = 0;
    const totalSteps = gpmProfileId ? 4 : 2;

    const progress = (msg) => {
      step++;
      log(`[${step}/${totalSteps}] ${msg}`);
      onProgress?.({ step, totalSteps, message: msg });
    };

    // 1. Scrape trang chủ (nếu có GPM profile)
    if (gpmProfileId) {
      try {
        progress("Đang scrape trang chủ YouTube...");
        const homepageVideos = await scrapeHomepage({
          gpmHost,
          gpmProfileId,
          country,
          log,
        });

        for (const v of homepageVideos) {
          allVideos.push({ ...v, sourceType: "homepage" });
        }
        log(`→ Lấy được ${homepageVideos.length} video từ trang chủ`);
      } catch (err) {
        log(`⚠️ Lỗi scrape trang chủ: ${err.message}`);
      }

    // Nghỉ 2s trước khi scrape trending
    await sleep(2000);

    // 2. Scrape trending
    try {
      progress("Đang scrape trang Trending...");
      const trendingVideos = await scrapeTrending({
        gpmHost,
        gpmProfileId,
        country,
        log,
      });

      for (const v of trendingVideos) {
        allVideos.push({ ...v, sourceType: "trending_scrape" });
      }
      log(`→ Lấy được ${trendingVideos.length} video từ Trending`);
    } catch (err) {
      log(`⚠️ Lỗi scrape Trending: ${err.message}`);
    }
  }

    // 3. Gọi API lấy trending (luôn chạy)
    try {
      progress("Đang lấy video trending từ API...");
      const apiTrending = await api.getTrendingVideos(apiKey, country, null, 50);

      for (const v of apiTrending) {
        // Chỉ thêm nếu chưa có
        if (!allVideos.find((x) => x.videoId === v.videoId)) {
          allVideos.push({ ...v, sourceType: "trending_api" });
        }
      }
      log(`→ Lấy được ${apiTrending.length} video từ API Trending`);
    } catch (err) {
      log(`⚠️ Lỗi API Trending: ${err.message}`);
    }

    // 4. Enrich với channel info và tính điểm
    if (allVideos.length > 0) {
      progress("Đang lấy thông tin channel và tính điểm...");

      // Nếu video từ scrape chưa có đầy đủ info, gọi API bổ sung
      const needDetails = allVideos.filter((v) => !v.viewCount);
      if (needDetails.length > 0) {
        log(`→ Cần lấy chi tiết cho ${needDetails.length} video...`);

        // Chia thành chunks 50 video
        for (let i = 0; i < needDetails.length; i += 50) {
          const chunk = needDetails.slice(i, i + 50);
          const videoIds = chunk.map((v) => v.videoId);

          try {
            const details = await api.getVideosDetails(apiKey, videoIds);
            const detailsMap = new Map(details.map((d) => [d.videoId, d]));

            for (const v of allVideos) {
              if (detailsMap.has(v.videoId)) {
                Object.assign(v, detailsMap.get(v.videoId));
              }
            }
          } catch (err) {
            log(`⚠️ Lỗi lấy chi tiết video: ${err.message}`);
          }

          await sleep(500); // Rate limit
        }
      }

      // Enrich với channel info
      try {
        const enriched = await api.enrichVideos(apiKey, allVideos);
        const withBase = await attachBaselines(profileId, apiKey, enriched, log);
        allVideos.length = 0;
        allVideos.push(...withBase);
      } catch (err) {
        log(`⚠️ Lỗi enrich channel info: ${err.message}`);
      }
    }

    // 5. Lưu vào store
    let hotFromSave = 0;
    if (allVideos.length > 0) {
      hotFromSave = saveAndMarkHot(profileId, allVideos, log);
      log(`✅ Đã lưu ${allVideos.length} video vào database`);
    }

    // 5b. Hot videos đã được đánh dấu cùng lúc lưu (saveAndMarkHot), để dùng đúng số đo trên bản ghi đã lưu
    const hotNew = hotFromSave;
    if (hotNew > 0) log(`🔥 ${hotNew} video mới khớp rule / điểm cao`);

    // Cập nhật thời gian quét
    store.updateLastScan(profileId);

    return {
      totalVideos: allVideos.length,
      hotNew,
      bySource: {
        homepage: allVideos.filter((v) => v.sourceType === "homepage").length,
        trending_scrape: allVideos.filter((v) => v.sourceType === "trending_scrape").length,
        trending_api: allVideos.filter((v) => v.sourceType === "trending_api").length,
      },
    };
  } finally {
    // ALWAYS release per-profile lock, even on error/timeout
    scanningProfiles.delete(profileId);
  }
}

/**
 * Chạy quét cho tất cả profile đến hạn
 */
export async function runScheduledScans({ gpmHost, log = console.log }) {
  const dueProfiles = store.getProfilesDueForScan();

  if (dueProfiles.length === 0) {
    log("Không có profile nào cần quét");
    return [];
  }

  log(`Có ${dueProfiles.length} profile cần quét`);
  const results = [];

  for (const profile of dueProfiles) {
    log(`\n========== Quét profile: ${profile.name} ==========`);
    try {
      const result = await runScan(profile.id, { gpmHost, log });
      results.push({ profileId: profile.id, name: profile.name, success: true, ...result });
    } catch (err) {
      log(`❌ Lỗi quét profile ${profile.name}: ${err.message}`);
      results.push({ profileId: profile.id, name: profile.name, success: false, error: err.message });
    }

    // Nghỉ giữa các profile
    await sleep(5000);
  }

  return results;
}

/**
 * Tìm kiếm video theo từ khóa (dùng API)
 */
export async function searchByKeyword(profileId, keyword, options = {}) {
  const profile = store.getProfile(profileId);
  if (!profile?.apiKey) throw new Error("Profile chưa có API Key");

  const videos = await api.searchVideos(profile.apiKey, keyword, {
    regionCode: profile.country,
    ...options,
  });

  // Enrich
  const enriched = await api.enrichVideos(profile.apiKey, videos);

  // Lưu vào store
  store.upsertVideos(profileId, enriched);

  return enriched;
}

/**
 * Lưu video rồi đánh dấu hot. Phải đánh dấu trên bản ghi ĐÃ LƯU: độ đột biến, tốc độ tăng và số lần đề xuất chỉ có sau khi upsert tính xong,
 * còn video vừa lấy từ API thì chưa có các số đó. Trả số video hot mới.
 */
function saveAndMarkHot(profileId, videos, log = () => {}) {
  const all = store.upsertVideos(profileId, videos);
  const ids = new Set(videos.map((v) => v.videoId));
  try { return store.markHotVideos(profileId, all.filter((v) => ids.has(v.videoId))); }
  catch (e) { log("Lỗi đánh dấu hot: " + e.message); return 0; }
}

/**
 * Gắn "mức view thường ngày" của kênh (baselineViews/baselineN) vào video. Kênh đã biết trong kho thì dùng lại (đỡ quota),
 * chỉ hỏi YouTube cho kênh chưa có. Lỗi mạng/hết quota thì bỏ qua phần đó, không làm hỏng lượt lưu.
 */
async function attachBaselines(profileId, apiKey, videos, log = () => {}) {
  const known = new Map();
  for (const v of store.loadVideos(profileId)) if (v.channelId && v.baselineViews != null) known.set(v.channelId, { median: v.baselineViews, n: v.baselineN });
  const need = [...new Set(videos.map((v) => v.channelId).filter((c) => c && !known.has(c)))];
  let fetched = {};
  if (need.length) {
    try { fetched = await api.getChannelBaselines(apiKey, need); } catch (e) { log("Không lấy được mức thường ngày của kênh: " + e.message); }
  }
  return videos.map((v) => {
    const b = known.get(v.channelId) || fetched[v.channelId] || null;
    return b ? { ...v, baselineViews: b.median, baselineN: b.n } : v;
  });
}

/**
 * Lưu video mà YouTube ĐỀ XUẤT cho kênh trắng (trang chủ hoặc cột gợi ý bên phải): lấy view/tag/ngày đăng + số sub qua API,
 * gắn "mức view thường ngày" của kênh (để tính độ đột biến), cộng dồn số lần được đề xuất, rồi tính điểm và lưu.
 * rawVideos: [{ videoId, seenCount? }]. source: "homepage" | "suggested".
 * Trả { saved, total, withBaseline }. Không có API key thì báo lỗi rõ ràng (không lưu video thiếu số liệu).
 */
export async function saveRecommendedVideos(profileId, rawVideos, { source = "homepage", log = () => {} } = {}) {
  const profile = store.getProfile(profileId);
  if (!profile) throw new Error("Profile không tồn tại");
  if (!profile.apiKey) throw new Error("Profile chưa có YouTube API Key nên chưa lấy được view/sub của video đề xuất");

  const seenBy = new Map();
  for (const v of rawVideos || []) {
    if (!v || !v.videoId) continue;
    seenBy.set(v.videoId, (seenBy.get(v.videoId) || 0) + Math.max(1, Math.floor(Number(v.seenCount)) || 1));
  }
  const ids = [...seenBy.keys()];
  const details = [];
  for (let i = 0; i < ids.length; i += 50) {
    details.push(...(await api.getVideosDetails(profile.apiKey, ids.slice(i, i + 50))));
    await sleep(300);
  }
  if (!details.length) return { saved: 0, total: ids.length, withBaseline: 0 };

  const enriched = await api.enrichVideos(profile.apiKey, details);

  const withBase = await attachBaselines(profileId, profile.apiKey, enriched, log);
  const out = withBase.map((v) => ({ ...v, sourceType: source, seenCount: seenBy.get(v.videoId) || 1, baselineViews: v.baselineViews ?? null, baselineN: v.baselineN ?? null }));
  const hotNew = saveAndMarkHot(profileId, out, log);
  return { saved: out.length, hotNew, total: ids.length, withBaseline: out.filter((v) => v.baselineViews != null).length };
}

/**
 * Làm mới số liệu của video ĐÃ LƯU (view, sub, tag, mức thường ngày) và thêm một điểm đo vào lịch sử view -> có tốc độ tăng view.
 * Không tính là "được đề xuất" thêm lần nào. Chỉ làm mới video đăng trong maxAgeDays ngày gần đây (video cũ không còn là trend).
 * Quota: khoảng 1 đơn vị mỗi 50 video + 1 đơn vị mỗi 50 kênh (+ 2 đơn vị mỗi kênh mới chưa có mức thường ngày).
 */
export async function refreshStoredVideos(profileId, { maxAgeDays = 30, log = () => {} } = {}) {
  const profile = store.getProfile(profileId);
  if (!profile) throw new Error("Profile không tồn tại");
  if (!profile.apiKey) throw new Error("Profile chưa có YouTube API Key");

  const cutoff = Date.now() - maxAgeDays * 24 * 3600 * 1000;
  const stored = store.loadVideos(profileId).filter((v) => v.videoId && new Date(v.publishedAt).getTime() >= cutoff);
  const byId = new Map(stored.map((v) => [v.videoId, v]));
  const ids = [...byId.keys()];
  if (!ids.length) return { refreshed: 0, total: 0, withBaseline: 0 };

  const details = [];
  for (const part of api.chunk(ids, 50)) {
    details.push(...(await api.getVideosDetails(profile.apiKey, part)));
    await sleep(200);
  }
  const enriched = await api.enrichVideos(profile.apiKey, details);
  const withBase = await attachBaselines(profileId, profile.apiKey, enriched, log);
  const out = withBase.map((v) => ({ ...v, sourceType: byId.get(v.videoId).sourceType, countSeen: false }));
  const hotNew = saveAndMarkHot(profileId, out, log);
  return { refreshed: out.length, hotNew, total: ids.length, withBaseline: out.filter((v) => v.baselineViews != null).length };
}

// Tên cũ giữ lại để nơi gọi cũ không vỡ
export const saveHomepageVideos = (profileId, rawVideos, opts) => saveRecommendedVideos(profileId, rawVideos, { source: "homepage", ...(opts || {}) });

/** Lưu danh sách rule của profile (chuẩn hóa trước khi lưu). Trả danh sách đã lưu. */
export function saveRules(profileId, rawRules) {
  if (!store.getProfile(profileId)) throw new Error("Profile không tồn tại");
  const rules = sanitizeRules(rawRules);
  store.updateProfile(profileId, { rules });
  return rules;
}

/**
 * Lấy dashboard data cho UI
 */
export function getDashboardData(profileId, filters = {}) {
  const videos = store.queryVideos(profileId, filters);
  const niches = store.analyzeNiches(profileId, filters);
  const topics = store.analyzeTopics(profileId, filters);
  const stats = store.getStats(profileId);
  const rules = (store.getProfile(profileId) || {}).rules || [];
  const ruleCounts = rules.length ? countMatches(store.loadVideos(profileId), rules) : {};

  return {
    videos,
    niches,
    topics,
    stats,
    filters,
    rules,
    ruleCounts,
    presets: missingPresets(rules), // rule mẫu chưa có trong profile: cho thêm nhanh (nối vào danh sách)
  };
}

/**
 * Sanitize a string value for Excel export:
 * - Prefix with single quote if, after stripping leading whitespace/control chars,
 *   it starts with =, +, -, @ (formula injection prevention)
 * - Also prefix if starts with \t or \r (some Excel versions interpret these)
 * - Return empty string if null/undefined
 * - Numbers stay as-is (not touched)
 */
function sanitizeCell(value) {
  if (value == null) return "";
  // Don't touch numbers
  if (typeof value === "number") return value;
  const str = String(value);
  // Check if starts with tab or carriage return
  if (/^[\t\r]/.test(str)) return "'" + str;
  // Strip leading whitespace/control chars (chars <= 0x20) and check for formula chars
  const stripped = str.replace(/^[\x00-\x20]+/, "");
  if (/^[=+\-@]/.test(stripped)) return "'" + str;
  return str;
}

/**
 * Build export rows from videos array.
 * Returns array of row objects with exact column headers/order as specified.
 * @param {Array} videos - Array of video objects from store.queryVideos
 * @returns {Array} Array of row objects
 */
export function buildExportRows(videos) {
  return videos.map((v, i) => ({
    "#": i + 1,
    "Title": sanitizeCell(v.title),
    "Channel": sanitizeCell(v.channelTitle),
    "Views": v.viewCount ?? "",
    "Subs": v.subscriberCount ?? "",
    "Ratio": v.viewSubRatio ?? "",
    "Score": v.potentialScore ?? "",
    "Age (days)": v.ageInDays ?? "",
    "Category": sanitizeCell(v.categoryName),
    "URL": v.videoId ? `https://www.youtube.com/watch?v=${v.videoId}` : "",
    "Outlier (x)": v.outlierRatio ?? "",
    "Seen": v.seenCount ?? "",
    "Views/hour": v.velocity ?? "",
  }));
}

/**
 * Export videos to Excel file
 * @param {string} profileId - Profile ID
 * @param {object} filters - Filter object (timeRange, maxSubs, etc.)
 * @param {string} outputPath - Full path to output xlsx file
 * @returns {Promise<string>} Path to saved file
 */
export async function exportToExcel(profileId, filters, outputPath) {
  // Dynamic import XLSX (only in Node.js context)
  const XLSXModule = await import("xlsx");
  const XLSX = XLSXModule.default;

  const videos = store.queryVideos(profileId, { ...filters, limit: 1000 });
  if (!videos.length) throw new Error("Không có video để xuất");

  const rows = buildExportRows(videos);

  const ws = XLSX.utils.json_to_sheet(rows);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, "Videos");
  XLSX.writeFile(wb, outputPath);
  return outputPath;
}

/**
 * Sanitize and validate export filters from renderer.
 * Only allows known filter keys with correct types.
 * @param {any} filters - Raw filters from IPC
 * @returns {object} Sanitized filters object (safe to pass to queryVideos)
 */
export function sanitizeExportFilters(filters) {
  // If not a plain object, return empty object
  if (!filters || typeof filters !== "object" || Array.isArray(filters)) {
    return {};
  }

  const result = {};

  // timeRange: string or null
  if (typeof filters.timeRange === "string") {
    result.timeRange = filters.timeRange;
  }

  // sortBy: string or null
  if (typeof filters.sortBy === "string") {
    result.sortBy = filters.sortBy;
  }

  // categoryId: string or null
  if (typeof filters.categoryId === "string") {
    result.categoryId = filters.categoryId;
  }

  // ruleId: id rule đã lưu trong profile
  if (typeof filters.ruleId === "string" && /^[\w-]{1,40}$/.test(filters.ruleId)) {
    result.ruleId = filters.ruleId;
  }

  // topic: string (chủ đề theo tag/từ khóa)
  if (typeof filters.topic === "string" && filters.topic) {
    result.topic = filters.topic.slice(0, 80);
  }

  // maxSubs: finite number or null
  if (typeof filters.maxSubs === "number" && Number.isFinite(filters.maxSubs)) {
    result.maxSubs = filters.maxSubs;
  }

  // minViews: finite number or null
  if (typeof filters.minViews === "number" && Number.isFinite(filters.minViews)) {
    result.minViews = filters.minViews;
  }

  // minOutlier / minSeen: ngưỡng độ đột biến và số lần được đề xuất (dùng cho rule bắt trend sớm)
  if (typeof filters.minOutlier === "number" && Number.isFinite(filters.minOutlier)) {
    result.minOutlier = filters.minOutlier;
  }
  if (typeof filters.minSeen === "number" && Number.isFinite(filters.minSeen)) {
    result.minSeen = filters.minSeen;
  }

  return result;
}

/**
 * Export để dùng từ IPC handlers
 */
export {
  store,
  api,
};
