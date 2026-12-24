// Tab Tạo ảnh Veo3 — các handler IPC của nhóm này.
// File này KHÔNG được nạp lúc mở app: electron-main.js chỉ đăng ký tên kênh (ipc/lazy-groups.js) và
// import file này ở lần gọi đầu tiên tới một kênh của nhóm. `ctx` là những thứ dùng chung do
// electron-main.js cấp (buildIpcContext); `ipcMain` trong ctx chỉ có handle().

import { shell } from "electron";
import fs from "fs";
import path from "path";
import * as veo3Adapter from "../sheet/veo3-adapter.js";
import { importCookiesIntoBrowser } from "../sheet/veo3/cookies-import.js";

export function register(ctx) {
  const { ipcMain, getConfigDir, thumbPool } = ctx;

  // ================= Sinh ảnh bằng Veo3 (Google Flow API qua Playwright) =================
  // Quản lý nhiều account Google, mỗi account một Chrome profile riêng.
  const veo3Settings = { model: "Nano Banana pro", aspectRatio: "16:9", parallelJobs: 1, headless: true, outputDir: "" };
  let veo3Run = null; // AbortController khi đang chạy
  const veo3OutputDir = () => {
    if (veo3Settings.outputDir && fs.existsSync(veo3Settings.outputDir)) return veo3Settings.outputDir;
    const d = path.join(getConfigDir(), "veo3", "output");
    try { fs.mkdirSync(d, { recursive: true }); } catch { /* veo3 tự tạo */ }
    return d;
  };

  ipcMain.handle("veo3:get", () => {
    try {
      return { ok: true, accounts: veo3Adapter.accounts.list(), settings: veo3Settings, running: !!veo3Run };
    } catch (err) {
      return { ok: false, error: String(err?.message || err) };
    }
  });

  ipcMain.handle("veo3:add-account", () => {
    try {
      veo3Adapter.accounts.add({});
      return { ok: true, accounts: veo3Adapter.accounts.list() };
    } catch (err) { return { ok: false, error: String(err?.message || err) }; }
  });

  ipcMain.handle("veo3:remove-account", async (e, accountId) => {
    try {
      await veo3Adapter.closeAccountBrowser(accountId);
      veo3Adapter.accounts.remove(accountId);
      return { ok: true, accounts: veo3Adapter.accounts.list() };
    } catch (err) { return { ok: false, error: String(err?.message || err) }; }
  });

  // Nhập cookie đăng nhập Google cho một account (thay cho đăng nhập tay). Giá trị cookie không bao giờ được ghi log.
  ipcMain.handle("veo3:import-cookies", async (e, { accountId, text } = {}) => {
    try {
      const acc = veo3Adapter.accounts.get(accountId);
      if (!acc) return { ok: false, error: "Account không tồn tại." };
      const browser = await veo3Adapter.ensureBrowserFor(accountId, { headless: true });
      const r = await importCookiesIntoBrowser({ browser, text: String(text || "").slice(0, 2_000_000) });
      if (r.ok) veo3Adapter.accounts.update(accountId, { lastLoginStatus: r.loggedIn ? "logged_in" : "logged_out" });
      await veo3Adapter.closeAccountBrowser(accountId); // đóng để cookie được ghi xuống profile
      return { ok: r.ok, loggedIn: r.loggedIn, count: r.count, domains: r.summary?.domains, error: r.error, accounts: veo3Adapter.accounts.list() };
    } catch (err) { return { ok: false, error: String(err?.message || err).slice(0, 200) }; }
  });
  ipcMain.handle("veo3:pool-status", () => ({ ok: true, now: Date.now(), accounts: thumbPool.status() }));

  ipcMain.handle("veo3:open-login", async (e, accountId) => {
    try {
      await veo3Adapter.openLoginWindow(accountId);
      return { ok: true };
    } catch (err) { return { ok: false, error: String(err?.message || err) }; }
  });

  ipcMain.handle("veo3:close-browser", async (e, accountId) => {
    try {
      await veo3Adapter.closeAccountBrowser(accountId);
      return { ok: true };
    } catch (err) { return { ok: false, error: String(err?.message || err) }; }
  });

  ipcMain.handle("veo3:save-settings", (e, patch) => {
    try {
      if (patch && typeof patch === "object") {
        if (patch.model) veo3Settings.model = String(patch.model);
        if (patch.aspectRatio) veo3Settings.aspectRatio = String(patch.aspectRatio);
        if (patch.parallelJobs !== undefined) veo3Settings.parallelJobs = Math.max(1, Math.min(10, Number(patch.parallelJobs) || 1));
        if (patch.outputDir !== undefined) veo3Settings.outputDir = String(patch.outputDir || "");
      }
      return { ok: true, settings: veo3Settings };
    } catch (err) { return { ok: false, error: String(err?.message || err) }; }
  });

  ipcMain.handle("veo3:run", async (e, prompts) => {
    if (veo3Run) return { ok: false, error: "Đang có một lô ảnh chạy. Đợi xong hoặc bấm Dừng." };
    const list = (Array.isArray(prompts) ? prompts : []).map((x) => String(x ?? "").slice(0, 2000)).filter(Boolean).slice(0, 200);
    if (!list.length) return { ok: false, error: "Không có prompt nào." };
    const accounts = veo3Adapter.accounts.list();
    if (!accounts.length) return { ok: false, error: "Chưa có account nào. Thêm account và đăng nhập trước." };

    const controller = new AbortController();
    veo3Run = controller;
    const send = (payload) => { try { ctx.mainWindow?.webContents.send("veo3:progress", payload); } catch { /* cửa sổ đã đóng */ } };

    try {
      const results = await veo3Adapter.generateImages(
        list,
        { model: veo3Settings.model, aspectRatio: veo3Settings.aspectRatio, parallelJobs: veo3Settings.parallelJobs, headless: true, outputDir: veo3OutputDir() },
        (ev) => send({ type: "item", ...ev }),
        { signal: controller.signal }
      );
      return { ok: true, results };
    } catch (err) {
      if (err.name === "AbortError") return { ok: false, error: "Đã hủy." };
      return { ok: false, error: String(err?.message || err) };
    } finally {
      veo3Run = null;
      send({ type: "end" });
    }
  });

  ipcMain.handle("veo3:stop", () => {
    if (veo3Run) { veo3Run.abort(); veo3Run = null; }
    return { ok: true };
  });

  ipcMain.handle("veo3:open-file", (e, p) => {
    try {
      const f = String(p || "");
      if (f && fs.existsSync(f)) { shell.showItemInFolder(f); return { ok: true }; }
      return { ok: false, error: "Không thấy file." };
    } catch (err) { return { ok: false, error: String(err?.message || err) }; }
  });

  ipcMain.handle("veo3:read-image", (e, p) => {
    try {
      const f = path.resolve(String(p || ""));
      if (!/\.(png|jpe?g|webp)$/i.test(f) || !fs.existsSync(f)) return { ok: false, error: "Không hợp lệ." };
      const st = fs.statSync(f);
      if (st.size > 8 * 1024 * 1024) return { ok: false, error: "Ảnh quá lớn để xem trước." };
      const mime = /\.png$/i.test(f) ? "image/png" : /\.webp$/i.test(f) ? "image/webp" : "image/jpeg";
      return { ok: true, dataUrl: `data:${mime};base64,${fs.readFileSync(f).toString("base64")}` };
    } catch (err) { return { ok: false, error: String(err?.message || err) }; }
  });
}
