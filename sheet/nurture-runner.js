/**
 * Chạy "Nuôi kênh" cho nhiều GPM profile song song (spec §6.4).
 *
 * Orchestration: mở GPM profile, thu thập queue, xem video như người thật, like/dislike/comment
 * theo ngân sách run + ngày. Lỗi một profile không dừng profile khác; `signal` dừng giữa các bước.
 *
 * Toàn bộ phần chạm browser/mạng đi qua `deps` (inject để test không cần GPM/trình duyệt thật):
 *   { connectProfile, closeProfile, withProfileLock, collectCandidates, watchVideo,
 *     planInteractions, likeVideo, dislikeVideo, trySuggestionComment, totalsForDay, loadRuns,
 *     readVideoContext?, postComment?, writeAiComment?, commentedVideoIds?, recordComment?, checkSignedIn?, now?, sleep? }
 * `deps.sleep(ms)` là tuỳ chọn — chỉ dùng để test không phải chờ thật (mặc định `interruptibleSleep`).
 */

import pLimit from "p-limit";
import { normalizeSource, buildNurtureQueue } from "./nurture-queue.js";
import { interruptibleSleep } from "./watch-session.js";
import { normalizeSettings, dayKeyOf } from "./nurture-store.js";

const STAGGER_MIN_MS = 3000;
const STAGGER_MAX_MS = 10000;
const BETWEEN_VIDEOS_MIN_MS = 3000;
const BETWEEN_VIDEOS_MAX_MS = 8000;

/** Số nguyên ngẫu nhiên trong [min, max]. */
const randInt = (min, max) => Math.floor(min + Math.random() * (max - min + 1));

/** Bóc videoId 11 ký tự từ URL watch hiện tại; rỗng nếu không đọc được. */
const videoIdFromUrl = (url) => {
  const m = /[?&]v=([\w-]{11})/.exec(String(url || ""));
  return m ? m[1] : "";
};

/** Thời điểm hiện tại (ms), hoặc của `deps.now()` khi test. */
const nowMs = (now) => (typeof now === "function" ? now() : Date.now());

