/**
 * Train kênh trắng để YouTube gợi ý video theo chủ đề.
 * Mở GPM profile → tìm video theo từ khóa → xem như thật (scroll, đợi).
 */

import { connectProfile } from "./gpm-client.js";
import { collectHomepageDeep, parseRelatedColumn } from "./trend-scraper.js";
import { withGpmProfileLock, isGpmProfileBusy } from "./gpm-lock.js";
import {
  searchYouTube,
  skipAdsIfAny,
  seekVideoRandomly,
  moveMouseRandomly,
  scrollByPx,
  openSuggestedVideo,
  watchVideo,
} from "./watch-session.js";

const rand = (min, max) => Math.floor(Math.random() * (max - min + 1)) + min;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// GPM host mặc định
const GPM_HOST = "127.0.0.1:19995";

// Khóa chống hai việc cùng đóng/mở một GPM profile nằm ở gpm-lock.js (dùng chung với quét tự động theo lịch).
const withProfileLock = withGpmProfileLock;
export { isGpmProfileBusy };

/** Mở một video bằng ĐÚNG GPM profile của kênh trắng (đã đăng nhập, đúng proxy) để xem như người dùng thật. */
export async function openVideoInProfile({ gpmProfileId, videoId, gpmHost = GPM_HOST }) {
  if (!gpmProfileId) throw new Error("Profile chưa chọn GPM profile");
  if (!/^[a-zA-Z0-9_-]{11}$/.test(String(videoId || ""))) throw new Error("Mã video không hợp lệ");
  return withProfileLock(gpmProfileId, async () => {
    const { page } = await connectProfile(gpmHost, gpmProfileId);
    await page.goto("https://www.youtube.com/watch?v=" + videoId, { waitUntil: "domcontentloaded", timeout: 30000 });
    return { ok: true };
  });
}

/**
 * Train profile bằng cách xem video theo từ khóa
 * @param {object} opts
 * @param {string} opts.gpmProfileId - ID profile GPM
 * @param {string[]} opts.keywords - Danh sách từ khóa để tìm và xem
 * @param {number} opts.videosPerKeyword - Số video xem mỗi từ khóa (mặc định 2)
 * @param {function} opts.onProgress - Callback báo tiến độ
 * @returns {Promise<{ok: boolean, watched: number, errors: string[]}>}
 */
export async function trainProfile(opts) {
  if (!opts?.gpmProfileId) throw new Error("Chưa chọn GPM profile");
  if (!opts?.keywords?.length) throw new Error("Chưa nhập từ khóa");
  return withProfileLock(opts.gpmProfileId, () => trainProfileUnlocked(opts));
}

