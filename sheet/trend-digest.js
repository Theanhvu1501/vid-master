/**
 * Tổng hợp dữ liệu Trend trước khi đưa cho AI (hàm THUẦN, không mạng/đĩa).
 *
 * Lý do: đưa AI cả bảng thô thì chậm, tốn token và dễ bịa. Ở đây app tự so sánh nhóm video "nổi bật" (YouTube đang đẩy dù kênh nhỏ)
 * với phần còn lại: kiểu tiêu đề, độ dài video, chủ đề, kênh lặp lại. AI chỉ việc đọc bảng so sánh và rút quy luật.
 *
 * Chỉ tính video do YouTube ĐỀ XUẤT cho kênh trắng (trang chủ / cột gợi ý). Video lấy từ bảng Trending chung hoặc tìm từ khóa
 * không phản ánh "YouTube đang đẩy cho người như kênh này" nên không dùng để rút quy luật.
 */

import { matchesRule, hasConditions } from "./trend-rules.js";
import { videoTerms } from "./trend-store.js";
import { median } from "./trend-metrics.js";

export const RECOMMENDED = new Set(["homepage", "suggested"]);

// Định nghĩa "nổi bật" khi profile chưa có rule nào
export const DEFAULT_WINNER = { maxSubs: 100000, minOutlier: 10, minBaseline: 500 };
const MIN_WINNERS = 3;
const FALLBACK_TOP = 15;

/** "PT1H2M30S" -> giây. Không đọc được -> null. */
export function parseDuration(iso) {
  const m = /^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(String(iso || ""));
  if (!m || (!m[1] && !m[2] && !m[3] && !m[4])) return null;
  return (+m[1] || 0) * 86400 + (+m[2] || 0) * 3600 + (+m[3] || 0) * 60 + (+m[4] || 0);
}

export const DURATION_BUCKETS = [
  ["dưới 1 phút", 0, 60], ["1-5 phút", 60, 300], ["5-10 phút", 300, 600],
  ["10-20 phút", 600, 1200], ["20-60 phút", 1200, 3600], ["trên 1 giờ", 3600, Infinity],
];
export function durationBucket(sec) {
  if (sec == null) return null;
  const b = DURATION_BUCKETS.find(([, lo, hi]) => sec >= lo && sec < hi);
  return b ? b[0] : null;
}

const LETTERS = /\p{L}/gu;
const UPPER = /\p{Lu}/gu;

