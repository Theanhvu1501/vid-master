/**
 * Trend Research - Logic chính điều phối scrape + API + lưu trữ.
 */

import * as store from "./trend-store.js";
import * as api from "./trend-api.js";
import { countMatches, missingPresets, sanitizeRules } from "./trend-rules.js";
import { scrapeHomepage, scrapeTrending } from "./trend-scraper.js";
import { getHomepageVideos } from "./trend-train.js";
import { isGpmProfileBusy, withGpmProfileLock } from "./gpm-lock.js";
import { autoDeepRounds } from "./trend-schedule.js";
import { topicMomentum } from "./trend-momentum.js";
import { parseChannelInput, analyzeChannelUploads, mergeWatchResult, addToWatch, removeFromWatch, estimateWatchUnits } from "./trend-watch.js";
import { estimateUnits, isQuotaError } from "./yt-quota.js";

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
async function scanInternal(profileId, { gpmHost = "127.0.0.1:19995", log = console.log, onProgress, skipHomepage = false, alreadyLocked = false } = {}) {
  // Check per-profile lock FIRST (runAutoScan đã giữ khóa thì truyền alreadyLocked)
  if (!alreadyLocked) {
    if (scanningProfiles.has(profileId)) {
      throw new ProfileAlreadyScanningError(profileId);
    }
    // Acquire lock
    scanningProfiles.add(profileId);
  }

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
      // skipHomepage: quét tự động đã quét sâu trang chủ ở bước trước, khỏi mở GPM lần nữa
      if (!skipHomepage) try {
        progress("Đang scrape trang chủ YouTube...");
        const homepageVideos = await withGpmProfileLock(gpmProfileId, () => scrapeHomepage({ gpmHost, gpmProfileId, country, log }));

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
      const trendingVideos = await withGpmProfileLock(gpmProfileId, () => scrapeTrending({ gpmHost, gpmProfileId, country, log }));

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
    // ALWAYS release per-profile lock, even on error/timeout (trừ khi nơi gọi đang giữ khóa và tự nhả)
    if (!alreadyLocked) scanningProfiles.delete(profileId);
  }
}

/** Quét nhanh (nút ▶ và cách cũ): trang chủ, Trending, API. */
export function runScan(profileId, options = {}) {
  return scanInternal(profileId, options);
}

/** GPM profile của kênh này đang bận (train/quét tay): lịch tự động bỏ qua lượt này, không ghi là đã thử, 5 phút sau thử lại. */
export class GpmBusyScanError extends ProfileAlreadyScanningError {
  constructor(profileId) {
    super(profileId);
    this.name = "GpmBusyScanError";
    this.message = "GPM profile đang bận (train hoặc quét tay), thử lại sau";
  }
}

/**
 * Quét TỰ ĐỘNG theo lịch. Làm nhiều hơn quét nhanh:
 *  1. Quét sâu trang chủ N vòng (tải lại, lướt dài, bấm chip chủ đề, xem thử video giữa vòng) và thu cột gợi ý bên phải, rồi lưu kèm số liệu.
 *     N lấy từ autoDeepRounds của profile (mặc định 2; 0 hoặc không có GPM profile thì bỏ bước này).
 *  2. Quét nhanh phần còn lại (Trending, API), bỏ phần trang chủ vì bước 1 đã làm.
 *  3. Làm mới view/sub của video đã lưu để có tốc độ tăng view.
 * Giữ khóa profile suốt cả 3 bước (quét tay cùng lúc sẽ bị từ chối) và dùng chung khóa GPM với train.
 * deps chỉ để test.
 */
