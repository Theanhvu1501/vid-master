/**
 * Dựng queue video cho menu "Nuôi kênh" (spec §6.3).
 *
 * Module thuần: không gọi mạng, không đọc/ghi đĩa, không cần browser. Nhận sẵn danh sách
 * video đã thu thập (`channelVideos`, `keywordVideos`) rồi trả về thứ tự xem cho runner.
 *
 * Quy tắc thứ tự:
 *   1. Video import (`source.videos`) luôn đứng đầu và giữ nguyên thứ tự đã nhập.
 *   2. Sau phần import: `channels`/`keywords` lấy lần lượt từ nhóm tương ứng;
 *      `mixed` luân phiên một video kênh → một video từ khóa → lặp lại.
 *   3. Chống trùng theo `videoId` (video gặp lần đầu ở đâu thì giữ ở đó).
 *   4. Xáo trộn nhẹ trong từng nhóm nguồn bằng `rng` (Fisher–Yates), không đụng phần import.
 *   5. Cắt còn `videosPerRun`; nếu không đủ thì trả phần có kèm cảnh báo.
 */

const WATCH_URL = "https://www.youtube.com/watch?v=";

/** Số video mặc định khi không truyền `videosPerRun` (khớp `DEFAULT_NURTURE_SETTINGS`). */
const DEFAULT_VIDEOS_PER_RUN = 5;

/** Các giá trị hợp lệ của `source.type`. */
const SOURCE_TYPES = new Set(["channels", "keywords", "mixed"]);

// ---- helpers ----

/** Chuỗi đã trim; không phải chuỗi thì rỗng. */
function toText(value) {
  return typeof value === "string" ? value.trim() : "";
}

/** Mảng chuỗi: bỏ rỗng, trim, chống trùng, giữ thứ tự xuất hiện. */
function uniqueStrings(list) {
  const out = [];
  const seen = new Set();
  if (!Array.isArray(list)) return out;
  for (const item of list) {
    const text = toText(item);
    if (!text || seen.has(text)) continue;
    seen.add(text);
    out.push(text);
  }
  return out;
}

/** videoId của một mục video (chuỗi hoặc object). */
function videoIdOf(entry) {
  if (typeof entry === "string") return entry.trim();
  if (entry && typeof entry === "object") return toText(entry.videoId);
  return "";
}

/**
 * Danh sách mục video import: chuỗi hoặc object `{ videoId, title?, url? }`.
 * Chống trùng theo `videoId`, giữ mục xuất hiện đầu tiên.
 */
function uniqueVideoEntries(list) {
  const out = [];
  const seen = new Set();
  if (!Array.isArray(list)) return out;
  for (const entry of list) {
    const id = videoIdOf(entry);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(typeof entry === "string" ? id : entry);
  }
  return out;
}

/** URL xem chuẩn của một video. */
function watchUrl(videoId) {
  return `${WATCH_URL}${videoId}`;
}

/** Chuyển một mục (chuỗi hoặc object) thành `{ videoId, title?, url? }`; null nếu thiếu id. */
function toVideo(entry) {
  const id = videoIdOf(entry);
  if (!id) return null;
  const src = entry && typeof entry === "object" ? entry : {};
  const video = { videoId: id };
  const title = toText(src.title);
  if (title) video.title = title;
  video.url = toText(src.url) || watchUrl(id);
  return video;
}

/** Số nguyên >= 0; không truyền/giá trị rác thì dùng `fallback`. */
function normalizeCount(value, fallback) {
  if (value === null || value === undefined || value === "") return fallback;
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.floor(n));
}

/** Giá trị ngẫu nhiên trong [0, 1). */
function unitRandom(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return 0;
  if (n >= 1) return 0.999999;
  return n;
}

/**
 * Fisher–Yates (chọn từ trước ra sau) trên bản sao của `list`.
 * `rng` luôn trả 0 -> thứ tự giữ nguyên, nên kết quả luôn xác định với cùng `rng`.
 */
function shuffle(list, rand) {
  const arr = list.slice();
  for (let i = 0; i < arr.length; i++) {
    const j = i + Math.floor(unitRandom(rand()) * (arr.length - i));
    if (j === i) continue;
    const tmp = arr[i];
    arr[i] = arr[j];
    arr[j] = tmp;
  }
  return arr;
}

/** Chuẩn hoá khoá tra cứu: bỏ protocol, `www.`, dấu `/` cuối và `@`, hạ chữ. */
function normalizeKey(key) {
  let text = toText(key).toLowerCase();
  text = text.replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/+$/, "");
  if (text.startsWith("@")) text = text.slice(1);
  return text;
}

/** Lấy danh sách video của một khoá trong map (mảng thì coi như một nhóm duy nhất). */
function lookupVideos(map, key) {
  if (Array.isArray(map)) return map;
  if (!map || typeof map !== "object") return [];
  if (Object.prototype.hasOwnProperty.call(map, key)) {
    const hit = map[key];
    return Array.isArray(hit) ? hit : [];
  }
  const wanted = normalizeKey(key);
  for (const k of Object.keys(map)) {
    if (normalizeKey(k) === wanted) {
      const hit = map[k];
      return Array.isArray(hit) ? hit : [];
    }
  }
  return [];
}

