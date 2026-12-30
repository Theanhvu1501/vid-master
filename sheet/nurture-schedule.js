/**
 * Lịch tự chạy Nuôi kênh — phần thuần (không đọc đĩa, không hẹn giờ).
 *
 * Mỗi profile có nguồn video nhận N "giờ hẹn" mỗi ngày, rải trong khung giờ người dùng đặt. Giờ hẹn sinh từ
 * id profile + ngày nên: mỗi profile một giờ khác nhau, mỗi ngày một khác, và tắt mở app không làm đổi lịch.
 * Một profile "tới lượt" khi đã qua một giờ hẹn mà từ đó tới giờ nó chưa chạy. App tắt lỡ nhiều giờ hẹn thì
 * chỉ chạy bù MỘT lần, không dồn.
 */

const HOUR = 3600000;

/** Băm chuỗi thành số 32-bit (FNV-1a) rồi dùng mulberry32 làm bộ sinh số ngẫu nhiên có hạt giống. */
function seeded(text) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 16777619); }
  let a = h >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

const intIn = (v, fallback, min, max) => { const n = Math.floor(Number(v)); return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback; };

/** Cài đặt lịch đã chuẩn hóa. Giờ kết thúc luôn sau giờ bắt đầu ít nhất 1 tiếng. */
export function normalizeAuto(settings) {
  const s = settings && typeof settings === "object" ? settings : {};
  const startHour = intIn(s.autoStartHour, 8, 0, 23);
  return { enabled: s.autoRun === true, runsPerDay: intIn(s.autoRunsPerDay, 1, 1, 6), startHour, endHour: Math.max(startHour + 1, intIn(s.autoEndHour, 23, 1, 24)) };
}

/** 0 giờ (giờ máy) của ngày chứa `ms`. */
export function dayStart(ms) { const d = new Date(ms); d.setHours(0, 0, 0, 0); return d.getTime(); }

/**
 * Các giờ hẹn (ms) của một profile trong ngày bắt đầu lúc `dayStartMs`: chia khung giờ thành N khúc bằng nhau,
 * mỗi khúc một giờ hẹn ở vị trí ngẫu nhiên trong 90% đầu của khúc.
 */
export function slotsForDay(profileKey, dayStartMs, cfg) {
  const c = cfg || normalizeAuto({});
  const rng = seeded(String(profileKey) + "|" + dayStartMs);
  const from = dayStartMs + c.startHour * HOUR, seg = ((c.endHour - c.startHour) * HOUR) / c.runsPerDay;
  return Array.from({ length: c.runsPerDay }, (_x, i) => Math.floor(from + i * seg + rng() * seg * 0.9));
}

/** Profile đã có nguồn video (kênh đối thủ, từ khóa hoặc video) thì mới tự chạy được. */
export function hasSource(profile) {
  const s = profile && profile.source && typeof profile.source === "object" ? profile.source : {};
  return ["channels", "keywords", "videos"].some((k) => Array.isArray(s[k]) && s[k].length > 0);
}

/**
 * Xếp lịch tại thời điểm `now`.
 * @param {{profiles:Array, settings:object, now:number, isBusy?:(gpmId:string)=>boolean, exclude?:Set<string>, known?:Set<string>|null}} o
 *   isBusy: profile đang được việc khác dùng (upload, tạo kênh...) -> nhường, để lượt sau.
 *   exclude: gpmProfileId không tự chạy (đang được Tạo kênh tự động nuôi theo lịch riêng).
 *   known: các gpmProfileId còn tồn tại trong GPM; profile không nằm trong đó (đã xóa khỏi GPM) thì bỏ. null = không kiểm.
 * @returns {{due:Array, eligible:number, excluded:number, missing:number, next:{gpmProfileId:string,name:string,at:number}|null, nextByGpm:Record<string,number>}}
 *   due: các profile tới lượt và đang rảnh, lượt bị lỡ lâu nhất đứng trước.
 */
export function planAuto({ profiles, settings, now, isBusy = () => false, exclude = new Set(), known = null }) {
  const cfg = normalizeAuto(settings);
  const today = dayStart(now), windowEnd = today + cfg.endHour * HOUR;
  const tomorrow = dayStart(today + 26 * HOUR); // +26h rồi về 0 giờ: đúng cả hôm đổi giờ mùa hè
  const minGap = ((cfg.endHour - cfg.startHour) * HOUR) / cfg.runsPerDay / 2; // hai lượt của một profile không sát nhau
  const due = [], nextByGpm = {};
  let eligible = 0, excluded = 0, missing = 0, next = null;
  for (const p of Array.isArray(profiles) ? profiles : []) {
    const gpmId = String((p && (p.gpmProfileId || p.id)) || "");
    if (!gpmId || !hasSource(p)) continue;
    if (known && !known.has(gpmId)) { missing++; continue; }
    if (exclude.has(gpmId)) { excluded++; continue; }
    eligible++;
    const last = Date.parse(String(p.lastRunAt || "")) || 0, freeAt = last + minGap;
    const slots = slotsForDay(gpmId, today, cfg);
    const missed = slots.filter((s) => s <= now && s > last);
    let at;
    if (missed.length && now < windowEnd && now >= freeAt) {
      at = now;
      if (!isBusy(gpmId)) due.push({ profile: p, slot: missed[0] });
    } else {
      const later = slots.find((s) => s > now && s > last);
      at = later !== undefined ? Math.max(later, freeAt) : slotsForDay(gpmId, tomorrow, cfg)[0];
    }
    nextByGpm[gpmId] = at;
    if (!next || at < next.at) next = { gpmProfileId: gpmId, name: String(p.name || gpmId), at };
  }
  due.sort((a, b) => a.slot - b.slot);
  return { due: due.map((d) => d.profile), eligible, excluded, missing, next, nextByGpm };
}
