/**
 * Kho proxy dùng chung — MỘT chỗ nhập proxy (tab Cài đặt chung) để các việc khác lấy ra dùng:
 *   - tải video Twitch: xoay vòng mọi proxy trong kho;
 *   - Tạo kênh tự động: tài khoản không ghi proxy thì NHẬN RIÊNG một proxy chưa gắn cho ai (mỗi tài khoản một proxy).
 *
 * Proxy có tài khoản/mật khẩu nên cả danh sách được MÃ HÓA bằng khóa của hệ điều hành (box) trước khi ghi ra
 * .shared-settings/proxy-pool.json; không mã hóa được thì không lưu. Giao diện chỉ nhận địa chỉ host:port.
 */

import fs from "fs";
import path from "path";
import crypto from "crypto";
import { normalizeProxy } from "./proxy.js";
import { getDataDir } from "./shared-settings.js";

const file = () => path.join(getDataDir(), "proxy-pool.json");
const addrOf = (url) => { try { const u = new URL(url); return u.hostname + (u.port ? ":" + u.port : ""); } catch { return "proxy"; } };
const schemeOf = (url) => String(url).split("://")[0];
const DAY = 86400000;
const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || "")) && Number.isFinite(Date.parse(`${s}T00:00:00`));
export const SOON_DAYS = 7;

/** Còn mấy ngày tới hạn (hôm nay = 0, đã qua = số âm). Nhận "YYYY-MM-DD" hoặc chuỗi ngày giờ ISO; không đọc được -> null. */
export function daysLeft(expiresAt, now = new Date()) {
  if (!expiresAt) return null;
  const t = isDate(expiresAt) ? (() => { const [y, m, d] = expiresAt.split("-").map(Number); return new Date(y, m - 1, d); })() : new Date(expiresAt);
  if (!Number.isFinite(t.getTime())) return null;
  const a = new Date(t.getFullYear(), t.getMonth(), t.getDate()).getTime(), b = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  return Math.round((a - b) / DAY);
}

/**
 * Tình trạng của một proxy để hiện ở bảng quản lý. Thứ tự ưu tiên: hết hạn > chết > sắp hết hạn > sống > chưa rõ.
 * @param {{ check?:{ok:boolean}, expiresAt?:string }} p
 * @returns {{ key:"expired"|"dead"|"soon"|"live"|"unknown", days:number|null }}
 */
export function statusOf(p, now = new Date()) {
  const days = daysLeft(p && p.expiresAt, now);
  if (days != null && days < 0) return { key: "expired", days };
  if (p && p.check && p.check.ok === false) return { key: "dead", days };
  if (days != null && days <= SOON_DAYS) return { key: "soon", days };
  if (p && p.check && p.check.ok) return { key: "live", days };
  return { key: "unknown", days };
}
/** Proxy còn đem ra dùng được không: chưa hết hạn và lần kiểm tra gần nhất không báo chết. */
const usable = (p, now) => { const k = statusOf(p, now).key; return k !== "expired" && k !== "dead"; };

