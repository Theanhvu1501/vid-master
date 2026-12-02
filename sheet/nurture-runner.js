/**
 * Chạy "Nuôi kênh" cho nhiều GPM profile song song (spec §6.4).
 *
 * Orchestration: mở GPM profile, thu thập queue, xem video như người thật, like/dislike/comment
 * theo ngân sách run + ngày. Lỗi một profile không dừng profile khác; `signal` dừng giữa các bước.
 *
 * Toàn bộ phần chạm browser/mạng đi qua `deps` (inject để test không cần GPM/trình duyệt thật):
 *   { connectProfile, closeProfile, withProfileLock, collectCandidates, watchVideo,
 *     planInteractions, likeVideo, dislikeVideo, trySuggestionComment, totalsForDay, loadRuns, now? }
 */

import pLimit from "p-limit";
import { normalizeSource, buildNurtureQueue } from "./nurture-queue.js";
import { interruptibleSleep } from "./watch-session.js";
import { normalizeSettings } from "./nurture-store.js";

const STAGGER_MIN_MS = 3000;
const STAGGER_MAX_MS = 10000;
const BETWEEN_VIDEOS_MIN_MS = 3000;
const BETWEEN_VIDEOS_MAX_MS = 8000;

/** Số nguyên ngẫu nhiên trong [min, max]. */
const randInt = (min, max) => Math.floor(min + Math.random() * (max - min + 1));

/** `YYYY-MM-DD` của thời điểm hiện tại (hoặc của `deps.now()`). */
function todayKeyOf(now) {
  const n = typeof now === "function" ? now() : Date.now();
  return new Date(n).toISOString().slice(0, 10);
}

/** Tên GPM profile để khoá/connect — thiếu `gpmProfileId` thì lấy `id`. */
function gpmIdOf(profile) {
  return String(profile?.gpmProfileId ?? profile?.id ?? "").trim();
}

