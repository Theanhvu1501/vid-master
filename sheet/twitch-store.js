/**
 * Kho của tab "Twitch": cài đặt quét/tải, kết quả lần quét gần nhất và danh sách video đã tải (để không tải lại).
 * Lưu trong .twitch/state.json. Env TWITCH_DATA_DIR ghi đè cho test.
 */

import fs from "fs";
import path from "path";
import { createRequire } from "module";
import { normalizeProxy } from "./proxy.js";

const nodeRequire = createRequire(import.meta.url);

export const DEFAULT_SETTINGS = Object.freeze({
  category: "",          // tên game/danh mục; trống = mọi kênh đang live
  language: "",          // mã ngôn ngữ (en, ja, vi...); trống = mọi ngôn ngữ
  minViewers: 0,
  maxViewers: 0,         // 0 = không giới hạn
  scanSource: "both",    // "both" = kênh đang live + kênh đã tắt live có video cũ trong danh mục | "live" | "offline"
  scanLimit: 50,         // xem phần About của tối đa bao nhiêu kênh mỗi lần quét
  youtubeFilter: "none", // "none" = chỉ giữ kênh KHÔNG có link YouTube (mặc định) | "has" = chỉ kênh CÓ | "any" = giữ hết
  vodsPerChannel: 1,     // mỗi kênh tải mấy video (buổi live cũ), mới nhất trước
  maxVideos: 0,          // tổng số video tối đa mỗi lượt tải; 0 = không giới hạn
  minVodMinutes: 0,      // bỏ video ngắn hơn chừng này phút; 0 = không bỏ
  height: 720,
  segmentMinutes: 60,    // cắt thành các file dài chừng này phút; 0 = không cắt
  noAudio: true,
  outputDir: "",
  proxySource: "pool",   // "pool" = kho proxy ở Cài đặt chung | "own" = danh sách riêng của tab này | "none" = tải thẳng
});

const int = (v, d, lo, hi) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };

export function normalizeSettings(raw) {
  const s = raw && typeof raw === "object" ? raw : {}, D = DEFAULT_SETTINGS;
  return {
    category: String(s.category ?? "").trim().slice(0, 120),
    language: String(s.language ?? "").trim().toLowerCase().replace(/[^a-z-]/g, "").slice(0, 8),
    minViewers: int(s.minViewers, D.minViewers, 0, 10000000),
    maxViewers: int(s.maxViewers, D.maxViewers, 0, 10000000),
    scanSource: ["both", "live", "offline"].includes(s.scanSource) ? s.scanSource : D.scanSource,
    scanLimit: int(s.scanLimit, D.scanLimit, 1, 500),
    youtubeFilter: ["has", "none", "any"].includes(s.youtubeFilter) ? s.youtubeFilter : D.youtubeFilter,
    vodsPerChannel: int(s.vodsPerChannel, D.vodsPerChannel, 1, 50),
    maxVideos: int(s.maxVideos, D.maxVideos, 0, 1000),
    minVodMinutes: int(s.minVodMinutes, D.minVodMinutes, 0, 2880),
    height: [360, 480, 720, 1080].includes(Number(s.height)) ? Number(s.height) : D.height,
    segmentMinutes: int(s.segmentMinutes, D.segmentMinutes, 0, 720),
    noAudio: s.noAudio === undefined ? D.noAudio : !!s.noAudio,
    outputDir: String(s.outputDir ?? "").trim(),
    proxySource: ["pool", "own", "none"].includes(s.proxySource) ? s.proxySource : D.proxySource,
  };
}

/**
 * Ghép kênh đang live với kênh không live thành danh sách sẽ đọc About, tổng không quá `limit`.
 * Kênh không live được giữ tối đa nửa số chỗ (nhiều hơn nếu kênh live không đủ lấp), để một danh mục đông không đẩy hết chúng ra.
 */
export function mergeScanLists(live, offline, limit) {
  const max = Math.max(1, Number(limit) || 1), have = new Set((live || []).map((c) => c.login));
  const off = (offline || []).filter((c) => c.offline && !have.has(c.login));
  const nOff = Math.min(off.length, Math.max(Math.floor(max / 2), max - (live || []).length));
  return [...(live || []).slice(0, max - nOff), ...off.slice(0, nOff)];
}

/** Kênh có qua bộ lọc YouTube không. */
export const passesYoutubeFilter = (youtube, filter) => (filter === "any" ? true : filter === "none" ? !(youtube && youtube.length) : !!(youtube && youtube.length));

/**
 * Chọn video sẽ tải: mỗi kênh `vodsPerChannel` video mới nhất chưa tải và đủ dài, tổng không quá `maxVideos`.
 * @param {{login:string, vods:{id,lengthSeconds}[]}[]} channels theo thứ tự ưu tiên
 * @returns {{ login:string, vod:object }[]}
 */