/** Luân phiên hai dãy: a[0], b[0], a[1], b[1], ... (hết một dãy thì nối tiếp dãy kia). */
function interleave(a, b) {
  const out = [];
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i++) {
    if (i < a.length) out.push(a[i]);
    if (i < b.length) out.push(b[i]);
  }
  return out;
}

// ---- API ----

/**
 * Chuẩn hoá cấu hình nguồn video của một profile.
 *
 * - `channels`/`keywords`: bỏ rỗng, trim, chống trùng, giữ thứ tự.
 * - `videos`: video import (chuỗi hoặc object), chống trùng theo `videoId`.
 * - `type`: giữ nguyên nếu hợp lệ (`channels`/`keywords`/`mixed`), không thì suy ra —
 *   có kênh thì `channels`, không có kênh thì `keywords`, chỉ có video import thì `mixed`.
 *
 * @param {object} source - nguồn video của profile
 * @returns {{ type: string, channels: string[], keywords: string[], videos: Array }}
 */
export function normalizeSource(source) {
  const s = source && typeof source === "object" ? source : {};
  const channels = uniqueStrings(s.channels);
  const keywords = uniqueStrings(s.keywords);
  const videos = uniqueVideoEntries(s.videos);
  return { type: resolveType(s.type, channels, keywords, videos), channels, keywords, videos };
}

/** Chọn `type` hợp lệ: ưu tiên giá trị truyền vào, không thì suy ra từ dữ liệu. */
function resolveType(type, channels, keywords, videos) {
  const given = toText(type).toLowerCase();
  if (SOURCE_TYPES.has(given)) return given;
  if (channels.length) return "channels";
  if (keywords.length) return "keywords";
  if (videos.length) return "mixed";
  return "channels";
}

/**
 * Dựng queue video cho một lần chạy.
 *
 * @param {object} opts
 * @param {object} [opts.source] - nguồn video ({ type, channels, keywords, videos })
 * @param {object} [opts.channelVideos] - map kênh -> [{ videoId, title?, url? }]
 * @param {object} [opts.keywordVideos] - map từ khóa -> [{ videoId, title?, url? }]
 * @param {number} [opts.videosPerRun] - số video tối đa cho một lần chạy
 * @param {function} [opts.rng] - hàm trả số ngẫu nhiên trong [0, 1) để xáo trộn
 * @returns {{ videos: Array<{ videoId: string, title?: string, url?: string }>, warnings: string[] }}
 */
export function buildNurtureQueue({ source, channelVideos, keywordVideos, videosPerRun, rng } = {}) {
  const src = normalizeSource(source);
  const rand = typeof rng === "function" ? rng : Math.random;
  const perRun = normalizeCount(videosPerRun, DEFAULT_VIDEOS_PER_RUN);
  const warnings = [];

  if (!src.channels.length && !src.keywords.length && !src.videos.length) {
    warnings.push("Không có nguồn video nào được cấu hình (kênh, từ khóa hoặc video import).");
    return { videos: [], warnings };
  }

  // Nhóm video theo từng nguồn, giữ thứ tự nguồn đã cấu hình; xáo trộn nhẹ trong nhóm.
  // Chỉ dựng nhóm mà `type` thực sự dùng (type `channels` bỏ qua nhóm từ khóa, v.v.).
  const channelStream = [];
  if (src.type !== "keywords") {
    for (const channel of src.channels) {
      const list = lookupVideos(channelVideos, channel);
      if (!list.length) warnings.push(`Không lấy được video từ kênh "${channel}".`);
      channelStream.push(...shuffle(list, rand).map(toVideo).filter(Boolean));
    }
  }

  const keywordStream = [];
  if (src.type !== "channels") {
    for (const keyword of src.keywords) {
      const list = lookupVideos(keywordVideos, keyword);
      if (!list.length) warnings.push(`Không lấy được video cho từ khóa "${keyword}".`);
      keywordStream.push(...shuffle(list, rand).map(toVideo).filter(Boolean));
    }
  }

  let candidates;
  if (src.type === "channels") candidates = channelStream;
  else if (src.type === "keywords") candidates = keywordStream;
  else candidates = interleave(channelStream, keywordStream);

  // Video import đứng đầu, giữ nguyên thứ tự; chống trùng theo videoId.
  const seen = new Set();
  const all = [];
  const add = (video) => {
    if (!video || seen.has(video.videoId)) return;
    seen.add(video.videoId);
    all.push(video);
  };
  for (const entry of src.videos) add(toVideo(entry));
  for (const video of candidates) add(video);

  if (all.length < perRun) {
    warnings.push(`Chỉ có ${all.length} video, cần ${perRun} video cho một lần chạy.`);
  }

  return { videos: all.slice(0, perRun), warnings };
}
