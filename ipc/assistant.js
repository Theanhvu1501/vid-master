// Nhóm Trợ lý AI — soạn nội dung kênh từ kênh đối thủ bằng AI (Claude CLI / OpenCode CLI / khóa API kiểu OpenAI).
// File này KHÔNG được nạp lúc mở app: electron-main.js chỉ đăng ký tên kênh (ipc/lazy-groups.js) và
// import file này ở lần gọi đầu tiên tới một kênh của nhóm. `ctx` là những thứ dùng chung do
// electron-main.js cấp (buildIpcContext); `ipcMain` trong ctx chỉ có handle().
//
// Nhóm này chỉ SOẠN. Không có đường nào từ đây chạm vào YouTube: việc điền Studio nằm ở automation:create-channel-plan,
// chỉ chạy khi người dùng bấm nút ở giao diện.

import { app } from "electron";
import { getAssistantService } from "../assistant/service.js";
import { createChat } from "../assistant/chat.js";

export function register(ctx) {
  const { ipcMain } = ctx;
  const svc = getAssistantService(ctx);
  const { config, openaiCompat } = svc;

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

  ipcMain.handle("assistant:stop", async () => { svc.stop(); return { ok: true }; });

  // ===== Trợ lý dạng chat (tab Trợ lý AI) =====
  // Công cụ của trợ lý gọi lại đúng các kênh IPC của giao diện qua ctx.callIpc; việc thay đổi dữ liệu phải được
  // người dùng bấm Đồng ý trong khung chat (assistant:chat-confirm). Sự kiện về giao diện: assistant:chat-event.
  const toUi = (channel, payload) => { try { const w = ctx.mainWindow; if (w && !w.isDestroyed()) w.webContents.send(channel, payload); } catch { /* cửa sổ đã đóng */ } };
  const chat = createChat({
    svc, call: (channel, arg) => ctx.callIpc(channel, arg), workDir: () => app.getPath("userData"),
    openTab: (tab) => toUi("assistant:open-tab", { tab }),
    emit: (ev) => toUi("assistant:chat-event", ev),
  });
  ipcMain.handle("assistant:chat-send", async (_e, { id, text, images } = {}) => { try { return chat.send({ id, text, images }); } catch (err) { return { ok: false, error: String(err?.message || err) }; } });
  ipcMain.handle("assistant:chat-confirm", async (_e, { cid, ok } = {}) => { try { return chat.answer({ cid, ok }); } catch (err) { return { ok: false, error: String(err?.message || err) }; } });
  ipcMain.handle("assistant:chat-reset", async () => { try { if (chat.isBusy()) svc.stop(); return chat.reset(); } catch (err) { return { ok: false, error: String(err?.message || err) }; } });

  /**
   * Soạn nội dung cho từng nhóm, lần lượt. Nhóm hỏng không làm hỏng nhóm khác.
   * Vào: { groups: [{ competitorId, count }], takenTitles, takenHandles }
   * Ra:  { ok, groups: [{ competitorId, ok, plans?, error? }] }
   * Sự kiện assistant:event: { type: "group-start" | "group-done" | "tool" | "tool_done" | "notice", competitorId, ... }
   */
  ipcMain.handle("assistant:generate-plans", async (e, arg = {}) => {
    const groups = (Array.isArray(arg.groups) ? arg.groups : [])
      .map((g) => ({ competitorId: String(g?.competitorId || ""), count: Math.floor(Number(g?.count) || 0) }))
      .filter((g) => g.competitorId && g.count > 0);
    if (!groups.length) return { ok: false, error: "Chưa gán profile nào cho kênh đối thủ." };

    let rd;
    try { rd = svc.ready(); } catch (err) { return { ok: false, error: String(err?.message || err) }; }
    if (!rd.ok) return rd;

    const wc = e.sender;
    const send = (ev) => { try { if (!wc.isDestroyed()) wc.send("assistant:event", ev); } catch { /* cửa sổ đã đóng */ } };
    try {
      return await svc.exclusive(async (signal) => {
        const taken = {
          titles: (Array.isArray(arg.takenTitles) ? arg.takenTitles : []).map(String),
          handles: (Array.isArray(arg.takenHandles) ? arg.takenHandles : []).map(String),
        };
        const out = [];
        for (const g of groups) {
          if (signal.aborted) { out.push({ competitorId: g.competitorId, ok: false, error: "Đã dừng." }); continue; }
          send({ type: "group-start", competitorId: g.competitorId, count: g.count });
          const { channel, videoCount, ...r } = await svc.generateFor({
            cfg: rd.cfg, provider: rd.provider, competitorId: g.competitorId, count: g.count, taken, signal,
            emit: (ev) => { if (ev.type === "tool" || ev.type === "tool_done" || ev.type === "notice") send({ ...ev, competitorId: g.competitorId }); },
          });
          if (r.ok) for (const p of r.plans) { taken.titles.push(p.title); taken.handles.push(...p.handles); } // nhóm sau không được trùng nhóm trước
          out.push({ competitorId: g.competitorId, ...r });
          send({ type: "group-done", competitorId: g.competitorId, ok: r.ok, error: r.error || "" });
        }
        return { ok: true, groups: out };
      });
    } catch (err) {
      return { ok: false, error: String(err?.message || err) };
    }
  });
}
