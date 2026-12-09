// Selector giao diện YouTube Studio dùng khi upload — CẤU HÌNH TỪ XA (admin sửa trên web license-server).
//
// Mỗi khóa là DANH SÁCH selector theo thứ tự ưu tiên; nơi dùng thử lần lượt và lấy cái đầu tiên đang hiện.
// Thứ tự nguồn: cấu hình từ server > bản đã lưu trên máy (lần lấy thành công gần nhất) > DEFAULTS bên dưới.
// Không bao giờ làm hỏng upload: server lỗi, mất mạng, dữ liệu sai -> dùng nguồn kế tiếp.
//
// DEFAULTS phải khớp license-server/public/js/ui-selectors-schema.js (tests/ui-selectors.test.js so sánh nếu có repo đó).

import fs from "fs";
import path from "path";

export const DEFAULTS = Object.freeze({
  createIcon: ["ytcp-button.ytcpAppHeaderCreateIcon"],
  uploadMenuItem: ["#text-item-0"],
  selectFilesButton: ["#select-files-button"],
  videoFileInput: ['input[type="file"]'],
  uploadProgressLabel: [".progress-label"],

  title: ["#title-textarea #child-input #textbox"],
  description: ["#description-textarea #child-input #textbox"],
  addThumbnail: ["ytcp-thumbnail-editor #add-photo-icon", "#add-photo-icon"],
  thumbnailFileInput: [],

  nextButton: ["#next-button"],
  stepReview: ['[test-id="REVIEW"]'],
  stepBadgeSelected: ['[id^="step-badge-"][selected]', '[id^="step-badge-"][aria-selected="true"]'],

  monetizationHost: ["ytcp-video-monetization"],
  monetizationTrigger: ["ytcp-video-monetization #child-input", "ytcp-video-monetization ytcp-icon-button", "ytcp-video-monetization ytcp-dropdown-trigger", "ytcp-video-monetization #edit-button"],
  monetizationOff: ["ytcp-video-monetization-edit-dialog #radio-off"],
  monetizationSave: ["ytcp-video-monetization-edit-dialog #save-button"],
  monetizationCancel: ["ytcp-video-monetization-edit-dialog #cancel-button"],

  scheduleRadio: ["#second-container-expand-button"],
  timePickerInput: [".ytcp-datetime-picker .tp-yt-paper-input input"],

  doneButton: ["#done-button"],
  prechecksWarningPrimary: ["ytcp-prechecks-warning-dialog #primary-action-button"],
  stillProcessingClose: [".ytcp-uploads-still-processing-dialog #close-button"],

  contentMenu: ["#menu-item-1"],
  draftDialogOpen: ["#next-button", "ytcp-uploads-dialog #step-badge-0"],

  // ── Tự động hóa / Mẻ (youtube-automation.js) — mặc định = đúng selector của script GPM gốc ──
  autoContentMenu: ["#menu-item-1"],
  autoFilterInput: ["#text-input"],
  autoFilterVisibility: ['tp-yt-paper-item[test-id*="VISIBILITY"]'],
  autoFilterScheduled: ["#checkbox-label-4"],
  autoFilterDraft: ["#checkbox-label-2"],
  autoFilterApply: ["#apply-button"],

  thumbVideoTitle: ["xpath=(//a[@id='video-title'])[{n}]"],
  thumbVideoLink: ["xpath=//*[@id=\"details\"]//a[@target=\"_blank\" and contains(@href,'https://youtu.be')]"],
  thumbFileInput: ["xpath=//input[@type='file']"],
  thumbImportFromVideo: ["#import-from-video-button"],
  thumbEndScreenCard: ["xpath=//div[@id='cards-row']/div[contains(@class,'card')][{card}]"],
  thumbEndScreenSave: ["#save-button"],
  thumbDoneButton: ["#done-button"],
  thumbCloseAfterDone: ['#close-button[slot="secondary-footer"]'],

  schedRows: ["xpath=//*[@id=\"row-container\"]/div[3]/div/div"],
  schedRowCheckbox: ["xpath=(//*[@id=\"row-container\"]/div[1]/ytcp-checkbox-lit/div)[{row}]"],
  schedRowVisibility: ["xpath=(//*[@id=\"row-container\"]/div[3]/div/div/span)[{row}]"],
  schedExpand: ["xpath=(//*[@id='second-container-expand-button'])[{nth}]"],
  schedTimeInput: ["xpath=//*[@id=\"input-{timeInput}\"]/input"],
  schedDateTrigger: ["xpath=(//*[@id=\"datepicker-trigger\"]/ytcp-dropdown-trigger)[{nth}]"],
  schedDateInput: ["xpath=//*[@id=\"input-{dateInput}\"]/input"],
  schedScheduleButton: ["xpath=(//button[@aria-label=\"Schedule\"])[{nth}]"],
  schedBlockingDialog: ["ytcp-dialog[opened]", "tp-yt-paper-dialog[opened]"],
});
const OPTIONAL = new Set(["thumbnailFileInput"]);
const MAX_ITEMS = 8, MAX_LEN = 300;
const FETCH_TIMEOUT = 8000;
const MIN_REFRESH_MS = 60 * 1000; // gọi dồn dập (nhiều kênh cùng upload) thì chỉ hỏi server 1 lần/phút

