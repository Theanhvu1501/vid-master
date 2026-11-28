/**
 * Scrape trang chủ YouTube bằng Playwright.
 * Dùng profile GPM "trắng" để lấy video YouTube đề xuất tự nhiên.
 *
 * Lưu ý về proxy: Proxy được cấu hình trực tiếp trên GPM profile, không cần truyền riêng
 * khi connect. Khi tạo trend profile, nếu user đặt proxy thì phải đặt proxy đó trên GPM
 * profile tương ứng (không có cơ chế tự động gán proxy từ trend profile sang GPM).
 */

import { connectProfile, closeProfile } from "./gpm-client.js";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const rnd = (a, b) => Math.floor(Math.random() * (b - a + 1)) + a;

/** Đọc các video đang hiện trên trang chủ (chịu được cả giao diện cũ lẫn lockup mới). Chỉ lấy video thường, bỏ Shorts. */
async function parseHomeCards(page) {
  return page.evaluate(() => {
    const out = [];
    for (const el of document.querySelectorAll("ytd-rich-item-renderer, ytd-video-renderer, ytd-compact-video-renderer")) {
      const a = el.querySelector('a[href*="/watch?v="]');
      if (!a) continue;
      const m = (a.getAttribute("href") || "").match(/[?&]v=([a-zA-Z0-9_-]{11})/);
      if (!m) continue;
      const t = el.querySelector("#video-title, h3, a.yt-lockup-metadata-view-model-wiz__title");
      const title = ((t && t.textContent) || a.getAttribute("title") || a.getAttribute("aria-label") || "").trim();
      const ch = el.querySelector("#channel-name a, ytd-channel-name a, a[href^='/@'], a[href*='/channel/']");
      const img = el.querySelector("img[src^='http']");
      out.push({
        videoId: m[1], title,
        channelTitle: ((ch && ch.textContent) || "").trim(),
        channelHref: (ch && ch.getAttribute("href")) || "",
        thumbnail: (img && img.getAttribute("src")) || "https://i.ytimg.com/vi/" + m[1] + "/hqdefault.jpg",
      });
    }
    return out;
  });
}

/** Lướt dài như người: cuộn từng đoạn không đều, thỉnh thoảng cuộn ngược lên, chờ video tải thêm. */
async function longScroll(page, steps) {
  for (let i = 0; i < steps; i++) {
    try { await page.mouse.wheel(0, rnd(500, 1300)); } catch { await page.evaluate((d) => window.scrollBy(0, d), rnd(500, 1300)); }
    await sleep(rnd(900, 2200));
    if (Math.random() < 0.12) { try { await page.mouse.wheel(0, -rnd(200, 500)); } catch {} await sleep(rnd(500, 1200)); }
  }
}

/** Đọc cột video gợi ý bên phải của trang xem video. Bỏ Shorts/danh sách phát (không có v=). */
export async function parseRelatedColumn(page) {
  try {
    await page.waitForSelector('#related a[href*="/watch?v="], ytd-watch-next-secondary-results-renderer a[href*="/watch?v="]', { timeout: 6000 });
  } catch { return []; }
  return page.evaluate(() => {
    const out = [];
    const cards = document.querySelectorAll("ytd-compact-video-renderer, yt-lockup-view-model, ytd-watch-next-secondary-results-renderer ytd-item-section-renderer > *");
    for (const el of cards) {
      const a = el.querySelector('a[href*="/watch?v="]');
      if (!a) continue;
      const m = (a.getAttribute("href") || "").match(/[?&]v=([a-zA-Z0-9_-]{11})/);
      if (!m) continue;
      const t = el.querySelector("#video-title, h3, span#video-title");
      const ch = el.querySelector("ytd-channel-name, .ytd-channel-name, a[href^='/@']");
      out.push({ videoId: m[1], title: ((t && t.textContent) || a.getAttribute("title") || a.getAttribute("aria-label") || "").trim(),
        channelTitle: ((ch && ch.textContent) || "").trim(), thumbnail: "https://i.ytimg.com/vi/" + m[1] + "/hqdefault.jpg" });
    }
    return out;
  });
}

/** Chip chủ đề phía trên trang chủ (Podcasts, Storytelling, ...). Trả về danh sách chữ trên chip, bỏ "All". */
async function listChips(page) {
  try {
    return (await page.evaluate(() => [...document.querySelectorAll("yt-chip-cloud-chip-renderer, chip-shape, yt-chip-shape")]
      .map((c) => (c.textContent || "").trim()).filter(Boolean))).filter((t, i, a) => a.indexOf(t) === i && !/^(all|tất cả)$/i.test(t));
  } catch { return []; }
}

