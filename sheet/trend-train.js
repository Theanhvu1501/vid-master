/**
 * Train kênh trắng để YouTube gợi ý video theo chủ đề.
 * Mở GPM profile → tìm video theo từ khóa → xem như thật (scroll, đợi).
 */

import { connectProfile } from "./gpm-client.js";
import { collectHomepageDeep, parseRelatedColumn } from "./trend-scraper.js";

const WATCH_DURATION_MIN = 45_000;  // tối thiểu 45 giây
const WATCH_DURATION_MAX = 120_000; // tối đa 2 phút
const rand = (min, max) => Math.floor(Math.random() * (max - min + 1)) + min;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// GPM host mặc định
const GPM_HOST = "127.0.0.1:19995";

// connectProfile ĐÓNG phiên đang mở của profile rồi mở lại, nên 2 việc cùng dùng 1 profile sẽ cắt ngang nhau.
// Giữ danh sách profile đang bận để từ chối việc thứ hai thay vì làm hỏng việc đang chạy.
const busyProfiles = new Set();
export const isGpmProfileBusy = (id) => busyProfiles.has(id);
async function withProfileLock(id, fn) {
  if (busyProfiles.has(id)) throw new Error("GPM profile này đang chạy một tác vụ khác (train/quét). Đợi xong rồi thử lại.");
  busyProfiles.add(id);
  try { return await fn(); } finally { busyProfiles.delete(id); }
}

