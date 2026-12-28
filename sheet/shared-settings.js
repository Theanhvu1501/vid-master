/**
 * Cài đặt dùng chung cho cả app — MỘT chỗ nhập, mọi tab cùng đọc.
 *
 * Hiện giữ: YouTube API key dùng chung. (Nguồn AI nằm ở assistant-config.json, địa chỉ GPM nằm ở
 * sheet-settings.json; cả hai cũng được sửa từ tab "Cài đặt chung" nhưng không lưu ở file này.)
 *
 * Thứ tự tìm YouTube API key (resolveYoutubeApiKey):
 *   1. key chung nhập ở Cài đặt chung
 *   2. key cũ của tab Video đối thủ
 *   3. key của profile Nghiên cứu Trend đầu tiên có key
 * Nhờ 2 và 3, người dùng cũ không phải nhập lại gì: app tự dùng key đã có.
 *
 * Key KHÔNG bao giờ được gửi xuống giao diện: publicState() chỉ trả hasKey + 4 ký tự cuối.
 */

import fs from "fs";
import path from "path";
import { createRequire } from "module";
import * as competitorStore from "./competitor-store.js";
import * as trendStore from "./trend-store.js";

const nodeRequire = createRequire(import.meta.url);
let _electronApp = null;
let _electronChecked = false;
function getElectronApp() {
  if (_electronChecked) return _electronApp;
  _electronChecked = true;
  try { if (process.versions && process.versions.electron) _electronApp = nodeRequire("electron").app; } catch { /* chạy ngoài electron */ }
  return _electronApp;
}

/** Thư mục lưu. Env SHARED_SETTINGS_DIR ghi đè cho test. Tính lại mỗi lần gọi. */
export function getDataDir() {
  const override = process.env.SHARED_SETTINGS_DIR;
  let dir;
  if (override) dir = path.resolve(override);
  else {
    let base = process.cwd();
    const electronApp = getElectronApp();
    if (electronApp) base = electronApp.isPackaged ? electronApp.getPath("userData") : process.cwd();
    dir = path.join(base, ".shared-settings");
  }
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  return dir;
}
const settingsFile = () => path.join(getDataDir(), "settings.json");

const clean = (v) => (typeof v === "string" ? v.trim() : "");

export function loadShared() {
  try {
    const raw = JSON.parse(fs.readFileSync(settingsFile(), "utf8")) || {};
    return { youtubeApiKey: clean(raw.youtubeApiKey), pexelsApiKey: clean(raw.pexelsApiKey), pixabayApiKey: clean(raw.pixabayApiKey) };
  } catch { return { youtubeApiKey: "", pexelsApiKey: "", pixabayApiKey: "" }; }
}

export function saveShared(patch) {
  const next = { ...loadShared() };
  for (const k of ["youtubeApiKey", "pexelsApiKey", "pixabayApiKey"]) if (patch && typeof patch[k] === "string") next[k] = patch[k].trim();
  fs.writeFileSync(settingsFile(), JSON.stringify(next, null, 2), "utf8");
  return next;
}

/**
 * Key YouTube đang dùng được và nó đến từ đâu.
 * @returns {{ key: string, source: ""|"shared"|"competitor"|"trend", label: string }}
 */
export function resolveYoutubeApiKey() {
  const shared = loadShared().youtubeApiKey;
  if (shared) return { key: shared, source: "shared", label: "Cài đặt chung" };
  let legacy = "";
  try { legacy = clean(competitorStore.loadSettings().apiKey); } catch { /* bỏ qua */ }
  if (legacy) return { key: legacy, source: "competitor", label: "tab Video đối thủ" };
  try {
    const donor = (trendStore.loadProfiles() || []).find((p) => p && clean(p.apiKey));
    if (donor) return { key: clean(donor.apiKey), source: "trend", label: `profile Trend "${donor.name || "không tên"}"` };
  } catch { /* bỏ qua */ }
  return { key: "", source: "", label: "" };
}

/** Thư mục cấu hình của app (nơi có projects/ và .current-project.json): giống getConfigDir() của electron-main.js. */
function configDir() {
  const override = process.env.SHARED_SETTINGS_CONFIG_DIR;
  if (override) return path.resolve(override);
  const electronApp = getElectronApp();
  return electronApp && electronApp.isPackaged ? electronApp.getPath("userData") : process.cwd();
}

/** Khóa Pexels/Pixabay đã nhập ở tab "Pexels & Pixabay" của project đang mở (chỗ nhập cũ). */
function legacyStockKeys() {
  try {
    const dir = configDir();
    let name = "default";
    try { name = JSON.parse(fs.readFileSync(path.join(dir, ".current-project.json"), "utf8")).projectName || "default"; } catch { /* dùng default */ }
    const sd = JSON.parse(fs.readFileSync(path.join(dir, "projects", `${name}.json`), "utf8"))?.settings?.stockDownload || {};
    return { pexels: clean(sd.pexelsApiKey), pixabay: clean(sd.pixabayApiKey) };
  } catch { return { pexels: "", pixabay: "" }; }
}

/**
 * Khóa kho ảnh miễn phí (Pexels, Pixabay) để tải ảnh đại diện/banner cho kênh.
 * Ưu tiên khóa ở Cài đặt chung, không có thì mượn khóa đã nhập ở tab Pexels & Pixabay.
 * @returns {{ pexels:string, pixabay:string, pexelsSource:string, pixabaySource:string }}
 */
export function resolveStockKeys() {
  const s = loadShared(), old = legacyStockKeys();
  const pick = (own, legacy) => (own ? [own, "shared"] : legacy ? [legacy, "stock"] : ["", ""]);
  const [pexels, pexelsSource] = pick(s.pexelsApiKey, old.pexels);
  const [pixabay, pixabaySource] = pick(s.pixabayApiKey, old.pixabay);
  return { pexels, pixabay, pexelsSource, pixabaySource };
}

/** Trạng thái khóa kho ảnh để gửi xuống giao diện (không có khóa). */
export function publicStockState() {
  const k = resolveStockKeys();
  const one = (key, source) => ({ hasKey: !!key, source, hint: key ? "…" + key.slice(-4) : "" });
  return { pexels: one(k.pexels, k.pexelsSource), pixabay: one(k.pixabay, k.pixabaySource) };
}

/** Trạng thái an toàn để gửi xuống giao diện (không có key). */
export function publicState() {
  const r = resolveYoutubeApiKey();
  return { hasKey: !!r.key, source: r.source, label: r.label, hint: r.key ? "…" + r.key.slice(-4) : "" };
}

/** Chép key đang mượn từ chỗ cũ thành key chung, để từ nay chỉ còn một chỗ. */
export function adoptYoutubeApiKey() {
  const r = resolveYoutubeApiKey();
  if (!r.key) throw new Error("Chưa có YouTube API key nào để dùng làm key chung.");
  if (r.source !== "shared") saveShared({ youtubeApiKey: r.key });
  return publicState();
}

// Profile Trend không có key riêng thì dùng key chung (xem trend-store.getProfile).
trendStore.setFallbackApiKey(() => resolveYoutubeApiKey().key);