let current = cloneDefaults();
let source = "default"; // "default" | "cache" | "server"
let version = 0;
let cfg = { getBase: () => "", getToken: () => "", cacheFile: "", fetchImpl: globalThis.fetch, log: () => {} };
let lastTry = 0, inflight = null, etag = "";

function cloneDefaults() { const o = {}; for (const k of Object.keys(DEFAULTS)) o[k] = [...DEFAULTS[k]]; return o; }

/**
 * Gộp cấu hình nhận được lên trên DEFAULTS, từng khóa một: khóa sai/thiếu/không biết -> giữ mặc định của khóa đó.
 * Trả { selectors, bad: [key...] }.
 */
export function mergeSelectors(remote) {
  const out = cloneDefaults(), bad = [];
  if (!remote || typeof remote !== "object" || Array.isArray(remote)) return { selectors: out, bad: ["*"] };
  for (const k of Object.keys(DEFAULTS)) {
    if (!Object.prototype.hasOwnProperty.call(remote, k)) continue;
    const v = remote[k];
    const list = Array.isArray(v) ? [...new Set(v.filter((s) => typeof s === "string").map((s) => s.trim()).filter((s) => s && s.length <= MAX_LEN))] : null;
    if (!list || list.length > MAX_ITEMS || (!list.length && !OPTIONAL.has(k))) { bad.push(k); continue; }
    out[k] = list;
  }
  return { selectors: out, bad };
}

/** Danh sách selector của một khóa (luôn là mảng; khóa không biết -> mảng rỗng). */
export function sel(key) { return current[key] || []; }
export function selectorInfo() { return { source, version }; }

function apply(remote, from, ver) {
  const { selectors, bad } = mergeSelectors(remote);
  current = selectors; source = from; version = Number(ver) || 0;
  if (bad.length) cfg.log(`[selector] bỏ qua cấu hình sai của: ${bad.join(", ")} → dùng mặc định cho các khóa đó`);
}

function readCache() {
  try {
    if (!cfg.cacheFile || !fs.existsSync(cfg.cacheFile)) return null;
    const o = JSON.parse(fs.readFileSync(cfg.cacheFile, "utf-8"));
    return o && o.selectors ? o : null;
  } catch { return null; }
}
function writeCache(o) {
  try { if (cfg.cacheFile) { fs.mkdirSync(path.dirname(cfg.cacheFile), { recursive: true }); fs.writeFileSync(cfg.cacheFile, JSON.stringify(o), "utf-8"); } } catch { /* không ghi được cache: lần sau vẫn hỏi server */ }
}

/** Gọi 1 lần lúc app khởi động. Nạp ngay bản cache (nếu có) để dùng khi chưa kịp hỏi server. */
export function configureSelectors({ getBase, getToken, cacheFile, fetchImpl, log } = {}) {
  cfg = { getBase: getBase || (() => ""), getToken: getToken || (() => ""), cacheFile: cacheFile || "", fetchImpl: fetchImpl || globalThis.fetch, log: log || (() => {}) };
  lastTry = 0; inflight = null; etag = "";
  current = cloneDefaults(); source = "default"; version = 0;
  const c = readCache();
  if (c) { apply(c.selectors, "cache", c.version); etag = c.version ? `"uisel-${c.version}"` : ""; }
}

/**
 * Hỏi server cấu hình mới (nếu đã quá MIN_REFRESH_MS từ lần hỏi trước, hoặc force). KHÔNG BAO GIỜ ném lỗi.
 * Trả selectorInfo() sau khi cập nhật.
 */
