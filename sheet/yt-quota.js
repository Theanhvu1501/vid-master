/**
 * Đếm hạn mức YouTube Data API (quota) đã dùng, theo từng API key, tính theo NGÀY của Pacific Time
 * (Google reset hạn mức lúc nửa đêm giờ Pacific, không phải nửa đêm giờ Việt Nam).
 *
 * Đây là số ƯỚC TÍNH của app: chỉ đếm các lệnh gọi do app này gửi, nên nếu cùng key được dùng nơi khác thì số thật cao hơn.
 * Không lưu key gốc: chỉ lưu dấu vân tay (hash) để phân biệt key, vì file này nằm cùng thư mục dữ liệu.
 * Hàm thuần + kho đọc/ghi qua io truyền vào, nên test được mà không đụng đĩa thật.
 */

import crypto from "crypto";

export const DAILY_LIMIT = 10000;
// Chi phí chuẩn của từng loại lệnh theo tài liệu YouTube Data API. search.list đắt gấp 100 lần các lệnh khác.
export const COST = { "search.list": 100, "videos.list": 1, "channels.list": 1, "playlistItems.list": 1, "videoCategories.list": 1 };
const KEEP_DAYS = 7;

/** Dấu vân tay ngắn của key (không đảo ngược được). Key rỗng -> null. */
export function keyFingerprint(apiKey) {
  const k = String(apiKey || "").trim();
  return k ? crypto.createHash("sha256").update(k).digest("hex").slice(0, 12) : null;
}

/** Ngày hạn mức (YYYY-MM-DD) theo giờ Pacific tại thời điểm ms. */
export function quotaDay(ms = Date.now()) {
  try {
    const p = new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date(ms));
    const g = (t) => p.find((x) => x.type === t).value;
    return `${g("year")}-${g("month")}-${g("day")}`;
  } catch { return new Date(ms).toISOString().slice(0, 10); }
}

/** Mốc reset kế tiếp (ms) = nửa đêm Pacific kế tiếp. Dò theo phút để chịu được ngày đổi giờ. */
export function nextQuotaReset(ms = Date.now()) {
  const today = quotaDay(ms);
  let lo = ms, hi = ms + 26 * 3600 * 1000;
  while (hi - lo > 1000) {
    const mid = Math.floor((lo + hi) / 2);
    if (quotaDay(mid) === today) lo = mid; else hi = mid;
  }
  return hi;
}

/** Lỗi này có phải do hết hạn mức không (googleapis trả reason quotaExceeded / dailyLimitExceeded / rateLimitExceeded). */
export function isQuotaError(err) {
  const reasons = [];
  const arr = err && err.response && err.response.data && err.response.data.error && err.response.data.error.errors;
  if (Array.isArray(arr)) for (const e of arr) reasons.push(String(e && e.reason));
  if (Array.isArray(err && err.errors)) for (const e of err.errors) reasons.push(String(e && e.reason));
  if (reasons.some((r) => /quotaExceeded|dailyLimitExceeded|rateLimitExceeded|userRateLimitExceeded/.test(r))) return true;
  return /quota/i.test(String((err && err.message) || "")) && /exceed/i.test(String((err && err.message) || ""));
}

/**
 * Bộ đếm. io = { read(): object, write(obj): void }. Dữ liệu: { [fingerprint]: { [day]: { units, calls, lastAt, exhaustedAt? } } }.
 * now() để test. Mọi thao tác đọc/ghi lỗi đều nuốt: đếm hạn mức không bao giờ được làm hỏng việc gọi API.
 */
export function createQuotaTracker({ io, now = () => Date.now() }) {
  const load = () => { try { const v = io.read(); return v && typeof v === "object" && !Array.isArray(v) ? v : {}; } catch { return {}; } };
  const save = (obj) => { try { io.write(obj); } catch { /* không ghi được thì thôi */ } };
  const prune = (entry) => {
    const days = Object.keys(entry).sort().slice(-KEEP_DAYS);
    return Object.fromEntries(days.map((d) => [d, entry[d]]));
  };

  /** Ghi nhận một lệnh đã gửi. units mặc định theo COST; lệnh lạ tính 1. */
  function record(apiKey, method, units) {
    const fp = keyFingerprint(apiKey); if (!fp) return;
    const u = Number.isFinite(units) ? units : (COST[method] ?? 1);
    const all = load();
    const day = quotaDay(now());
    const entry = all[fp] || {};
    const d = entry[day] || { units: 0, calls: 0, lastAt: null };
    d.units += u; d.calls += 1; d.lastAt = new Date(now()).toISOString();
    entry[day] = d;
    all[fp] = prune(entry);
    save(all);
  }

  /** Đánh dấu key đã hết hạn mức hôm nay (do Google báo), kể cả khi số đếm của app còn thấp. */
  function markExhausted(apiKey) {
    const fp = keyFingerprint(apiKey); if (!fp) return;
    const all = load();
    const day = quotaDay(now());
    const entry = all[fp] || {};
    const d = entry[day] || { units: 0, calls: 0, lastAt: null };
    d.exhaustedAt = new Date(now()).toISOString();
    entry[day] = d;
    all[fp] = prune(entry);
    save(all);
  }

  /** Trạng thái hôm nay của key: { used, limit, remaining, calls, exhausted, resetAt, history }. */
  function status(apiKey, limit = DAILY_LIMIT) {
    const fp = keyFingerprint(apiKey);
    const day = quotaDay(now());
    const entry = (fp && load()[fp]) || {};
    const d = entry[day] || { units: 0, calls: 0 };
    const exhausted = !!d.exhaustedAt;
    return {
      day, used: d.units || 0, limit, calls: d.calls || 0, exhausted,
      remaining: exhausted ? 0 : Math.max(0, limit - (d.units || 0)),
      resetAt: new Date(nextQuotaReset(now())).toISOString(),
      history: Object.keys(entry).sort().map((k) => ({ day: k, used: entry[k].units || 0 })),
    };
  }

  return { record, markExhausted, status };
}

/** Mức cảnh báo cho giao diện: ok (<70%), warn (70-90%), danger (>=90%), exhausted. */
export function quotaLevel(st) {
  if (!st) return "ok";
  if (st.exhausted) return "exhausted";
  const r = st.limit ? st.used / st.limit : 0;
  return r >= 0.9 ? "danger" : r >= 0.7 ? "warn" : "ok";
}

/** Ước tính số đơn vị một lượt làm sẽ tốn, để chặn trước khi chạy nếu không đủ. */
export function estimateUnits({ videos = 0, channels = 0, searches = 0, newBaselineChannels = 0 } = {}) {
  const per50 = (n) => Math.ceil(Math.max(0, n) / 50);
  return per50(videos) * COST["videos.list"] + per50(channels) * COST["channels.list"] + Math.max(0, searches) * COST["search.list"]
    + Math.max(0, newBaselineChannels) * (COST["playlistItems.list"] + COST["videos.list"]);
}