async function clickChip(page, text) {
  try {
    const loc = page.locator("yt-chip-cloud-chip-renderer, yt-chip-shape, chip-shape").filter({ hasText: text }).first();
    await loc.scrollIntoViewIfNeeded({ timeout: 2000 }).catch(() => {});
    await sleep(rnd(500, 1200));
    await loc.click({ timeout: 4000 });
    await sleep(rnd(2000, 3500));
    return true;
  } catch { return false; }
}

/**
 * Thu thập sâu trang chủ: mỗi vòng = tải lại trang chủ -> lướt dài -> bấm vài chip chủ đề (mỗi chip lướt tiếp) -> (tuỳ chọn) làm gì đó giữa vòng, ví dụ xem 1 video.
 * Gộp và bỏ trùng theo videoId. opts.rounds (mặc định 4), opts.chipsPerRound (2), opts.scrollSteps (10), opts.between(page, roundIndex, videosSoFar), opts.onProgress(msg), opts.homeUrl.
 */
export async function collectHomepageDeep(page, opts = {}) {
  const { rounds = 4, chipsPerRound = 2, scrollSteps = 10, between = null, onProgress = () => {}, log = console.log, homeUrl = "https://www.youtube.com/?hl=en" } = opts;
  const seen = new Map();
  // Một video thấy ở nhiều vòng/chip khác nhau = YouTube đẩy nó mạnh; đếm lại thay vì bỏ trùng rồi quên
  const add = (list) => { let n = 0; for (const v of list) { const e = seen.get(v.videoId); if (e) e.seenCount++; else { seen.set(v.videoId, { ...v, seenCount: 1 }); n++; } } return n; };
  for (let r = 0; r < rounds; r++) {
    onProgress(`Vòng ${r + 1}/${rounds}: tải lại trang chủ và lướt...`);
    await page.goto(homeUrl, { waitUntil: "domcontentloaded", timeout: 60000 });
    await sleep(rnd(3000, 5000));
    await longScroll(page, scrollSteps);
    let got = add(await parseHomeCards(page));
    const chips = (await listChips(page)).sort(() => Math.random() - 0.5).slice(0, chipsPerRound);
    for (const chip of chips) {
      onProgress(`Vòng ${r + 1}/${rounds}: bấm chủ đề "${chip}"...`);
      if (!(await clickChip(page, chip))) continue;
      await longScroll(page, Math.max(4, Math.floor(scrollSteps / 2)));
      got += add(await parseHomeCards(page));
    }
    log(`Vòng ${r + 1}: thêm ${got} video, tổng ${seen.size}`);
    if (between && r < rounds - 1) {
      try { await between(page, r, [...seen.values()]); } catch (e) { log("between lỗi: " + e.message); }
    }
  }
  return [...seen.values()];
}

/**
 * Scrape trang chủ YouTube để lấy danh sách video được đề xuất
 * @param {object} options
 * @param {string} options.gpmHost - GPM host (127.0.0.1:19995)
 * @param {string} options.gpmProfileId - GPM profile ID
 * @param {string} options.country - Mã quốc gia (US, VN, JP...)
 * @param {function} options.log - Log function
 * @returns {Promise<Array>} Danh sách video IDs
 */
export async function scrapeHomepage({ gpmHost, gpmProfileId, country = "US", log = console.log }) {
  let conn = null;

  try {
    log(`Đang mở profile GPM: ${gpmProfileId}`);
    // connectProfile(gpmHost, profileId) trả về { browser, page }
    conn = await connectProfile(gpmHost, gpmProfileId);
    const { page } = conn;

    // Lướt sâu nhiều vòng (tải lại, bấm chip chủ đề) để lấy đủ video gợi ý
    const videos = await collectHomepageDeep(page, { rounds: 3, chipsPerRound: 2, scrollSteps: 8, log, homeUrl: `https://www.youtube.com/?gl=${country}&hl=en` });
    log(`Tìm thấy ${videos.length} video từ trang chủ`);

    // Dedupe by videoId
    const unique = [];
    const seen = new Set();
    for (const v of videos) {
      if (!seen.has(v.videoId)) {
        seen.add(v.videoId);
        unique.push(v);
      }
    }

    return unique;

  } finally {
    // Đóng profile: closeProfile(gpmHost, profileId, conn) yêu cầu conn chứa { browser }
    if (conn) {
      try {
        await closeProfile(gpmHost, gpmProfileId, conn);
      } catch (e) {
        log(`Lỗi đóng profile: ${e.message}`);
      }
    }
  }
}

/**
 * Scrape trang Trending
 */
