// Cài đặt chung — một chỗ nhập cho thứ nhiều tab cùng dùng (YouTube API key, địa chỉ GPM).
// Nguồn AI cũng sửa ở tab Cài đặt chung nhưng đi qua nhóm assistant (assistant:get-config / set-config).
// File này KHÔNG được nạp lúc mở app: electron-main.js chỉ đăng ký tên kênh (ipc/lazy-groups.js) và
// import file này ở lần gọi đầu tiên tới một kênh của nhóm.

import * as shared from "../sheet/shared-settings.js";
import * as trendApi from "../sheet/trend-api.js";
import { testGpmConnection } from "../sheet/gpm-client.js";
import { searchPhotos } from "../sheet/channel-art.js";

export function register(ctx) {
  const { ipcMain, gpmHostOf, loadSheetSettings, saveSheetSettings } = ctx;
  const fail = (err) => ({ ok: false, error: String(err?.message || err) });
  const state = () => ({ youtube: shared.publicState(), stock: shared.publicStockState(), gpmHost: gpmHostOf(loadSheetSettings().gpmHost) });

  ipcMain.handle("shared:get", async () => { try { return { ok: true, ...state() }; } catch (err) { return fail(err); } });

  // Thử key trước khi lưu: key sai mà lưu thì mọi tab cùng hỏng.
  ipcMain.handle("shared:set-youtube-key", async (_e, { apiKey } = {}) => {
    try {
      const key = typeof apiKey === "string" ? apiKey.trim() : "";
      if (!key) return { ok: false, error: "Chưa nhập API key." };
      const test = await trendApi.testApiKey(key);
      if (!test || test.ok === false) return { ok: false, error: "Key không dùng được: " + ((test && test.error) || "YouTube từ chối") };
      shared.saveShared({ youtubeApiKey: key });
      return { ok: true, ...state() };
    } catch (err) { return fail(err); }
  });

  // Đang mượn key nhập ở chỗ cũ (Video đối thủ / profile Trend) -> chép thành key chung.
  ipcMain.handle("shared:adopt-youtube-key", async () => {
    try { shared.adoptYoutubeApiKey(); return { ok: true, ...state() }; } catch (err) { return fail(err); }
  });

  // Khóa kho ảnh miễn phí (Pexels / Pixabay) để tải ảnh đại diện + banner cho kênh mới. Thử khóa trước khi lưu.
  ipcMain.handle("shared:set-stock-key", async (_e, { provider, apiKey } = {}) => {
    try {
      const key = typeof apiKey === "string" ? apiKey.trim() : "";
      if (provider !== "pexels" && provider !== "pixabay") return { ok: false, error: "Kho ảnh không hợp lệ." };
      if (!key) return { ok: false, error: "Chưa nhập khóa." };
      const r = await searchPhotos({ query: "cat", orientation: "square", keys: { [provider]: key } });
      if (r.errors.length) return { ok: false, error: "Khóa không dùng được: " + r.errors[0] };
      shared.saveShared({ [provider === "pexels" ? "pexelsApiKey" : "pixabayApiKey"]: key });
      return { ok: true, ...state() };
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("shared:set-gpm-host", async (_e, { gpmHost } = {}) => {
    try {
      const host = String(gpmHost || "").trim().replace(/^https?:\/\//i, "").replace(/\/+$/, "");
      if (!/^[A-Za-z0-9.-]+:\d{2,5}$/.test(host)) return { ok: false, error: "Địa chỉ GPM phải có dạng máy:cổng, ví dụ 127.0.0.1:19995." };
      saveSheetSettings({ ...loadSheetSettings(), gpmHost: host });
      return { ok: true, ...state() };
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("shared:test-gpm", async (_e, { gpmHost } = {}) => {
    try {
      const r = await testGpmConnection(gpmHostOf(gpmHost || loadSheetSettings().gpmHost));
      return { ok: true, count: Array.isArray(r) ? r.length : 0 };
    } catch (err) { return fail(err); }
  });
}
