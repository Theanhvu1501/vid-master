// Thông tin kênh NHẬP TAY, lưu riêng trên máy này (không lên web):
//   - proxyExpiresAt: hạn proxy (khi nhà cung cấp không tra được, hoặc tra sai)
//   - scheduledUntil: đã lên lịch tới ngày nào (kênh BKT lên lịch bằng tay nên app không tự biết)
//   - note: ghi chú tự do về kênh (chủ đề, làm theo kênh đối thủ nào...), tối đa 300 ký tự
// Khoá theo ID kênh trên web (đổi tên kênh không mất dữ liệu). Ngày lưu dạng "YYYY-MM-DD".

import fs from "fs";

const DAY = 86400000;
const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || "")) && Number.isFinite(Date.parse(`${s}T00:00:00`));

/** Chuẩn hoá giá trị người dùng nhập: "YYYY-MM-DD" hợp lệ hoặc "" (xoá). Sai định dạng -> null. */
export function normDate(v) {
  const s = String(v ?? "").trim();
  if (!s) return "";
  return isDate(s) ? s : null;
}

/** Số ngày còn lại tính theo ngày lịch (hôm nay = 0, ngày mai = 1, hôm qua = -1). */
export function daysUntil(ymd, now = new Date()) {
  const [y, m, d] = ymd.split("-").map(Number);
  const target = new Date(y, m - 1, d).getTime();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  return Math.round((target - today) / DAY);
}

/** Cuối ngày (23:59 giờ máy) của "YYYY-MM-DD" dạng ISO — để "lịch tới hôm nay" vẫn còn hạn tới hết ngày. */
export function endOfDayIso(ymd) {
  const [y, m, d] = ymd.split("-").map(Number);
  return new Date(y, m - 1, d, 23, 59, 0).toISOString();
}

/** Áp hạn proxy nhập tay lên một kênh của danh sách cấu hình / thống kê (sửa tại chỗ). Nhập tay thắng số tra được. */
export function applyManualProxy(c, m, now = new Date()) {
  if (!c || !m || !isDate(m.proxyExpiresAt)) return c;
  c.proxyExpiresAt = endOfDayIso(m.proxyExpiresAt);
  c.proxyDaysLeft = daysUntil(m.proxyExpiresAt, now);
  c.proxyExpiryProvider = "nhập tay";
  c.proxyExpiryState = "manual";
  c.proxyManual = true;
  return c;
}

/** Áp "lịch tới" nhập tay: lấy mốc XA hơn giữa số web báo và số nhập tay. */
export function applyManualSchedule(c, m) {
  if (!c || !m || !isDate(m.scheduledUntil)) return c;
  const manual = endOfDayIso(m.scheduledUntil);
  const web = Date.parse(c.scheduledUntil);
  if (!Number.isFinite(web) || Date.parse(manual) > web) { c.scheduledUntil = manual; c.scheduledManual = true; }
  return c;
}

export const NOTE_MAX = 300;
/** Ghi chú: gộp khoảng trắng, cắt còn NOTE_MAX ký tự. */
export const normNote = (v) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, NOTE_MAX);

export function createManualStore(file) {
  const load = () => { try { const o = JSON.parse(fs.readFileSync(file, "utf-8")); return o && typeof o === "object" ? o : {}; } catch { return {}; } };
  const save = (o) => fs.writeFileSync(file, JSON.stringify(o, null, 2), "utf-8");
  return {
    all: load,
    get: (id) => load()[String(id)] || {},
    /** patch: { proxyExpiresAt?, scheduledUntil?, note? } — "" để xoá. Trả { ok, value } hoặc { ok:false, error }. */
    set(id, patch = {}) {
      const key = String(id ?? "").trim();
      if (!key || key === "0") return { ok: false, error: "Thiếu ID kênh" };
      const all = load();
      const cur = { ...(all[key] || {}) };
      for (const k of ["proxyExpiresAt", "scheduledUntil"]) {
        if (!(k in patch)) continue;
        const v = normDate(patch[k]);
        if (v === null) return { ok: false, error: `Ngày không hợp lệ: ${patch[k]}` };
        if (v) cur[k] = v; else delete cur[k];
      }
      if ("note" in patch) { const n = normNote(patch.note); if (n) cur.note = n; else delete cur.note; }
      if (Object.keys(cur).length) all[key] = cur; else delete all[key];
      save(all);
      return { ok: true, value: cur };
    },
  };
}