/** Đặc điểm tiêu đề (đúng/sai) dùng để so sánh nhóm nổi bật với phần còn lại. */
export const TITLE_FEATURES = [
  ["number", "có chữ số", (t) => /\d/.test(t)],
  ["question", "là câu hỏi", (t) => /[?？]/.test(t)],
  ["bracket", "có thẻ trong ngoặc, kiểu 【FULL】 hoặc [HD]", (t) => /[【\[（(][^】\]）)]{1,20}[】\]）)]/.test(t)],
  ["emoji", "có emoji", (t) => /\p{Extended_Pictographic}/u.test(t)],
  ["quote", "mở đầu bằng lời thoại trong ngoặc kép", (t) => /^\s*["“「『]/.test(t)],
  ["ellipsis", "kết bằng dấu ba chấm", (t) => /(\.{2,}|…)\s*$/.test(t)],
  ["caps", "viết HOA phần lớn", (t) => { const l = t.match(LETTERS) || []; return l.length >= 8 && (t.match(UPPER) || []).length / l.length > 0.6; }],
  ["full", "có chữ FULL (cả phim/cả truyện)", (t) => /\bfull\b/i.test(t)],
];

const pct = (n, d) => (d ? Math.round((n / d) * 100) : 0);

// ---- Giờ đăng: tính theo múi giờ của THỊ TRƯỜNG (người xem ở đó), không phải múi giờ máy bạn ----
const TZ = { US: "America/New_York", GB: "Europe/London", DE: "Europe/Berlin", FR: "Europe/Paris", VN: "Asia/Ho_Chi_Minh", JP: "Asia/Tokyo", KR: "Asia/Seoul",
  TH: "Asia/Bangkok", ID: "Asia/Jakarta", PH: "Asia/Manila", IN: "Asia/Kolkata", BR: "America/Sao_Paulo", MX: "America/Mexico_City", RU: "Europe/Moscow",
  AU: "Australia/Sydney", CA: "America/Toronto" };
export const countryTimezone = (code) => TZ[String(code || "").toUpperCase()] || "UTC";

const WEEKDAYS = ["Chủ nhật", "Thứ Hai", "Thứ Ba", "Thứ Tư", "Thứ Năm", "Thứ Sáu", "Thứ Bảy"];
const DOW_INDEX = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

/** Giờ (0-23) và thứ (0=CN) của một thời điểm theo múi giờ tz. Không đọc được -> null. */
export function localParts(iso, tz) {
  const t = new Date(iso);
  if (!Number.isFinite(t.getTime())) return null;
  try {
    const parts = new Intl.DateTimeFormat("en-US", { timeZone: tz, hour: "numeric", hourCycle: "h23", weekday: "short" }).formatToParts(t);
    const hour = Number(parts.find((p) => p.type === "hour").value);
    const dow = DOW_INDEX[parts.find((p) => p.type === "weekday").value];
    return Number.isFinite(hour) && dow != null ? { hour, dow } : null;
  } catch { return null; }
}

const SLOTS = [["0-4h", 0, 4], ["4-8h", 4, 8], ["8-12h", 8, 12], ["12-16h", 12, 16], ["16-20h", 16, 20], ["20-24h", 20, 24]];
const MIN_TIME_SAMPLE = 30;

/** So giờ/thứ đăng giữa nhóm nổi bật và phần còn lại. lowSample = quá ít video nổi bật để tin số %. */
export function postingTimes(winners, rest, tz) {
  const parts = (g) => g.map((v) => localParts(v.publishedAt, tz)).filter(Boolean);
  const pw = parts(winners), pr = parts(rest);
  if (!pw.length) return null;
  const slot = (p, lo, hi) => p.filter((x) => x.hour >= lo && x.hour < hi).length;
  const slots = SLOTS.map(([label, lo, hi]) => ({ label, winners: pct(slot(pw, lo, hi), pw.length), rest: pr.length ? pct(slot(pr, lo, hi), pr.length) : null }));
  const weekdays = WEEKDAYS.map((label, i) => ({ label, winners: pct(pw.filter((x) => x.dow === i).length, pw.length), rest: pr.length ? pct(pr.filter((x) => x.dow === i).length, pr.length) : null }));
  return { tz, slots, weekdays, n: pw.length, lowSample: pw.length < MIN_TIME_SAMPLE };
}

// ---- Từ trong TIÊU ĐỀ: từ nào nổi bật ở nhóm thắng so với phần còn lại ----
const STOP_TITLE = new Set(("the a an and or of to in on at for with from by is are was were be been it its this that these those my your our his her their " +
  "i you he she we they me him them as but not no so if then than too very just about into over after before when what who why how all one two " +
  "full part new video videos official youtube shorts story stories episode ep hd 4k").split(" "));
const tokenize = (t) => String(t || "").toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, " ").split(/\s+/).filter((w) => w.length >= 3 && !STOP_TITLE.has(w) && !/^\d+$/.test(w));

/** Từ trong tiêu đề xuất hiện ở >= 3 video nổi bật, kèm lift = tỉ lệ ở nhóm nổi bật / tỉ lệ ở phần còn lại (làm mượt để từ hiếm không bị phóng đại). */
export function titleWords(winners, rest, { limit = 20 } = {}) {
  const docFreq = (g) => { const m = new Map(); for (const v of g) for (const w of new Set(tokenize(v.title))) m.set(w, (m.get(w) || 0) + 1); return m; };
  const cw = docFreq(winners), cr = docFreq(rest);
  return [...cw.entries()].filter(([, n]) => n >= 3).map(([word, n]) => {
    const r = cr.get(word) || 0;
    const shareW = n / winners.length, shareR = (r + 1) / ((rest.length || 0) + 2);
    return { word, inWinners: n, inRest: r, winnerShare: pct(n, winners.length), restShare: rest.length ? pct(r, rest.length) : null, lift: Math.round((shareW / shareR) * 10) / 10 };
  }).sort((a, b) => b.lift - a.lift || b.inWinners - a.inWinners).slice(0, limit);
}