/** `YYYY-MM-DD` hôm nay theo giờ máy. */
function todayKeyOf(now) {
  return dayKeyOf(nowMs(now));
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
  // Hàm ngủ: mặc định `interruptibleSleep` (dừng được khi abort); test có thể inject `deps.sleep`.
  const nap = typeof deps.sleep === "function"
    ? (ms) => deps.sleep(ms)
    : (ms) => interruptibleSleep(ms, signal);

  // Dừng sạch ngay khi đã bị hủy trước khi chạy — không chạm vào deps (ruling).
  if (aborted()) return { results: [], stopped: true };

  // Video đã có profile nhà mình bình luận (lịch sử + trong lượt này). Dùng chung cho mọi profile đang chạy.
  const taken = new Set();
  try { if (typeof deps.commentedVideoIds === "function") for (const id of deps.commentedVideoIds() || []) if (id) taken.add(String(id)); } catch { /* không đọc được lịch sử thì coi như chưa có */ }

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

    // Đánh dấu đã connect để `finally` biết có cần đóng profile hay không.
    let connected = false;
    let browser = null;
    let pageRef = null;
    let signedIn = null;   // true/false = kết quả kiểm đăng nhập ở video đầu; null = chưa kiểm được

    try {
      // Stagger giữa các lần bắt đầu để không mở nhiều Chrome cùng lúc (spec §6.4.3).
      if (index > 0) await nap(randInt(STAGGER_MIN_MS, STAGGER_MAX_MS));
      if (aborted()) {
        result.stopped = true;
        result.errors.push("Đã dừng trước khi chạy.");
        return result;
      }

      const src = normalizeSource(profile?.source);
      const need = Math.max(0, cfg.videosPerRun - src.videos.length);

      // Ngân sách tương tác còn lại trong NGÀY của profile (spec §6.4.6).
      // `let` vì sẽ bị trừ dần sau mỗi like/comment thành công.
      const todayKey = todayKeyOf(deps.now);
      const runs = typeof deps.loadRuns === "function" ? deps.loadRuns() : [];
      const totals = typeof deps.totalsForDay === "function"
        ? deps.totalsForDay(runs, pid, todayKey)
        : { liked: 0, commented: 0 };
      let remainingLikesToday = Math.max(0, cfg.maxLikesPerDay - count(totals.liked));
      let remainingCommentsToday = Math.max(0, cfg.maxCommentsPerDay - count(totals.commented));

      // Profile mới thêm vào Nuôi kênh: mấy ngày đầu chỉ xem và like. Tài khoản vừa tạo mà bình luận ngay rất dễ bị để ý.
      const ageMs = nowMs(deps.now) - Date.parse(String(profile?.createdAt || ""));
      if (cfg.commentAfterDays > 0 && Number.isFinite(ageMs) && ageMs < cfg.commentAfterDays * 86400000) {
        remainingCommentsToday = 0;
        const left = Math.max(1, Math.ceil(cfg.commentAfterDays - ageMs / 86400000));
        emitStatus("warming", { message: `profile mới: chỉ xem và like, còn ${left} ngày nữa mới bình luận` });
      }

      emitStatus("connecting");

      const runFn = async () => {
        const conn = await deps.connectProfile(gpmHost, gpmId);
        connected = true;
        browser = conn && conn.browser;
        const page = conn && conn.page;
        pageRef = page;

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
        let loggedOut = false;

        // Quyết định + thực hiện like/dislike/comment, trừ ngân sách run + ngày khi thành công.
        const interact = async (video = {}) => {
          const videoId = video.videoId || "";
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
            emitStatus("liking", { videoId });
            const r = await deps.likeVideo(page, Math.random);
            // `already: true` = nút like đã bật sẵn (không phải hành động mới) → không trừ ngân sách.
            if (r && r.ok && !r.already) {
              result.liked++; runLikes++; remainingLikesToday--;
              emitStatus("liked", { videoId, liked: result.liked });
            } else if (r && r.already) {
              emitStatus("like-skipped", { videoId, message: r.message || "đã like rồi" });
            } else {
              emitStatus("like-failed", { videoId, message: (r && r.message) || "không like được" });
            }
          } else if (plan.dislike) {
            const r = await deps.dislikeVideo(page, Math.random);
            if (r && r.ok && !r.already) result.disliked++;
          }

          if (plan.comment && videoId && taken.has(videoId)) {
            // Hai profile của cùng một người bình luận dưới một video là dấu vết dễ bị gom lại nhất -> bỏ qua.
            emitStatus("comment-skipped", { videoId, message: "bỏ bình luận: video này đã có một profile của bạn bình luận" });
          } else if (plan.comment) {
            // Giữ chỗ NGAY (trước mọi await) để profile chạy song song không cùng bình luận video này.
            if (videoId) taken.add(videoId);
            emitStatus("commenting", { videoId });
            let r, vctx = null, written = null;
            try {
              if (cfg.aiComment && typeof deps.writeAiComment === "function" && typeof deps.readVideoContext === "function" && typeof deps.postComment === "function") {
                // AI viết theo nội dung video: đọc trang -> nhờ AI viết -> gõ và gửi. Bước nào hỏng thì bỏ bình luận này, không dừng lượt xem.
                vctx = await deps.readVideoContext(page);
                if (!vctx || !vctx.title) r = { ok: false, message: "không đọc được nội dung video" };
                else if (vctx.commentsOff) r = { ok: false, message: "video tắt bình luận" };
                else {
                  written = await deps.writeAiComment(vctx, signal);
                  if (!written || !written.ok) r = { ok: false, message: (written && written.message) || "AI không viết được bình luận" };
                  else if (aborted()) r = { ok: false, message: "đã dừng" };
                  else { r = await deps.postComment(page, written.text, Math.random); if (r && r.ok) r = { ...r, text: written.text }; }
                }
              } else {
                r = await deps.trySuggestionComment(page, cfg.commentAdapter, Math.random);
              }
            } catch (e) { r = { ok: false, message: String((e && e.message) || e) }; }
            if (r && r.ok) {
              result.commented++; runComments++; remainingCommentsToday--;
              emitStatus("commented", { videoId, message: (r.text ? "đã bình luận: " + r.text : "đã bình luận") + (r.text && r.confirmed === false ? " (đã gửi nhưng chưa thấy hiện trong danh sách)" : "") });
              // Ghi lịch sử: để xem lại AI đã viết gì dưới tên kênh, và để lần sau không bình luận lại video này.
              if (typeof deps.recordComment === "function") {
                try {
                  deps.recordComment({
                    profileId: pid, gpmProfileId: gpmId, profileName: String(profile?.name || ""), videoId,
                    title: (vctx && vctx.title) || "", channel: (vctx && vctx.channel) || "",
                    text: r.text || "", style: (written && written.style) || "",
                    commentId: r.commentId || "", confirmed: r.confirmed === true,
                  });
                } catch { /* không ghi được lịch sử thì lượt chạy vẫn tiếp tục */ }
              }
            } else {
              if (videoId) taken.delete(videoId); // chưa đăng được -> nhả chỗ
              if (cfg.aiComment || (cfg.commentAdapter && cfg.commentAdapter.enabled)) {
                emitStatus("comment-skipped", { videoId, message: "bỏ bình luận: " + ((r && r.message) || "không rõ lý do") });
              }
            }
          }
        };

        for (let i = 0; i < videos.length; i++) {
          if (aborted()) { result.stopped = true; break; }
          const video = videos[i];
          emitStatus("watching", { videoId: video.videoId, watched: result.watched, total: videos.length });

          const canSuggest = runSuggested < cfg.maxSuggestedPerRun;
          const watchRes = await deps.watchVideo(page, {
            url: video.url,
            watchMinSec: cfg.watchMinSec,
            watchMaxSec: cfg.watchMaxSec,
            skipAds: cfg.skipAds,
            seekChance: cfg.seekChance,
            // Hết ngân sách gợi ý thì không để watchVideo bấm sang video liên quan nữa.
            suggestedChance: canSuggest ? cfg.suggestedChance : 0,
            // Tương tác video chính khi vẫn còn ở trang video chính, trước khi watchVideo
            // có thể chuyển sang video gợi ý.
            onWatched: async () => {
              if (aborted()) return;
              // Video đầu tiên: xem profile còn đăng nhập không. Đã đăng xuất thì xem tiếp cũng không nuôi được gì -> dừng profile này và báo.
              if (i === 0 && typeof deps.checkSignedIn === "function") { signedIn = await deps.checkSignedIn(page); if (signedIn === false) { loggedOut = true; return; } }
              await interact(video);
            },
          }, Math.random);

          result.watched++;
          if (loggedOut) throw new Error("Profile đã đăng xuất khỏi YouTube. Mở profile trong GPM, đăng nhập lại rồi chạy tiếp.");

          // Video gợi ý là watch thêm: không cộng `total`, tối đa `maxSuggestedPerRun`, không chain.
          // Phải xem tiếp video gợi ý (không phải chỉ đứng vài giây) rồi mới tương tác.
          // Tương tác trên video gợi ý vẫn trừ ngân sách run/ngày (spec §6.4.8).
          if (watchRes && watchRes.suggestedClicked && runSuggested < cfg.maxSuggestedPerRun) {
            if (aborted()) {
              result.stopped = true;
            } else {
              runSuggested++;
              const suggestedId = videoIdFromUrl(typeof page?.url === "function" ? page.url() : "");
              emitStatus("watching", { videoId: suggestedId, suggested: true, watched: result.watched, total: videos.length });
              await deps.watchVideo(page, {
                watchMinSec: cfg.watchMinSec,
                watchMaxSec: cfg.watchMaxSec,
                skipAds: cfg.skipAds,
                seekChance: cfg.seekChance,
                suggestedChance: 0,
              }, Math.random);
              if (!aborted()) await interact({ videoId: suggestedId, suggested: true });
            }
          }

          if (i < videos.length - 1) {
            await nap(randInt(BETWEEN_VIDEOS_MIN_MS, BETWEEN_VIDEOS_MAX_MS));
          }
        }

        // Chỉ đánh dấu thành công khi KHÔNG bị hủy giữa chừng (abort => ok giữ false).
        if (aborted()) {
          result.stopped = true;
        } else {
          result.ok = true;
        }
      };

      if (typeof deps.withProfileLock === "function") {
        await deps.withProfileLock(gpmId, runFn);
      } else {
        await runFn();
      }
    } catch (err) {
      if (aborted() || (err && err.name === "AbortError")) {
        result.stopped = true;
        result.errors.push("Đã dừng.");
      } else {
        result.ok = false;
        result.errors.push(String((err && err.message) || err));
      }
    } finally {
      // Luôn đóng profile sau khi đã connect (kể cả khi lỗi/hủy), trừ khi giữ browser mở.
      // Lỗi đóng không được che lỗi gốc — chỉ ghi thêm vào errors.
      // Trước khi đóng: báo cho bên ngoài biết profile còn đăng nhập không (để cập nhật cột "Kênh YouTube" mà không phải mở profile lần nữa).
      if (connected && signedIn !== null && typeof deps.afterProfile === "function") {
        try { await deps.afterProfile({ gpmProfileId: gpmId, page: pageRef, signedIn, stopped: aborted() }); } catch { /* chỉ là ghi chú thêm, không ảnh hưởng kết quả nuôi */ }
      }
      if (connected && !cfg.keepBrowserOpen) {
        try {
          await deps.closeProfile(gpmHost, gpmId, { browser });
        } catch (closeErr) {
          result.errors.push(`closeProfile: ${String((closeErr && closeErr.message) || closeErr)}`);
        }
      }

      // Trạng thái cuối: stopped > error > done. Kèm thông báo lỗi gần nhất nếu có.
      const finalStatus = result.stopped ? "stopped" : result.ok ? "done" : "error";
      const finalMessage = !result.stopped && !result.ok && result.errors.length
        ? { message: result.errors[result.errors.length - 1] }
        : {};
      emitStatus(finalStatus, finalMessage);
    }

    return result;
  };

  const results = await Promise.all(list.map((profile, index) => limit(() => runOne(profile, index))));
  const stopped = aborted() || results.some((r) => r.stopped);
  return { results, stopped };
}
