/**
 * Lịch quét theo GIỜ CỐ ĐỊNH trong ngày (hàm THUẦN, không đĩa/mạng).
 *
 * Profile có thể đặt scanHours = [8, 14, 20] (giờ nguyên 0-23). Khi có scanHours thì quét đúng các giờ đó;
 * không có thì scheduler dùng cách cũ (khoảng cách đều = 24h / scansPerDay).
 *
 * Múi giờ: scanTz "local" (mặc định) = đồng hồ của máy đang chạy app; "market" = múi giờ của quốc gia profile
 * (hợp để so sánh cùng khung giờ với người xem ở đó).
 *
 * Một profile "đến hạn" khi mốc giờ gần nhất đã qua mà lần quét cuối còn trước mốc đó. Nghĩa là app tắt qua giờ quét
 * thì mở lên sẽ quét bù MỘT lần (không quét bù từng lần bị lỡ).
 */

const TZ = { US: "America/New_York", GB: "Europe/London", DE: "Europe/Berlin", FR: "Europe/Paris", VN: "Asia/Ho_Chi_Minh", JP: "Asia/Tokyo", KR: "Asia/Seoul",
  TH: "Asia/Bangkok", ID: "Asia/Jakarta", PH: "Asia/Manila", IN: "Asia/Kolkata", BR: "America/Sao_Paulo", MX: "America/Mexico_City", RU: "Europe/Moscow",
  AU: "Australia/Sydney", CA: "America/Toronto" };

/** Múi giờ của thị trường (quốc gia). Không biết thì UTC. */
export const countryTimezone = (code) => TZ[String(code || "").toUpperCase()] || "UTC";

/** Múi giờ của máy đang chạy app. */
export function localTimezone() {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"; } catch { return "UTC"; }
}

/** Danh sách giờ hợp lệ: số nguyên 0-23, không trùng, tăng dần. Rác -> []. */
export function sanitizeHours(v) {
  if (!Array.isArray(v)) return [];
  const set = new Set();
  for (const x of v) {
    if (x === null || x === "" || typeof x === "boolean") continue;
    const n = Number(x);
    if (Number.isInteger(n) && n >= 0 && n <= 23) set.add(n);
  }
  return [...set].sort((a, b) => a - b);
}

export const sanitizeScanTz = (v) => (v === "market" ? "market" : "local");

// Tự động quét: autoScan (bật/tắt, mặc định TẮT: chỉ chạy khi người dùng tự bật) và autoDeepRounds (số vòng quét sâu trang chủ mỗi lần tự quét, 0 = chỉ quét nhanh).
export const AUTO_DEEP_DEFAULT = 2;
export const AUTO_DEEP_MAX = 6;
export const autoScanEnabled = (profile) => !!profile && profile.autoScan === true;
export function autoDeepRounds(profile) {
  const raw = profile ? profile.autoDeepRounds : undefined;
  if (raw === undefined || raw === null || raw === "") return AUTO_DEEP_DEFAULT;
  const n = Math.floor(Number(raw));
  return Number.isFinite(n) ? Math.min(AUTO_DEEP_MAX, Math.max(0, n)) : AUTO_DEEP_DEFAULT;
}

/** Chuẩn hóa các trường lịch của một profile từ dữ liệu giao diện. Chỉ đụng trường nào có mặt. */
export function normalizeScheduleFields(obj) {
  if (!obj || typeof obj !== "object") return obj;
  const out = { ...obj };
  if ("scanHours" in out) out.scanHours = sanitizeHours(out.scanHours);
  if ("scanTz" in out) out.scanTz = sanitizeScanTz(out.scanTz);
  if ("autoScan" in out) out.autoScan = out.autoScan === true;
  if ("autoDeepRounds" in out) out.autoDeepRounds = autoDeepRounds({ autoDeepRounds: out.autoDeepRounds });
  return out;
}

/** Múi giờ thực sự dùng cho lịch của profile. */
export function scheduleTimezone(profile, localTz = localTimezone()) {
  return sanitizeScanTz(profile && profile.scanTz) === "market" ? countryTimezone(profile && profile.country) : localTz;
}

