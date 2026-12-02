/**
 * Thu thập video cho menu "Nuôi kênh" từ trang web (không dùng YouTube API).
 *
 * Tách phần đụng browser ra khỏi `nurture-queue.js` (module thuần) để test không cần
 * mạng/trình duyệt. Chỉ mở trang kênh `/videos` hoặc trang tìm kiếm rồi bóc link `/watch?v=`.
 *
 * Nguyên tắc "thu thập vừa đủ": `collectCandidates` dừng ngay khi đã đủ `need` ứng viên,
 * không tải hết 20 video/kênh rồi mới cắt (spec §6.3).
 */

import { parseChannelInput } from "./trend-watch.js";
import { searchYouTube, scrollByPx } from "./watch-session.js";
import { normalizeSource } from "./nurture-queue.js";

const WATCH_URL = "https://www.youtube.com/watch?v=";

/** Số video tối đa mặc định khi thu thập từ một kênh / một từ khóa. */
export const DEFAULT_CHANNEL_MAX = 20;
export const DEFAULT_KEYWORD_MAX = 10;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- helpers ----

/** Số nguyên >= 0; thiếu/rác thì lấy `fallback`. */
function normalizeMax(value, fallback) {
  if (value === null || value === undefined || value === "") return fallback;
  const n = Math.floor(Number(value));
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, n);
}

/** Bóc `videoId` 11 ký tự từ href dạng `/watch?v=...` hoặc URL đầy đủ. */
function videoIdFromHref(href) {
  const m = /[?&]v=([\w-]{11})/.exec(String(href || ""));
  return m ? m[1] : null;
}

/** Chuyển một href thành `{ videoId, url }`; null nếu không bóc được id. */
function toVideoEntry(href) {
  const id = videoIdFromHref(href);
  if (!id) return null;
  return { videoId: id, url: `${WATCH_URL}${id}` };
}

/** Chống trùng theo `videoId`, giữ thứ tự xuất hiện. */
function uniqueVideos(list) {
  const seen = new Set();
  const out = [];
  for (const item of list) {
    if (!item || !item.videoId || seen.has(item.videoId)) continue;
    seen.add(item.videoId);
    out.push(item);
  }
  return out;
}

/** Chuyển một mục import (chuỗi hoặc object) thành `{ videoId, url }`; null nếu thiếu id. */
function toImported(entry) {
  if (typeof entry === "string") {
    const id = entry.trim();
    return id ? { videoId: id, url: `${WATCH_URL}${id}` } : null;
  }
  if (entry && typeof entry === "object") {
    const id = String(entry.videoId || "").trim();
    if (!id) return null;
    const out = { videoId: id, url: String(entry.url || "").trim() || `${WATCH_URL}${id}` };
    const title = String(entry.title || "").trim();
    if (title) out.title = title;
    return out;
  }
  return null;
}

// ---- API ----

/**
 * Chuẩn hoá một thứ người dùng dán (mã `UC...`, `@handle`, link kênh, link video, youtu.be)
 * thành URL chuẩn:
 *   - id     -> `https://www.youtube.com/channel/<id>`
 *   - handle -> `https://www.youtube.com/@<handle>`
 *   - video  -> `https://www.youtube.com/watch?v=<id>`
 * Không nhận ra (gồm cả `/c/` `/user/`) thì trả null.
 */
export function normalizeChannelRef(input) {
  const parsed = parseChannelInput(input);
  if (!parsed) return null;
  if (parsed.type === "id") return `https://www.youtube.com/channel/${parsed.value}`;
  if (parsed.type === "handle") return `https://www.youtube.com/@${parsed.value}`;
  if (parsed.type === "video") return `${WATCH_URL}${parsed.value}`;
  return null;
}

/**
 * Thu thập tối đa `max` video của một kênh.
 * - Nếu `input` là link video thì trả luôn video đó (không mở trang kênh).
 * - Nếu là kênh: mở `<url>/videos`, scroll 2–3 lần, bóc link `a[href*="/watch?v="]`, chống trùng.
 *
 * @param {object} page - Playwright page
 * @param {string} input - mã kênh / @handle / link kênh / link video
 * @param {number} [max=20]
 * @returns {Promise<Array<{ videoId: string, url: string }>>}
 */
export async function collectChannelVideos(page, input, max = DEFAULT_CHANNEL_MAX) {
  const cap = normalizeMax(max, DEFAULT_CHANNEL_MAX);
  const parsed = parseChannelInput(input);
  const ref = normalizeChannelRef(input);
  if (!ref || cap <= 0) return [];

  // Link video: trả luôn video đó, không cần mở trang kênh.
  if (parsed && parsed.type === "video") {
    return [{ videoId: parsed.value, url: `${WATCH_URL}${parsed.value}` }];
  }

  const url = `${ref}/videos`;
  try {
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30000 });
  } catch {
    // trang không mở được thì không có video để thu
    return [];
  }
  await sleep(1500);

  // Scroll 2–3 lần để nạp thêm video.
  const scrolls = 2 + Math.floor(Math.random() * 2);
  for (let i = 0; i < scrolls; i++) {
    await scrollByPx(page, 1200);
    await sleep(800);
  }

  const hrefs = await page.$$eval('a[href*="/watch?v="]', (els) => els.map((e) => e.getAttribute("href")));
  return uniqueVideos(hrefs.map(toVideoEntry)).slice(0, cap);
}