// ---- Thumbnail: chọn mẫu để AI NHÌN ảnh (không thể gửi hết 500 ảnh) ----
/** Mẫu thumbnail: các video nổi bật đột biến cao nhất + mẫu trải đều từ phần còn lại (đã sắp theo đột biến). Chỉ video có ảnh, không trùng. */
export function sampleThumbs(winners, rest, { winners: nw = 8, rest: nr = 8 } = {}) {
  const has = (v) => typeof v.thumbnail === "string" && /^https:\/\/i\.ytimg\.com\//.test(v.thumbnail);
  const w = winners.filter(has).sort((a, b) => (b.outlierRatio || 0) - (a.outlierRatio || 0)).slice(0, nw);
  const used = new Set(w.map((v) => v.videoId));
  const pool = rest.filter((v) => has(v) && !used.has(v.videoId)).sort((a, b) => (b.outlierRatio || 0) - (a.outlierRatio || 0));
  const r = [];
  if (pool.length <= nr) r.push(...pool);
  else for (let i = 0; i < nr; i++) r.push(pool[Math.floor((i * (pool.length - 1)) / Math.max(1, nr - 1))]);
  const pick = (v) => ({ videoId: v.videoId, thumbnail: v.thumbnail, title: v.title, outlier: v.outlierRatio ?? null, subs: v.subscriberCount || 0 });
  return { winners: w.map(pick), rest: [...new Map(r.map((v) => [v.videoId, v])).values()].map(pick) };
}


// Chiều nào do chính tiêu chí chọn quy định thì nhóm nổi bật chắc chắn khác phần còn lại ở chiều đó: không phải quy luật, AI không được kết luận từ đó
const FIELD_DIMENSION = { maxSubs: "số sub của kênh", minOutlier: "độ đột biến", minBaseline: "mức view thường ngày của kênh", minSeen: "số lần được đề xuất", maxAgeDays: "tuổi video", minVelocity: "tốc độ tăng view", minViews: "số view" };
const constrainedBy = (rules) => [...new Set(rules.flatMap((r) => Object.keys(FIELD_DIMENSION).filter((k) => r[k] !== null && r[k] !== undefined).map((k) => FIELD_DIMENSION[k])))];

/** Chọn nhóm video nổi bật. Trả { winners, usedFallback, definition }. */
export function pickWinners(pool, rules = []) {
  const active = (rules || []).filter((r) => r && r.enabled !== false && hasConditions(r));
  if (active.length) {
    const w = pool.filter((v) => active.some((r) => matchesRule(v, r)));
    if (w.length >= MIN_WINNERS) return { winners: w, usedFallback: false, constrained: constrainedBy(active), definition: "khớp ít nhất một rule đang bật: " + active.map((r) => r.name).join(", ") };
  }
  const base = { enabled: true, ...DEFAULT_WINNER };
  const w = pool.filter((v) => matchesRule(v, base));
  const defText = `kênh dưới ${DEFAULT_WINNER.maxSubs.toLocaleString("en-US")} sub, cao gấp ít nhất ${DEFAULT_WINNER.minOutlier} lần mức view thường ngày của chính kênh`;
  if (w.length >= MIN_WINNERS) return { winners: w, usedFallback: false, constrained: constrainedBy([base]), definition: active.length ? "rule của bạn khớp quá ít video nên dùng mức mặc định: " + defText : defText };
  // Dữ liệu còn ít: lấy nhóm có độ đột biến cao nhất để vẫn có cái so sánh
  const top = pool.filter((v) => typeof v.outlierRatio === "number").sort((a, b) => b.outlierRatio - a.outlierRatio).slice(0, FALLBACK_TOP);
  return { winners: top, usedFallback: true, constrained: ["độ đột biến"], definition: `${top.length} video có độ đột biến cao nhất (chưa đủ video đạt mức "${defText}")` };
}