export function createProxyPool(box) {
  /** @returns {{id,url,addedAt,assignedTo?,check?}[]} */
  function load() {
    try {
      const raw = JSON.parse(fs.readFileSync(file(), "utf8"));
      if (!raw || typeof raw.enc !== "string" || !box.available()) return [];
      const list = JSON.parse(box.decrypt(raw.enc));
      return Array.isArray(list) ? list.filter((p) => p && p.id && typeof p.url === "string") : [];
    } catch { return []; }
  }
  function save(list) {
    if (!list.length) { try { fs.unlinkSync(file()); } catch { /* chưa có */ } return; }
    if (!box.available()) throw new Error("Hệ điều hành không hỗ trợ mã hóa nên không lưu proxy.");
    const tmp = file() + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify({ enc: box.encrypt(JSON.stringify(list)) }), "utf8");
    fs.renameSync(tmp, file());
  }

  /** Thêm nhiều proxy (mỗi dòng một cái). Dòng sai không chặn các dòng đúng. */
  function add(text, now = Date.now(), expiresAt = "") {
    const exp = isDate(expiresAt) ? expiresAt : "";
    const list = load(), have = new Set(list.map((p) => p.url)), errors = [];
    let added = 0, duplicates = 0;
    String(text || "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean).forEach((line, i) => {
      let url;
      try { url = normalizeProxy(line); } catch { errors.push(`Dòng ${i + 1} không đọc được`); return; }
      if (have.has(url)) { duplicates++; return; }
      have.add(url); list.push({ id: crypto.randomUUID(), url, addedAt: now, ...(exp ? { expiresAt: exp } : {}) }); added++;
    });
    if (added) save(list);
    return { added, duplicates, errors };
  }

  function remove(id) { const list = load(), next = list.filter((p) => p.id !== String(id)); if (next.length !== list.length) save(next); return next.length !== list.length; }

  /** Proxy đầy đủ theo id (chỉ dùng ở tiến trình chính). */
  const urlOf = (id) => (load().find((p) => p.id === String(id)) || {}).url || "";
  /** Proxy để xoay vòng khi tải: cả kho, trừ những cái lần kiểm tra gần nhất báo chết. */
  const urls = () => load().filter((p) => usable(p)).map((p) => p.url);

  /** Đặt hạn nhập tay ("YYYY-MM-DD") cho một hay nhiều proxy; "" = xóa hạn. Trả số proxy đã đổi, hoặc ném lỗi nếu ngày sai. */
  function setExpiry(ids, date) {
    const d = String(date || "").trim();
    if (d && !isDate(d)) throw new Error("Ngày không hợp lệ: " + d);
    const want = new Set((ids || []).map(String)), list = load();
    let n = 0;
    for (const p of list) if (want.has(p.id)) { if (d) p.expiresAt = d; else delete p.expiresAt; n++; }
    if (n) save(list);
    return n;
  }

  /**
   * Giao RIÊNG một proxy chưa gắn cho ai cho `owner` (email tài khoản). Đã giao rồi thì trả lại đúng cái đó.
   * Hết proxy trống -> "". Ưu tiên proxy đã kiểm tra là sống, bỏ qua proxy vừa kiểm tra là chết.
   */
  function assign(owner) {
    const who = String(owner || "").trim().toLowerCase();
    if (!who) return "";
    const list = load();
    const mine = list.find((p) => p.assignedTo === who);
    if (mine) return mine.url;
    const free = list.filter((p) => !p.assignedTo && usable(p));
    const pick = free.find((p) => p.check && p.check.ok) || free[0];
    if (!pick) return "";
    pick.assignedTo = who; save(list);
    return pick.url;
  }
  /**
   * Giao ĐÚNG proxy `id` cho `owner` (dùng khi người dùng tự chọn proxy cho một kênh). id rỗng = tự chọn như assign().
   * Proxy cũ của owner (nếu khác) được trả về kho. Trả url, hoặc "" nếu không giao được (đã gắn cho người khác, hết hạn, chết, không có).
   */
  function assignTo(owner, id) {
    const who = String(owner || "").trim().toLowerCase();
    if (!who) return "";
    const list = load();
    const pick = id
      ? list.find((p) => p.id === String(id) && (!p.assignedTo || p.assignedTo === who) && usable(p))
      : (() => { const free = list.filter((p) => !p.assignedTo && usable(p)); return free.find((p) => p.check && p.check.ok) || free[0]; })();
    if (!pick) return "";
    for (const p of list) if (p.assignedTo === who && p !== pick) delete p.assignedTo;
    pick.assignedTo = who; save(list);
    return pick.url;
  }
  /** Trả proxy của `owner` về kho (khi xóa tài khoản chưa kịp tạo profile). */
  function release(owner) {
    const who = String(owner || "").trim().toLowerCase(), list = load();
    let n = 0;
    for (const p of list) if (who && p.assignedTo === who) { delete p.assignedTo; n++; }
    if (n) save(list);
    return n;
  }
  function setCheck(id, result, now = Date.now()) {
    const list = load(), p = list.find((x) => x.id === String(id));
    if (!p) return;
    p.check = result && result.ok ? { ok: true, ip: String(result.ip || ""), ms: Number(result.ms) || 0, at: now } : { ok: false, error: String((result && result.error) || "lỗi").slice(0, 160), at: now };
    save(list);
  }

  /** Danh sách cho giao diện: KHÔNG có tài khoản/mật khẩu. */
  const publicList = () => load().map((p) => ({ id: p.id, addr: addrOf(p.url), scheme: schemeOf(p.url), hasAuth: p.url.includes("@"), assignedTo: p.assignedTo || "", addedAt: p.addedAt || 0, check: p.check || null, expiresAt: p.expiresAt || "" }));
  const stats = () => { const l = load(); return { total: l.length, free: l.filter((p) => !p.assignedTo && usable(p)).length }; };

  return { add, remove, urlOf, urls, assign, assignTo, release, setCheck, setExpiry, publicList, stats, canEncrypt: () => !!box.available() };
}

/**
 * Ghép kho proxy với proxy của các kênh trong tab Kênh để có MỘT bảng quản lý:
 *  - proxy trong kho trùng địa chỉ với proxy của kênh nào thì ghi tên kênh, và mượn hạn web đã tra được nếu kho chưa có hạn nhập tay;
 *  - proxy của kênh mà kho chưa có thì liệt kê riêng (chỉ xem).
 * @param {object[]} poolList publicList() của kho
 * @param {{name:string, proxy?:string, proxyExpiresAt?:string, proxyExpiryProvider?:string}[]} channels
 */
