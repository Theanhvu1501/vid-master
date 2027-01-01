// Tab Nuôi kênh — các handler IPC của nhóm này.
// File này KHÔNG được nạp lúc mở app: electron-main.js chỉ đăng ký tên kênh (ipc/lazy-groups.js) và
// import file này ở lần gọi đầu tiên tới một kênh của nhóm. `ctx` là những thứ dùng chung do
// electron-main.js cấp (buildIpcContext); `ipcMain` trong ctx chỉ có handle().

import { BrowserWindow, app, shell } from "electron";
import { videoIdFromInput, fetchVideoInfo } from "../sheet/nurture-video-info.js";
import { getAssistantService } from "../assistant/service.js";
import { makeCommentWriter } from "../assistant/comment.js";
import { connectProfile, closeProfile, listGpmProfilesFull } from "../sheet/gpm-client.js";
import * as nurtureStore from "../sheet/nurture-store.js";
import { runNurture } from "../sheet/nurture-runner.js";
import { collectCandidates } from "../sheet/nurture-collect.js";
import { watchVideo } from "../sheet/watch-session.js";
import { planInteractions, likeVideo, dislikeVideo, trySuggestionComment, readVideoContext, postComment, checkSignedIn } from "../sheet/interactions.js";
import { syncGroupSources } from "../sheet/nurture-groups.js";
import { issuesOf, daySummary } from "../sheet/nurture-health.js";
import { withGpmProfileLock, isGpmProfileBusy } from "../sheet/gpm-lock.js";
import { planAuto } from "../sheet/nurture-schedule.js";
import { featureAllowed } from "../sheet/feature-gate.js";
import * as onboardStore from "../sheet/onboard-store.js";
import { loadChannelChecks, saveChannelCheck } from "../sheet/channel-check-store.js";
import { checkChannelOnPage } from "../sheet/channel-check.js";

