/**
 * Chủ đề ĐANG LÊN theo thời gian (hàm THUẦN, không mạng/đĩa).
 *
 * Mục "Chủ đề đang lên" cũ chỉ đếm tĩnh. Ở đây so sánh hai khoảng ngày liền nhau (kỳ này và kỳ trước, mỗi kỳ N ngày)
 * để thấy chủ đề nào đang TĂNG, dựa vào ngày YouTube đề xuất từng video (seenDays) mà app đã ghi từ các lần quét.
 *
 * Nguyên tắc: không đủ dữ liệu thì nói là chưa đủ, không bịa xu hướng. Chủ đề mới xuất hiện thì gắn "mới" thay vì tỉ lệ vô hạn.
 */

import { videoTerms } from "./trend-store.js";

export const RECOMMENDED = new Set(["homepage", "suggested"]);
const DAY = 24 * 3600 * 1000;

/** "YYYY-MM-DD" (UTC) -> mốc ngày (số nguyên, tăng 1 mỗi ngày). Rác -> null. */
export function dayNumber(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || ""));
  if (!m) return null;
  const t = Date.UTC(+m[1], +m[2] - 1, +m[3]);
  return Number.isFinite(t) ? Math.floor(t / DAY) : null;
}

/** Ngày (YYYY-MM-DD, UTC) của một thời điểm. */
export const dayString = (ms) => new Date(ms).toISOString().slice(0, 10);

/** Các ngày video được YouTube đề xuất. Không có seenDays (dữ liệu cũ) thì lấy ngày thu thập đầu tiên. */
export function seenDayNumbers(v) {
  const raw = Array.isArray(v && v.seenDays) && v.seenDays.length ? v.seenDays : (v && v.collectedAt ? [String(v.collectedAt).slice(0, 10)] : []);
  return [...new Set(raw.map(dayNumber).filter((n) => n !== null))];
}

/**
 * Dữ liệu đã trải được bao nhiêu ngày (từ ngày sớm nhất đến muộn nhất có video được đề xuất), tính cả hai đầu.
 * Dùng để quyết định có đủ để so sánh hai kỳ không.
 */
export function spanDays(videos) {
  let lo = Infinity, hi = -Infinity;
  for (const v of videos || []) {
    if (!v || !RECOMMENDED.has(v.sourceType)) continue;
    for (const d of seenDayNumbers(v)) { if (d < lo) lo = d; if (d > hi) hi = d; }
  }
  return Number.isFinite(lo) ? hi - lo + 1 : 0;
}

/**
 * So sánh chủ đề giữa kỳ này (windowDays ngày gần nhất tính đến `today`) và kỳ trước đó (windowDays ngày liền trước).
 * Đếm theo SỐ VIDEO KHÁC NHAU được đề xuất trong kỳ (một video thấy nhiều ngày trong cùng kỳ chỉ tính 1).
 *
 * Trả null nếu chưa đủ dữ liệu: cần dữ liệu trải ít nhất windowDays + 1 ngày để kỳ trước có ít nhất một ngày.
 * Ngược lại trả { windowDays, spanDays, partialPrev, topics: [{ topic, now, prev, delta, ratio, isNew }] }
 *  - partialPrev: kỳ trước chưa đủ windowDays ngày (số liệu kỳ trước thấp hơn thật, nên mức tăng bị phóng đại).
 *  - ratio: now/prev (null khi prev = 0). isNew: prev = 0 và now >= minNow.
 * Chỉ giữ chủ đề có ít nhất minNow video ở kỳ này. Sắp xếp: chủ đề mới và tăng mạnh trước.
 */
export function topicMomentum(videos, { windowDays = 3, today = Date.now(), minNow = 3, limit = 12 } = {}) {
  const w = Math.max(1, Math.floor(windowDays) || 3);
  const pool = (videos || []).filter((v) => v && RECOMMENDED.has(v.sourceType));
  const span = spanDays(pool);
  if (span < w + 1) return null;

  const t = dayNumber(dayString(today));
  const nowLo = t - w + 1, prevLo = t - 2 * w + 1;
  const earliest = Math.min(...pool.flatMap(seenDayNumbers));
  const partialPrev = earliest > prevLo;

  const nowMap = new Map(), prevMap = new Map();
  const bump = (m, term) => m.set(term, (m.get(term) || 0) + 1);
  for (const v of pool) {
    const days = seenDayNumbers(v);
    const inNow = days.some((d) => d >= nowLo && d <= t);
    const inPrev = days.some((d) => d >= prevLo && d < nowLo);
    if (!inNow && !inPrev) continue;
    for (const term of videoTerms(v)) { if (inNow) bump(nowMap, term); if (inPrev) bump(prevMap, term); }
  }

  const topics = [...nowMap.entries()].filter(([, n]) => n >= minNow).map(([topic, n]) => {
    const p = prevMap.get(topic) || 0;
    return { topic, now: n, prev: p, delta: n - p, ratio: p > 0 ? Math.round((n / p) * 10) / 10 : null, isNew: p === 0 };
  }).sort((a, b) => (Number(b.isNew) - Number(a.isNew)) || b.delta - a.delta || b.now - a.now || a.topic.localeCompare(b.topic));

  return { windowDays: w, spanDays: span, partialPrev, topics: topics.slice(0, limit) };
}

/** Nhãn ngắn cho giao diện: "mới", "tăng 2.5x (+8)", "giảm". Chỉ dùng cho chủ đề trong topicMomentum. */
export function momentumLabel(t) {
  if (!t) return "";
  if (t.isNew) return "mới";
  if (t.delta > 0) return "tăng " + (t.ratio != null ? t.ratio + "x" : "") + " (+" + t.delta + ")";
  if (t.delta < 0) return "giảm (" + t.delta + ")";
  return "ổn định";
}