/** Độ lệch (ms) của múi giờ tz so với UTC tại thời điểm ms. */
function offsetAt(tz, ms) {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" }).formatToParts(new Date(ms));
  const g = (t) => Number(parts.find((p) => p.type === t).value);
  return Date.UTC(g("year"), g("month") - 1, g("day"), g("hour"), g("minute"), g("second")) - Math.floor(ms / 1000) * 1000;
}

/** Thời điểm (ms UTC) của "ngày y-m-d lúc giờ h:00" theo múi giờ tz. Tính lại offset tại chính thời điểm đó để đúng cả ngày đổi giờ mùa hè. */
function zonedInstant(y, m, d, h, tz) {
  const guess = Date.UTC(y, m - 1, d, h, 0, 0);
  const off1 = offsetAt(tz, guess);
  let inst = guess - off1;
  const off2 = offsetAt(tz, inst);
  if (off2 !== off1) inst = guess - off2;
  return inst;
}

/** Các mốc quét trong cửa sổ ngày quanh `now` (hôm kia đến ngày kia theo múi giờ tz), tăng dần. */
function slotInstants(now, hours, tz) {
  const p = new Intl.DateTimeFormat("en-US", { timeZone: tz, year: "numeric", month: "numeric", day: "numeric" }).formatToParts(new Date(now));
  const g = (t) => Number(p.find((x) => x.type === t).value);
  const y = g("year"), m = g("month"), d = g("day");
  const out = [];
  for (let off = -2; off <= 2; off++) {
    const day = new Date(Date.UTC(y, m - 1, d + off));
    for (const h of hours) out.push(zonedInstant(day.getUTCFullYear(), day.getUTCMonth() + 1, day.getUTCDate(), h, tz));
  }
  return out.sort((a, b) => a - b);
}

/** Mốc quét gần nhất đã qua (<= now). Không có giờ nào -> null. */
export function lastSlotAtOrBefore(now, hours, tz) {
  const hs = sanitizeHours(hours);
  if (!hs.length) return null;
  const past = slotInstants(now, hs, tz).filter((t) => t <= now);
  return past.length ? past[past.length - 1] : null;
}

/** Mốc quét kế tiếp (> now). Không có giờ nào -> null. */
export function nextSlotAfter(now, hours, tz) {
  const hs = sanitizeHours(hours);
  if (!hs.length) return null;
  return slotInstants(now, hs, tz).find((t) => t > now) ?? null;
}

/** Profile có đặt giờ cố định không. */
export const usesFixedHours = (profile) => sanitizeHours(profile && profile.scanHours).length > 0;

/**
 * Có đến hạn quét theo giờ cố định không. Chưa từng quét (hoặc ngày hỏng) -> đến hạn ngay.
 * Chỉ dùng khi usesFixedHours(profile).
 */
export function isDueByHours(profile, lastRunIso, now, localTz = localTimezone()) {
  if (!lastRunIso) return true;
  const last = new Date(lastRunIso).getTime();
  if (!Number.isFinite(last)) return true;
  const slot = lastSlotAtOrBefore(now, profile.scanHours, scheduleTimezone(profile, localTz));
  return slot !== null && last < slot;
}

/** Thời điểm quét kế tiếp (Date) cho giờ cố định. Đã quá hạn thì trả mốc đã lỡ, nghĩa là quét ngay. */
export function nextScanByHours(profile, lastRunIso, now, localTz = localTimezone()) {
  const tz = scheduleTimezone(profile, localTz);
  if (isDueByHours(profile, lastRunIso, now, localTz)) return new Date(now);
  const next = nextSlotAfter(now, profile.scanHours, tz);
  return next === null ? null : new Date(next);
}

/** Mô tả ngắn để hiện trên giao diện: "8h, 14h, 20h (giờ máy này)". */
export function describeHours(profile, localTz = localTimezone()) {
  const hs = sanitizeHours(profile && profile.scanHours);
  if (!hs.length) return "";
  return hs.map((h) => h + "h").join(", ") + (sanitizeScanTz(profile.scanTz) === "market" ? " (giờ " + countryTimezone(profile.country) + ")" : " (giờ máy này)");
}
