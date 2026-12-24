/**
 * YouTube Data API v3 wrapper cho trend research.
 * Lấy thông tin chi tiết video và channel.
 */

import { createRequire } from "module";
// Thư viện nặng: chỉ nạp khi thật sự dùng tới (xem tests/lazy-heavy-libs.test.js), để mở app không gánh sẵn.
const lazyRequire = createRequire(import.meta.url);
let googleLib = null;
const google = () => (googleLib ||= lazyRequire("googleapis").google);
import { baselineFromUploads } from "./trend-metrics.js";
import { isQuotaError } from "./yt-quota.js";
import { parseDuration } from "./trend-digest.js";

// YouTube category names (phổ biến)
export const CATEGORY_NAMES = {
  "1": "Film & Animation",
  "2": "Autos & Vehicles",
  "10": "Music",
  "15": "Pets & Animals",
  "17": "Sports",
  "18": "Short Movies",
  "19": "Travel & Events",
  "20": "Gaming",
  "21": "Videoblogging",
  "22": "People & Blogs",
  "23": "Comedy",
  "24": "Entertainment",
  "25": "News & Politics",
  "26": "Howto & Style",
  "27": "Education",
  "28": "Science & Technology",
  "29": "Nonprofits & Activism",
  "30": "Movies",
  "31": "Anime/Animation",
  "32": "Action/Adventure",
  "33": "Classics",
  "34": "Comedy",
  "35": "Documentary",
  "36": "Drama",
  "37": "Family",
  "38": "Foreign",
  "39": "Horror",
  "40": "Sci-Fi/Fantasy",
  "41": "Thriller",
  "42": "Shorts",
  "43": "Shows",
  "44": "Trailers",
};

/**
 * Tạo YouTube API client
 */
// Bộ đếm hạn mức (main process gắn vào lúc khởi động). Chưa gắn (test, script) thì không đếm.
let quotaTracker = null;
export function setQuotaTracker(t) { quotaTracker = t; }
export function getQuotaTracker() { return quotaTracker; }

/**
 * Bọc một lệnh của googleapis: ghi nhận đơn vị hạn mức sau mỗi lệnh GỬI ĐI (Google tính cả lệnh lỗi vì tham số, trừ lỗi xác thực),
 * và đánh dấu key đã hết hạn mức khi Google báo. Đếm/đánh dấu hỏng không bao giờ được làm hỏng lệnh gọi thật.
 */
function tracked(apiKey, method, fn) {
  return async (params) => {
    try {
      const res = await fn(params);
      try { quotaTracker && quotaTracker.record(apiKey, method); } catch { /* bỏ qua */ }
      return res;
    } catch (err) {
      try {
        if (quotaTracker) {
          if (isQuotaError(err)) quotaTracker.markExhausted(apiKey);
          else if (!(err && (err.code === 400 || err.code === 401)) ) quotaTracker.record(apiKey, method);
        }
      } catch { /* bỏ qua */ }
      throw err;
    }
  };
}

function createClient(apiKey) {
  const yt = google().youtube({ version: "v3", auth: apiKey });
  return {
    videos: { list: tracked(apiKey, "videos.list", (p) => yt.videos.list(p)) },
    channels: { list: tracked(apiKey, "channels.list", (p) => yt.channels.list(p)) },
    search: { list: tracked(apiKey, "search.list", (p) => yt.search.list(p)) },
    playlistItems: { list: tracked(apiKey, "playlistItems.list", (p) => yt.playlistItems.list(p)) },
    videoCategories: { list: tracked(apiKey, "videoCategories.list", (p) => yt.videoCategories.list(p)) },
  };
}

/**
 * Lấy thông tin chi tiết của nhiều video
 * @param {string} apiKey
 * @param {string[]} videoIds - Danh sách video ID (tối đa 50)
 */
