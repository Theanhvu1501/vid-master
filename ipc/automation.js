// Nhóm Tự động hoá YouTube (đăng nhập, thumbnail, lịch, phân phối, proxy, tạo kênh, đổi GA) — các handler IPC của nhóm này.
// File này KHÔNG được nạp lúc mở app: electron-main.js chỉ đăng ký tên kênh (ipc/lazy-groups.js) và
// import file này ở lần gọi đầu tiên tới một kênh của nhóm. `ctx` là những thứ dùng chung do
// electron-main.js cấp (buildIpcContext); `ipcMain` trong ctx chỉ có handle().

import { BrowserWindow, app, dialog, shell } from "electron";
import fs from "fs";
import path from "path";
import { listGpmProfilesFull } from "../sheet/gpm-client.js";
import { resetCancel, isCancelled, runLogin, runChangeThumb, runSchedule, stopAutomation } from "../sheet/youtube-automation.js";
import { runDistribute, buildPlan, listVideos } from "../sheet/distribute.js";
import { runProxyCheck } from "../sheet/proxy-tools.js";
import { taskLabel, batchesOfProfiles, batchTaskLabel, isTrackedTask, channelResultEvent } from "../sheet/task-monitor.js";
import { countNames, attachProfileData, readLoginAccounts, readChannelPlans } from "../sheet/excel-import.js";
import { resolveThumbRun, resolveScheduleRun } from "../sheet/run-options.js";
import { runCreateChannel, preparePlanProfiles } from "../sheet/create-channel.js";
import { SAMPLE_FILES, uniquePath, writeSample } from "../sheet/excel-samples.js";

