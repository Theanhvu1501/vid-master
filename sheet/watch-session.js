/**
 * Watch-session: các hàm dùng chung cho việc xem video như người thật.
 * Tách từ trend-train.js để dùng lại cho nuoi-kenh và các module khác.
 */

// ─── Constants & Helpers ─────────────────────────────────────────────────────

export const DEFAULT_WATCH_OPTIONS = {
  watchMinSec: 45,
  watchMaxSec: 120,
  skipAds: true,
  seekChance: 0.3,
  suggestedChance: 0.2,
};

const rand = (min, max) => Math.floor(Math.random() * (max - min + 1)) + min;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ─── Pure helpers ────────────────────────────────────────────────────────────

/**
 * Clamp các giá trị số về hợp lệ; watchMaxSec >= watchMinSec; chances trong [0,1].
 */
export function normalizeWatchOptions(options) {
  const o = { ...DEFAULT_WATCH_OPTIONS, ...options };

  // Clamp watchMinSec to positive
  o.watchMinSec = Math.max(1, Math.floor(Number(o.watchMinSec) || DEFAULT_WATCH_OPTIONS.watchMinSec));

  // Clamp watchMaxSec to positive and >= watchMinSec
  o.watchMaxSec = Math.max(1, Math.floor(Number(o.watchMaxSec) || DEFAULT_WATCH_OPTIONS.watchMaxSec));
  if (o.watchMaxSec < o.watchMinSec) o.watchMaxSec = o.watchMinSec;

  // Clamp chances to [0, 1]
  o.seekChance = Math.max(0, Math.min(1, Number(o.seekChance) || 0));
  o.suggestedChance = Math.max(0, Math.min(1, Number(o.suggestedChance) || 0));

  // skipAds stays boolean
  o.skipAds = Boolean(o.skipAds);

  // Preserve url if passed (not in DEFAULT_WATCH_OPTIONS)
  if (options && typeof options === "object" && "url" in options) {
    o.url = options.url;
  }

  return o;
}

/**
 * Clamp thời gian xem về max(min, min(max, floor(duration*0.9))).
 * Không vượt 90% thời lượng video.
 */
export function clampWatchDuration(videoDurationSec, minSec, maxSec) {
  const capped = Math.floor(videoDurationSec * 0.9);
  return Math.max(minSec, Math.min(maxSec, capped));
}

/**
 * Đọc thời lượng video (giây) từ trang hiện tại.
 * Trả 0 nếu không lấy được (video chưa load, trang lỗi, ...).
 */
export async function readVideoDuration(page) {
  try {
    const raw = await page.evaluate(() => {
      const v = document.querySelector("video");
      return v && Number.isFinite(v.duration) ? v.duration : 0;
    });
    const n = Number(raw);
    return Number.isFinite(n) && n > 0 ? n : 0;
  } catch {
    return 0;
  }
}

/**
 * Chọn số giây xem: ngẫu nhiên trong [minSec, maxSec], nhưng không vượt 90% thời lượng video
 * (dùng `clampWatchDuration`). `durationSec` <= 0 hoặc không hữu hạn => bỏ qua giới hạn
 * thời lượng (giữ hành vi cũ: xem trong khoảng [min, max]).
 */
export function pickWatchSeconds(durationSec, minSec, maxSec, rng = Math.random) {
  const min = Math.max(0, Math.floor(Number(minSec) || 0));
  const max = Math.max(min, Math.floor(Number(maxSec) || 0));
  const r = typeof rng === "function" ? Number(rng()) : NaN;
  const frac = Number.isFinite(r) ? Math.min(Math.max(r, 0), 0.9999999) : Math.random();
  let sec = min + Math.floor(frac * (max - min + 1));
  if (sec > max) sec = max;
  const dur = Number(durationSec);
  if (Number.isFinite(dur) && dur > 0) {
    const cap = clampWatchDuration(dur, min, max);
    if (sec > cap) sec = cap;
  }
  return sec;
}

/**
 * Chia tổng thời gian (ms) thành 2..4 đoạn nguyên dương, tổng bằng totalMs.
 * rng() ∈ [0,1) → số đoạn; rng()=0 → 2 đoạn.
 */