export async function getVideosDetails(apiKey, videoIds) {
  if (!videoIds.length) return [];

  const youtube = createClient(apiKey);
  const res = await youtube.videos.list({
    part: "snippet,statistics,contentDetails",
    id: videoIds.slice(0, 50).join(","),
  });

  return (res.data.items || []).map((item) => ({
    videoId: item.id,
    title: item.snippet?.title,
    description: item.snippet?.description,
    channelId: item.snippet?.channelId,
    channelTitle: item.snippet?.channelTitle,
    publishedAt: item.snippet?.publishedAt,
    thumbnail: item.snippet?.thumbnails?.high?.url || item.snippet?.thumbnails?.medium?.url,
    categoryId: item.snippet?.categoryId,
    categoryName: CATEGORY_NAMES[item.snippet?.categoryId] || item.snippet?.categoryId,
    tags: item.snippet?.tags || [],
    duration: item.contentDetails?.duration,
    viewCount: parseInt(item.statistics?.viewCount || "0", 10),
    likeCount: parseInt(item.statistics?.likeCount || "0", 10),
    commentCount: parseInt(item.statistics?.commentCount || "0", 10),
  }));
}

/**
 * Lấy thông tin channel (subscriber count)
 * @param {string} apiKey
 * @param {string[]} channelIds - Danh sách channel ID (tối đa 50)
 */
export async function getChannelsDetails(apiKey, channelIds) {
  const ids = [...new Set((channelIds || []).filter(Boolean))];
  if (!ids.length) return {};

  const youtube = createClient(apiKey);
  const map = {};
  // API chỉ nhận tối đa 50 kênh mỗi lần: phải chia lô, nếu không các kênh sau số 50 mất hết số sub (và điểm sai theo)
  for (const part of chunk(ids, 50)) {
    const res = await youtube.channels.list({ part: "statistics,snippet", id: part.join(",") });
    for (const item of res.data.items || []) {
      map[item.id] = {
        channelId: item.id,
        title: item.snippet?.title,
        subscriberCount: parseInt(item.statistics?.subscriberCount || "0", 10),
        videoCount: parseInt(item.statistics?.videoCount || "0", 10),
        viewCount: parseInt(item.statistics?.viewCount || "0", 10),
        hiddenSubscriberCount: item.statistics?.hiddenSubscriberCount || false,
      };
    }
  }
  return map;
}