export async function runAutoScan(profileId, { gpmHost = "127.0.0.1:19995", log = console.log, onProgress, deps = {} } = {}) {
  if (scanningProfiles.has(profileId)) throw new ProfileAlreadyScanningError(profileId);
  const profile = store.getProfile(profileId);
  if (!profile) throw new Error(`Profile không tồn tại: ${profileId}`);
  if (profile.gpmProfileId && isGpmProfileBusy(profile.gpmProfileId)) throw new GpmBusyScanError(profileId);

  const getHome = deps.getHomepageVideos || getHomepageVideos;
  const saveRec = deps.saveRecommendedVideos || saveRecommendedVideos;
  const refresh = deps.refreshStoredVideos || refreshStoredVideos;
  const scan = deps.scan || scanInternal;

  const rounds = autoDeepRounds(profile);
  const deep = !!profile.gpmProfileId && rounds > 0;

  scanningProfiles.add(profileId);
  try {
    let extraHot = 0;
    const info = { deepFound: 0, deepSaved: 0, suggestedSaved: 0, refreshed: 0 };

    if (deep) {
      const sug = new Map();
      try {
        log(`[auto] Quét sâu trang chủ ${rounds} vòng...`);
        const r = await getHome({
          gpmProfileId: profile.gpmProfileId, gpmHost, rounds, watchBetween: true,
          onProgress: (p) => onProgress?.({ step: 1, totalSteps: 3, message: p && p.message ? p.message : "Quét sâu trang chủ..." }),
          onSuggested: (list) => { for (const v of list || []) if (v && v.videoId) sug.set(v.videoId, { videoId: v.videoId, seenCount: ((sug.get(v.videoId) || {}).seenCount || 0) + 1 }); },
        });
        if (r && r.ok) {
          info.deepFound = r.videos.length;
          const home = await saveRec(profileId, r.videos, { source: "homepage", log });
          info.deepSaved = home.saved; extraHot += home.hotNew || 0;
          if (sug.size) {
            try { const sg = await saveRec(profileId, [...sug.values()], { source: "suggested", log }); info.suggestedSaved = sg.saved; extraHot += sg.hotNew || 0; }
            catch (e) { log("[auto] Không lưu được video từ cột gợi ý: " + e.message); }
          }
        } else {
          log("[auto] Quét sâu trang chủ không được: " + ((r && r.error) || "không rõ") + ". Chạy tiếp phần còn lại.");
        }
      } catch (e) {
        log("[auto] Lỗi quét sâu trang chủ: " + e.message + ". Chạy tiếp phần còn lại.");
      }
    }

    // Đã quét sâu (dù lỗi) thì không mở GPM lần nữa chỉ để đọc trang chủ
    const base = await scan(profileId, { gpmHost, log, onProgress, skipHomepage: deep, alreadyLocked: true });

    try {
      onProgress?.({ step: 3, totalSteps: 3, message: "Làm mới số liệu video đã lưu..." });
      const rf = await refresh(profileId, { maxAgeDays: 30, log });
      info.refreshed = rf.refreshed || 0; extraHot += rf.hotNew || 0;
    } catch (e) {
      log("[auto] Không làm mới được số liệu video cũ: " + e.message);
    }

    return { ...base, hotNew: (base.hotNew || 0) + extraHot, ...info, deep };
  } finally {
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

// ---------------------------------------------------------------- THEO DÕI KÊNH ĐỐI THỦ

/** Thêm kênh đối thủ từ thứ người dùng dán. Trả { added, reason, watch }. Ném lỗi tiếng Việt nếu không tra được. */
export async function addWatchChannel(profileId, input) {
  const profile = store.getProfile(profileId);
  if (!profile) throw new Error("Profile không tồn tại");
  if (!profile.apiKey) throw new Error("Profile chưa có YouTube API key");
  const parsed = parseChannelInput(input);
  if (!parsed) throw new Error("Không nhận ra kênh. Dán link dạng youtube.com/@tênkênh, mã kênh UC..., hoặc link một video của kênh.");
  if (parsed.type === "unsupported") throw new Error(parsed.reason);
  const info = await api.resolveChannel(profile.apiKey, parsed);
  const r = addToWatch(store.loadWatch(profileId), info);
  if (r.added) store.saveWatch(profileId, r.list);
  return { added: r.added, reason: r.reason, watch: r.list, channel: info };
}

export function removeWatchChannel(profileId, channelId) {
  if (!store.getProfile(profileId)) throw new Error("Profile không tồn tại");
  const list = removeFromWatch(store.loadWatch(profileId), channelId);
  store.saveWatch(profileId, list);
  return list;
}

/**
 * Kiểm tra video mới của các kênh đang theo dõi. Tốn hạn mức (2 đơn vị mỗi kênh), nên chặn trước nếu hạn mức còn lại không đủ.
 * Kênh nào lỗi thì ghi lỗi riêng, không làm hỏng các kênh khác; hết hạn mức giữa chừng thì dừng sớm và báo rõ.
 * tracker/deps chỉ để test. Trả { checked, failed, newAlerts, stoppedByQuota, watch, errors }.
 */
export async function checkWatchChannels(profileId, { onlyChannelId = null, log = () => {}, deps = {} } = {}) {
  const profile = store.getProfile(profileId);
  if (!profile) throw new Error("Profile không tồn tại");
  if (!profile.apiKey) throw new Error("Profile chưa có YouTube API key");
  const getUploads = deps.getChannelRecentUploads || api.getChannelRecentUploads;
  const getChannels = deps.getChannelsDetails || api.getChannelsDetails;
  const tracker = deps.tracker !== undefined ? deps.tracker : api.getQuotaTracker();

  let list = store.loadWatch(profileId);
  const targets = onlyChannelId ? list.filter((c) => c.channelId === onlyChannelId) : list;
  if (!targets.length) return { checked: 0, failed: 0, newAlerts: 0, stoppedByQuota: false, watch: list, errors: [] };

  if (tracker) {
    const q = tracker.status(profile.apiKey);
    const need = estimateWatchUnits(targets.length);
    if (q.exhausted) throw new Error("Key YouTube API đã hết hạn mức hôm nay (reset lúc " + new Date(q.resetAt).toLocaleTimeString("vi-VN") + "). Thử lại sau.");
    if (q.remaining < need) throw new Error("Hạn mức YouTube API còn khoảng " + q.remaining + " đơn vị, không đủ để kiểm tra " + targets.length + " kênh (cần khoảng " + need + ").");
  }

  // Số sub làm mới theo lô (1 đơn vị cho mỗi 50 kênh). Lỗi lấy sub không được chặn việc kiểm tra video.
  let subs = {};
  try { subs = await getChannels(profile.apiKey, targets.map((c) => c.channelId)); } catch (e) { log("Không làm mới được số sub: " + e.message); }

  const errors = []; let checked = 0, failed = 0, newAlerts = 0, stoppedByQuota = false;
  const now = Date.now();
  for (const ch of targets) {
    try {
      const uploads = await getUploads(profile.apiKey, ch.channelId, 20);
      const analysis = analyzeChannelUploads(uploads, { now });
      const info = subs[ch.channelId] ? { channelId: ch.channelId, title: subs[ch.channelId].title, subscriberCount: subs[ch.channelId].subscriberCount } : { channelId: ch.channelId };
      const m = mergeWatchResult(ch, info, analysis, now);
      list = list.map((x) => (x.channelId === ch.channelId ? m.channel : x));
      newAlerts += m.newCount; checked++;
    } catch (e) {
      failed++; errors.push({ channelId: ch.channelId, title: ch.title, error: e.message });
      if (isQuotaError(e)) { stoppedByQuota = true; log("Hết hạn mức YouTube API, dừng kiểm tra kênh còn lại."); break; }
    }
    await sleep(150);
  }
  store.saveWatch(profileId, list);
  return { checked, failed, newAlerts, stoppedByQuota, watch: list, errors };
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
    momentum: topicMomentum(store.loadVideos(profileId), { windowDays: 3 }), // null nếu dữ liệu chưa trải đủ ngày để so sánh
    watch: store.loadWatch(profileId),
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