export function planWatchSegments(totalMs, rng = Math.random) {
  const n = Math.floor(rng() * 3) + 2; // 2..4
  if (totalMs < n) return [totalMs];
  const segments = [];
  let remaining = totalMs;
  for (let i = 0; i < n - 1; i++) {
    const segsLeft = n - i;
    const maxTake = remaining - (segsLeft - 1); // leave ≥1 for each remaining
    const take = Math.max(1, Math.min(maxTake, Math.floor(rng() * maxTake) + 1));
    segments.push(take);
    remaining -= take;
  }
  segments.push(remaining);
  return segments;
}

/**
 * Sleep có thể hủy bằng AbortSignal. Rejects AbortError khi signal đã abort.
 */
export function interruptibleSleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException("The operation was aborted.", "AbortError"));
      return;
    }
    const timer = setTimeout(resolve, ms);
    if (signal) {
      signal.addEventListener(
        "abort",
        () => {
          clearTimeout(timer);
          reject(new DOMException("The operation was aborted.", "AbortError"));
        },
        { once: true },
      );
    }
  });
}

// ─── Browser helpers (Playwright page) ───────────────────────────────────────

/**
 * Tìm kiếm trên YouTube
 */
export async function searchYouTube(page, keyword) {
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
export async function skipAdsIfAny(page, sleepFn = sleep) {
  // Đợi và skip quảng cáo nhiều lần (có thể có 2 ads liên tiếp)
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      // Chờ nút Skip xuất hiện (thường sau 5 giây)
      const skipBtn = page.locator('.ytp-ad-skip-button, .ytp-ad-skip-button-modern, .ytp-skip-ad-button, [class*="skip-button"], button:has-text("Skip")').first();
      await skipBtn.waitFor({ state: "visible", timeout: 8000 });
      await sleepFn(rand(500, 1500)); // Đợi như người thật, không skip ngay
      await skipBtn.click();
      await sleepFn(rand(1000, 2000));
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
      await sleepFn(500);
    }
  } catch { /* không có overlay */ }
}

/**
 * Tua video ngẫu nhiên như người thật
 */
export async function seekVideoRandomly(page, sleepFn = sleep) {
  try {
    // Lấy thời lượng video
    const duration = await readVideoDuration(page);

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
          await sleepFn(rand(1000, 2000));
        }
      }
    }
  } catch { /* bỏ qua lỗi tua */ }
}

/**
 * Di chuyển chuột ngẫu nhiên như người thật
 */
export async function moveMouseRandomly(page, sleepFn = sleep) {
  try {
    const x = rand(100, 800);
    const y = rand(100, 500);
    await page.mouse.move(x, y, { steps: rand(5, 15) });
    await sleepFn(rand(100, 300));
  } catch { /* bỏ qua */ }
}

/** Cuộn trang (giá trị tính ở Node rồi truyền vào trình duyệt). */
export async function scrollByPx(page, dy) {
  try { await page.evaluate((d) => window.scrollBy(0, d), dy); } catch { /* trang đang chuyển */ }
}

/**
 * Bấm sang một video trong cột GỢI Ý bên phải (như người dùng lướt tiếp), rồi xem như video thường.
 * Trả true nếu đã chuyển được sang video khác.
 */
export async function openSuggestedVideo(page, sleepFn = sleep) {
  const sel = '#related a[href*="/watch?v="], ytd-watch-next-secondary-results-renderer a[href*="/watch?v="], ytd-compact-video-renderer a[href*="/watch?v="]';
  try {
    await page.evaluate(() => window.scrollTo(0, 0));
    const links = page.locator(sel);
    await links.first().waitFor({ state: "visible", timeout: 8000 });
    const n = Math.min(await links.count(), 8);
    if (!n) return false;
    const target = links.nth(rand(0, n - 1));
    await target.scrollIntoViewIfNeeded({ timeout: 3000 }).catch(() => {});
    await moveMouseRandomly(page, sleepFn);
    await sleepFn(rand(800, 2000)); // đọc tiêu đề một chút rồi mới bấm
    const before = page.url();
    await target.click({ timeout: 5000 });
    await page.waitForLoadState("domcontentloaded", { timeout: 15000 }).catch(() => {});
    await sleepFn(rand(1500, 3000));
    return page.url() !== before;
  } catch { return false; }
}