/** Chia mảng thành các lô tối đa n phần tử. */
export function chunk(arr, n) {
  const out = [];
  const size = Math.max(1, Math.floor(n) || 1);
  for (let i = 0; i < (arr || []).length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

/**
 * Lấy video trending của quốc gia
 * @param {string} apiKey
 * @param {string} regionCode - Mã quốc gia (VN, US, JP...)
 * @param {string} categoryId - Category ID (optional)
 * @param {number} maxResults - Tối đa 50
 */
export async function getTrendingVideos(apiKey, regionCode = "US", categoryId = null, maxResults = 50) {
  const youtube = createClient(apiKey);

  const params = {
    part: "snippet,statistics,contentDetails",
    chart: "mostPopular",
    regionCode,
    maxResults: Math.min(maxResults, 50),
  };
  if (categoryId) params.videoCategoryId = categoryId;

  const res = await youtube.videos.list(params);

  return (res.data.items || []).map((item) => ({
    videoId: item.id,
    title: item.snippet?.title,
    channelId: item.snippet?.channelId,
    channelTitle: item.snippet?.channelTitle,
    publishedAt: item.snippet?.publishedAt,
    thumbnail: item.snippet?.thumbnails?.high?.url || item.snippet?.thumbnails?.medium?.url,
    categoryId: item.snippet?.categoryId,
    categoryName: CATEGORY_NAMES[item.snippet?.categoryId] || item.snippet?.categoryId,
    viewCount: parseInt(item.statistics?.viewCount || "0", 10),
    likeCount: parseInt(item.statistics?.likeCount || "0", 10),
    commentCount: parseInt(item.statistics?.commentCount || "0", 10),
    sourceType: "trending",
  }));
}

/**
 * Tìm kiếm video theo từ khóa
 * @param {string} apiKey
 * @param {string} query - Từ khóa tìm kiếm
 * @param {object} options
 */
export async function searchVideos(apiKey, query, options = {}) {
  const youtube = createClient(apiKey);

  const {
    regionCode = "US",
    publishedAfter = null, // ISO date string
    maxResults = 50,
    order = "viewCount", // "date" | "rating" | "relevance" | "title" | "viewCount"
    categoryId = null,
  } = options;

  const params = {
    part: "snippet",
    q: query,
    type: "video",
    regionCode,
    maxResults: Math.min(maxResults, 50),
    order,
  };
  if (publishedAfter) params.publishedAfter = publishedAfter;
  if (categoryId) params.videoCategoryId = categoryId;

  const res = await youtube.search.list(params);

  // Search API không trả statistics, cần gọi thêm videos.list
  const videoIds = (res.data.items || []).map((item) => item.id?.videoId).filter(Boolean);
  if (!videoIds.length) return [];

  const details = await getVideosDetails(apiKey, videoIds);
  return details.map((v) => ({ ...v, sourceType: "search" }));
}

/**
 * Lấy danh sách category có sẵn cho quốc gia
 */
export async function getCategories(apiKey, regionCode = "US") {
  const youtube = createClient(apiKey);

  const res = await youtube.videoCategories.list({
    part: "snippet",
    regionCode,
  });

  return (res.data.items || [])
    .filter((item) => item.snippet?.assignable)
    .map((item) => ({
      id: item.id,
      title: item.snippet?.title,
    }));
}

/**
 * Trích video ID từ link YouTube (các dạng phổ biến)
 * @param {string} url - Link YouTube
 * @returns {string|null} - Video ID hoặc null nếu không hợp lệ
 */
export function extractVideoId(url) {
  if (!url || typeof url !== "string") return null;
  const s = url.trim();
  // Các pattern phổ biến:
  // https://www.youtube.com/watch?v=VIDEO_ID
  // https://youtu.be/VIDEO_ID
  // https://www.youtube.com/embed/VIDEO_ID
  // https://www.youtube.com/v/VIDEO_ID
  // https://www.youtube.com/shorts/VIDEO_ID
  // Hoặc chỉ là ID (11 ký tự)
  const patterns = [
    /(?:youtube\.com\/watch\?.*v=|youtu\.be\/|youtube\.com\/embed\/|youtube\.com\/v\/|youtube\.com\/shorts\/)([a-zA-Z0-9_-]{11})/,
    /^([a-zA-Z0-9_-]{11})$/,
  ];
  for (const p of patterns) {
    const m = s.match(p);
    if (m) return m[1];
  }
  return null;
}

/**
 * Lấy video liên quan từ 1 video gốc (seed video)
 * Dùng search API với title + tags của video gốc làm query
 * @param {string} apiKey
 * @param {string} seedVideoId - ID video gốc (video đối thủ)
 * @param {object} options
 * @returns {Promise<{seed: object, related: object[]}>}
 */
export async function getRelatedVideos(apiKey, seedVideoId, options = {}) {
  const { maxResults = 50, maxSubs = null } = options;

  // 1. Lấy thông tin video gốc
  const seedDetails = await getVideosDetails(apiKey, [seedVideoId]);
  if (!seedDetails.length) throw new Error("Không tìm thấy video với ID: " + seedVideoId);
  const seed = seedDetails[0];

  // 2. Lấy thông tin channel của video gốc
  const channelInfo = await getChannelsDetails(apiKey, [seed.channelId]);
  seed.subscriberCount = channelInfo[seed.channelId]?.subscriberCount || 0;

  // 3. Tạo query từ title + tags (lấy keywords chính)
  // Bỏ các từ phổ biến, giữ lại keywords quan trọng
  const titleWords = (seed.title || "").replace(/[^\p{L}\p{N}\s]/gu, " ").split(/\s+/).filter((w) => w.length > 2);
  const tags = (seed.tags || []).slice(0, 5);
  const query = [...new Set([...titleWords.slice(0, 5), ...tags])].slice(0, 8).join(" ");

  if (!query.trim()) throw new Error("Không thể tạo query từ video gốc (tiêu đề/tags trống)");

  // 4. Tìm video liên quan
  const youtube = createClient(apiKey);
  const params = {
    part: "snippet",
    q: query,
    type: "video",
    maxResults: Math.min(maxResults, 50),
    order: "relevance",
    videoCategoryId: seed.categoryId || undefined,
  };

  const res = await youtube.search.list(params);
  const videoIds = (res.data.items || []).map((item) => item.id?.videoId).filter((id) => id && id !== seedVideoId);
  if (!videoIds.length) return { seed, related: [] };

  // 5. Lấy chi tiết và enrich
  const details = await getVideosDetails(apiKey, videoIds);
  const channelIds = [...new Set(details.map((v) => v.channelId).filter(Boolean))];
  const channels = await getChannelsDetails(apiKey, channelIds);

  const related = details.map((v) => {
    const ch = channels[v.channelId] || {};
    const subs = ch.subscriberCount || 0;
    const publishedAt = new Date(v.publishedAt);
    const ageInDays = Math.max(1, (Date.now() - publishedAt.getTime()) / (24 * 60 * 60 * 1000));
    return {
      ...v,
      subscriberCount: subs,
      viewSubRatio: subs > 0 ? v.viewCount / subs : 0,
      viewsPerDay: v.viewCount / ageInDays,
      ageInDays,
      potentialScore: calculatePotentialScore(v, ch),
      sourceType: "related",
    };
  }).filter((v) => !maxSubs || v.subscriberCount <= maxSubs)
    .sort((a, b) => b.potentialScore - a.potentialScore);

  return { seed, related };
}

/**
 * Tính điểm tiềm năng cho video
 * Công thức: (viewCount / subscriberCount) * log10(viewCount) * freshnessMultiplier
 */
export function calculatePotentialScore(video, channelInfo) {
  const views = video.viewCount || 1;
  const subs = channelInfo?.subscriberCount || 1;

  // Nếu channel ẩn subscriber count, dùng giá trị mặc định cao
  if (channelInfo?.hiddenSubscriberCount) {
    return 0; // Không tính điểm cho kênh ẩn sub
  }

  // View/Sub ratio - kênh ít sub mà nhiều view = YouTube đang đẩy
  const viewSubRatio = views / Math.max(subs, 1);

  // Freshness - video mới đăng được ưu tiên
  const publishedAt = new Date(video.publishedAt);
  const ageInDays = Math.max(1, (Date.now() - publishedAt.getTime()) / (24 * 60 * 60 * 1000));
  const viewsPerDay = views / ageInDays;

  // Freshness multiplier: video < 3 ngày được nhân 2, < 7 ngày nhân 1.5
  let freshnessMultiplier = 1;
  if (ageInDays <= 1) freshnessMultiplier = 3;
  else if (ageInDays <= 3) freshnessMultiplier = 2;
  else if (ageInDays <= 7) freshnessMultiplier = 1.5;

  // Điểm cuối cùng
  // Log10 để giảm ảnh hưởng của video triệu view
  const score = viewSubRatio * Math.log10(views + 1) * freshnessMultiplier;

  return Math.round(score * 100) / 100;
}

/**
 * Enrich videos với channel info và tính điểm
 */
export async function enrichVideos(apiKey, videos) {
  if (!videos.length) return [];
  const channelIds = [...new Set(videos.map((v) => v.channelId).filter(Boolean))];
  const channelsMap = await getChannelsDetails(apiKey, channelIds);
  return applyChannelInfo(videos, channelsMap);
}

/**
 * Gắn số sub của kênh, tỉ lệ view/sub, view mỗi ngày và điểm tiềm năng vào từng video.
 * Không có thông tin kênh (API không trả về) thì điểm = 0 và đánh dấu channelUnknown: trước đây rơi về sub = 1 làm điểm lên rất cao và đứng đầu bảng.
 */
export function applyChannelInfo(videos, channelsMap) {
  return (videos || []).map((video) => {
    const channel = (channelsMap || {})[video.channelId];
    const known = !!channel;
    const subscriberCount = known ? channel.subscriberCount || 0 : 0;
    const viewCount = video.viewCount || 0;
    const viewSubRatio = subscriberCount > 0 ? viewCount / subscriberCount : 0;

    const publishedAt = new Date(video.publishedAt);
    const ageInDays = Math.max(1, (Date.now() - publishedAt.getTime()) / (24 * 60 * 60 * 1000));
    const viewsPerDay = Math.round(viewCount / ageInDays);

    return {
      ...video,
      subscriberCount,
      channelUnknown: !known,
      hiddenSubscriberCount: known ? channel.hiddenSubscriberCount || false : false,
      viewSubRatio: Math.round(viewSubRatio * 100) / 100,
      viewsPerDay,
      ageInDays: Math.round(ageInDays * 10) / 10,
      potentialScore: known ? calculatePotentialScore(video, channel) : 0,
    };
  });
}

/**
 * Mức view thường ngày của từng kênh: trung vị view của ~10 video gần nhất (đã đăng quá 3 ngày).
 * Dùng playlist "uploads" của kênh (id = UC... đổi thành UU...) nên chỉ tốn 1 đơn vị quota mỗi kênh + 1 đơn vị mỗi 50 video, rẻ hơn nhiều so với search.
 * Trả { [channelId]: { median, n } }; kênh nào lỗi/không đủ video thì bỏ qua (không làm hỏng cả lượt).
 * @param {string} apiKey
 * @param {string[]} channelIds
 * @param {{ concurrency?: number, now?: number }} [opts]
 */
export async function getChannelBaselines(apiKey, channelIds, opts = {}) {
  const { concurrency = 4, now = Date.now() } = opts;
  const ids = [...new Set((channelIds || []).filter((c) => typeof c === "string" && /^UC[\w-]{20,}$/.test(c)))];
  const youtube = createClient(apiKey);
  const out = {};
  let next = 0;
  async function worker() {
    while (next < ids.length) {
      const cid = ids[next++];
      try {
        const pl = await youtube.playlistItems.list({ part: "contentDetails", playlistId: "UU" + cid.slice(2), maxResults: 15 });
        const vids = (pl.data.items || []).map((i) => i.contentDetails?.videoId).filter(Boolean);
        if (!vids.length) continue;
        const det = await youtube.videos.list({ part: "snippet,statistics", id: vids.join(",") });
        const uploads = (det.data.items || []).map((i) => ({ publishedAt: i.snippet?.publishedAt, views: parseInt(i.statistics?.viewCount || "0", 10) }))
          .sort((a, b) => new Date(b.publishedAt) - new Date(a.publishedAt));
        const b = baselineFromUploads(uploads, now);
        if (b) out[cid] = b;
      } catch { /* kênh riêng tư / bị khóa / hết quota: bỏ qua kênh này */ }
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, ids.length) }, worker));
  return out;
}

