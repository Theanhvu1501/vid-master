// Cài đặt chung — một chỗ nhập cho thứ nhiều tab cùng dùng (YouTube API key, địa chỉ GPM).
// Nguồn AI cũng sửa ở tab Cài đặt chung nhưng đi qua nhóm assistant (assistant:get-config / set-config).
// File này KHÔNG được nạp lúc mở app: electron-main.js chỉ đăng ký tên kênh (ipc/lazy-groups.js) và
// import file này ở lần gọi đầu tiên tới một kênh của nhóm.

import * as shared from "../sheet/shared-settings.js";
import * as trendApi from "../sheet/trend-api.js";
import { testGpmConnection, listGpmProfilesFull, updateGpmProfileProxy, updateGpmProfile, listGpmGroups } from "../sheet/gpm-client.js";
import { searchPhotos } from "../sheet/channel-art.js";
import { safeStorage, BrowserWindow } from "electron";
import { connectProfile, closeProfile } from "../sheet/gpm-client.js";
import { withGpmProfileLock } from "../sheet/gpm-lock.js";
import { runChannelCheck } from "../sheet/channel-check.js";
import { loadChannelChecks, saveChannelCheck } from "../sheet/channel-check-store.js";
import { createProxyPool, buildOverview, buildProfileRows, alertCounts } from "../sheet/proxy-pool.js";
import { addrOfProxy } from "../sheet/proxy-sync.js";
import { createManualStore, applyManualProxy } from "../sheet/channel-manual.js";
import path from "path";
import { checkProxy, toGpmProxy } from "../sheet/proxy-tools.js";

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
  // Báo proxy sắp hết hạn / hết hạn / chết: mặc định BẬT, người dùng tắt được ở trang Kho proxy (lưu cùng cài đặt của máy này).
  const alertOn = () => loadSheetSettings().proxyAlert !== false;
  const state = async () => { const chans = await channelProxies(); const ov = buildOverview(pool.publicList(), chans); return { ...ov, alerts: alertCounts(ov), proxyAlert: alertOn(), channels: chans.map((c) => ({ id: c.id, name: c.name, hasGpm: !!c.gpmProfileId, gpmProfileId: c.gpmProfileId || "" })), ...rest() }; };
  const rest = () => ({ canEncrypt: pool.canEncrypt(), youtube: shared.publicState(), stock: shared.publicStockState(), gpmHost: gpmHostOf(loadSheetSettings().gpmHost), useGpu: !!loadSheetSettings().useGPU, gpuCodec: String(loadSheetSettings().gpuVideoCodec || "") });

  // Kiểm "profile đã có kênh YouTube chưa": mỗi lúc một lượt, chạy nền, tiến độ đi qua sự kiện shared:channel-check-event.
  let chk = null;   // { abort, index, total, name, done:{has,none,loggedout,unknown,error} }
  const chkPublic = () => (chk ? { running: true, index: chk.index, total: chk.total, name: chk.name, done: chk.done } : { running: false });
  const chkSend = (payload) => { try { for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.webContents.send("shared:channel-check-event", payload); } catch { /* cửa sổ đã đóng */ } };

  ipcMain.handle("shared:channel-check", async (_e, { profileIds } = {}) => {
    try {
      if (chk) return { ok: false, error: "Đang kiểm kênh, chờ xong hoặc bấm Dừng." };
      const want = new Set((Array.isArray(profileIds) ? profileIds : []).map(String));
      if (!want.size) return { ok: false, error: "Chưa chọn profile nào." };
      const host = gpmHostOf(loadSheetSettings().gpmHost);
      const profiles = (await listGpmProfilesFull(host)).filter((p) => want.has(String(p.id))).map((p) => ({ id: String(p.id), name: p.name || String(p.id) }));
      if (!profiles.length) return { ok: false, error: "Không thấy các profile này trong GPM Login." };
      const abort = new AbortController();
      chk = { abort, index: 0, total: profiles.length, name: "", done: { has: 0, none: 0, loggedout: 0, unknown: 0, error: 0 } };
      const run = chk;
      runChannelCheck({ profiles, gpmHost: host, signal: abort.signal,
        deps: { connectProfile, closeProfile, withProfileLock: withGpmProfileLock, save: saveChannelCheck },
        onProgress: (e) => {
          run.index = e.index; run.name = e.name;
          if (e.type === "checked") run.done[e.result.status] = (run.done[e.result.status] || 0) + 1;
          chkSend({ ...e, state: chkPublic() });
        } })
        .catch((err) => ({ results: [], stopped: false, error: String(err?.message || err).split("\n")[0] }))
        .then((out) => { const done = run.done; chk = null; chkSend({ type: "finished", stopped: !!out.stopped, error: out.error || "", done, state: chkPublic() }); });
      return { ok: true, state: chkPublic() };
    } catch (err) { return fail(err); }
  });
  ipcMain.handle("shared:channel-check-stop", async () => { try { if (chk) chk.abort.abort(); return { ok: true }; } catch (err) { return fail(err); } });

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
  async function applyChannel(ch, proxyId) {
    {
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
    }
  }
  ipcMain.handle("shared:proxy-apply-channel", async (_e, { channelId, proxyId } = {}) => {
    try {
      if (!webConfigured()) return { ok: false, error: "Chưa đăng nhập tài khoản app." };
      chanCache = { at: 0, list: [] };
      const ch = (await channelProxies()).find((c) => String(c.id) === String(channelId));
      if (!ch) return { ok: false, error: "Không tìm thấy kênh này trong tab Kênh." };
      return await applyChannel(ch, proxyId);
    } catch (err) { return fail(err); }
  });

  // Bảng "Profile GPM đang dùng proxy nào". GPM chưa mở thì trả danh sách rỗng kèm lý do, trang vẫn hiện kho.
  ipcMain.handle("shared:proxy-profiles", async () => {
    try {
      const chans = await channelProxies(), ov = buildOverview(pool.publicList(), chans);
      const host = gpmHostOf(loadSheetSettings().gpmHost);
      let profiles = [], gpmError = "", groups = [];
      try { profiles = await listGpmProfilesFull(host); groups = await listGpmGroups(host); }
      catch (e) { gpmError = String(e?.message || e).split("\n")[0]; }
      const checks = loadChannelChecks();
      // Thêm nhóm, ghi chú, bản Chrome cho trang Quản lý profile (buildProfileRows chỉ lo phần proxy).
      const extra = new Map(profiles.map((p) => [String(p.id), p]));
      const rows = buildProfileRows(profiles, ov, chans, addrOfProxy).map((r) => { const p = extra.get(r.id) || {}; return { ...r, groupId: p.groupId == null ? "" : String(p.groupId), note: p.note || "", browserVersion: p.browserVersion || "", yt: checks[r.id] || null }; });
      return { ok: true, gpmError, channelCheck: chkPublic(), groups: groups.map((g) => ({ id: String(g.id), name: String(g.name || g.id) })), profiles: rows, ...(await state()) };
    } catch (err) { return fail(err); }
  });

  // Thay proxy cho MỘT profile GPM bằng proxy trong kho (proxyId rỗng = app tự chọn cái còn trống).
  // Profile đang gắn với một kênh ở tab Kênh thì đi đúng đường của kênh, để proxy tải và địa chỉ trên web cùng đổi theo.
  ipcMain.handle("shared:proxy-apply-profile", async (_e, { profileId, proxyId } = {}) => {
    try {
      const pid = String(profileId || "").trim();
      if (!pid) return { ok: false, error: "Chưa chọn profile." };
      chanCache = { at: 0, list: [] };
      const ch = (await channelProxies()).find((c) => String(c.gpmProfileId || "") === pid);
      if (ch) return await applyChannel(ch, proxyId);
      const host = gpmHostOf(loadSheetSettings().gpmHost);
      let profile;
      try { profile = (await listGpmProfilesFull(host)).find((p) => String(p.id) === pid); }
      catch (e) { return { ok: false, error: "Không đọc được danh sách profile từ GPM Login: " + String(e?.message || e).split("\n")[0] }; }
      if (!profile) return { ok: false, error: "Không tìm thấy profile này trong GPM Login." };
      const owner = "profile " + profile.name;
      const before = pool.publicList().find((p) => p.assignedTo === owner.toLowerCase());
      const url = pool.assignTo(owner, proxyId || "");
      if (!url) return { ok: false, error: proxyId ? "Proxy này không dùng được (đã gắn cho chỗ khác, hết hạn hoặc chết)." : "Kho không còn proxy trống nào dùng được." };
      try { await updateGpmProfileProxy(host, pid, toGpmProxy(url)); }
      catch (e) {
        pool.release(owner); if (before) pool.assignTo(owner, before.id); // chưa đổi được gì: trả kho về như trước
        return { ok: false, error: "Chưa đổi được proxy của profile: " + String(e?.message || e).split("\n")[0] };
      }
      return { ok: true, applied: { profile: profile.name, addr: addrOfProxy(url), gpm: true }, ...(await state()) };
    } catch (err) { return fail(err); }
  });

  // Đổi tên / nhóm / ghi chú của một profile: ghi thẳng vào GPM Login (có đọc lại để chắc là đã đổi).
  ipcMain.handle("shared:profile-update", async (_e, { profileId, name, groupId, note } = {}) => {
    try {
      const pid = String(profileId || "").trim();
      if (!pid) return { ok: false, error: "Chưa chọn profile." };
      const host = gpmHostOf(loadSheetSettings().gpmHost);
      let before;
      try { before = (await listGpmProfilesFull(host)).find((p) => String(p.id) === pid); }
      catch (e) { return { ok: false, error: "Không đọc được danh sách profile từ GPM Login: " + String(e?.message || e).split("\n")[0] }; }
      if (!before) return { ok: false, error: "Không tìm thấy profile này trong GPM Login." };
      const patch = {};
      if (typeof name === "string" && name.trim() !== before.name) patch.name = name.trim().slice(0, 120);
      if (groupId !== undefined && groupId !== null && String(groupId) !== "" && String(groupId) !== String(before.groupId ?? "")) patch.groupId = groupId;
      if (typeof note === "string" && note !== (before.note || "")) patch.note = note.slice(0, 500);
      if (!Object.keys(patch).length) return { ok: true, unchanged: true };
      let after;
      try { after = await updateGpmProfile(host, pid, patch); }
      catch (e) { return { ok: false, error: "Chưa đổi được profile: " + String(e?.message || e).split("\n")[0] }; }
      // Kho proxy nhớ profile theo tên: đổi tên thì chuyển proxy đang gắn sang tên mới.
      if (patch.name) {
        const oldOwner = ("profile " + before.name).toLowerCase(), mine = pool.publicList().find((p) => p.assignedTo === oldOwner);
        if (mine) { pool.release(oldOwner); pool.assignTo("profile " + after.name, mine.id); }
      }
      return { ok: true, changed: Object.keys(patch), profile: { id: pid, name: after.name } };
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("shared:proxy-alert-set", async (_e, { on } = {}) => {
    try { saveSheetSettings({ ...loadSheetSettings(), proxyAlert: on !== false }); return { ok: true, ...(await state()) }; } catch (err) { return fail(err); }
  });
  // Gọn nhẹ cho lúc mở app: chỉ trả số proxy cần để ý và công tắc báo.
  ipcMain.handle("shared:proxy-alerts", async () => {
    try { const s = await state(); return { ok: true, on: s.proxyAlert, alerts: s.alerts }; } catch (err) { return fail(err); }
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

  // Dùng GPU khi dựng video: MỘT công tắc cho Render, Cắt video nền và việc dựng hằng ngày của các kênh.
  // Giao diện đã dò bộ mã hóa (detect-gpu-codec) trước khi bật; ở đây chỉ nhận tên bộ mã hóa hợp lệ.
  ipcMain.handle("shared:set-gpu", async (_e, { on, codec } = {}) => {
    try {
      const cur = loadSheetSettings(), c = String(codec || "").trim();
      if (on && c && !/^[a-z0-9_]{3,32}$/.test(c)) return { ok: false, error: "Tên bộ mã hóa GPU không hợp lệ." };
      saveSheetSettings({ ...cur, useGPU: !!on, ...(on && c ? { gpuVideoCodec: c } : {}) });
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