export async function refreshSelectors({ force = false } = {}) {
  if (inflight) return inflight;
  if (!force && Date.now() - lastTry < MIN_REFRESH_MS) return selectorInfo();
  lastTry = Date.now();
  inflight = (async () => {
    try {
      const base = String(cfg.getBase() || "").replace(/\/+$/, ""), token = cfg.getToken();
      if (!base || !token || !cfg.fetchImpl) return selectorInfo();
      const res = await cfg.fetchImpl(`${base}/api/app/ui-selectors`, {
        headers: { Authorization: `Bearer ${token}`, ...(etag && source !== "default" ? { "If-None-Match": etag } : {}) },
        signal: AbortSignal.timeout(FETCH_TIMEOUT),
      });
      if (res.status === 304) { if (source === "cache") source = "server"; return selectorInfo(); }
      if (!res.ok) { cfg.log(`[selector] server trả ${res.status} → dùng ${source === "default" ? "mặc định" : "bản đã lưu"}`); return selectorInfo(); }
      const data = await res.json();
      if (!data || typeof data.selectors !== "object") return selectorInfo();
      const changed = Number(data.version) !== version || source === "default";
      apply(data.selectors, "server", data.version);
      etag = res.headers?.get?.("etag") || `"uisel-${data.version}"`;
      writeCache({ version: data.version, selectors: data.selectors, at: new Date().toISOString() });
      if (changed) cfg.log(`[selector] đã nạp cấu hình selector phiên bản ${data.version} từ server`);
    } catch (e) {
      cfg.log(`[selector] không lấy được cấu hình từ server (${String(e?.message || e).slice(0, 80)}) → dùng ${source === "default" ? "mặc định" : "bản đã lưu"}`);
    } finally { inflight = null; }
    return selectorInfo();
  })();
  return inflight;
}

// ───────────────────────── tiện ích tìm phần tử theo danh sách selector ─────────────────────────
// "(//a)[2]" Playwright không tự nhận là XPath (chỉ nhận chuỗi bắt đầu bằng "//") → thêm tiền tố.
const toPw = (s) => (/^\(\/\//.test(s) ? `xpath=${s}` : s);
const asList = (s) => (Array.isArray(s) ? s : s ? [s] : []).map(toPw);

/** Điền chỗ trống {tên} bằng vars. Chỗ trống không có giá trị giữ nguyên (selector sẽ không khớp, log sẽ báo). */
export function fillVars(selector, vars = {}) {
  return String(selector).replace(/\{(\w+)\}/g, (m, k) => (vars[k] !== undefined && vars[k] !== null ? String(vars[k]) : m));
}
/** Danh sách selector của khóa, đã điền chỗ trống. */
export function selFor(key, vars) { return sel(key).map((s) => fillVars(s, vars)); }

/**
 * Locator Playwright cho khóa (thay cho page.locator(selector cứng)). Thử lần lượt các selector trong danh sách,
 * ưu tiên cái có phần tử ĐANG HIỆN, rồi cái CÓ trong DOM; chờ tối đa waitMs cho tới khi có. Không có cái nào thì trả
 * locator của selector đầu tiên để thao tác tiếp theo báo lỗi/đếm 0 như trước. Trả { loc, selector, index }.
 */
// preferVisible=false: chỉ cần CÓ trong DOM (vd input[type=file] luôn ẩn) → không chờ phần tử hiện.
export async function locate(page, key, vars, { waitMs = 0, intervalMs = 300, preferVisible = true } = {}) {
  const list = selFor(key, vars).map(toPw);
  if (!list.length) throw new Error(`chưa cấu hình selector cho "${key}"`);
  const until = Date.now() + waitMs;
  for (;;) {
    let present = -1;
    for (let i = 0; i < list.length; i++) {
      const loc = page.locator(list[i]);
      const n = await loc.count().catch(() => 0);
      if (!n) continue;
      if (!preferVisible) return { loc: loc.first(), selector: list[i], index: i };
      if (await loc.first().isVisible().catch(() => false)) return { loc: loc.first(), selector: list[i], index: i };
      if (present < 0) present = i;
    }
    if (present >= 0 && Date.now() >= until) return { loc: page.locator(list[present]).first(), selector: list[present], index: present };
    if (Date.now() >= until) return { loc: page.locator(list[0]).first(), selector: list[0], index: 0, missing: true };
    await new Promise((r) => setTimeout(r, intervalMs));
  }
}

/** Phần tử ĐANG HIỆN đầu tiên, thử lần lượt các selector. Trả { el, selector, index, matched } (el = null nếu không có). */
export async function findVisible(page, selectors) {
  let matched = 0;
  const list = asList(selectors);
  for (let i = 0; i < list.length; i++) {
    const all = await page.$$(list[i]).catch(() => []);
    matched += all.length;
    for (const e of all) if (await e.isVisible().catch(() => false)) return { el: e, selector: list[i], index: i, matched };
  }
  return { el: null, selector: "", index: -1, matched };
}

/** Phần tử CÓ TRONG DOM đầu tiên (không cần hiện), thử lần lượt các selector. */
export async function findAny(page, selectors) {
  const list = asList(selectors);
  for (let i = 0; i < list.length; i++) {
    const e = await page.$(list[i]).catch(() => null);
    if (e) return { el: e, selector: list[i], index: i };
  }
  return { el: null, selector: "", index: -1 };
}