export function register(ctx) {
  const { ipcMain, fileLog, getAppPath, gpmHostOf, monitorAgent, taskTracker, webChannels, webConfigured, webStore } = ctx;

  // ============================================================================
  // YouTube Automation IPC Handlers (Auto Login, Auto Thumb, Auto Schedule)
  // ============================================================================

  // ============================================================================
  // TỰ ĐỘNG HOÁ: chạy trên các profile GPM do người dùng chọn (danh sách lấy từ GPM local).
  // Log đẩy về renderer qua "automation:log". Luồng Google Sheet (tạo profile, gán proxy, tạo channel)
  // nằm ở tab Theo dõi Sheet, dùng chung cấu hình Sheet ở đó.
  // ============================================================================


  // Chặn chạy chồng: hai tác vụ cùng mở/đóng profile GPM sẽ đá nhau; và Theo dõi Sheet đang chạy
  // thì đóng profile của nó giữa chừng upload.
  let automationBusy = null;
  // Mẻ của máy này (bản đã lưu trên đĩa nếu mất mạng). Dùng để gắn tên mẻ vào tác vụ: web hiện "Lên lịch đăng · Mẻ A".
  // Lỗi ở đây không bao giờ được làm hỏng tác vụ thật: không biết mẻ thì dùng nhãn thường.
  async function batchLabelFor(key, profiles) {
    const base = taskLabel(key);
    try {
      if (!webConfigured() || !Array.isArray(profiles) || !profiles.length) return { label: base, batches: [] };
      const r = await webStore().listBatches();
      const hit = batchesOfProfiles(r.batches, profiles);
      return { label: batchTaskLabel(base, hit), batches: hit };
    } catch { return { label: base, batches: [] }; }
  }
  function guardedHandler(channel, run) {
    ipcMain.handle(channel, async (e, opts = {}) => {
      try {
        if (automationBusy) return { success: false, error: `Đang chạy "${automationBusy}" — đợi xong hoặc bấm Dừng rồi chạy lại` };
        if (ctx.sheetRunner?.isRunning?.()) return { success: false, error: "Theo dõi Sheet đang chạy một lượt — đợi xong rồi chạy lại để tránh đóng nhầm profile đang upload" };
        const win = BrowserWindow.fromWebContents(e.sender);
        // Ghi file cả log tự động hoá, TRỪ tác vụ dùng tài khoản/mật khẩu (đăng nhập, tạo channel — UNTRACKED_TASKS).
        const toFile = isTrackedTask(channel);
        const onLog = (msg) => {
          if (toFile) { try { fileLog().write(msg, channel.replace(/^automation:/, "")); } catch { /* ignore */ } }
          if (win && !win.isDestroyed()) win.webContents.send("automation:log", { task: channel, msg });
        };
        automationBusy = channel;
        resetCancel(); // mỗi lượt bắt đầu với cờ dừng sạch
        // Theo dõi cho web giám sát. Mọi lỗi của phần theo dõi bị nuốt, không bao giờ ảnh hưởng tới việc chạy thật.
        // Đăng nhập kênh, tạo channel, tự động hóa theo Sheet làm TRỰC TIẾP trong app và KHÔNG báo lên web
        // (chúng dùng tài khoản/mật khẩu). Xem UNTRACKED_TASKS trong sheet/task-monitor.js.
        const tracked = isTrackedTask(channel);
        const taskLbl = tracked ? await batchLabelFor(channel, opts.profiles) : null;
        const taskId = tracked ? taskTracker.start(channel, { total: Array.isArray(opts.profiles) ? opts.profiles.length : null, label: taskLbl.label }) : null;
        const userOnResult = opts.onResult;
        const onResult = tracked
          ? async (p, r) => {
              try { monitorAgent?.onTaskChannelResult(taskId, channelResultEvent(channel, p, r)); taskTracker.progress(taskId, { channel: p?.name }); } catch { /* ignore */ }
              return userOnResult?.(p, r);
            }
          : userOnResult;
        let result, stopped = false;
        try {
          result = await run({ ...opts, onLog, onResult });
          return result;
        } catch (err) {
          result = { success: false, error: String(err?.message || err) };
          return result;
        } finally {
          try { stopped = isCancelled(); } catch { /* ignore */ }
          if (taskId) taskTracker.finish(taskId, result, { stopped });
        }
      } catch (err) {
        return { success: false, error: String(err?.message || err) };
      } finally {
        automationBusy = null;
      }
    });
  }

  const needProfiles = (o) => {
    if (!Array.isArray(o.profiles) || !o.profiles.length) throw new Error("Chưa chọn profile nào");
    // label = tên + đuôi ID khi tên trùng (do giao diện tính) — chỉ để hiển thị trong log, KHÔNG dùng để ghép.
    return o.profiles.map((p) => ({ id: String(p.id), name: String(p.name ?? ""), label: String(p.label || p.name || "") }));
  };

  // Cờ "Kênh BKT" của từng profile, tra theo PROFILE ID trong cột "GPM Profile ID" của Sheet (không theo tên).
  // Không đọc được Sheet (chưa cấu hình, mất mạng...) thì coi mọi kênh là kênh thường và báo ra log, không chặn việc chạy.
  async function monetizedFlags(o, host) {
    try {
      const channels = await webChannels();
      const map = new Map();
      for (const c of channels) if (c.gpmProfileId) map.set(c.gpmProfileId, !!c.monetized);
      return { map, note: "" };
    } catch (e) {
      return { map: new Map(), note: `không đọc được cờ "Kênh BKT" từ web (${String(e?.message || e).split("\n")[0]}) — mọi kênh được coi là kênh thường` };
    }
  }

  // Gắn cờ BKT vào các profile sắp chạy và ghi rõ kênh nào được chạy theo quy trình BKT.
  async function withMonetized(o, host, list) {
    const { map, note } = await monetizedFlags(o, host);
    if (note) o.onLog(`⚠️ ${note}`);
    const out = list.map((p) => ({ ...p, monetized: map.get(p.id) === true }));
    const bkt = out.filter((p) => p.monetized).map((p) => p.label || p.name);
    if (bkt.length) o.onLog(`💰 Chạy theo quy trình kênh BKT: ${bkt.join(", ")}`);
    return out;
  }

  // Số profile GPM theo từng tên. Tên trùng thì ghép theo tên sẽ nhầm profile nên phải biết để chặn.
  async function gpmNameCounts(host) {
    return countNames(await listGpmProfilesFull(host));
  }

  function logAttachSkips(o, r) {
    for (const n of r.missing) o.onLog(`[${n}] ⏭ bỏ qua: không có dòng nào trong Excel khớp (cột A: Profile ID hoặc tên profile)`);
    for (const n of r.ambiguous) o.onLog(`[${n}] ⏭ bỏ qua: Excel có nhiều dòng cùng khoá ở cột A`);
    for (const n of r.duplicated) o.onLog(`[${n}] ⏭ bỏ qua: tên profile trùng với profile khác trong GPM — hãy ghi Profile ID vào cột A để không bị nhầm`);
  }

  // --- Chạy trên profile GPM đã chọn ---
  guardedHandler("automation:login", async (o) => {
    const profiles = needProfiles(o);
    const host = gpmHostOf(o.gpmHost);
    if (!o.accountsFile || !fs.existsSync(o.accountsFile)) throw new Error("Chưa chọn file Excel tài khoản (hoặc file không tồn tại)");
    const r = attachProfileData(profiles, readLoginAccounts(o.accountsFile), await gpmNameCounts(host));
    logAttachSkips(o, r);
    if (!r.matched.length) throw new Error("Không profile nào khớp với file Excel (cột A: Profile ID hoặc tên profile)");
    return runLogin({ ...o, gpmHost: host, profiles: r.matched.map((p) => ({ id: p.id, name: p.name, label: p.label, account: p.data })) });
  });

  // Đổi thumbnail: thư mục riêng của từng profile ghép theo Profile ID (o.thumbFolders = { [id]: thư mục }),
  // profile nào không có thư mục riêng thì dùng thư mục chung (o.thumbFolder).
  guardedHandler("automation:change-thumb", async (o) => {
    const profiles = needProfiles(o);
    const run = resolveThumbRun({ profiles, folders: o.thumbFolders, defaultFolder: o.thumbFolder, numVideos: o.numVideos });
    if (run.error) throw new Error(run.error);
    for (const x of run.skipped) o.onLog(`[${x.name}] ⏭ bỏ qua: ${x.reason}`);
    if (!run.profiles.length) throw new Error("Không có profile nào chạy được — xem các dòng bỏ qua ở trên");
    const host = gpmHostOf(o.gpmHost);
    return runChangeThumb({ ...o, gpmHost: host, profiles: await withMonetized(o, host, run.profiles) });
  });

  // Lên lịch: không dùng Excel. Giờ đăng, số ngày, ngày bắt đầu nhập chung cho mọi profile đã chọn.
  guardedHandler("automation:schedule", async (o) => {
    const run = resolveScheduleRun({ profiles: needProfiles(o), postTimes: o.postTimes, numDays: o.numDays, startDate: o.startDate });
    if (run.error) throw new Error(run.error);
    const host = gpmHostOf(o.gpmHost);
    return runSchedule({ ...o, ...run.options, gpmHost: host, profiles: await withMonetized(o, host, run.profiles) });
  });

  guardedHandler("automation:distribute", async (o) => {
    if (!o.videoFolder || !fs.existsSync(o.videoFolder)) throw new Error("Chưa chọn thư mục video (hoặc thư mục không tồn tại)");
    if (!String(o.postTimes || "").trim()) throw new Error("Chưa nhập giờ đăng");
    const host = gpmHostOf(o.gpmHost);
    return runDistribute({ ...o, gpmHost: host, profiles: await withMonetized(o, host, needProfiles(o)) });
  });

  guardedHandler("automation:proxy-check", (o) => runProxyCheck({ ...o, gpmHost: gpmHostOf(o.gpmHost), profiles: needProfiles(o) }));

  guardedHandler("automation:create-channel", async (o) => {
    const profiles = needProfiles(o);
    const host = gpmHostOf(o.gpmHost);
    if (!o.planFile || !fs.existsSync(o.planFile)) throw new Error("Chưa chọn file Excel tạo channel (hoặc file không tồn tại)");
    const counts = await gpmNameCounts(host);
    const r = attachProfileData(profiles, readChannelPlans(o.planFile), counts);
    logAttachSkips(o, r);
    if (!r.matched.length) throw new Error("Không profile nào khớp với file Excel (cột A: Profile ID hoặc tên profile)");
    // File tài khoản (tuỳ chọn) cũng ghép theo Profile ID trước, tên sau, và chặn khi tên trùng.
    let accounts = new Map();
    if (o.accountsFile && fs.existsSync(o.accountsFile)) {
      const a = attachProfileData(r.matched, readLoginAccounts(o.accountsFile), counts);
      accounts = new Map(a.matched.map((p) => [p.id, p.data]));
    }
    return runCreateChannel({
      ...o, gpmHost: host,
      profiles: r.matched.map((p) => ({
        id: p.id, name: p.name, label: p.label, account: accounts.get(p.id) || null,
        plan: { title: p.data.title, description: p.data.description, videoDescription: p.data.videoDescription, tags: p.data.tags, handle: p.data.handle },
      })),
    });
  });

  // Tạo channel từ bản soạn đã duyệt ở tab "Tạo kênh bằng AI" (không qua file Excel). Profile phải đã đăng nhập sẵn.
  // Kiểm tra lại mọi bản bằng đúng bộ luật của giao diện TRƯỚC khi mở profile: sai một bản là không chạy bản nào.
  // Kết quả từng profile (kèm mã kênh, handle đã dùng) đẩy về giao diện để nó thêm kênh vào danh sách Kênh.
  guardedHandler("automation:create-channel-plan", async (o) => {
    const prep = preparePlanProfiles(o.profiles);
    if (prep.errors.length) throw new Error("Bản soạn chưa hợp lệ:\n" + prep.errors.join("\n"));
    const sendResult = (payload) => {
      try { for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.webContents.send("automation:channel-result", payload); }
      catch { /* cửa sổ đã đóng */ }
    };
    return runCreateChannel({
      ...o, gpmHost: gpmHostOf(o.gpmHost), concurrency: 1, profiles: prep.profiles,
      onResult: (p, r) => sendResult({ profileId: p.id, status: r.status, message: r.message || "", channelId: r.channelId || "", handle: r.handle || "" }),
    });
  });

  // Đổi GA (Google Account): chuyển kênh YouTube sang account khác.
  guardedHandler("automation:change-ga", async (o) => {
    const { runChangeGA } = await import("../sheet/change-ga.js");
    const { readChangeGAPlans } = await import("../sheet/excel-import.js");
    const profiles = needProfiles(o);
    const host = gpmHostOf(o.gpmHost);
    if (!o.planFile || !fs.existsSync(o.planFile)) throw new Error("Chưa chọn file Excel đổi GA (hoặc file không tồn tại)");
    const counts = await gpmNameCounts(host);
    const r = attachProfileData(profiles, readChangeGAPlans(o.planFile), counts);
    logAttachSkips(o, r);
    if (!r.matched.length) throw new Error("Không profile nào khớp với file Excel (cột A: Profile ID hoặc tên profile)");
    // File tài khoản (tuỳ chọn) để đăng nhập trước nếu cần.
    let accounts = new Map();
    if (o.accountsFile && fs.existsSync(o.accountsFile)) {
      const a = attachProfileData(r.matched, readLoginAccounts(o.accountsFile), counts);
      accounts = new Map(a.matched.map((p) => [p.id, p.data]));
    }
    return runChangeGA({
      ...o, gpmHost: host,
      manualTimeout: (o.manualTimeout || 300) * 1000, // convert từ giây sang ms
      profiles: r.matched.map((p) => ({
        id: p.id, name: p.name, label: p.label, account: accounts.get(p.id) || null,
        plan: { channelId: p.data.channelId, targetEmail: p.data.targetEmail, targetName: p.data.targetName },
      })),
    });
  });

  // Xem trước kế hoạch rải video (không mở trình duyệt, không đăng gì).
  ipcMain.handle("automation:distribute-preview", async (e, o = {}) => {
    try {
      const profiles = needProfiles(o);
      if (!o.videoFolder || !fs.existsSync(o.videoFolder)) throw new Error("Chưa chọn thư mục video (hoặc thư mục không tồn tại)");
      if (!String(o.postTimes || "").trim()) throw new Error("Chưa nhập giờ đăng");
      const plan = buildPlan({ ...o, profiles, videos: listVideos(o.videoFolder), startDate: new Date() });
      return { success: true, plan: {
        leftover: plan.leftover.length,
        channels: plan.channels.map((c) => ({ name: c.name, items: c.items.map((i) => ({ title: i.title, hasThumb: !!i.thumbnailPath, scheduleISO: i.scheduleISO })) })),
      } };
    } catch (err) { return { success: false, error: String(err?.message || err) }; }
  });

  // Xem trước các chức năng chạy theo Excel (không mở trình duyệt, không ghi gì).
  ipcMain.handle("automation:preview-excel", async (e, o = {}) => {
    try {
      const profiles = needProfiles(o);
      const file = o.kind === "login" ? o.accountsFile : o.planFile;
      if (!file || !fs.existsSync(file)) throw new Error("Chưa chọn file Excel (hoặc file không tồn tại)");
      let items;
      if (o.kind === "login") {
        items = readLoginAccounts(file);
      } else if (o.kind === "changega") {
        const { readChangeGAPlans } = await import("../sheet/excel-import.js");
        items = readChangeGAPlans(file);
      } else {
        items = readChannelPlans(file);
      }
      const r = attachProfileData(profiles, items, await gpmNameCounts(gpmHostOf(o.gpmHost)));
      return {
        success: true, total: items.length,
        ready: r.matched.map((p) => `${p.label}${p.by === "id" ? " (khớp theo Profile ID)" : ""}`),
        missing: r.missing, ambiguous: r.ambiguous, duplicated: r.duplicated,
      };
    } catch (err) { return { success: false, error: String(err?.message || err) }; }
  });

  // Xem trước đổi thumbnail / lên lịch (không mở trình duyệt, không ghi gì).
  ipcMain.handle("automation:preview-run", async (e, o = {}) => {
    try {
      const profiles = needProfiles(o);
      const { map: bktMap, note: bktNote } = await monetizedFlags(o, gpmHostOf(o.gpmHost));
      const bktSet = new Set([...bktMap].filter(([, v]) => v).map(([k]) => k));
      if (o.kind === "thumb") {
        const run = resolveThumbRun({ profiles, folders: o.thumbFolders, defaultFolder: o.thumbFolder, numVideos: o.numVideos });
        if (run.error) throw new Error(run.error);
        return {
          success: true, kind: "thumb", skipped: run.skipped,
          ready: run.profiles.map((p) => ({ name: p.label, folder: p.thumbFolder, images: p.imageCount, numVideos: p.numVideos, own: p.ownFolder, bkt: bktSet.has(p.id) })),
        };
      }
      if (o.kind === "schedule") {
        const run = resolveScheduleRun({ profiles, postTimes: o.postTimes, numDays: o.numDays, startDate: o.startDate });
        if (run.error) throw new Error(run.error);
        return { success: true, kind: "schedule", profiles: run.profiles.map((p) => p.label), bkt: run.profiles.filter((p) => bktSet.has(p.id)).map((p) => p.label), days: run.days, times: run.studioTimes, videosPerProfile: run.videosPerProfile };
      }
      throw new Error("Loại xem trước không hợp lệ");
    } catch (err) { return { success: false, error: String(err?.message || err) }; }
  });

  // Tạo profile và đăng nhập kênh làm TRỰC TIẾP trong app (tab Tự động hóa, bằng file Excel): tài khoản và mật khẩu không bao giờ lên web.

  // Lưu file Excel mẫu: hộp thoại "Lưu thành", rồi ghi file. Windows tự hỏi nếu ghi đè file có sẵn.
  ipcMain.handle("excel-sample:save", async (e, { kind, direct } = {}) => {
    try {
      if (!SAMPLE_FILES[kind]) throw new Error(`Không có file mẫu loại "${kind}"`);
      const isTxt = /\.txt$/i.test(SAMPLE_FILES[kind]);
      const win = BrowserWindow.fromWebContents(e.sender);
      // direct: lưu thẳng vào thư mục Downloads (không hỏi gì), tên không đè file cũ, rồi mở thư mục chứa file.
      const r = direct
        ? { canceled: false, filePath: uniquePath(app.getPath("downloads"), SAMPLE_FILES[kind]) }
        : await dialog.showSaveDialog(win, {
          title: "Lưu file mẫu",
          defaultPath: path.join(app.getPath("documents"), SAMPLE_FILES[kind]),
          filters: isTxt ? [{ name: "Văn bản", extensions: ["txt"] }] : [{ name: "Excel", extensions: ["xlsx"] }],
        });
      if (r.canceled || !r.filePath) return { success: true, canceled: true };
      // Mẫu đầy đủ ⚙config là file có sẵn trong docs/sheet-mau (59 cột, màu theo mode, tab hướng dẫn).
      const fullSheetSource = path.join(getAppPath(), "docs", "sheet-mau", "Vid-Master-Template-3.xlsx");
      const outPath = await writeSample(kind, r.filePath, { fullSheetSource });
      if (direct) { try { shell.showItemInFolder(outPath); } catch { /* không mở được thư mục thì thôi, file đã lưu */ } }
      return { success: true, path: outPath };
    } catch (err) { return { success: false, error: String(err?.message || err) }; }
  });

  ipcMain.handle("automation:stop", () => { stopAutomation(); return { ok: true }; });
}