/**
 * Tổng hợp. videos: toàn bộ video đã lưu của profile. Trả null nếu chưa có video nào do YouTube đề xuất.
 * Có thể trả { tooFew:true, ... } khi không chọn nổi 3 video nổi bật (AI không có gì để so sánh).
 */
export function buildDigest(videos, { rules = [], examples = 25, tz = "UTC" } = {}) {
  const pool = (videos || []).filter((v) => v && RECOMMENDED.has(v.sourceType));
  if (!pool.length) return null;
  const { winners, usedFallback, definition, constrained } = pickWinners(pool, rules);
  if (winners.length < MIN_WINNERS) return { poolSize: pool.length, winnersCount: winners.length, tooFew: true };

  const wIds = new Set(winners.map((v) => v.videoId));
  const rest = pool.filter((v) => !wIds.has(v.videoId));

  const feat = TITLE_FEATURES.map(([key, label, fn]) => ({
    key, label,
    winners: pct(winners.filter((v) => fn(String(v.title || ""))).length, winners.length),
    rest: rest.length ? pct(rest.filter((v) => fn(String(v.title || ""))).length, rest.length) : null,
  }));

  const bucketOf = (group) => {
    const c = {}; let n = 0;
    for (const v of group) { const b = durationBucket(parseDuration(v.duration)); if (b) { c[b] = (c[b] || 0) + 1; n++; } }
    return { c, n };
  };
  const dw = bucketOf(winners), dr = bucketOf(rest);
  const durations = DURATION_BUCKETS.map(([label]) => ({ label, winners: pct(dw.c[label] || 0, dw.n), rest: dr.n ? pct(dr.c[label] || 0, dr.n) : null }))
    .filter((d) => d.winners || d.rest);

  // Thuật ngữ (tag/từ trong tiêu đề) xuất hiện nhiều ở nhóm nổi bật
  const count = (group) => { const m = new Map(); for (const v of group) for (const t of videoTerms(v)) m.set(t, (m.get(t) || 0) + 1); return m; };
  const cw = count(winners), cr = count(rest);
  const terms = [...cw.entries()].filter(([, n]) => n >= 3)
    .map(([term, n]) => ({ term, inWinners: n, inRest: cr.get(term) || 0, winnerShare: pct(n, winners.length), restShare: rest.length ? pct(cr.get(term) || 0, rest.length) : null }))
    .sort((a, b) => b.inWinners - a.inWinners || (b.winnerShare - (b.restShare || 0)) - (a.winnerShare - (a.restShare || 0)))
    .slice(0, 15);

  const byChannel = new Map();
  for (const v of winners) {
    const e = byChannel.get(v.channelId || v.channelTitle) || { name: v.channelTitle || "?", subs: v.subscriberCount || 0, count: 0 };
    e.count++; byChannel.set(v.channelId || v.channelTitle, e);
  }
  const channels = [...byChannel.values()].filter((c) => c.count >= 2).sort((a, b) => b.count - a.count).slice(0, 8);

  const len = (g) => median(g.map((v) => String(v.title || "").length).filter((n) => n > 0));
  const ex = winners.slice().sort((a, b) => (b.outlierRatio || 0) - (a.outlierRatio || 0)).slice(0, examples)
    .map((v) => ({ title: v.title, channel: v.channelTitle, subs: v.subscriberCount || 0, outlier: v.outlierRatio, seen: v.seenCount || 0, ageDays: v.ageInDays, minutes: (() => { const s = parseDuration(v.duration); return s == null ? null : Math.round(s / 60); })() }));

  return {
    poolSize: pool.length, winnersCount: winners.length, restCount: rest.length, usedFallback, definition, constrained,
    titleLength: { winners: len(winners), rest: len(rest) },
    medianAgeDays: { winners: median(winners.map((v) => v.ageInDays).filter((n) => typeof n === "number")), rest: median(rest.map((v) => v.ageInDays).filter((n) => typeof n === "number")) },
    features: feat, durations, terms, channels, examples: ex,
    words: titleWords(winners, rest),
    posting: postingTimes(winners, rest, tz),
    thumbSamples: sampleThumbs(winners, rest),
  };
}