/**
 * Thu thập tối đa `max` video theo từ khóa (dùng `searchYouTube` gõ như người thật).
 *
 * @param {object} page - Playwright page
 * @param {string} keyword
 * @param {number} [max=10]
 * @returns {Promise<Array<{ videoId: string, url: string }>>}
 */
export async function collectKeywordVideos(page, keyword, max = DEFAULT_KEYWORD_MAX) {
  const cap = normalizeMax(max, DEFAULT_KEYWORD_MAX);
  const text = String(keyword || "").trim();
  if (!text || cap <= 0) return [];

  await searchYouTube(page, text);

  const hrefs = await page.$$eval('a[href*="/watch?v="]', (els) => els.map((e) => e.getAttribute("href")));
  return uniqueVideos(hrefs.map(toVideoEntry)).slice(0, cap);
}

/**
 * Thu thập ứng viên cho một lần chạy — dừng ngay khi đủ `need` (spec §6.3 "thu thập vừa đủ").
 *
 * - `need` = số video còn thiếu (caller tính `videosPerRun - source.videos.length`).
 * - `channels`: lần lượt từng kênh, mỗi kênh tối đa `need` còn thiếu (không vượt 20).
 * - `keywords`: tương tự với từ khóa (không vượt 10).
 * - `mixed`: luân phiên 1 video kênh → 1 video từ khóa (round-robin theo chỉ số nguồn),
 *   cho đến khi đủ `need` hoặc hết nguồn.
 *
 * `deps` cho phép tiêm `collectChannelVideos`/`collectKeywordVideos` để test không cần browser.
 *
 * @param {object} opts
 * @param {object} opts.page
 * @param {object} opts.source - nguồn video (`{ type, channels, keywords, videos }`)
 * @param {number} [opts.need=0]
 * @param {object} [opts.deps]
 * @param {function} [opts.onProgress]
 * @returns {Promise<{ channelVideos: object, keywordVideos: object, imported: Array }>}
 */
export async function collectCandidates({ page, source, need = 0, deps = {}, onProgress } = {}) {
  const collectChannel = deps.collectChannelVideos || collectChannelVideos;
  const collectKeyword = deps.collectKeywordVideos || collectKeywordVideos;
  const emit = typeof onProgress === "function" ? onProgress : () => {};

  const src = normalizeSource(source);
  const target = normalizeMax(need, 0);
  const imported = src.videos.map(toImported).filter(Boolean);
  const channelVideos = {};
  const keywordVideos = {};

  if (target <= 0) return { channelVideos, keywordVideos, imported };

  // Mỗi kênh tối đa 20, mỗi từ khóa tối đa 10 (spec §6.3), đồng thời không vượt `need` còn thiếu.
  const channelMax = Math.min(target, DEFAULT_CHANNEL_MAX);
  const keywordMax = Math.min(target, DEFAULT_KEYWORD_MAX);

  if (src.type === "channels") {
    let remaining = target;
    for (const key of src.channels) {
      if (remaining <= 0) break;
      const items = await collectChannel(page, key, Math.min(remaining, channelMax));
      if (items.length) channelVideos[key] = items.slice(0, remaining);
      remaining -= Math.min(items.length, remaining);
      emit({ phase: "channel", key, collected: items.length });
    }
  } else if (src.type === "keywords") {
    let remaining = target;
    for (const key of src.keywords) {
      if (remaining <= 0) break;
      const items = await collectKeyword(page, key, Math.min(remaining, keywordMax));
      if (items.length) keywordVideos[key] = items.slice(0, remaining);
      remaining -= Math.min(items.length, remaining);
      emit({ phase: "keyword", key, collected: items.length });
    }
  } else {
    await collectMixed();
  }

  return { channelVideos, keywordVideos, imported };

  // mixed: luân phiên 1 video kênh → 1 video từ khóa, dừng khi đủ `need`.
  // Buffer mỗi nguồn thu một lần (tối đa `need` còn lại) rồi bốc từng video theo vòng.
  async function collectMixed() {
    let remaining = target;
    const buffers = new Map();

    const ensure = async (kind, key) => {
      const id = `${kind}\u0000${key}`;
      if (!buffers.has(id)) {
        const items = kind === "channel"
          ? await collectChannel(page, key, Math.min(remaining, channelMax))
          : await collectKeyword(page, key, Math.min(remaining, keywordMax));
        buffers.set(id, { next: 0, items });
        emit({ phase: kind, key, collected: items.length });
      }
      return buffers.get(id);
    };

    const take = (kind, key) => {
      const buf = buffers.get(`${kind}\u0000${key}`);
      if (!buf || buf.next >= buf.items.length) return null;
      const item = buf.items[buf.next++];
      const map = kind === "channel" ? channelVideos : keywordVideos;
      (map[key] = map[key] || []).push(item);
      return item;
    };

    const maxIdx = Math.max(src.channels.length, src.keywords.length);
    let progressed = true;
    while (remaining > 0 && progressed) {
      progressed = false;
      for (let i = 0; i < maxIdx && remaining > 0; i++) {
        if (i < src.channels.length) {
          await ensure("channel", src.channels[i]);
          if (take("channel", src.channels[i])) { remaining--; progressed = true; }
        }
        if (i < src.keywords.length && remaining > 0) {
          await ensure("keyword", src.keywords[i]);
          if (take("keyword", src.keywords[i])) { remaining--; progressed = true; }
        }
      }
    }
  }
}