export function register(ctx) {
  const { ipcMain, YTDLP_PATH } = ctx;
  const writeAiComment = makeCommentWriter(getAssistantService(ctx), () => app.getPath("userData"), (r) => nurtureStore.noteAiResult(r));

  // ============================================================================
  // ==================== Nuôi kênh (nurture) IPC ===============================
  // ============================================================================

  /** Gửi sự kiện nurture:progress tới tất cả cửa sổ đang mở. */
  function sendNurtureProgress(payload) {
    try {
      for (const w of BrowserWindow.getAllWindows()) {
        if (!w.isDestroyed()) w.webContents.send("nurture:progress", payload);
      }
    } catch (err) {
      console.error("[nurture:progress] gửi sự kiện lỗi:", err && err.message);
    }
  }

  // Trạng thái chạy nuôi kênh: chỉ cho phép một lần chạy tại một thời điểm.
  let nurtureRunning = false;
  let nurtureAbortController = null;
  let runningAuto = false;      // lượt đang chạy là do lịch tự chạy (không phải nút Chạy)
  let autoPausedUntil = 0;      // bấm Dừng lúc lịch đang chạy -> lịch nghỉ tới thời điểm này

  // nurture:get-state — trả về settings, profiles và runs
  ipcMain.handle("nurture:get-state", async () => {
    try {
      const settings = nurtureStore.loadSettings();
      const profiles = nurtureStore.loadProfiles();
      const runs = nurtureStore.loadRuns();
      // 200 bình luận gần nhất, mới trước, cho bảng "Bình luận đã đăng".
      const comments = nurtureStore.loadComments().slice(-200).reverse();
      const plan = await autoPlan();
      const auto = { excluded: plan.excluded, missing: plan.missing, gpmDown: plan.gpmDown, enabled: settings.autoRun, running: nurtureRunning && runningAuto, pausedUntil: autoPausedUntil > Date.now() ? autoPausedUntil : 0, eligible: plan.eligible, due: plan.due.length, next: plan.next, nextByGpm: plan.nextByGpm };
      const health = { issues: issuesOf(profiles), today: daySummary(nurtureStore.dailyRecord()), ai: nurtureStore.loadAiHealth() };
      return { ok: true, settings, profiles, runs, comments, auto, health, channelChecks: loadChannelChecks(), running: nurtureRunning };
    } catch (err) {
      return { ok: false, error: err && err.message ? err.message : String(err) };
    }
  });

  // nurture:save-settings — chuẩn hóa và lưu settings
  ipcMain.handle("nurture:save-settings", async (_event, { settings } = {}) => {
    try {
      const saved = nurtureStore.saveSettings(settings);
      if (settings && settings.autoRun === true) autoPausedUntil = 0; // bật lại lịch thì hết nghỉ
      return { ok: true, settings: saved };
    } catch (err) {
      return { ok: false, error: err && err.message ? err.message : String(err) };
    }
  });

  // nurture:try-comment — viết THỬ một bình luận cho tiêu đề người dùng dán vào, để xem trước giọng văn. Không mở trình duyệt, không đăng gì.
  ipcMain.handle("nurture:try-comment", async (_event, { video } = {}) => {
    try {
      let v = video && typeof video === "object" ? video : {};
      // Dán link thì đọc video bằng yt-dlp để AI có đủ tiêu đề, mô tả, bình luận mẫu như lúc chạy thật.
      const linkId = videoIdFromInput(v.title);
      if (linkId) {
        const info = await fetchVideoInfo({ ytdlpPath: YTDLP_PATH, videoId: linkId });
        if (!info.ok) return { ok: false, error: info.message };
        v = info.video;
      }
      const clean = (x, n) => String(x == null ? "" : x).slice(0, n);
      const r = await writeAiComment({ title: clean(v.title, 300), channel: clean(v.channel, 120), description: clean(v.description, 900), comments: (Array.isArray(v.comments) ? v.comments : []).slice(0, 6).map((c) => clean(c, 200)) });
      return r && r.ok ? { ok: true, text: r.text, style: r.style, title: linkId ? clean(v.title, 300) : "" } : { ok: false, error: (r && r.message) || "AI không viết được" };
    } catch (err) {
      return { ok: false, error: err && err.message ? err.message : String(err) };
    }
  });

  // nurture:open-comment — mở video (tới đúng bình luận nếu có id) bằng trình duyệt mặc định của máy, để tự xem người ngoài có thấy không.
  ipcMain.handle("nurture:open-comment", async (_event, { videoId, commentId } = {}) => {
    try {
      if (!/^[\w-]{11}$/.test(String(videoId || ""))) return { ok: false, error: "Không rõ video." };
      const lc = /^[\w.-]{1,80}$/.test(String(commentId || "")) ? "&lc=" + commentId : "";
      await shell.openExternal("https://www.youtube.com/watch?v=" + videoId + lc);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err && err.message ? err.message : String(err) };
    }
  });

  // nurture:save-group-source — đặt (hoặc xóa, khi để trống) nguồn video mặc định của một nhóm GPM rồi áp ngay cho các profile trong nhóm.
  ipcMain.handle("nurture:save-group-source", async (_event, { groupId, channels, keywords } = {}) => {
    try {
      const gid = String(groupId == null ? "" : groupId).trim();
      if (!gid) return { ok: false, error: "Thiếu nhóm." };
      const cur = nurtureStore.loadSettings();
      const settings = nurtureStore.saveSettings({ groupSources: { ...cur.groupSources, [gid]: { channels, keywords } } });
      const list = await listGpmProfilesFull(settings.gpmHost || "127.0.0.1:19995");
      gpmKnown = { at: Date.now(), ids: new Set(list.map((p) => String(p.profileId || p.id))) };
      const applied = applyGroupSources(list);
      return { ok: true, settings, profiles: nurtureStore.loadProfiles(), applied };
    } catch (err) {
      return { ok: false, error: err && err.message ? err.message : String(err) };
    }
  });

  // nurture:save-profile — thêm hoặc cập nhật một profile
  ipcMain.handle("nurture:save-profile", async (_event, { profile } = {}) => {
    try {
      const { profile: saved, profiles } = nurtureStore.upsertProfile(profile);
      return { ok: true, profile: saved, profiles };
    } catch (err) {
      return { ok: false, error: err && err.message ? err.message : String(err) };
    }
  });

  // nurture:remove-profile — xóa một profile
  ipcMain.handle("nurture:remove-profile", async (_event, { id } = {}) => {
    try {
      const profiles = nurtureStore.removeProfile(id);
      return { ok: true, profiles };
    } catch (err) {
      return { ok: false, error: err && err.message ? err.message : String(err) };
    }
  });

  /**
   * Chạy nuôi kênh cho các profile đã chọn rồi ghi kết quả vào lịch sử. Dùng chung cho nút Chạy và lịch tự chạy.
   * Người gọi phải kiểm `nurtureRunning` trước; hàm này tự bật/tắt cờ đó.
   */
  async function runProfiles(profiles, { auto = false } = {}) {
    const settings = nurtureStore.loadSettings();
    const gpmHost = settings.gpmHost || "127.0.0.1:19995";
    nurtureRunning = true;
    runningAuto = auto;
    nurtureAbortController = new AbortController();
    const signal = nurtureAbortController.signal;
    try {
      const deps = {
        connectProfile,
        closeProfile,
        withProfileLock: withGpmProfileLock,
        collectCandidates,
        watchVideo,
        planInteractions,
        likeVideo,
        dislikeVideo,
        trySuggestionComment,
        readVideoContext, postComment, writeAiComment, checkSignedIn,
        commentedVideoIds: nurtureStore.commentedVideoIds, recordComment: nurtureStore.appendComment,
        totalsForDay: (_runs, pid, day) => nurtureStore.budgetUsed(pid, day),
        loadRuns: () => nurtureStore.loadRuns(),
        // Lượt nuôi đã mở sẵn profile: tiện cập nhật luôn cột "Kênh YouTube". Đã đăng xuất -> ghi ngay.
        // Còn đăng nhập mà sổ chưa ghi "có kênh" -> ghé Studio xem có kênh chưa (thêm vài giây), trừ khi người dùng vừa bấm Dừng.
        afterProfile: async ({ gpmProfileId, page, signedIn, stopped }) => {
          const old = loadChannelChecks()[gpmProfileId];
          if (signedIn === false) { saveChannelCheck(gpmProfileId, { status: "loggedout", channelId: old && old.channelId, channelName: old && old.channelName, checkedAt: Date.now() }); return; }
          if (signedIn !== true || stopped || !page || (old && old.status === "has")) return;
          const r = await checkChannelOnPage(page);
          if (r.status === "has" || r.status === "none") saveChannelCheck(gpmProfileId, { ...r, checkedAt: Date.now() });
        },
      };

      let results;
      let stopped = false;
      try {
        const out = await runNurture({ profiles, settings, gpmHost, deps, onProgress: sendNurtureProgress, signal });
        results = out.results;
        stopped = out.stopped;
      } catch (runErr) {
        results = profiles.map((p) => ({
          profileId: String(p.id || ""),
          gpmProfileId: String(p.gpmProfileId || ""),
          ok: false,
          watched: 0, liked: 0, disliked: 0, commented: 0,
          errors: [String((runErr && runErr.message) || runErr)],
          stopped,
        }));
      }

      // Lưu kết quả từng profile vào runs.json và cập nhật lastRunAt/lastResult.
      const nowIso = new Date().toISOString();
      for (const r of results) {
        try {
          nurtureStore.appendRun({
            profileId: r.profileId,
            gpmProfileId: r.gpmProfileId,
            watched: r.watched,
            liked: r.liked,
            disliked: r.disliked,
            commented: r.commented,
            errors: r.errors || [],
            stopped: r.stopped || stopped,
            auto,
          });
        } catch (e) {
          console.error("[nurture:run] appendRun lỗi:", e && e.message);
        }
        try {
          nurtureStore.upsertProfile({
            id: r.profileId,
            gpmProfileId: r.gpmProfileId,
            lastRunAt: nowIso,
            lastResult: {
              ok: !!r.ok,
              stopped: !!(r.stopped || stopped),
              watched: r.watched,
              liked: r.liked,
              disliked: r.disliked,
              commented: r.commented,
              errors: r.errors || [],
            },
          });
        } catch (e) {
          console.error("[nurture:run] upsertProfile lỗi:", e && e.message);
        }
      }
      return { results, stopped };
    } finally {
      nurtureRunning = false;
      runningAuto = false;
      nurtureAbortController = null;
    }
  }

  // nurture:run — chạy nuôi kênh cho danh sách profile ID
  ipcMain.handle("nurture:run", async (_event, { profileIds } = {}) => {
    try {
      if (nurtureRunning) {
        return { ok: false, error: runningAuto ? "Lịch tự chạy đang chạy một lượt. Đợi lượt đó xong (hoặc bấm Dừng) rồi chạy lại." : "Đang có một phiên nuôi kênh chạy. Vui lòng đợi hoặc dừng trước khi chạy lại." };
      }
      const allProfiles = nurtureStore.loadProfiles();
      const ids = Array.isArray(profileIds) ? profileIds.map(String) : [];
      const profiles = allProfiles.filter((p) => ids.includes(String(p.id)) || ids.includes(String(p.gpmProfileId)));
      if (profiles.length === 0) {
        return { ok: false, error: "Không có profile nào hợp lệ để chạy." };
      }
      const { results, stopped } = await runProfiles(profiles);
      return { ok: true, results, stopped };
    } catch (err) {
      return { ok: false, error: err && err.message ? err.message : String(err) };
    }
  });

  // ---- Lịch tự chạy -----------------------------------------------------------------------------------
  // Mỗi phút xem có profile nào tới lượt (sheet/nurture-schedule.js) thì chạy một mẻ, tối đa bằng "số luồng".
  // Nhường nút Chạy tay và mọi việc khác đang giữ profile (upload, tạo kênh...). Bấm Dừng thì nghỉ 1 tiếng.
  const AUTO_TICK_MS = 60000;
  const AUTO_PAUSE_AFTER_STOP_MS = 60 * 60000;

  /** Profile đang được Tạo kênh tự động nuôi theo lịch riêng của nó -> lịch này không đụng tới. */
  function onboardNurturing() {
    try { return new Set(onboardStore.loadState().jobs.filter((j) => j.status === "nurturing" && j.gpmProfileId).map((j) => String(j.gpmProfileId))); }
    catch { return new Set(); }
  }

  // Danh sách profile còn trong GPM (nhớ 10 phút). Profile đã xóa khỏi GPM vẫn còn bản ghi ở Nuôi kênh, không được xếp lịch cho nó.
  // GPM không trả lời -> null: không biết profile nào còn, lịch đứng yên chứ không chạy bừa rồi báo lỗi hàng loạt.
  let gpmKnown = { at: 0, ids: null };
  async function knownGpmIds() {
    if (gpmKnown.ids && Date.now() - gpmKnown.at < 10 * 60000) return gpmKnown.ids;
    try {
      const list = await listGpmProfilesFull(nurtureStore.loadSettings().gpmHost || "127.0.0.1:19995");
      gpmKnown = { at: Date.now(), ids: new Set(list.map((p) => String(p.profileId || p.id))) };
      applyGroupSources(list);
      return gpmKnown.ids;
    } catch { gpmKnown = { at: 0, ids: null }; return null; }
  }

  /** Cho các profile trong nhóm nhận nguồn mặc định của nhóm (và cập nhật/bỏ khi nguồn nhóm đổi). Trả số bản ghi đã đổi. */
  function applyGroupSources(gpmProfiles) {
    try {
      const changes = syncGroupSources({ gpmProfiles, nurtureProfiles: nurtureStore.loadProfiles(), groupSources: nurtureStore.loadSettings().groupSources });
      for (const c of changes) nurtureStore.upsertProfile(c);
      return changes.length;
    } catch (e) { console.error("[nurture] áp nguồn theo nhóm lỗi:", e && e.message); return 0; }
  }

  async function autoPlan(now = Date.now()) {
    const known = await knownGpmIds();
    const plan = planAuto({ profiles: nurtureStore.loadProfiles(), settings: nurtureStore.loadSettings(), now, isBusy: isGpmProfileBusy, exclude: onboardNurturing(), known });
    return { ...plan, gpmDown: !known };
  }

  async function autoTick() {
    try {
      const settings = nurtureStore.loadSettings();
      if (!settings.autoRun || nurtureRunning || Date.now() < autoPausedUntil) return;
      if (!featureAllowed("channel-nurture")) return; // tài khoản không được cấp tab Nuôi kênh: lịch tự chạy cũng nghỉ
      const plan = await autoPlan();
      if (plan.gpmDown || nurtureRunning) return; // GPM chưa mở, hoặc có người vừa bấm Chạy trong lúc chờ GPM trả lời
      const batch = plan.due.slice(0, settings.concurrency || 1);
      if (!batch.length) return;
      sendNurtureProgress({ type: "nurture", status: "auto-start", message: "tự chạy theo lịch: " + batch.map((p) => p.name || p.gpmProfileId).join(", ") });
      try { await runProfiles(batch, { auto: true }); }
      finally { sendNurtureProgress({ type: "nurture", status: "auto-done" }); }
    } catch (err) {
      console.error("[nurture:auto] lỗi:", err && err.message);
    }
  }
  const autoTimer = setInterval(autoTick, AUTO_TICK_MS);
  if (typeof autoTimer.unref === "function") autoTimer.unref();
  setTimeout(autoTick, 5000);
  try { if (nurtureStore.loadSettings().autoRun) console.log("[nurture] Lịch tự chạy đang bật"); } catch { /* chỉ là log */ }

  // nurture:stop — hủy phiên nuôi kênh đang chạy
  ipcMain.handle("nurture:stop", async () => {
    try {
      if (!nurtureRunning || !nurtureAbortController) {
        return { ok: true, message: "Không có phiên nuôi kênh nào đang chạy." };
      }
      if (runningAuto) autoPausedUntil = Date.now() + AUTO_PAUSE_AFTER_STOP_MS;
      nurtureAbortController.abort();
      return { ok: true, pausedUntil: autoPausedUntil };
    } catch (err) {
      return { ok: false, error: err && err.message ? err.message : String(err) };
    }
  });
}