/** Mở một video bằng ĐÚNG GPM profile của kênh trắng (đã đăng nhập, đúng proxy) để xem như người dùng thật. */
export async function openVideoInProfile({ gpmProfileId, videoId }) {
  if (!gpmProfileId) throw new Error("Profile chưa chọn GPM profile");
  if (!/^[a-zA-Z0-9_-]{11}$/.test(String(videoId || ""))) throw new Error("Mã video không hợp lệ");
  return withProfileLock(gpmProfileId, async () => {
    const { page } = await connectProfile(GPM_HOST, gpmProfileId);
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

async function trainProfileUnlocked({ gpmProfileId, keywords, videosPerKeyword = 2, suggestedPerVideo = 2, onProgress = () => {}, onSuggested = null }) {

  const errors = [];
  let watched = 0;
  let page, browser;

  try {
    onProgress({ step: "connect", message: "Đang kết nối GPM profile..." });
    const conn = await connectProfile(GPM_HOST, gpmProfileId);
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
            await watchVideo(page, url);
            watched++;
            if (onSuggested) { try { onSuggested(await parseRelatedColumn(page)); } catch { /* thu không được thì thôi */ } }
            // Lướt tiếp sang video gợi ý cùng chủ đề ở cột bên phải để YouTube hiểu rõ sở thích hơn
            for (let si = 0; si < suggestedPerVideo; si++) {
              onProgress({ step: "suggested", message: `Bấm video gợi ý ${si + 1}/${suggestedPerVideo} (từ khóa "${kw}")`, keyword: kw });
              if (!(await openSuggestedVideo(page))) { errors.push("Không bấm được video gợi ý bên phải"); break; }
              await watchVideo(page, null);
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
 * Tìm kiếm trên YouTube
 */
async function searchYouTube(page, keyword) {
  // Click vào ô tìm kiếm
  const searchInput = page.locator('input#search, input[name="search_query"]').first();
  await searchInput.click();
  await sleep(500);

  // Xóa nội dung cũ và gõ từ khóa
  await searchInput.fill("");
  await sleep(300);

  // Gõ từng ký tự như người thật (tốc độ không đều)
  for (const char of keyword) {
    await searchInput.type(char, { delay: rand(30, 180) });
    // Đôi khi dừng lại như đang nghĩ
    if (Math.random() < 0.1) await sleep(rand(200, 500));
  }
  await sleep(rand(500, 1000));

  // Bấm Enter hoặc click nút tìm kiếm
  await page.keyboard.press("Enter");
  await page.waitForLoadState("domcontentloaded", { timeout: 15000 });
  await sleep(rand(1500, 3000));
}

/**
 * Skip quảng cáo nếu có
 */
async function skipAdsIfAny(page) {
  // Đợi và skip quảng cáo nhiều lần (có thể có 2 ads liên tiếp)
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      // Chờ nút Skip xuất hiện (thường sau 5 giây)
      const skipBtn = page.locator('.ytp-ad-skip-button, .ytp-ad-skip-button-modern, .ytp-skip-ad-button, [class*="skip-button"], button:has-text("Skip")').first();
      await skipBtn.waitFor({ state: "visible", timeout: 8000 });
      await sleep(rand(500, 1500)); // Đợi như người thật, không skip ngay
      await skipBtn.click();
      await sleep(rand(1000, 2000));
    } catch {
      // Không có nút skip hoặc không có quảng cáo
      break;
    }
  }

  // Đôi khi có overlay quảng cáo nhỏ, đóng nó
  try {
    const closeOverlay = page.locator('.ytp-ad-overlay-close-button, [class*="close-button"]').first();
    if (await closeOverlay.isVisible({ timeout: 1000 })) {
      await closeOverlay.click();
      await sleep(500);
    }
  } catch { /* không có overlay */ }
}

/**
 * Tua video ngẫu nhiên như người thật
 */
async function seekVideoRandomly(page) {
  try {
    // Lấy thời lượng video
    const duration = await page.evaluate(() => {
      const video = document.querySelector("video");
      return video ? video.duration : 0;
    });

    if (duration > 60) { // Chỉ tua nếu video dài hơn 1 phút
      // Tua đến vị trí ngẫu nhiên (10% - 70% video)
      const seekTo = duration * (rand(10, 70) / 100);

      // Click vào progress bar để tua (giống người dùng)
      const progressBar = page.locator(".ytp-progress-bar").first();
      if (await progressBar.isVisible({ timeout: 2000 })) {
        const box = await progressBar.boundingBox();
        if (box) {
          const clickX = box.x + (box.width * (seekTo / duration));
          const clickY = box.y + box.height / 2;
          await page.mouse.click(clickX, clickY);
          await sleep(rand(1000, 2000));
        }
      }
    }
  } catch { /* bỏ qua lỗi tua */ }
}

/**
 * Di chuyển chuột ngẫu nhiên như người thật
 */
async function moveMouseRandomly(page) {
  try {
    const x = rand(100, 800);
    const y = rand(100, 500);
    await page.mouse.move(x, y, { steps: rand(5, 15) });
    await sleep(rand(100, 300));
  } catch { /* bỏ qua */ }
}

/** Cuộn trang (giá trị tính ở Node rồi truyền vào trình duyệt). */
async function scrollByPx(page, dy) {
  try { await page.evaluate((d) => window.scrollBy(0, d), dy); } catch { /* trang đang chuyển */ }
}

/**
 * Bấm sang một video trong cột GỢI Ý bên phải (như người dùng lướt tiếp), rồi xem như video thường.
 * Trả true nếu đã chuyển được sang video khác.
 */
async function openSuggestedVideo(page) {
  const sel = '#related a[href*="/watch?v="], ytd-watch-next-secondary-results-renderer a[href*="/watch?v="], ytd-compact-video-renderer a[href*="/watch?v="]';
  try {
    await page.evaluate(() => window.scrollTo(0, 0));
    const links = page.locator(sel);
    await links.first().waitFor({ state: "visible", timeout: 8000 });
    const n = Math.min(await links.count(), 8);
    if (!n) return false;
    const target = links.nth(rand(0, n - 1));
    await target.scrollIntoViewIfNeeded({ timeout: 3000 }).catch(() => {});
    await moveMouseRandomly(page);
    await sleep(rand(800, 2000)); // đọc tiêu đề một chút rồi mới bấm
    const before = page.url();
    await target.click({ timeout: 5000 });
    await page.waitForLoadState("domcontentloaded", { timeout: 15000 }).catch(() => {});
    await sleep(rand(1500, 3000));
    return page.url() !== before;
  } catch { return false; }
}

/**
 * Xem video như người thật
 */
async function watchVideo(page, url) {
  if (url) await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30000 });
  await sleep(rand(2000, 4000));

  // Đợi video player load
  try {
    await page.waitForSelector("video", { timeout: 10000 });
  } catch {
    await sleep(5000);
  }

  // Skip quảng cáo nếu có
  await skipAdsIfAny(page);

  // Đợi video bắt đầu chạy
  await sleep(rand(3000, 5000));

  // Di chuyển chuột ngẫu nhiên
  await moveMouseRandomly(page);

  // Cuộn xuống một chút (như đọc mô tả)
  await scrollByPx(page, rand(250, 350));
  await sleep(rand(2000, 4000));

  // Đôi khi mở rộng mô tả
  if (Math.random() < 0.3) {
    try {
      const expandBtn = page.locator('#expand, tp-yt-paper-button#expand, [aria-label*="more"], #description-inline-expander').first();
      if (await expandBtn.isVisible({ timeout: 1000 })) {
        await expandBtn.click();
        await sleep(rand(1500, 3000));
      }
    } catch { /* không có nút expand */ }
  }

  // Cuộn xuống xem comments
  await scrollByPx(page, rand(300, 500));
  await sleep(rand(3000, 6000));

  // Cuộn lên lại xem video
  await page.evaluate(() => window.scrollTo(0, 0));
  await sleep(rand(1000, 2000));

  // Đôi khi tua video (30% chance)
  if (Math.random() < 0.3) {
    await seekVideoRandomly(page);
  }

  // Xem video trong khoảng thời gian ngẫu nhiên
  const watchTime = rand(WATCH_DURATION_MIN, WATCH_DURATION_MAX);

  // Chia thành nhiều đoạn, có hành động giữa chừng
  const segments = rand(2, 4);
  const segmentTime = Math.floor(watchTime / segments);

  for (let i = 0; i < segments; i++) {
    await sleep(segmentTime);

    // Hành động ngẫu nhiên giữa chừng
    const action = Math.random();
    if (action < 0.2) {
      // Di chuyển chuột
      await moveMouseRandomly(page);
    } else if (action < 0.35) {
      // Cuộn nhẹ
      await scrollByPx(page, rand(-100, 100));
    } else if (action < 0.45) {
      // Tua video
      await seekVideoRandomly(page);
    }
    // 55% còn lại: không làm gì, chỉ xem
  }

  // Đôi khi pause rồi play lại (như đang làm việc khác)
  if (Math.random() < 0.15) {
    try {
      await page.keyboard.press("k"); // Phím tắt pause/play của YouTube
      await sleep(rand(2000, 5000));
      await page.keyboard.press("k");
      await sleep(rand(1000, 2000));
    } catch { /* bỏ qua */ }
  }

  // Cuộn lại trước khi rời đi
  if (Math.random() > 0.5) {
    await scrollByPx(page, rand(100, 300));
    await sleep(rand(1000, 3000));
    await page.evaluate(() => window.scrollTo(0, 0));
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

async function getHomepageVideosUnlocked({ gpmProfileId, rounds = 4, watchBetween = true, onProgress = () => {}, onSuggested = null }) {
  try {
    onProgress({ step: "connect", message: "Đang kết nối GPM profile..." });
    const { page } = await connectProfile(GPM_HOST, gpmProfileId);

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
      await watchVideo(pg, null);
      if (onSuggested) { try { onSuggested(await parseRelatedColumn(pg)); } catch { /* bỏ qua */ } }
    } : null;

    const videos = await collectHomepageDeep(page, { rounds, between, onProgress: (message) => onProgress({ step: "collect", message }) });
    onProgress({ step: "done", message: `Thu thập được ${videos.length} video`, count: videos.length });
    return { ok: true, videos };
  } catch (e) {
    return { ok: false, videos: [], error: e.message };
  }
}
