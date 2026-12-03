// Proxy TẢI video của từng kênh, lưu TẠI MÁY và được MÃ HÓA (safeStorage của hệ điều hành), theo TÊN KÊNH.
//
// Vì sao tách riêng: proxy tải có user/mật khẩu nên không được lên web; trước đây nó chỉ nằm trong GPM profile
// (cùng proxy với trình duyệt upload) nên kênh không có GPM profile thì không có chỗ để nhập, và người dùng không thấy
// được proxy thật đang dùng. Web vẫn chỉ nhận địa chỉ scheme://host:port (để tra hạn proxy).
//
// Thứ tự ưu tiên khi tải (resolveDownloadProxy): proxy riêng của kênh  >  proxy của GPM profile  >  địa chỉ trên web.
// Không mã hóa được thì KHÔNG lưu (không bao giờ ghi proxy dạng thô ra đĩa).
//
// Nhận io (đọc/ghi theo tên) và crypto (mã hóa/giải mã) từ ngoài để test được, không đụng Electron/đĩa.

import { addrOfProxy } from "./proxy-sync.js";
import { normalizeProxy } from "./proxy.js";

const FILE = "download-proxies";
const nameOf = (n) => String(n ?? "").trim().slice(0, 100);

export function createDownloadProxyStore({ io, crypto }) {
  const readAll = () => {
    try { const v = io.read(FILE); return v && typeof v === "object" && !Array.isArray(v) ? v : {}; } catch { return {}; }
  };

  /** Proxy đầy đủ của kênh (chỉ dùng ở tiến trình chính). Rỗng nếu chưa có / không giải mã được. */
  function get(channel) {
    const n = nameOf(channel);
    if (!n) return "";
    try {
      const enc = readAll()[n];
      if (typeof enc !== "string" || !enc || !crypto.available()) return "";
      return String(crypto.decrypt(enc) || "").trim();
    } catch { return ""; }
  }

  /** Lưu proxy (kiểm tra đọc được trước). Rỗng = xóa. Trả { ok, addr } với addr = scheme://host:port để gửi lên web. */
  function set(channel, raw) {
    const n = nameOf(channel), v = String(raw ?? "").trim();
    if (!n) return { ok: false, error: "Thiếu tên kênh." };
    if (!v) { clear(n); return { ok: true, addr: "" }; }
    try { normalizeProxy(v); } catch (e) { return { ok: false, error: String(e?.message || e) }; }
    const addr = addrOfProxy(v);
    if (!addr) return { ok: false, error: "Proxy không đọc được (dạng ip:port:user:pass hoặc scheme://user:pass@ip:port)" };
    if (!crypto.available()) return { ok: false, error: "Hệ điều hành không hỗ trợ mã hóa nên không lưu proxy." };
    const all = readAll();
    all[n] = crypto.encrypt(v);
    io.write(FILE, all);
    return { ok: true, addr };
  }

  function clear(channel) {
    const n = nameOf(channel), all = readAll();
    if (n in all) { delete all[n]; io.write(FILE, all); }
    return { ok: true };
  }

  /** Đổi tên kênh: chuyển proxy đang lưu sang tên mới (giữ nguyên bản mã hóa). */
  function rename(from, to) {
    const a = nameOf(from), b = nameOf(to);
    if (!a || !b || a === b) return { ok: true };
    const all = readAll();
    if (!(a in all)) return { ok: true };
    all[b] = all[a]; delete all[a];
    try { io.write(FILE, all); } catch (e) { return { ok: false, error: String(e?.message || e) }; }
    return { ok: true };
  }

  /** Dọn proxy của kênh không còn tồn tại. */
  function prune(validNames) {
    const keep = new Set((validNames || []).map(nameOf));
    const all = readAll(); let changed = false;
    for (const n of Object.keys(all)) if (!keep.has(n)) { delete all[n]; changed = true; }
    if (changed) io.write(FILE, all);
  }

  return { get, set, clear, rename, prune };
}

/**
 * Chọn proxy dùng để TẢI video của một kênh.
 *  1) proxy riêng của kênh (đã lưu trên máy)   -> "own"
 *  2) proxy của GPM profile (có user/mật khẩu) -> "gpm"
 *  3) địa chỉ trên web (không có mật khẩu)     -> "web"
 *  4) không có                                 -> "none"
 * Kênh lấy video tại máy không tải nên không cần proxy.
 */
export function resolveDownloadProxy({ own = "", gpm = "", web = "", videoSource = "download" } = {}) {
  if (videoSource === "local") return { proxy: "", source: "none" };
  const o = String(own ?? "").trim(), g = String(gpm ?? "").trim(), w = String(web ?? "").trim();
  if (o) return { proxy: o, source: "own" };
  if (g) return { proxy: g, source: "gpm" };
  if (w) return { proxy: w, source: "web" };
  return { proxy: "", source: "none" };
}

/** Che mật khẩu để ghi log: "socks5://1.2.3.4:80:user:***". Không đọc được thì trả "(không đọc được)". */
export function describeProxy(raw) {
  const addr = addrOfProxy(raw);
  if (addr === "") return "";
  if (addr === null) return "(không đọc được)";
  const hasAuth = /@/.test(String(raw)) || String(raw).replace(/^[a-z0-9]+:\/\//i, "").split(":").length >= 4;
  return hasAuth ? `${addr} (có user/mật khẩu)` : `${addr} (KHÔNG có user/mật khẩu)`;
}

/**
 * Ô "Proxy tải" của form kênh hiện gì khi mở: chính proxy ĐANG được dùng để tải (đầy đủ user/mật khẩu nếu có), theo cùng thứ tự
 * ưu tiên như lúc tải. Dùng để người dùng thấy đúng cái app sẽ dùng, không phải một địa chỉ cắt mất mật khẩu.
 */
export function initialProxyForForm({ own = "", gpm = "", web = "", videoSource = "download" } = {}) {
  const r = resolveDownloadProxy({ own, gpm, web, videoSource });
  return { value: r.proxy, source: r.source };
}