/**
 * Xem video như người thật.
 * @param {object} page - Playwright page
 * @param {object} [options={}] - Watch options merged over DEFAULT_WATCH_OPTIONS; `url` (string|null) opens that video first;
 *   `sleep` (function) thay hàm ngủ (chỉ dùng cho test).
 * @param {function} [rng=Math.random] - Random function [0,1) → number
 * @returns {Promise<{suggestedClicked: boolean}>}
 */
export async function watchVideo(page, options = {}, rng = Math.random) {
  const opts = normalizeWatchOptions(options || {});
  const url = options?.url ?? null;
  const random = rng;
  const sleepFn = typeof opts.sleep === "function" ? opts.sleep : sleep;

  if (url) await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30000 });
  await sleepFn(rand(2000, 4000));

  // Đợi video player load
  try {
    await page.waitForSelector("video", { timeout: 10000 });
  } catch {
    await sleepFn(5000);
  }

  // Skip quảng cáo nếu có
  if (opts.skipAds) await skipAdsIfAny(page, sleepFn);

  // Đợi video bắt đầu chạy
  await sleepFn(rand(3000, 5000));

  // Di chuyển chuột ngẫu nhiên
  await moveMouseRandomly(page, sleepFn);

  // Cuộn xuống một chút (như đọc mô tả)
  await scrollByPx(page, rand(250, 350));
  await sleepFn(rand(2000, 4000));

  // Đôi khi mở rộng mô tả
  if (random() < 0.3) {
    try {
      const expandBtn = page.locator('#expand, tp-yt-paper-button#expand, [aria-label*="more"], #description-inline-expander').first();
      if (await expandBtn.isVisible({ timeout: 1000 })) {
        await expandBtn.click();
        await sleepFn(rand(1500, 3000));
      }
    } catch { /* không có nút expand */ }
  }

  // Cuộn xuống xem comments
  await scrollByPx(page, rand(300, 500));
  await sleepFn(rand(3000, 6000));

  // Cuộn lên lại xem video
  await page.evaluate(() => window.scrollTo(0, 0));
  await sleepFn(rand(1000, 2000));

  // Đôi khi tua video (seekChance)
  if (random() < opts.seekChance) {
    await seekVideoRandomly(page, sleepFn);
  }

  // Xem video trong khoảng thời gian ngẫu nhiên, nhưng không quá 90% thời lượng video
  // (video ngắn thì không nằm quá lâu sau khi video kết thúc).
  const durationSec = await readVideoDuration(page);
  const watchSec = pickWatchSeconds(durationSec, opts.watchMinSec, opts.watchMaxSec, random);
  const watchTimeMs = watchSec * 1000;

  // Chia thành nhiều đoạn, có hành động giữa chừng
  const segments = planWatchSegments(watchTimeMs, random);

  let suggestedClicked = false;
  for (let i = 0; i < segments.length; i++) {
    await sleepFn(segments[i]);

    // Hành động ngẫu nhiên giữa chừng
    const action = random();
    if (action < 0.2) {
      // Di chuyển chuột
      await moveMouseRandomly(page, sleepFn);
    } else if (action < 0.35) {
      // Cuộn nhẹ
      await scrollByPx(page, rand(-100, 100));
    } else if (action < 0.45) {
      // Tua video
      await seekVideoRandomly(page, sleepFn);
    }
    // 55% còn lại: không làm gì, chỉ xem
  }

  // Đôi khi pause rồi play lại (như đang làm việc khác)
  if (random() < 0.15) {
    try {
      await page.keyboard.press("k"); // Phím tắt pause/play của YouTube
      await sleepFn(rand(2000, 5000));
      await page.keyboard.press("k");
      await sleepFn(rand(1000, 2000));
    } catch { /* bỏ qua */ }
  }

  // Cho caller tương tác (like/comment) khi vẫn còn ở video chính,
  // TRƯỚC khi có thể chuyển sang video gợi ý.
  if (typeof options?.onWatched === "function") await options.onWatched();

  // Đôi khi bấm video gợi ý (suggestedChance) – tối đa 1 lần mỗi lần gọi
  if (random() < opts.suggestedChance) {
    const clicked = await openSuggestedVideo(page, sleepFn);
    if (clicked) suggestedClicked = true;
  }

  // Cuộn lại trước khi rời đi
  if (random() > 0.5) {
    await scrollByPx(page, rand(100, 300));
    await sleepFn(rand(1000, 3000));
    await page.evaluate(() => window.scrollTo(0, 0));
  }

  return { suggestedClicked };
}