/** Giá trị số nguyên >= 0 (thiếu/rác -> 0). */
function count(v) {
  const n = Math.floor(Number(v));
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/**
 * Chạy nuôi kênh cho danh sách profile.
 *
 * @param {object} opts
 * @param {Array} opts.profiles
 * @param {object} [opts.settings]
 * @param {string} opts.gpmHost
 * @param {object} [opts.deps]
 * @param {function} [opts.onProgress]
 * @param {AbortSignal} [opts.signal]
 * @returns {Promise<{ results: Array, stopped: boolean }>}
 */
export async function runNurture({ profiles, settings = {}, gpmHost, deps = {}, onProgress, signal } = {}) {
  const cfg = normalizeSettings(settings);
  const list = Array.isArray(profiles) ? profiles : [];
  const emit = typeof onProgress === "function" ? onProgress : () => {};
  const aborted = () => !!(signal && signal.aborted);

  // Dừng sạch ngay khi đã bị hủy trước khi chạy — không chạm vào deps (ruling).
  if (aborted()) return { results: [], stopped: true };

  const limit = pLimit(cfg.concurrency || 1);

  const runOne = async (profile, index) => {
    const pid = String(profile?.id ?? "");
    const gpmId = gpmIdOf(profile);
    const result = {
      profileId: pid,
      gpmProfileId: gpmId,
      ok: false,
      watched: 0,
      liked: 0,
      disliked: 0,
      commented: 0,
      errors: [],
      warnings: [],
      stopped: false,
    };
    const emitStatus = (status, extra = {}) => emit({ type: "nurture", profileId: pid, gpmProfileId: gpmId, status, ...extra });

    try {
      // Stagger giữa các lần bắt đầu để không mở nhiều Chrome cùng lúc (spec §6.4.3).
      if (index > 0) await interruptibleSleep(randInt(STAGGER_MIN_MS, STAGGER_MAX_MS), signal);
      if (aborted()) {
        result.stopped = true;
        result.errors.push("Đã dừng trước khi chạy.");
        emitStatus("stopped");
        return result;
      }

      const src = normalizeSource(profile?.source);
      const need = Math.max(0, cfg.videosPerRun - src.videos.length);

      // Ngân sách tương tác còn lại trong NGÀY của profile (spec §6.4.6).
      const todayKey = todayKeyOf(deps.now);
      const runs = typeof deps.loadRuns === "function" ? deps.loadRuns() : [];
      const totals = typeof deps.totalsForDay === "function"
        ? deps.totalsForDay(runs, pid, todayKey)
        : { liked: 0, commented: 0 };
      const remainingLikesToday = Math.max(0, cfg.maxLikesPerDay - count(totals.liked));
      const remainingCommentsToday = Math.max(0, cfg.maxCommentsPerDay - count(totals.commented));

      emitStatus("connecting");

      const runFn = async () => {
        const conn = await deps.connectProfile(gpmHost, gpmId);
        const page = conn && conn.page;
        const browser = conn && conn.browser;

        emitStatus("collecting");
        const collected = (await deps.collectCandidates({
          page,
          source: src,
          need,
          onProgress: (e) => emit({
            type: "nurture",
            profileId: pid,
            gpmProfileId: gpmId,
            status: "collecting",
            message: e && e.key ? `${e.phase === "keyword" ? "Từ khóa" : "Kênh"} "${e.key}": ${e.collected} video` : undefined,
          }),
        })) || {};

        const queue = buildNurtureQueue({
          source: src,
          channelVideos: collected.channelVideos || {},
          keywordVideos: collected.keywordVideos || {},
          videosPerRun: cfg.videosPerRun,
          rng: Math.random,
        });
        const videos = queue.videos;
        result.warnings = queue.warnings;

        // Bộ đếm run cho ngân sách "theo run".
        let runLikes = 0;
        let runComments = 0;
        let runSuggested = 0;

        // Quyết định + thực hiện like/dislike/comment, trừ ngân sách run + ngày khi thành công.
        const interact = async () => {
          const plan = deps.planInteractions({
            likeRate: cfg.likeRate,
            dislikeRate: cfg.dislikeRate,
            commentRate: cfg.commentRate,
            maxLikes: cfg.maxLikesPerRun,
            maxComments: cfg.maxCommentsPerRun,
            remainingLikesToday,
            remainingCommentsToday,
            state: { likes: runLikes, comments: runComments },
          }, Math.random);

          if (plan.like) {
            emitStatus("liking");
            const r = await deps.likeVideo(page, Math.random);
            if (r && r.ok) { result.liked++; runLikes++; remainingLikesToday--; }
          } else if (plan.dislike) {
            const r = await deps.dislikeVideo(page, Math.random);
            if (r && r.ok) result.disliked++;
          }

          if (plan.comment) {
            emitStatus("commenting");
            const r = await deps.trySuggestionComment(page, cfg.commentAdapter, Math.random);
            if (r && r.ok) { result.commented++; runComments++; remainingCommentsToday--; }
          }
        };

        for (let i = 0; i < videos.length; i++) {
          if (aborted()) { result.stopped = true; break; }
          const video = videos[i];
          emitStatus("watching", { videoId: video.videoId, watched: result.watched, total: videos.length });

          const watchRes = await deps.watchVideo(page, {
            url: video.url,
            watchMinSec: cfg.watchMinSec,
            watchMaxSec: cfg.watchMaxSec,
            skipAds: cfg.skipAds,
            seekChance: cfg.seekChance,
            suggestedChance: cfg.suggestedChance,
          }, Math.random);

          result.watched++;
          await interact();

          // Video gợi ý là watch thêm: không cộng `total`, tối đa `maxSuggestedPerRun`, không chain.
          // Tương tác trên video gợi ý vẫn trừ ngân sách run/ngày (spec §6.4.8).
          if (watchRes && watchRes.suggestedClicked && runSuggested < cfg.maxSuggestedPerRun) {
            runSuggested++;
            await interact();
          }

          if (i < videos.length - 1) {
            await interruptibleSleep(randInt(BETWEEN_VIDEOS_MIN_MS, BETWEEN_VIDEOS_MAX_MS), signal);
          }
        }

        if (!cfg.keepBrowserOpen) {
          await deps.closeProfile(gpmHost, gpmId, { browser });
        }

        result.ok = true;
      };

      if (typeof deps.withProfileLock === "function") {
        await deps.withProfileLock(gpmId, runFn);
      } else {
        await runFn();
      }

      emitStatus(result.ok ? "done" : "error");
    } catch (err) {
      if (aborted() || (err && err.name === "AbortError")) {
        result.stopped = true;
        result.errors.push("Đã dừng.");
        emitStatus("stopped");
      } else {
        result.ok = false;
        result.errors.push(String((err && err.message) || err));
        emitStatus("error", { message: String((err && err.message) || err) });
      }
    }

    return result;
  };

  const results = await Promise.all(list.map((profile, index) => limit(() => runOne(profile, index))));
  const stopped = aborted() || results.some((r) => r.stopped);
  return { results, stopped };
}
