// Tab "Twitch": quét kênh đang live -> đọc phần About tìm link YouTube -> tải các buổi live cũ về, bỏ tiếng, cắt từng phần.
// File này KHÔNG được nạp lúc mở app: electron-main.js chỉ đăng ký tên kênh (ipc/lazy-groups.js) và
// import file này ở lần gọi đầu tiên tới một kênh của nhóm.
//
// Mỗi lúc chỉ chạy MỘT việc (quét hoặc tải). Kết quả quét và danh sách video đã tải lưu ở .twitch/state.json.

import fs from "fs";
import { BrowserWindow, shell, safeStorage } from "electron";
import * as api from "../sheet/twitch-api.js";
import * as store from "../sheet/twitch-store.js";
import { downloadVodRotating, channelDir } from "../sheet/twitch-download.js";
import { resolveFfmpegPaths } from "../sheet/render-core.js";
import { createProxyPool } from "../sheet/proxy-pool.js";

export function register(ctx) {
  const { ipcMain, YTDLP_PATH } = ctx;
  const fail = (err) => ({ ok: false, error: String(err?.message || err).split("\n")[0] });
  const state = store.sharedState();
  const box = {
    available: () => safeStorage.isEncryptionAvailable(),
    encrypt: (t) => safeStorage.encryptString(t).toString("base64"),
    decrypt: (t) => safeStorage.decryptString(Buffer.from(t, "base64")),
  };
  let proxies = store.loadProxies(box);
  const pool = createProxyPool(box);
  const nextProxy = store.createProxyRotor(() => store.proxiesFor(state.settings.proxySource, { pool, own: proxies }));
  const logs = [];
  let busy = "";            // "" | "scan" | "download"
  let abort = null;
  let progress = null;      // { login, vodId, percent, index, total, phase }

  const send = (payload) => { try { for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.webContents.send("twitch:event", payload); } catch { /* cửa sổ đã đóng */ } };
  // Proxy chỉ gửi xuống giao diện dạng host:port, không bao giờ kèm tài khoản/mật khẩu.
  const publicState = () => ({ settings: state.settings, channels: state.channels, scannedAt: state.scannedAt, busy, progress, downloadedCount: Object.keys(state.downloaded).length,
    proxies: proxies.map(store.maskProxy), poolCount: pool.urls().length, canEncrypt: box.available() });
  const changed = () => { store.saveState(state); send({ type: "state", state: publicState() }); };
  const log = (message) => { const line = { at: Date.now(), message: String(message) }; logs.push(line); if (logs.length > 400) logs.shift(); send({ type: "log", line }); };
  const paths = () => ({ ytdlpPath: YTDLP_PATH, ffmpegPath: resolveFfmpegPaths().ffmpegPath });

  /** Chạy một việc dài; từ chối nếu đang có việc khác. Trả ngay, tiến độ đi qua sự kiện. */
  function begin(kind, fn) {
    if (busy) return { ok: false, error: busy === "scan" ? "Đang quét, chờ xong hoặc bấm Dừng." : "Đang tải, chờ xong hoặc bấm Dừng." };
    busy = kind; abort = new AbortController(); progress = null; changed();
    const signal = abort.signal;
    Promise.resolve().then(() => fn(signal)).catch((e) => log((signal.aborted ? "⏹ Đã dừng" : "❌ " + String(e?.message || e).split("\n")[0])))
      .finally(() => { busy = ""; abort = null; progress = null; changed(); });
    return { ok: true, state: publicState() };
  }

  async function scan(signal) {
    const s = state.settings;
    let categorySlug = "";
    // Danh mục gần giống đang có người xem, để gợi ý khi chữ người dùng gõ không ra kênh nào.
    const similar = async () => {
      const list = (await api.searchCategories(s.category, { signal }).catch(() => [])).filter((c) => c.viewers > 0).slice(0, 5);
      return list.length ? ` Danh mục gần giống đang có người xem: ${list.map((c) => `${c.name} (${c.viewers})`).join(", ")}.` : ` Twitch không có danh mục nào gần giống "${s.category}" đang có người xem.`;
    };
    if (s.category) {
      const cat = await api.findCategory(s.category, { signal });
      if (!cat) throw new Error(`không tìm thấy danh mục "${s.category}" trên Twitch.` + await similar());
      categorySlug = cat.slug; log(`Danh mục: ${cat.name}`);
    }
    const wantLive = s.scanSource !== "offline", wantOff = s.scanSource !== "live";
    const collect = async (slug) => {
      let onAir = [], off = [];
      if (wantLive) {
        log("Lấy danh sách kênh đang live…");
        onAir = await api.listLive({ categorySlug: slug, language: s.language, minViewers: s.minViewers, maxViewers: s.maxViewers, limit: s.scanLimit }, { signal });
      }
      if (wantOff && slug) {
        log("Lấy kênh có buổi live cũ trong danh mục (không cần đang live)…");
        off = await api.listVideoChannels({ categorySlug: slug, language: s.language, limit: s.scanLimit }, { signal });
      }
      const merged = store.mergeScanLists(onAir, off, s.scanLimit);
      if (wantOff && slug) log(`Đang live: ${merged.filter((c) => !c.offline).length} kênh, không live: ${merged.filter((c) => c.offline).length} kênh.`);
      return merged;
    };
    if (!wantLive && !categorySlug) throw new Error("kênh không live chỉ tìm được theo danh mục: điền ô Danh mục / game rồi quét lại");
    if (wantOff && !categorySlug) log("⚠️ Kênh không live chỉ tìm được theo danh mục: điền ô Danh mục / game để lấy cả những kênh này.");
    let live = await collect(categorySlug);
    // Danh mục gõ đúng tên nhưng trống (vd "Animals" là danh mục cũ, danh mục thật là "Animals, Aquariums, and Zoos"):
    // thử lại một lần với danh mục gần giống đông người xem nhất.
    if (!live.length && categorySlug) {
      const near = (await api.searchCategories(s.category, { signal }).catch(() => [])).find((c) => c.viewers > 0 && c.slug !== categorySlug);
      if (near) {
        log(`Danh mục "${s.category}" không có kênh nào khớp. Thử danh mục gần giống: ${near.name} (${near.viewers} người xem)…`);
        live = await collect(near.slug);
      }
    }
    if (!live.length) {
      state.channels = []; state.scannedAt = Date.now();
      const conds = [s.category ? `danh mục "${s.category}"` : "", s.language ? `ngôn ngữ "${s.language}"` : "", s.minViewers ? `từ ${s.minViewers} người xem` : "", s.maxViewers ? `tối đa ${s.maxViewers} người xem` : ""].filter(Boolean);
      log(`⚠️ Lúc này không có kênh nào` + (conds.length ? ` khớp ${conds.join(", ")}` : "") + `. Chưa tải gì cả. Thử đổi danh mục, bỏ trống ngôn ngữ, hoặc quét lại vào giờ khác.` + (s.category ? await similar() : ""));
      return;
    }
    log(`Có ${live.length} kênh khớp điều kiện. Đọc phần About từng kênh…`);
    const kept = [];
    let failed = 0;
    for (let i = 0; i < live.length; i++) {
      if (signal.aborted) throw new Error("đã dừng");
      const st = live[i];
      progress = { phase: "scan", index: i + 1, total: live.length, login: st.login }; send({ type: "state", state: publicState() });
      try {
        const info = await api.channelInfo(st.login, { vodCount: Math.min(50, s.vodsPerChannel + 10), signal });
        if (!info) continue;
        if (!store.passesYoutubeFilter(info.youtube, s.youtubeFilter)) continue;
        kept.push({ ...st, displayName: info.displayName || st.displayName, youtube: info.youtube, vods: info.vods });
      } catch (e) { if (signal.aborted) throw e; failed++; log(`⚠️ ${st.login}: ${String(e?.message || e).split("\n")[0]}`); }
      await new Promise((r) => setTimeout(r, 250));   // không gọi dồn dập
    }
    state.channels = kept; state.scannedAt = Date.now();
    const what = s.youtubeFilter === "has" ? "có link YouTube" : s.youtubeFilter === "none" ? "không có link YouTube" : "được giữ lại";
    log(`✅ Quét xong: ${kept.length}/${live.length} kênh ${what}` + (failed ? `, ${failed} kênh đọc lỗi` : "") + ".");
  }

  async function download(signal, logins) {
    const s = state.settings;
    const want = new Set((logins || []).map((l) => String(l).toLowerCase()));
    const picked = store.pickVods(state.channels.filter((c) => want.has(c.login)), s, state.downloaded);
    if (!picked.length) { log("Không có video nào để tải (các kênh đã chọn không có buổi live cũ phù hợp, hoặc đã tải hết rồi)."); return; }
    log(`Sẽ tải ${picked.length} video vào ${s.outputDir}`);
    let ok = 0, bad = 0;
    for (let i = 0; i < picked.length; i++) {
      if (signal.aborted) throw new Error("đã dừng");
      const { login, vod } = picked[i];
      const label = `[${i + 1}/${picked.length}] ${login} · ${Math.round(vod.lengthSeconds / 60)} phút`;
      const tick = (percent, phase) => { progress = { phase, index: i + 1, total: picked.length, login, vodId: vod.id, percent }; send({ type: "state", state: publicState() }); };
      log(`${label}: đang tải…`); tick(0, "download");
      try {
        const files = await downloadVodRotating({ vod, login, settings: s, paths: paths(), signal, nextProxy, onProgress: (p) => tick(p, p >= 100 ? "cut" : "download"),
          onTry: (proxy, n) => { if (proxy) log(`${label}: ${n > 1 ? "thử lại lần " + n + " " : ""}qua proxy ${store.maskProxy(proxy)}`); } });
        state.downloaded[vod.id] = { at: Date.now(), login, parts: files.length };
        store.saveState(state); ok++;
        log(`${label}: ✅ xong, ${files.length} file trong ${channelDir(s.outputDir, login)}`);
      } catch (e) {
        if (signal.aborted) throw e;
        bad++; log(`${label}: ❌ ${String(e?.message || e).split("\n")[0]}`);
      }
    }
    log(`✅ Tải xong: ${ok} video` + (bad ? `, ${bad} video lỗi` : "") + ".");
  }

  ipcMain.handle("twitch:get-state", async () => { try { return { ok: true, state: publicState(), logs: logs.slice(-200) }; } catch (err) { return fail(err); } });

  ipcMain.handle("twitch:save-settings", async (_e, { settings } = {}) => {
    try { state.settings = store.normalizeSettings({ ...state.settings, ...(settings || {}) }); changed(); return { ok: true, state: publicState() }; }
    catch (err) { return fail(err); }
  });

  // Danh sách proxy để tải (mỗi dòng một cái). Dán danh sách mới = thay toàn bộ; rỗng = xóa hết.
  ipcMain.handle("twitch:set-proxies", async (_e, { text } = {}) => {
    try {
      const r = store.parseProxyList(text);
      if (r.errors.length) return { ok: false, error: r.errors.slice(0, 3).join("; ") };
      store.saveProxies(box, r.proxies); proxies = r.proxies; changed();
      return { ok: true, state: publicState() };
    } catch (err) { return fail(err); }
  });

  // Gợi ý danh mục khi đang gõ: Twitch tìm gần đúng, kèm số người đang xem.
  ipcMain.handle("twitch:search-categories", async (_e, { query } = {}) => {
    try { return { ok: true, categories: (await api.searchCategories(query)).slice(0, 12) }; } catch (err) { return fail(err); }
  });

  ipcMain.handle("twitch:scan", async () => { try { return begin("scan", scan); } catch (err) { return fail(err); } });

  ipcMain.handle("twitch:download", async (_e, { logins } = {}) => {
    try {
      const dir = state.settings.outputDir;
      if (!dir) return { ok: false, error: "Chưa chọn thư mục lưu video." };
      if (!fs.existsSync(dir)) return { ok: false, error: "Thư mục lưu không tồn tại: " + dir };
      if (!Array.isArray(logins) || !logins.length) return { ok: false, error: "Chưa chọn kênh nào." };
      if (!fs.existsSync(paths().ytdlpPath)) return { ok: false, error: "Thiếu bin/yt-dlp.exe (mở tab Tải video một lần để app tự tải về)." };
      return begin("download", (signal) => download(signal, logins));
    } catch (err) { return fail(err); }
  });

  // Quét rồi tải luôn mọi kênh qua bộ lọc — một nút cho cả quy trình.
  ipcMain.handle("twitch:run-all", async () => {
    try {
      const dir = state.settings.outputDir;
      if (!dir) return { ok: false, error: "Chưa chọn thư mục lưu video." };
      if (!fs.existsSync(dir)) return { ok: false, error: "Thư mục lưu không tồn tại: " + dir };
      return begin("scan", async (signal) => { await scan(signal); busy = "download"; changed(); await download(signal, state.channels.map((c) => c.login)); });
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("twitch:stop", async () => { try { if (abort) abort.abort(); return { ok: true }; } catch (err) { return fail(err); } });

  ipcMain.handle("twitch:open-folder", async () => {
    try {
      const dir = state.settings.outputDir;
      if (!dir || !fs.existsSync(dir)) return { ok: false, error: "Chưa có thư mục lưu." };
      const err = await shell.openPath(dir);
      return err ? { ok: false, error: err } : { ok: true };
    } catch (err) { return fail(err); }
  });
}