export function pickVods(channels, settings, downloaded) {
  const s = normalizeSettings(settings), done = downloaded || {}, out = [];
  for (const c of channels || []) {
    let n = 0;
    for (const v of c.vods || []) {
      if (s.maxVideos && out.length >= s.maxVideos) return out;
      if (n >= s.vodsPerChannel) break;
      if (done[v.id] || (s.minVodMinutes && v.lengthSeconds < s.minVodMinutes * 60)) continue;
      out.push({ login: c.login, vod: v }); n++;
    }
  }
  return out;
}

let _app, _checked = false;
function electronApp() {
  if (_checked) return _app;
  _checked = true;
  try { if (process.versions && process.versions.electron) _app = nodeRequire("electron").app; } catch { /* chạy ngoài electron */ }
  return _app;
}
export function getDataDir() {
  const override = process.env.TWITCH_DATA_DIR;
  const app = electronApp();
  const dir = override ? path.resolve(override) : path.join(app && app.isPackaged ? app.getPath("userData") : process.cwd(), ".twitch");
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  return dir;
}
const stateFile = () => path.join(getDataDir(), "state.json");

export function loadState() {
  let raw = {};
  try { raw = JSON.parse(fs.readFileSync(stateFile(), "utf8")) || {}; } catch { /* chưa có hoặc hỏng -> mặc định */ }
  return {
    settings: normalizeSettings(raw.settings),
    channels: Array.isArray(raw.channels) ? raw.channels.filter((c) => c && c.login) : [],
    scannedAt: Number(raw.scannedAt) || 0,
    downloaded: raw.downloaded && typeof raw.downloaded === "object" ? raw.downloaded : {},
    // streamer đã lấy video làm nền cho một kênh YouTube nào đó: kênh sau lấy streamer khác để không trùng nền
    usedStreamers: raw.usedStreamers && typeof raw.usedStreamers === "object" ? raw.usedStreamers : {},
  };
}

// Tab Twitch và quy trình Tạo kênh tự động cùng ghi vào file này: dùng CHUNG một bản trong bộ nhớ để không ghi đè nhau.
let _shared = null;
export function sharedState() { if (!_shared) _shared = loadState(); return _shared; }
export function resetSharedForTest() { _shared = null; }

// ------------------------------------------------------------------ proxy để tải
/** Đọc danh sách proxy người dùng dán (mỗi dòng một cái). Trả { proxies: [scheme://user:pass@host:port], errors: [] }. */
export function parseProxyList(text) {
  const proxies = [], errors = [], seen = new Set();
  String(text || "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean).forEach((line, i) => {
    try { const p = normalizeProxy(line); if (!seen.has(p)) { seen.add(p); proxies.push(p); } }
    catch { errors.push(`Dòng ${i + 1} không đọc được (dạng ip:port:user:pass hoặc scheme://user:pass@ip:port)`); }
  });
  return { proxies, errors };
}
/** Chỉ còn host:port, để hiện ra giao diện và ghi log. */
export function maskProxy(url) {
  try { const u = new URL(url); return u.hostname + (u.port ? ":" + u.port : ""); } catch { return "proxy"; }
}
const proxyFile = () => path.join(getDataDir(), "proxies.json");
/** Danh sách proxy đã lưu (đã giải mã). `box` = { available, encrypt, decrypt } của hệ điều hành. */
export function loadProxies(box) {
  try {
    const raw = JSON.parse(fs.readFileSync(proxyFile(), "utf8"));
    if (!raw || typeof raw.enc !== "string" || !box.available()) return [];
    const list = JSON.parse(box.decrypt(raw.enc));
    return Array.isArray(list) ? list.filter((p) => typeof p === "string" && p) : [];
  } catch { return []; }
}
/** Lưu danh sách proxy, luôn mã hóa; không mã hóa được thì từ chối (proxy có mật khẩu, không ghi thô ra đĩa). */
export function saveProxies(box, list) {
  if (!list.length) { try { fs.unlinkSync(proxyFile()); } catch { /* chưa có */ } return; }
  if (!box.available()) throw new Error("Hệ điều hành không hỗ trợ mã hóa nên không lưu proxy.");
  fs.writeFileSync(proxyFile(), JSON.stringify({ enc: box.encrypt(JSON.stringify(list)) }), "utf8");
}
/** Bộ xoay vòng: mỗi lần gọi trả proxy kế tiếp ("" nếu không có proxy nào). */
/** Danh sách proxy dùng để tải theo nguồn đã chọn. `pool` = kho chung (createProxyPool), `own` = danh sách riêng đã giải mã. */
export function proxiesFor(source, { pool, own }) {
  if (source === "none") return [];
  return source === "own" ? (own || []) : (pool ? pool.urls() : []);
}
export function createProxyRotor(getList, start = 0) {
  let i = start;
  return () => { const list = getList(); return list.length ? list[i++ % list.length] : ""; };
}
export function saveState(state) {
  const file = stateFile(), tmp = file + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2), "utf8");
  fs.renameSync(tmp, file);
}