/**
 * Tra kênh từ thứ người dùng dán (xem parseChannelInput): mã kênh, @handle, hoặc video (lấy kênh của video đó).
 * Trả { channelId, title, handle, subscriberCount } hoặc ném lỗi tiếng Việt dễ hiểu. Tốn 1 đơn vị hạn mức (2 nếu qua video).
 */
export async function resolveChannel(apiKey, parsed) {
  if (!parsed || (parsed.type !== "id" && parsed.type !== "handle" && parsed.type !== "video")) throw new Error("Không nhận ra kênh. Dán link dạng youtube.com/@tênkênh, mã kênh UC..., hoặc link một video của kênh.");
  const youtube = createClient(apiKey);
  let params = { part: "snippet,statistics" };
  if (parsed.type === "id") params.id = parsed.value;
  else if (parsed.type === "handle") params.forHandle = "@" + parsed.value;
  else {
    const v = await youtube.videos.list({ part: "snippet", id: parsed.value });
    const cid = v.data.items && v.data.items[0] && v.data.items[0].snippet && v.data.items[0].snippet.channelId;
    if (!cid) throw new Error("Không tìm thấy video này (video bị xóa hoặc riêng tư).");
    params.id = cid;
  }
  const res = await youtube.channels.list(params);
  const item = res.data.items && res.data.items[0];
  if (!item) throw new Error("Không tìm thấy kênh này trên YouTube.");
  return {
    channelId: item.id,
    title: item.snippet?.title || "",
    handle: (item.snippet?.customUrl || "").replace(/^@/, ""),
    subscriberCount: item.statistics?.hiddenSubscriberCount ? 0 : parseInt(item.statistics?.subscriberCount || "0", 10),
    hiddenSubscriberCount: !!item.statistics?.hiddenSubscriberCount,
  };
}

