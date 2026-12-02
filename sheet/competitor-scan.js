/**
 * Quét nhiều kênh đối thủ, chấm điểm và lọc video nổi bật (spec §5.3).
 *
 * Không gọi mạng trực tiếp — nhận `deps.getChannelRecentUploads` để dễ test.
 * Một kênh lỗi không làm hỏng các kênh khác. Hết quota thì dừng sớm, giữ kết quả đã có.
 * `signal.aborted` dừng trước kênh kế tiếp.
 *
 * Trả về TẤT CẢ video đạt điều kiện (không cắt bởi maxVideos — UI/IPC tự cắt khi hiển thị).
 */

import { baselineFromUploads, outlierRatio as outlierRatioFn } from "./trend-metrics.js";
import { engagementRate as engagementRateFn, qualifiesCompetitorVideo, competitorScore } from "./competitor-scoring.js";
import { isQuotaError } from "./yt-quota.js";

const DAY_MS = 86400000;

/**
 * Ước tính số đơn vị hạn mức cho lượt quét.
 * Mỗi kênh tốn 2 đơn vị (playlistItems.list + videos.list).
 */
export function estimateScanUnits(channelCount) {
  return Math.max(0, Math.floor(Number(channelCount) || 0)) * 2;
}

/**
 * Quét các kênh đối thủ.
 * @param {object} opts
 * @param {string} opts.apiKey
 * @param {Array<{channelId, title}>} opts.channels
 * @param {object} opts.settings - bộ lọc (recentDays, minViews, ...)
 * @param {object} [opts.deps] - { getChannelRecentUploads, now? }
 * @param {function} [opts.onProgress] - ({ type, channel, done, total, found, error })
 * @param {AbortSignal} [opts.signal]
 * @returns {Promise<{ videos, scanned, found, stoppedByQuota, errors }>}
 */
export async function scanCompetitorChannels({ apiKey, channels, settings, deps = {}, onProgress, signal } = {}) {
  const now = deps.now != null ? Number(deps.now) : Date.now();
  const getUploads = deps.getChannelRecentUploads;
  if (typeof getUploads !== "function") throw new Error("deps.getChannelRecentUploads is required");

  const list = Array.isArray(channels) ? channels.filter((c) => c && c.channelId) : [];
  const videos = [];
  const errors = [];
  let scanned = 0;
  let stoppedByQuota = false;

  for (let i = 0; i < list.length; i++) {
    if (signal && signal.aborted) break;

    const ch = list[i];

    let uploads;
    try {
      uploads = await getUploads(apiKey, ch.channelId, 50);
    } catch (err) {
      if (isQuotaError(err)) {
        stoppedByQuota = true;
        if (onProgress) {
          try { onProgress({ type: "scan", channel: ch, done: i, total: list.length, found: 0, error: err && err.message }); } catch { /* bỏ qua */ }
        }
        break;
      }
      errors.push({ channelId: ch.channelId, message: (err && err.message) || String(err) });
      if (onProgress) {
        try { onProgress({ type: "scan", channel: ch, done: i + 1, total: list.length, found: 0, error: (err && err.message) || String(err) }); } catch { /* bỏ qua */ }
      }
      continue;
    }

    // Tính baseline từ các video đã đăng quá 3 ngày (baselineFromUploads tự lọc).
    const uploadsForBaseline = (Array.isArray(uploads) ? uploads : []).map((u) => ({
      publishedAt: u && u.publishedAt,
      views: Number((u && u.views)) || 0,
    }));
    const baseline = baselineFromUploads(uploadsForBaseline, now);
    const medianViews = baseline && baseline.median;

    const scannedAt = new Date(now).toISOString();
    let channelFound = 0;

    for (const u of (Array.isArray(uploads) ? uploads : [])) {
      if (!u || !u.videoId) continue;

      const publishedMs = new Date(u.publishedAt).getTime();
      const ageDays = Number.isFinite(publishedMs) ? (now - publishedMs) / DAY_MS : null;
      const views = Number(u.views) || 0;
      const likes = Number(u.likes) || 0;
      const comments = Number(u.comments) || 0;

      const ratio = outlierRatioFn(views, medianViews);
      const er = engagementRateFn({ views, likes, comments });

      const video = {
        videoId: u.videoId,
        title: u.title || "",
        thumbnail: u.thumbnail || "",
        publishedAt: u.publishedAt,
        channelId: ch.channelId,
        channelTitle: ch.title || "",
        views,
        likes,
        comments,
        durationSec: u.durationSec != null ? u.durationSec : null,
        ageDays: ageDays != null ? Math.round(ageDays * 10) / 10 : null,
        baselineViews: medianViews,
        outlierRatio: ratio,
        engagementRate: er,
        score: competitorScore({ views, likes, comments, baselineViews: medianViews }),
        scannedAt,
      };

      if (qualifiesCompetitorVideo(video, settings)) {
        videos.push(video);
        channelFound++;
      }
    }

    scanned++;
    if (onProgress) {
      try { onProgress({ type: "scan", channel: ch, done: i + 1, total: list.length, found: channelFound, error: null }); } catch { /* bỏ qua */ }
    }
  }

  // Sắp xếp tất cả video đạt theo điểm giảm dần (không cắt maxVideos).
  videos.sort((a, b) => b.score - a.score);

  return {
    videos,
    scanned,
    found: videos.length,
    stoppedByQuota,
    errors,
  };
}