async function trainProfileUnlocked({ gpmProfileId, gpmHost = GPM_HOST, keywords, videosPerKeyword = 2, suggestedPerVideo = 2, onProgress = () => {}, onSuggested = null }) {

  const errors = [];
  let watched = 0;
  let page, browser;

  try {
    onProgress({ step: "connect", message: "Đang kết nối GPM profile..." });
    const conn = await connectProfile(gpmHost, gpmProfileId);
    page = conn.page;
    browser = conn.browser;

    // Đi đến YouTube trước
    onProgress({ step: "open", message: "Đang mở YouTube..." });
    await page.goto("https://www.youtube.com", { waitUntil: "domcontentloaded", timeout: 30000 });
    await sleep(rand(2000, 4000));

    for (let ki = 0; ki < keywords.length; ki++) {
      const kw = keywords[ki].trim();
      if (!kw) continue;

      onProgress({ step: "search", message: `Tìm kiếm: "${kw}" (${ki + 1}/${keywords.length})`, keyword: kw });

      try {
        // Tìm kiếm trên YouTube
        await searchYouTube(page, kw);
        await sleep(rand(2000, 3000));

        // Lấy danh sách video từ kết quả tìm kiếm
        const videoLinks = await page.$$eval(
          'a#video-title[href*="/watch"], ytd-video-renderer a#thumbnail[href*="/watch"]',
          (els) => els.slice(0, 10).map((el) => el.href).filter(Boolean)
        );

        if (!videoLinks.length) {
          errors.push(`Không tìm thấy video cho "${kw}"`);
          continue;
        }

        // Xem một số video
        const toWatch = videoLinks.slice(0, videosPerKeyword);
        for (let vi = 0; vi < toWatch.length; vi++) {
          const url = toWatch[vi];
          onProgress({
            step: "watch",
            message: `Đang xem video ${vi + 1}/${toWatch.length} cho "${kw}"`,
            keyword: kw,
            videoIndex: vi + 1,
            total: toWatch.length,
          });

          try {
            await watchVideo(page, { url, suggestedChance: 0 });
            watched++;
            if (onSuggested) { try { onSuggested(await parseRelatedColumn(page)); } catch { /* thu không được thì thôi */ } }
            // Lướt tiếp sang video gợi ý cùng chủ đề ở cột bên phải để YouTube hiểu rõ sở thích hơn
            for (let si = 0; si < suggestedPerVideo; si++) {
              onProgress({ step: "suggested", message: `Bấm video gợi ý ${si + 1}/${suggestedPerVideo} (từ khóa "${kw}")`, keyword: kw });
              if (!(await openSuggestedVideo(page))) { errors.push("Không bấm được video gợi ý bên phải"); break; }
              await watchVideo(page, { url: null, suggestedChance: 0 });
              watched++;
              if (onSuggested) { try { onSuggested(await parseRelatedColumn(page)); } catch { /* bỏ qua */ } }
            }
          } catch (e) {
            errors.push(`Lỗi xem video: ${e.message}`);
          }

          // Nghỉ giữa các video
          if (vi < toWatch.length - 1) await sleep(rand(3000, 6000));
        }
      } catch (e) {
        errors.push(`Lỗi tìm "${kw}": ${e.message}`);
      }

      // Nghỉ giữa các từ khóa
      if (ki < keywords.length - 1) await sleep(rand(4000, 8000));
    }

    onProgress({ step: "done", message: `Hoàn thành! Đã xem ${watched} video.`, watched });
    return { ok: true, watched, errors };

  } catch (e) {
    return { ok: false, watched, errors: [...errors, e.message] };
  } finally {
    // Không đóng browser - để người dùng tiếp tục dùng nếu muốn
    // if (browser) try { await browser.close(); } catch {}
  }
}

/**
 * Quét sâu trang chủ YouTube của kênh trắng (sau khi train): tải lại trang chủ nhiều vòng, lướt dài, bấm các chip chủ đề,
 * và giữa các vòng bấm vào 1 video trên trang chủ để xem như thật (đổi gợi ý tiếp theo). Trả về video thô; việc lấy view/sub và lưu do trend-research lo.
 */
export async function getHomepageVideos(opts) {
  if (!opts?.gpmProfileId) throw new Error("Chưa chọn GPM profile");
  return withProfileLock(opts.gpmProfileId, () => getHomepageVideosUnlocked(opts));
}

async function getHomepageVideosUnlocked({ gpmProfileId, gpmHost = GPM_HOST, rounds = 4, watchBetween = true, onProgress = () => {}, onSuggested = null }) {
  try {
    onProgress({ step: "connect", message: "Đang kết nối GPM profile..." });
    const { page } = await connectProfile(gpmHost, gpmProfileId);

    const between = watchBetween ? async (pg, r) => {
      onProgress({ step: "watch", message: `Sau vòng ${r + 1}: xem thử 1 video trên trang chủ...` });
      const links = pg.locator('ytd-rich-item-renderer a[href*="/watch?v="]');
      const n = Math.min(await links.count(), 12);
      if (!n) return;
      const target = links.nth(rand(0, n - 1));
      await target.scrollIntoViewIfNeeded({ timeout: 3000 }).catch(() => {});
      await sleep(rand(800, 2000));
      await target.click({ timeout: 5000 });
      await pg.waitForLoadState("domcontentloaded", { timeout: 15000 }).catch(() => {});
      await watchVideo(pg, { url: null, suggestedChance: 0 });
      if (onSuggested) { try { onSuggested(await parseRelatedColumn(pg)); } catch { /* bỏ qua */ } }
    } : null;

    const videos = await collectHomepageDeep(page, { rounds, between, onProgress: (message) => onProgress({ step: "collect", message }) });
    onProgress({ step: "done", message: `Thu thập được ${videos.length} video`, count: videos.length });
    return { ok: true, videos };
  } catch (e) {
    return { ok: false, videos: [], error: e.message };
  }
}
