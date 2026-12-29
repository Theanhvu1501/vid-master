// Cài đặt chung — một chỗ nhập cho thứ nhiều tab cùng dùng (YouTube API key, địa chỉ GPM).
// Nguồn AI cũng sửa ở tab Cài đặt chung nhưng đi qua nhóm assistant (assistant:get-config / set-config).
// File này KHÔNG được nạp lúc mở app: electron-main.js chỉ đăng ký tên kênh (ipc/lazy-groups.js) và
// import file này ở lần gọi đầu tiên tới một kênh của nhóm.

import * as shared from "../sheet/shared-settings.js";
import * as trendApi from "../sheet/trend-api.js";
import { testGpmConnection } from "../sheet/gpm-client.js";
import { searchPhotos } from "../sheet/channel-art.js";
import { safeStorage } from "electron";
import { createProxyPool, buildOverview } from "../sheet/proxy-pool.js";
import { createManualStore, applyManualProxy } from "../sheet/channel-manual.js";
import path from "path";
import { checkProxy } from "../sheet/proxy-tools.js";

export function register(ctx) {
  const { ipcMain, gpmHostOf, loadSheetSettings, saveSheetSettings, webConfigured, webStore, getConfigDir, applyProxyToChannel } = ctx;
  const ownerOfChannel = (name) => "kênh " + String(name || "").trim();
  const fail = (err) => ({ ok: false, error: String(err?.message || err) });
  const pool = createProxyPool({
    available: () => safeStorage.isEncryptionAvailable(),
    encrypt: (t) => safeStorage.encryptString(t).toString("base64"),
    decrypt: (t) => safeStorage.decryptString(Buffer.from(t, "base64")),
  });
  // Proxy của các kênh (địa chỉ + hạn web tra được, có áp hạn nhập tay ở form kênh). Không đăng nhập / web lỗi thì coi như không có.
  let chanCache = { at: 0, list: [] };
  async function channelProxies() {
    if (Date.now() - chanCache.at < 60000) return chanCache.list;
    let list = [];
    try {
      if (webConfigured()) {
        const r = await webStore().listChannelConfigs();
        const manual = createManualStore(path.join(getConfigDir(), ".channel-manual.json")).all();
        list = ((r && r.channels) || []).map((c) => { const x = { id: c.id, name: c.name, version: c.version, gpmProfileId: c.gpmProfileId, proxy: c.proxy, proxyExpiresAt: c.proxyExpiresAt, proxyExpiryProvider: c.proxyExpiryProvider }; const m = manual[String(c.id)]; if (m) applyManualProxy(x, m); return x; });
      }
    } catch { /* web lỗi: bảng vẫn hiện kho */ }
    chanCache = { at: Date.now(), list };
    return list;
  }
  const state = async () => { const chans = await channelProxies(); return { ...buildOverview(pool.publicList(), chans), channels: chans.map((c) => ({ id: c.id, name: c.name, hasGpm: !!c.gpmProfileId })), ...rest() }; };
  const rest = () => ({ canEncrypt: pool.canEncrypt(), youtube: shared.publicState(), stock: shared.publicStockState(), gpmHost: gpmHostOf(loadSheetSettings().gpmHost) });

  ipcMain.handle("shared:get", async () => { try { return { ok: true, ...(await state()) }; } catch (err) { return fail(err); } });

  // Thử key trước khi lưu: key sai mà lưu thì mọi tab cùng hỏng.
  ipcMain.handle("shared:set-youtube-key", async (_e, { apiKey } = {}) => {
    try {
      const key = typeof apiKey === "string" ? apiKey.trim() : "";
      if (!key) return { ok: false, error: "Chưa nhập API key." };
      const test = await trendApi.testApiKey(key);
      if (!test || test.ok === false) return { ok: false, error: "Key không dùng được: " + ((test && test.error) || "YouTube từ chối") };
      shared.saveShared({ youtubeApiKey: key });
      return { ok: true, ...(await state()) };
    } catch (err) { return fail(err); }
  });

  // Đang mượn key nhập ở chỗ cũ (Video đối thủ / profile Trend) -> chép thành key chung.
  ipcMain.handle("shared:adopt-youtube-key", async () => {
    try { shared.adoptYoutubeApiKey(); return { ok: true, ...(await state()) }; } catch (err) { return fail(err); }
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
      return { ok: true, ...(await state()) };
    } catch (err) { return fail(err); }
  });

  // ---- Kho proxy dùng chung
  // Nạp proxy trong kho vào một kênh ở tab Kênh. proxyId rỗng = app tự chọn một proxy còn trống (ưu tiên cái đã kiểm tra là sống).
  ipcMain.handle("shared:proxy-apply-channel", async (_e, { channelId, proxyId } = {}) => {
    try {
      if (!webConfigured()) return { ok: false, error: "Chưa đăng nhập tài khoản app." };
      chanCache = { at: 0, list: [] };
      const ch = (await channelProxies()).find((c) => String(c.id) === String(channelId));
      if (!ch) return { ok: false, error: "Không tìm thấy kênh này trong tab Kênh." };
      const owner = ownerOfChannel(ch.name);
      const before = pool.publicList().find((p) => p.assignedTo === owner.toLowerCase());
      const url = pool.assignTo(owner, proxyId || "");
      if (!url) return { ok: false, error: proxyId ? "Proxy này không dùng được cho kênh (đã gắn cho chỗ khác, hết hạn hoặc chết)." : "Kho không còn proxy trống nào dùng được." };
      let r;
      try { r = await applyProxyToChannel(ch, url); }
      catch (e) {
        // Chưa đổi được gì ở kênh: trả kho về như trước.
        pool.release(owner); if (before) pool.assignTo(owner, before.id);
        return { ok: false, error: "Chưa nạp được proxy vào kênh: " + String(e?.message || e).split("\n")[0] };
      }
      chanCache = { at: 0, list: [] };
      return { ok: true, applied: { channel: ch.name, addr: r.addr, gpm: r.gpm, webError: r.webError }, ...(await state()) };
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("shared:proxy-set-expiry", async (_e, { ids, date } = {}) => {
    try { pool.setExpiry(Array.isArray(ids) ? ids : [], date); return { ok: true, ...(await state()) }; } catch (err) { return fail(err); }
  });
  ipcMain.handle("shared:proxy-add", async (_e, { text, expiresAt } = {}) => {
    try {
      const r = pool.add(text, Date.now(), expiresAt);
      if (!r.added && r.errors.length) return { ok: false, error: r.errors.slice(0, 3).join("; ") };
      if (!r.added) return { ok: false, error: r.duplicates ? "Các proxy này đã có trong kho." : "Chưa dán proxy nào." };
      return { ok: true, ...r, ...(await state()) };
    } catch (err) { return fail(err); }
  });
  ipcMain.handle("shared:proxy-remove", async (_e, { id } = {}) => { try { pool.remove(id); return { ok: true, ...(await state()) }; } catch (err) { return fail(err); } });
  // Kiểm tra: gọi một trang báo IP qua proxy. ids rỗng = kiểm tra cả kho, 5 cái một lúc.
  ipcMain.handle("shared:proxy-check", async (_e, { ids } = {}) => {
    try {
      const want = Array.isArray(ids) && ids.length ? ids.map(String) : pool.publicList().map((p) => p.id);
      for (let i = 0; i < want.length; i += 5) {
        await Promise.all(want.slice(i, i + 5).map(async (id) => { const url = pool.urlOf(id); if (url) pool.setCheck(id, await checkProxy(url)); }));
      }
      return { ok: true, ...(await state()) };
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("shared:set-gpm-host", async (_e, { gpmHost } = {}) => {
    try {
      const host = String(gpmHost || "").trim().replace(/^https?:\/\//i, "").replace(/\/+$/, "");
      if (!/^[A-Za-z0-9.-]+:\d{2,5}$/.test(host)) return { ok: false, error: "Địa chỉ GPM phải có dạng máy:cổng, ví dụ 127.0.0.1:19995." };
      saveSheetSettings({ ...loadSheetSettings(), gpmHost: host });
      return { ok: true, ...(await state()) };
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("shared:test-gpm", async (_e, { gpmHost } = {}) => {
    try {
      const r = await testGpmConnection(gpmHostOf(gpmHost || loadSheetSettings().gpmHost));
      return { ok: true, count: Array.isArray(r) ? r.length : 0 };
    } catch (err) { return fail(err); }
  });
}