export function buildOverview(poolList, channels, now = new Date()) {
  const byAddr = new Map();
  for (const c of channels || []) {
    const addr = c && c.proxy ? addrOf(/:\/\//.test(c.proxy) ? c.proxy : "http://" + c.proxy) : "";
    if (!addr || addr === "proxy") continue;
    if (!byAddr.has(addr)) byAddr.set(addr, []);
    byAddr.get(addr).push(c);
  }
  const inPool = new Set();
  const proxies = (poolList || []).map((p) => {
    inPool.add(p.addr);
    const chans = byAddr.get(p.addr) || [];
    const web = chans.find((c) => c.proxyExpiresAt);
    const expiresAt = p.expiresAt || (web ? web.proxyExpiresAt : "");
    const st = statusOf({ check: p.check, expiresAt }, now);
    return { ...p, expiresAt, expirySource: p.expiresAt ? "nhập tay" : web ? (web.proxyExpiryProvider || "web") : "", channels: chans.map((c) => c.name), status: st.key, daysLeft: st.days };
  });
  const others = [];
  for (const [addr, chans] of byAddr) {
    if (inPool.has(addr)) continue;
    const web = chans.find((c) => c.proxyExpiresAt);
    const st = statusOf({ expiresAt: web ? web.proxyExpiresAt : "" }, now);
    others.push({ addr, channels: chans.map((c) => c.name), expiresAt: web ? web.proxyExpiresAt : "", expirySource: web ? (web.proxyExpiryProvider || "web") : "", status: st.key, daysLeft: st.days });
  }
  const summary = { live: 0, soon: 0, expired: 0, dead: 0, unknown: 0 };
  for (const p of proxies) summary[p.status]++;
  return { proxies, others, summary };
}

/**
 * Đếm proxy cần để ý (để báo trên menu và lúc mở app): sắp hết hạn, đã hết hạn, kiểm tra thấy chết.
 * Tính cả proxy trong kho lẫn proxy đang dùng ở các kênh mà kho chưa có.
 * @param {{proxies?:object[], others?:object[]}} overview kết quả buildOverview
 */
export function alertCounts(overview) {
  const c = { soon: 0, expired: 0, dead: 0, total: 0 };
  for (const p of [...((overview && overview.proxies) || []), ...((overview && overview.others) || [])]) {
    if (p && (p.status === "soon" || p.status === "expired" || p.status === "dead")) { c[p.status]++; c.total++; }
  }
  return c;
}

/**
 * Bảng "Profile GPM đang dùng proxy nào": ghép danh sách profile với kho và với các kênh.
 * @param {{id:string, name:string, rawProxy?:string}[]} profiles  listGpmProfilesFull()
 * @param {{proxies?:object[], others?:object[]}} overview  buildOverview()
 * @param {{name:string, gpmProfileId?:string}[]} channels
 * @param {(raw:string)=>string} addrOfRaw  đổi proxy thô của GPM thành "host:port" ("" nếu không đọc được)
 * @returns {{id, name, addr, channel, poolId, status, daysLeft, expiresAt}[]} profile có vấn đề (hết hạn, chết, sắp hết) xếp trước
 */
export function buildProfileRows(profiles, overview, channels, addrOfRaw) {
  const byAddr = new Map();
  for (const p of (overview && overview.proxies) || []) byAddr.set(p.addr, p);
  for (const p of (overview && overview.others) || []) if (!byAddr.has(p.addr)) byAddr.set(p.addr, p);
  const chanOf = new Map();
  for (const c of channels || []) if (c && c.gpmProfileId) chanOf.set(String(c.gpmProfileId), c.name);
  const rank = { expired: 0, dead: 1, soon: 2, unknown: 3, live: 4, none: 5 };
  const rows = (profiles || []).map((pf) => {
    let addr = ""; try { addr = pf.rawProxy ? String(addrOfRaw(pf.rawProxy) || "") : ""; } catch { addr = ""; }
    // Kho và kênh ghi địa chỉ dạng host:port; proxy của GPM có thể kèm giao thức (socks5://host:port) nên bỏ giao thức khi so.
    const hit = addr ? byAddr.get(addr.replace(/^[a-z0-9]+:\/\//i, "")) : null;
    return {
      id: String(pf.id), name: String(pf.name || pf.id), addr, channel: chanOf.get(String(pf.id)) || "",
      poolId: hit && hit.id ? hit.id : "", status: !addr ? "none" : hit ? hit.status : "unknown",
      daysLeft: hit && hit.daysLeft != null ? hit.daysLeft : null, expiresAt: (hit && hit.expiresAt) || "",
    };
  });
  return rows.sort((a, b) => (rank[a.status] - rank[b.status]) || a.name.localeCompare(b.name, "vi"));
}