/**
 * Map raw YouTube API items (part: snippet,statistics,contentDetails) to the
 * flat shape used everywhere in the app.
 * Pure function — easy to test and reused by getChannelRecentUploads.
 */
export function mapRecentUploadItems(items) {
  return (Array.isArray(items) ? items : []).map((i) => ({
    videoId: i.id || "",
    title: (i.snippet && i.snippet.title) || "",
    thumbnail:
      (i.snippet && i.snippet.thumbnails && i.snippet.thumbnails.medium && i.snippet.thumbnails.medium.url) ||
      (i.snippet && i.snippet.thumbnails && i.snippet.thumbnails.high && i.snippet.thumbnails.high.url) ||
      "",
    publishedAt: (i.snippet && i.snippet.publishedAt) || null,
    views: parseInt((i.statistics && i.statistics.viewCount) || "0", 10),
    likes: parseInt((i.statistics && i.statistics.likeCount) || "0", 10),
    comments: parseInt((i.statistics && i.statistics.commentCount) || "0", 10),
    durationSec: parseDuration(i.contentDetails && i.contentDetails.duration),
  })).sort((a, b) => new Date(b.publishedAt) - new Date(a.publishedAt));
}

/**
 * Các video đăng gần đây của một kênh (playlist uploads), kèm số view. Tốn 2 đơn vị.
 * Trả [{ videoId, title, thumbnail, publishedAt, views, likes, comments, durationSec }] mới nhất trước.
 */
export async function getChannelRecentUploads(apiKey, channelId, maxResults = 20) {
  if (!/^UC[\w-]{22}$/.test(String(channelId || ""))) throw new Error("Mã kênh không hợp lệ");
  const youtube = createClient(apiKey);
  const pl = await youtube.playlistItems.list({ part: "contentDetails", playlistId: "UU" + channelId.slice(2), maxResults: Math.min(Math.max(1, maxResults), 50) });
  const ids = (pl.data.items || []).map((i) => i.contentDetails?.videoId).filter(Boolean);
  if (!ids.length) return [];
  const det = await youtube.videos.list({ part: "snippet,statistics,contentDetails", id: ids.join(",") });
  return mapRecentUploadItems(det.data.items || []);
}

/**
 * Test API key có hoạt động không
 */
export async function testApiKey(apiKey) {
  try {
    const youtube = createClient(apiKey);
    const res = await youtube.videos.list({
      part: "snippet",
      chart: "mostPopular",
      maxResults: 1,
    });
    return { ok: true, quota: "unknown" };
  } catch (err) {
    return { ok: false, error: err.message || String(err) };
  }
}
