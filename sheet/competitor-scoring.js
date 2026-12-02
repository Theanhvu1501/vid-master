/**
 * Chấm điểm và lọc video đối thủ (hàm THUẦN, không mạng/đĩa).
 *
 * Công thức theo spec §5.3:
 *  - outlierRatio = outlierRatio(views, baseline.median) — null nếu chưa có baseline (dùng lại sheet/trend-metrics.js).
 *  - engagementRate = (likes + comments) / views.
 *  - score:
 *      có baseline    -> outlierRatio * (1 + min(engagementRate, 0.2) * 10)
 *      không baseline -> log10(views + 1) * (1 + min(engagementRate, 0.2) * 10) / 5
 *      làm tròn 2 chữ số.
 *
 * Nguyên tắc: thiếu dữ liệu thì không bịa. Video chưa có baseline vẫn được chấm điểm (theo log10 view)
 * và vẫn có thể qua bộ lọc nếu đủ view + tương tác; giao diện sẽ ghi rõ "chưa có baseline".
 */

import { outlierRatio } from "./trend-metrics.js";

/** Bộ lọc mặc định: video mới, đủ view, nổi bật so với mức thường ngày của chính kênh, có tương tác. */
export const DEFAULT_COMPETITOR_FILTERS = {
  recentDays: 30,
  maxVideos: 20,
  minViews: 1000,
  minOutlier: 1.5,
  minEngagementRate: 0.01,
};

/** Trần tỉ lệ tương tác khi chấm điểm: video "nổ" quá không được thắng vô hạn vì like ảo. */
const ER_CAP = 0.2;

/** Số thực hợp lệ; không phải số thì dùng giá trị dự phòng. */
function num(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

/** Bộ lọc đầy đủ: lấy mặc định rồi đè phần người dùng đặt (thiếu/sai thì giữ mặc định). */
function mergeFilters(filters) {
  const f = { ...DEFAULT_COMPETITOR_FILTERS, ...(filters && typeof filters === "object" ? filters : {}) };
  return {
    recentDays: num(f.recentDays, DEFAULT_COMPETITOR_FILTERS.recentDays),
    maxVideos: Math.max(0, Math.floor(num(f.maxVideos, DEFAULT_COMPETITOR_FILTERS.maxVideos))),
    minViews: num(f.minViews, DEFAULT_COMPETITOR_FILTERS.minViews),
    minOutlier: num(f.minOutlier, DEFAULT_COMPETITOR_FILTERS.minOutlier),
    minEngagementRate: num(f.minEngagementRate, DEFAULT_COMPETITOR_FILTERS.minEngagementRate),
  };
}

/**
 * Tỉ lệ tương tác = (like + comment) / view.
 * View 0 (hoặc dữ liệu rác) -> 0, không chia cho 0.
 */
export function engagementRate(video = {}) {
  const { views, likes, comments } = video || {};
  const v = Number(views);
  if (!Number.isFinite(v) || v <= 0) return 0;
  const l = Math.max(0, num(likes));
  const c = Math.max(0, num(comments));
  return (l + c) / v;
}

/**
 * Điểm video đối thủ (làm tròn 2 chữ số).
 * Có baseline: điểm nổi bật nhân thêm thưởng tương tác.
 * Chưa có baseline: dùng log10(view + 1) / 5 để video lớn vẫn được điểm, nhưng thấp hơn video có baseline.
 */
export function competitorScore(video = {}) {
  const { views, likes, comments, baselineViews } = video || {};
  const er = engagementRate({ views, likes, comments });
  const bonus = 1 + Math.min(er, ER_CAP) * 10;
  const ratio = outlierRatio(views, baselineViews);
  let score;
  if (ratio != null) {
    score = ratio * bonus;
  } else {
    const v = Number(views);
    const base = Number.isFinite(v) && v > 0 ? Math.log10(v + 1) : 0;
    score = (base * bonus) / 5;
  }
  return Math.round(score * 100) / 100;
}

/**
 * Video có đạt điều kiện không:
 *  - đủ mới (ageDays <= recentDays),
 *  - đủ view (views >= minViews),
 *  - nổi bật (chưa có baseline thì bỏ qua, vì không có mức thường ngày để so),
 *  - có tương tác (engagementRate >= minEngagementRate).
 */
export function qualifiesCompetitorVideo(video, filters) {
  if (!video || typeof video !== "object") return false;
  const f = mergeFilters(filters);
  const age = Number(video.ageDays);
  if (Number.isFinite(age) && age > f.recentDays) return false;
  const views = Number(video.views);
  if (!Number.isFinite(views) || views < f.minViews) return false;
  if (engagementRate(video) < f.minEngagementRate) return false;
  const ratio = outlierRatio(views, video.baselineViews);
  if (ratio != null && ratio < f.minOutlier) return false;
  return true;
}

/**
 * Lọc + chống trùng + sắp xếp: video đạt điều kiện, mỗi videoId một lần, điểm giảm dần, cắt tối đa maxVideos.
 * Giữ bản ghi đầu tiên của mỗi videoId (bản sau là bản lặp của cùng video).
 */
export function rankCompetitorVideos(videos, filters) {
  const f = mergeFilters(filters);
  const seen = new Set();
  const out = [];
  for (const video of Array.isArray(videos) ? videos : []) {
    if (!video || !qualifiesCompetitorVideo(video, f)) continue;
    const id = video.videoId == null || video.videoId === "" ? null : String(video.videoId);
    if (id !== null) {
      if (seen.has(id)) continue;
      seen.add(id);
    }
    out.push({ ...video, score: competitorScore(video) });
  }
  out.sort((a, b) => b.score - a.score);
  return out.slice(0, f.maxVideos);
}
