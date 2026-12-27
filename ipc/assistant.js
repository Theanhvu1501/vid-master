// Nhóm Trợ lý AI — soạn nội dung kênh từ kênh đối thủ bằng AI (Claude CLI / OpenCode CLI / khóa API kiểu OpenAI).
// File này KHÔNG được nạp lúc mở app: electron-main.js chỉ đăng ký tên kênh (ipc/lazy-groups.js) và
// import file này ở lần gọi đầu tiên tới một kênh của nhóm. `ctx` là những thứ dùng chung do
// electron-main.js cấp (buildIpcContext); `ipcMain` trong ctx chỉ có handle().
//
// Nhóm này chỉ SOẠN. Không có đường nào từ đây chạm vào YouTube: việc điền Studio nằm ở automation:create-channel-plan,
// chỉ chạy khi người dùng bấm nút ở giao diện.

import { app, safeStorage } from "electron";
import path from "path";
import { createConfig, COMPAT } from "../assistant/config.js";
import * as claudeCli from "../assistant/provider-cli.js";
import * as opencodeCli from "../assistant/provider-opencode.js";
import * as openaiCompat from "../assistant/provider-openai.js";
import { generateGroup, MAX_VIDEOS } from "../assistant/generate.js";
import * as competitorStore from "../sheet/competitor-store.js";

const PROVIDERS = { "claude-cli": claudeCli, "opencode-cli": opencodeCli };
for (const id of Object.keys(COMPAT)) PROVIDERS[id] = openaiCompat;

export function register(ctx) {
  const { ipcMain, getConfigDir } = ctx;

  const config = createConfig({
    file: path.join(getConfigDir(), "assistant-config.json"),
    crypto: {
      available: () => safeStorage.isEncryptionAvailable(),
      encrypt: (t) => safeStorage.encryptString(t).toString("base64"),
      decrypt: (t) => safeStorage.decryptString(Buffer.from(t, "base64")),
    },
    isPackaged: () => app.isPackaged,
    cliProviders: { "claude-cli": claudeCli, "opencode-cli": opencodeCli },
  });
  const workDir = () => app.getPath("userData"); // thư mục làm việc riêng cho CLI, tách khỏi mã nguồn và dữ liệu người dùng

  let running = null; // AbortController của lượt đang chạy (mỗi lúc chỉ một lượt)

  ipcMain.handle("assistant:get-config", async () => {
    try { return { ok: true, config: config.getPublic() }; }
    catch (err) { return { ok: false, error: String(err?.message || err) }; }
  });

  ipcMain.handle("assistant:set-config", async (_e, patch = {}) => {
    try {
      let pub = config.set(patch);
      // Dịch vụ kiểu OpenAI: vừa nhập khóa / đổi địa chỉ / chưa có danh sách -> tải danh sách mô hình thật từ dịch vụ.
      if (pub.compat && pub.hasKey && pub.baseUrl && (patch.apiKey || patch.baseUrl || patch.refreshModels || pub.models.length < 3)) {
        const ids = await openaiCompat.listModels(config.getPrivate());
        if (ids.length) { config.setFetched(pub.provider, ids); pub = config.getPublic(); }
      }
      return { ok: true, config: pub };
    } catch (err) { return { ok: false, error: String(err?.message || err) }; }
  });

  ipcMain.handle("assistant:stop", async () => { try { running?.abort(); } catch { /* đã xong */ } return { ok: true }; });

  /**
   * Soạn nội dung cho từng nhóm, lần lượt. Nhóm hỏng không làm hỏng nhóm khác.
   * Vào: { groups: [{ competitorId, count }], takenTitles, takenHandles }
   * Ra:  { ok, groups: [{ competitorId, ok, plans?, error? }] }
   * Sự kiện assistant:event: { type: "group-start" | "group-done" | "tool" | "tool_done" | "notice", competitorId, ... }
   */
  ipcMain.handle("assistant:generate-plans", async (e, arg = {}) => {
    if (running) return { ok: false, error: "AI đang soạn một lượt khác. Đợi xong hoặc bấm Dừng." };
    const groups = (Array.isArray(arg.groups) ? arg.groups : [])
      .map((g) => ({ competitorId: String(g?.competitorId || ""), count: Math.floor(Number(g?.count) || 0) }))
      .filter((g) => g.competitorId && g.count > 0);
    if (!groups.length) return { ok: false, error: "Chưa gán profile nào cho kênh đối thủ." };

    let cfg, provider;
    try {
      const pub = config.getPublic();
      if (!pub.ready) return { ok: false, error: pub.cli ? `Không tìm thấy ${pub.cliName} CLI trên máy này.` : "Nguồn AI chưa cấu hình xong (thiếu khóa API hoặc mô hình)." };
      cfg = config.getPrivate();
      provider = PROVIDERS[cfg.provider];
      if (!provider) return { ok: false, error: "Nguồn AI chưa được hỗ trợ." };
    } catch (err) { return { ok: false, error: String(err?.message || err) }; }

    const wc = e.sender;
    const send = (ev) => { try { if (!wc.isDestroyed()) wc.send("assistant:event", ev); } catch { /* cửa sổ đã đóng */ } };
    const ctl = new AbortController();
    running = ctl;
    try {
      const channels = competitorStore.loadChannels();
      // Xếp sẵn theo lượt xem giảm dần: tiêu đề đang hút khán giả nhất nói rõ nhất về ngách.
      const allVideos = competitorStore.loadVideos().slice().sort((a, b) => (Number(b?.views) || 0) - (Number(a?.views) || 0));
      const taken = {
        titles: (Array.isArray(arg.takenTitles) ? arg.takenTitles : []).map(String),
        handles: (Array.isArray(arg.takenHandles) ? arg.takenHandles : []).map(String),
      };
      const out = [];
      for (const g of groups) {
        if (ctl.signal.aborted) { out.push({ competitorId: g.competitorId, ok: false, error: "Đã dừng." }); continue; }
        const ch = channels.find((c) => String(c.channelId) === g.competitorId);
        if (!ch) { out.push({ competitorId: g.competitorId, ok: false, error: "Kênh đối thủ không còn trong danh sách." }); continue; }
        const videos = allVideos.filter((v) => String(v?.channelId) === g.competitorId).slice(0, MAX_VIDEOS).map((v) => ({ title: v.title, viewCount: v.views }));
        send({ type: "group-start", competitorId: g.competitorId, title: ch.title, count: g.count, videoCount: videos.length });
        const r = await generateGroup({
          provider, config: cfg, count: g.count, videos, taken,
          competitor: { title: ch.title, handle: ch.handle, subscriberCount: ch.subscriberCount },
          emit: (ev) => { if (ev.type === "tool" || ev.type === "tool_done" || ev.type === "notice") send({ ...ev, competitorId: g.competitorId }); },
          signal: ctl.signal, workDir: workDir(),
        });
        if (r.ok) for (const p of r.plans) { taken.titles.push(p.title); taken.handles.push(...p.handles); } // nhóm sau không được trùng nhóm trước
        out.push({ competitorId: g.competitorId, ...r });
        send({ type: "group-done", competitorId: g.competitorId, ok: r.ok, error: r.error || "" });
      }
      return { ok: true, groups: out };
    } catch (err) {
      return { ok: false, error: String(err?.message || err) };
    } finally {
      running = null;
    }
  });
}