export async function scrapeTrending({ gpmHost, gpmProfileId, country = "US", log = console.log }) {
  let conn = null;

  try {
    log(`Đang mở profile GPM: ${gpmProfileId}`);
    conn = await connectProfile(gpmHost, gpmProfileId);
    const { page } = conn;

    // Vào trang trending
    const url = `https://www.youtube.com/feed/trending?gl=${country}`;
    log(`Đang mở: ${url}`);
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 60000 });

    await sleep(3000);

    // Scroll để load thêm
    for (let i = 0; i < 3; i++) {
      await page.evaluate(() => window.scrollBy(0, window.innerHeight));
      await sleep(1500);
    }

    // Parse video
    log("Đang parse video từ trang Trending...");
    const videos = await page.evaluate(() => {
      const results = [];
      const videoElements = document.querySelectorAll("ytd-video-renderer");

      for (const el of videoElements) {
        try {
          const linkEl = el.querySelector("a#video-title");
          if (!linkEl) continue;

          const href = linkEl.getAttribute("href") || "";
          const videoIdMatch = href.match(/[?&]v=([a-zA-Z0-9_-]{11})/);
          if (!videoIdMatch) continue;

          results.push({
            videoId: videoIdMatch[1],
            title: linkEl.textContent?.trim() || "",
            channelTitle: el.querySelector("#channel-name a")?.textContent?.trim() || "",
            thumbnail: el.querySelector("img#img")?.src || "",
            sourceType: "trending",
          });
        } catch (e) {}
      }

      return results;
    });

    log(`Tìm thấy ${videos.length} video trending`);

    // Dedupe
    const unique = [];
    const seen = new Set();
    for (const v of videos) {
      if (!seen.has(v.videoId)) {
        seen.add(v.videoId);
        unique.push(v);
      }
    }

    return unique;

  } finally {
    if (conn) {
      try {
        await closeProfile(gpmHost, gpmProfileId, conn);
      } catch (e) {
        log(`Lỗi đóng profile: ${e.message}`);
      }
    }
  }
}

/**
 * Scrape trang Explore (khám phá theo category)
 */
export async function scrapeExplore({ gpmHost, gpmProfileId, country = "US", category = null, log = console.log }) {
  let conn = null;

  try {
    conn = await connectProfile(gpmHost, gpmProfileId);
    const { page } = conn;

    // Các URL explore theo category
    const categoryUrls = {
      music: "/feed/trending?bp=4gINGgt5dG1hX2NoYXJ0cw%3D%3D",
      gaming: "/gaming",
      news: "/feed/trending?bp=6gQJRkVleHBsb3Jl",
      movies: "/feed/storefront?bp=ogUCKAE%3D",
    };

    const path = category && categoryUrls[category] ? categoryUrls[category] : "/feed/explore";
    const url = `https://www.youtube.com${path}?gl=${country}`;

    log(`Đang mở: ${url}`);
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 60000 });
    await sleep(3000);

    // Scroll
    for (let i = 0; i < 3; i++) {
      await page.evaluate(() => window.scrollBy(0, window.innerHeight));
      await sleep(1500);
    }

    // Parse
    const videos = await page.evaluate(() => {
      const results = [];
      const videoElements = document.querySelectorAll("ytd-rich-item-renderer, ytd-video-renderer, ytd-grid-video-renderer");

      for (const el of videoElements) {
        try {
          const linkEl = el.querySelector("a#video-title-link, a#video-title, a[href*='watch']");
          if (!linkEl) continue;

          const href = linkEl.getAttribute("href") || "";
          const videoIdMatch = href.match(/[?&]v=([a-zA-Z0-9_-]{11})/);
          if (!videoIdMatch) continue;

          results.push({
            videoId: videoIdMatch[1],
            title: el.querySelector("#video-title")?.textContent?.trim() || "",
            channelTitle: el.querySelector("#channel-name a, #text.ytd-channel-name")?.textContent?.trim() || "",
            thumbnail: el.querySelector("img#img, img.yt-core-image")?.src || "",
            sourceType: "explore",
          });
        } catch (e) {}
      }

      return results;
    });

    log(`Tìm thấy ${videos.length} video từ Explore`);

    // Dedupe
    const unique = [];
    const seen = new Set();
    for (const v of videos) {
      if (!seen.has(v.videoId)) {
        seen.add(v.videoId);
        unique.push(v);
      }
    }

    return unique;

  } finally {
    if (conn) {
      try {
        await closeProfile(gpmHost, gpmProfileId, conn);
      } catch (e) {
        log(`Lỗi đóng profile: ${e.message}`);
      }
    }
  }
}
