// Số video DỰNG (render) cùng lúc của sheet-watch.
//
// Hai mức: một con số chung cho cả máy (ô trong cài đặt sheet-watch) và một con số riêng cho từng kênh
// (ô trong form cấu hình kênh). Kênh có số riêng thì dùng số riêng, không thì dùng số chung.
//
// Số riêng của kênh lưu TRÊN MÁY NÀY (theo tên kênh), không gửi lên web: máy chủ chỉ trả về một bộ trường
// cố định của kênh, và con số này vốn phụ thuộc máy — cùng một kênh chạy trên máy yếu cần số nhỏ hơn máy mạnh.
import fs from "node:fs";

export const DEFAULT_RENDER_CONCURRENCY = 2;
export const MAX_RENDER_CONCURRENCY = 8;

/** Trống/sai -> null (= "không đặt"). Số hợp lệ -> số nguyên trong [1, MAX]. */
export function parseRenderConcurrency(v) {
  if (v === null || v === undefined || String(v).trim() === "") return null;
  const n = Number(String(v).trim());
  if (!Number.isFinite(n) || n < 1) return null;
  return Math.min(MAX_RENDER_CONCURRENCY, Math.floor(n));
}

/** Số riêng của kênh > số chung > mặc định 2. */
export function resolveRenderConcurrency(channelValue, globalValue) {
  return parseRenderConcurrency(channelValue) ?? parseRenderConcurrency(globalValue) ?? DEFAULT_RENDER_CONCURRENCY;
}

/**
 * Kho số riêng theo tên kênh, một file JSON nhỏ { "<tên kênh>": n }.
 * Đọc lại file mỗi lần hỏi: runner chỉ hỏi một lần cho mỗi kênh mỗi lượt, và nhờ vậy số vừa sửa trong form
 * có hiệu lực ngay lượt sau mà không phải dựng lại runner.
 */
export function createRenderLimitStore({ file, fsImpl = fs }) {
  const key = (name) => String(name ?? "").trim();
  const read = () => {
    try {
      const d = JSON.parse(fsImpl.readFileSync(file, "utf-8"));
      return d && typeof d === "object" && !Array.isArray(d) ? d : {};
    } catch { return {}; } // chưa có file hoặc file hỏng: coi như chưa kênh nào đặt số riêng
  };
  const write = (d) => fsImpl.writeFileSync(file, JSON.stringify(d, null, 2), "utf-8");
  const guard = (fn) => { try { return fn(); } catch (e) { return { ok: false, error: String(e?.message || e) }; } };

  return {
    get: (name) => parseRenderConcurrency(read()[key(name)]),
    /** value trống/sai = bỏ số riêng (kênh quay về số chung). */
    set: (name, value) => guard(() => {
      const k = key(name);
      if (!k) return { ok: false, error: "Thiếu tên kênh." };
      const d = read(), n = parseRenderConcurrency(value);
      if (n === null) delete d[k]; else d[k] = n;
      write(d);
      return { ok: true, value: n };
    }),
    clear: (name) => guard(() => {
      const d = read(), k = key(name);
      if (k in d) { delete d[k]; write(d); }
      return { ok: true };
    }),
    rename: (from, to) => guard(() => {
      const d = read(), a = key(from), b = key(to);
      if (!a || !b || a === b || !(a in d)) return { ok: true };
      d[b] = d[a]; delete d[a];
      write(d);
      return { ok: true };
    }),
  };
}
