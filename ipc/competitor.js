// Tab Video đối thủ — các handler IPC của nhóm này.
// File này KHÔNG được nạp lúc mở app: electron-main.js chỉ đăng ký tên kênh (ipc/lazy-groups.js) và
// import file này ở lần gọi đầu tiên tới một kênh của nhóm. `ctx` là những thứ dùng chung do
// electron-main.js cấp (buildIpcContext); `ipcMain` trong ctx chỉ có handle().

import { spawn } from "child_process";
import { BrowserWindow, dialog, shell } from "electron";
import fs from "fs";
import pLimit from "p-limit";
import { listGpmProfilesFull } from "../sheet/gpm-client.js";
import { resolveFfmpegPaths } from "../sheet/render-core.js";
import { loadYtdlpSettings } from "../sheet/ytdlp-config.js";
import { loadDownloadConfig, getNodeExecutable } from "../sheet/download-options.js";
import { resolveSheetCookieSource } from "../sheet/cookie-pool.js";
import * as trendApi from "../sheet/trend-api.js";
import { quotaLevel } from "../sheet/yt-quota.js";
import * as competitorStore from "../sheet/competitor-store.js";
import { resolveYoutubeApiKey } from "../sheet/shared-settings.js";
import { rankCompetitorVideos } from "../sheet/competitor-scoring.js";
import { estimateScanUnits, scanCompetitorChannels } from "../sheet/competitor-scan.js";
import { downloadCompetitorVideo } from "../sheet/competitor-download.js";
import { parseChannelInput } from "../sheet/trend-watch.js";
import * as nurtureStore from "../sheet/nurture-store.js";
import { create as createYoutubeDl } from "youtube-dl-exec";

export function register(ctx) {
  const { ipcMain, YTDLP_PATH, getAppPath, getConfigDir, getCookiePool, getCurrentProjectName, getProjectsDir,
    getTrendGpmHost, loadSheetSettings, potOptions, potServerReady, ytQuota } = ctx;

  // ============================================================================
  // ==================== Video đối thủ (competitor) IPC ========================
  // ============================================================================

  /** Gửi sự kiện competitor:progress tới tất cả cửa sổ đang mở. */
  function sendCompetitorProgress(payload) {
    try {
      for (const w of BrowserWindow.getAllWindows()) {
        if (!w.isDestroyed()) w.webContents.send("competitor:progress", payload);
      }
    } catch (err) {
      console.error("[competitor:progress] gửi sự kiện lỗi:", err && err.message);
    }
  }

  /** Ép về số nguyên hợp lệ; sai kiểu thì trả về fallback. */
  function competitorInt(v, fallback, { min = -Infinity, max = Infinity } = {}) {
    const n = parseInt(v, 10);
    if (!Number.isFinite(n)) return fallback;
    if (n < min) return min;
    if (n > max) return max;
    return n;
  }

  /** Chuẩn hoá settings từ renderer: clamp các trường về khoảng hợp lệ (spec §5.1). */
  /**
   * Cấu hình kèm YouTube API key dùng được. Key lấy theo thứ tự của Cài đặt chung
   * (sheet/shared-settings.js): key chung -> key cũ của tab này -> key của profile Trend.
   * keySource: nhãn nơi đang cho key ("Cài đặt chung", ...), "" khi chưa có key nào.
   */
  function loadSettingsWithKey() {
    const settings = competitorStore.loadSettings();
    const r = resolveYoutubeApiKey();
    return { settings: { ...settings, apiKey: r.key }, keySource: r.label };
  }

  function clampCompetitorSettings(raw) {
    const s = raw && typeof raw === "object" ? raw : {};
    const dl = s.download && typeof s.download === "object" ? s.download : {};
    return {
      ...(typeof s.apiKey === "string" ? { apiKey: s.apiKey } : {}),
      recentDays: competitorInt(s.recentDays, 30, { min: 1, max: 365 }),
      maxVideos: competitorInt(s.maxVideos, 20, { min: 1, max: 100 }),
      minViews: Math.max(0, competitorInt(s.minViews, 1000, { min: 0 })),
      minOutlier: Number.isFinite(Number(s.minOutlier)) ? Math.max(0, Number(s.minOutlier)) : 1.5,
      minEngagementRate: (() => {
        const n = Number(s.minEngagementRate);
        if (!Number.isFinite(n)) return 0.01;
        return Math.min(1, Math.max(0, n));
      })(),
      download: {
        folder: typeof dl.folder === "string" ? dl.folder : "",
        video: dl.video !== false,
        thumbnail: dl.thumbnail !== false,
        description: dl.description !== false,
        transcript: dl.transcript !== false,
        audio: dl.audio !== false,
        concurrency: competitorInt(dl.concurrency, 1, { min: 1, max: 2 }),
      },
    };
  }

  /** Dựng paths cho downloadCompetitorVideo (giống luồng tải kênh trong sheet-runner). */
  function buildCompetitorPaths() {
    const { extractorArgs } = loadYtdlpSettings(getConfigDir());
    const dl = loadDownloadConfig(getProjectsDir(), getCurrentProjectName());
    const ckSrc = resolveSheetCookieSource(loadSheetSettings(), dl);
    const cookiePool = getCookiePool(ckSrc);
    const pot = potOptions();
    const jsRuntime = getNodeExecutable(getAppPath());
    const { ffmpegPath } = resolveFfmpegPaths();
    return {
      ytdlpPath: YTDLP_PATH,
      ffmpegPath,
      cookiesFile: ckSrc.file || null,
      cookiePool,
      extractorArgs,
      pluginDirs: pot.pluginDirs,
      potBaseUrl: pot.potBaseUrl,
      potScriptPath: pot.potScriptPath,
      jsRuntime,
      proxyUrl: null,
    };
  }

  /** spawnFn cho downloadCompetitorVideo: chạy ffmpeg và trả về Promise. */
  function competitorSpawnFn(cmd, args) {
    return new Promise((resolve, reject) => {
      const child = spawn(cmd, args, { stdio: "ignore" });
      child.on("error", reject);
      child.on("close", (code) => {
        if (code === 0) resolve();
        else reject(new Error(`ffmpeg thoát với mã ${code}`));
      });
    });
  }

  // competitor:get-state — trả settings (ẩn apiKey) + danh sách kênh + video đã chấm điểm (cắt maxVideos)
  ipcMain.handle("competitor:get-state", async () => {
    try {
      const { settings, keySource } = loadSettingsWithKey();
      const pub = { ...competitorStore.publicSettings(settings), keySource };
      const channels = competitorStore.loadChannels();
      const ranked = rankCompetitorVideos(competitorStore.loadVideos(), settings);
      const videos = ranked.slice(0, pub.maxVideos);
      let quota = null;
      if (settings.apiKey) {
        try {
          const st = ytQuota.status(settings.apiKey);
          quota = { hasKey: true, ...st, level: quotaLevel(st) };
        } catch { /* bỏ qua */ }
      }
      return { ok: true, settings: pub, channels, videos, quota };
    } catch (err) {
      return { ok: false, error: err && err.message ? err.message : String(err) };
    }
  });

  // competitor:save-settings — merge patch, apiKey rỗng thì giữ key cũ, clamp về khoảng hợp lệ
  ipcMain.handle("competitor:save-settings", async (_event, { settings } = {}) => {
    try {
      const clamped = clampCompetitorSettings(settings);
      const current = competitorStore.loadSettings();
      // apiKey rỗng (người dùng xoá) thì GIỮ key cũ — không lưu rỗng.
      if (typeof clamped.apiKey === "string" && clamped.apiKey.trim() === "") {
        delete clamped.apiKey;
      }
      const saved = competitorStore.saveSettings(clamped);
      return { ok: true, settings: competitorStore.publicSettings(saved) };
    } catch (err) {
      return { ok: false, error: err && err.message ? err.message : String(err) };
    }
  });

  // competitor:add-channel — parse input (UC... / @handle / URL), resolve qua YouTube API, lưu vào store
  ipcMain.handle("competitor:add-channel", async (_event, { input } = {}) => {
    try {
      const { settings } = loadSettingsWithKey();
      if (!settings.apiKey) return { ok: false, error: "Chưa có YouTube API key. Mở tab Cài đặt chung và nhập key." };
      const parsed = parseChannelInput(input);
      if (!parsed) return { ok: false, error: "Không nhận ra kênh. Dán link dạng youtube.com/@tên-kênh, mã UC..., hoặc link một video của kênh." };
      if (parsed.type === "unsupported") return { ok: false, error: parsed.reason };
      const info = await trendApi.resolveChannel(settings.apiKey, parsed);
      const res = competitorStore.addChannel({ ...info, input: String(input || "").trim() });
      if (!res.added) return { ok: false, error: res.reason || "Không thêm được kênh" };
      return { ok: true, channel: res.list.find((c) => c.channelId === info.channelId), channels: res.list };
    } catch (err) {
      return { ok: false, error: err && err.message ? err.message : String(err) };
    }
  });

  // competitor:remove-channel
  ipcMain.handle("competitor:remove-channel", async (_event, { channelId } = {}) => {
    try {
      const list = competitorStore.removeChannel(channelId);
      return { ok: true, channels: list };
    } catch (err) {
      return { ok: false, error: err && err.message ? err.message : String(err) };
    }
  });

  // competitor:scan — quét toàn bộ kênh đối thủ, upsertVideos kết quả
  ipcMain.handle("competitor:scan", async () => {
    try {
      const { settings } = loadSettingsWithKey();
      if (!settings.apiKey) return { ok: false, error: "Chưa có YouTube API key. Mở tab Cài đặt chung và nhập key." };
      const channels = competitorStore.loadChannels();
      if (channels.length === 0) return { ok: false, error: "Chưa có kênh đối thủ nào. Hãy thêm kênh trước." };
      // Kiểm tra quota ước tính
      const estimated = estimateScanUnits(channels.length);
      const quotaStatus = ytQuota.status(settings.apiKey);
      if (quotaStatus && Number.isFinite(quotaStatus.remaining) && quotaStatus.remaining < estimated) {
        return { ok: false, error: `Hạn mức API còn khoảng ${quotaStatus.remaining} đơn vị, cần ~${estimated} để quét ${channels.length} kênh. Hãy đợi qua ngày hôm sau hoặc đổi key khác.` };
      }
      sendCompetitorProgress({ type: "scan-start", total: channels.length });
      const result = await scanCompetitorChannels({
        apiKey: settings.apiKey,
        channels,
        settings,
        deps: { getChannelRecentUploads: trendApi.getChannelRecentUploads },
        onProgress: (p) => sendCompetitorProgress({ type: "scan", ...p }),
      });
      if (result.videos && result.videos.length) {
        competitorStore.upsertVideos(result.videos);
      }
      sendCompetitorProgress({ type: "scan-done", found: result.found, scanned: result.scanned, stoppedByQuota: result.stoppedByQuota });
      return { ok: true, ...result };
    } catch (err) {
      return { ok: false, error: err && err.message ? err.message : String(err) };
    }
  });

  // competitor:scan-channel — quét một kênh cụ thể
  ipcMain.handle("competitor:scan-channel", async (_event, { channelId } = {}) => {
    try {
      const { settings } = loadSettingsWithKey();
      if (!settings.apiKey) return { ok: false, error: "Chưa có YouTube API key. Mở tab Cài đặt chung và nhập key." };
      const channels = competitorStore.loadChannels();
      const target = channels.find((c) => c && String(c.channelId) === String(channelId));
      if (!target) return { ok: false, error: "Không tìm thấy kênh này trong danh sách." };
      sendCompetitorProgress({ type: "scan-start", total: 1 });
      const result = await scanCompetitorChannels({
        apiKey: settings.apiKey,
        channels: [target],
        settings,
        deps: { getChannelRecentUploads: trendApi.getChannelRecentUploads },
        onProgress: (p) => sendCompetitorProgress({ type: "scan", ...p }),
      });
      if (result.videos && result.videos.length) {
        competitorStore.upsertVideos(result.videos);
      }
      sendCompetitorProgress({ type: "scan-done", found: result.found, scanned: result.scanned, stoppedByQuota: result.stoppedByQuota });
      return { ok: true, ...result };
    } catch (err) {
      return { ok: false, error: err && err.message ? err.message : String(err) };
    }
  });

  // competitor:download — tải video theo IDs, cập nhật downloadedAt/downloadDir/files, phát progress
  ipcMain.handle("competitor:download", async (_event, { videoIds, options } = {}) => {
    try {
      const settings = competitorStore.loadSettings();
      const ids = Array.isArray(videoIds) ? videoIds.map(String) : [];
      if (ids.length === 0) return { ok: false, error: "Chưa chọn video nào để tải." };
      const allVideos = competitorStore.loadVideos();
      const targets = ids.map((id) => allVideos.find((v) => v && String(v.videoId) === id)).filter(Boolean);
      if (targets.length === 0) return { ok: false, error: "Không tìm thấy video nào trong danh sách đã quét." };
      if (!settings.download || !settings.download.folder) {
        return { ok: false, error: "Chưa chọn thư mục lưu. Mở Cài đặt và chọn thư mục trước." };
      }
      if (!fs.existsSync(settings.download.folder)) {
        fs.mkdirSync(settings.download.folder, { recursive: true });
      }
      await potServerReady();
      const paths = buildCompetitorPaths();
      const ytdlFactory = () => createYoutubeDl(paths.ytdlpPath);
      const deps = { ytdlFactory, spawnFn: competitorSpawnFn };
      const concurrency = Math.min(2, Math.max(1, Number(settings.download.concurrency) || 1));
      const results = [];
      // Giới hạn concurrency: dùng p-limit (đã import ở đầu file).
      const limit = pLimit(concurrency);
      const total = targets.length;
      await Promise.all(targets.map((video, idx) => limit(async () => {
        const startedAt = Date.now();
        sendCompetitorProgress({ type: "download-start", videoId: video.videoId, title: video.title, index: idx, total });
        let res;
        try {
          res = await downloadCompetitorVideo({ video, settings, paths, deps });
        } catch (err) {
          res = { videoId: video.videoId, ok: false, files: [], errors: [(err && err.message) || String(err)] };
        }
        // Cập nhật downloadedAt/downloadDir/files vào store cho video này
        const update = { videoId: video.videoId };
        if (res.ok && !res.skipped) {
          update.downloadedAt = new Date().toISOString();
          update.downloadDir = settings.download.folder;
          update.files = Array.isArray(res.files) ? res.files : [];
        }
        try { competitorStore.upsertVideos([update]); } catch (e) { console.error("[competitor:download] upsert lỗi:", e && e.message); }
        results.push(res);
        sendCompetitorProgress({
          type: "download-done",
          videoId: video.videoId,
          index: idx,
          total,
          ok: res.ok,
          skipped: !!res.skipped,
          files: res.files || [],
          errors: res.errors || [],
          durationMs: Date.now() - startedAt,
        });
      })));
      const downloadedCount = results.filter((r) => r.ok && !r.skipped).length;
      const skippedCount = results.filter((r) => r.skipped).length;
      const failedCount = results.filter((r) => !r.ok).length;
      return { ok: true, downloaded: downloadedCount, skipped: skippedCount, failed: failedCount, results };
    } catch (err) {
      return { ok: false, error: err && err.message ? err.message : String(err) };
    }
  });

  // competitor:choose-folder — mở dialog chọn thư mục lưu video
  ipcMain.handle("competitor:choose-folder", async () => {
    try {
      const result = await dialog.showOpenDialog(ctx.mainWindow, {
        properties: ["openDirectory", "createDirectory"],
      });
      if (result.canceled || !result.filePaths || result.filePaths.length === 0) {
        return { ok: false, canceled: true };
      }
      return { ok: true, folder: result.filePaths[0] };
    } catch (err) {
      return { ok: false, error: err && err.message ? err.message : String(err) };
    }
  });

  // competitor:open-video — mở video trên YouTube bằng trình duyệt mặc định
  ipcMain.handle("competitor:open-video", async (_event, { videoId } = {}) => {
    try {
      if (!/^[a-zA-Z0-9_-]{11}$/.test(String(videoId || ""))) {
        return { ok: false, error: "Mã video không hợp lệ" };
      }
      await shell.openExternal("https://www.youtube.com/watch?v=" + videoId);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err && err.message ? err.message : String(err) };
    }
  });

  // competitor:test-api-key — kiểm tra API key có hoạt động không (qua trendApi.testApiKey)
  ipcMain.handle("competitor:test-api-key", async (_event, { apiKey } = {}) => {
    try {
      if (typeof apiKey !== "string" || !apiKey.trim()) {
        return { ok: false, error: "Chưa nhập API key" };
      }
      return await trendApi.testApiKey(apiKey);
    } catch (err) {
      return { ok: false, error: err && err.message ? err.message : String(err) };
    }
  });

  // competitor:send-to-nurture — gửi video đã chọn từ tab "Video đối thủ" sang tab "Nuôi kênh".
  // Mỗi video được gắn vào profile nuôi kênh tương ứng GPM profile, kèm link kênh gốc để
  // nurture có thể quét thêm video cùng kênh. Không lưu link video vào source.channels
  // (channels chỉ chứa URL kênh chuẩn https://www.youtube.com/channel/<id>).
  ipcMain.handle("competitor:send-to-nurture", async (_event, { videoIds, gpmProfileIds } = {}) => {
    try {
      // Validate videoIds: mảng các YouTube ID 11 ký tự.
      const ids = Array.isArray(videoIds)
        ? videoIds.map((v) => String(v || "").trim()).filter((v) => v.length === 11)
        : [];
      if (!ids.length) {
        return { ok: false, error: "Chọn ít nhất một video hợp lệ (mã video 11 ký tự)" };
      }
      // Validate gpmProfileIds: không rỗng.
      const profileIds = Array.isArray(gpmProfileIds)
        ? gpmProfileIds.map((v) => String(v || "").trim()).filter(Boolean)
        : [];
      if (!profileIds.length) {
        return { ok: false, error: "Chọn ít nhất một kênh nuôi (GPM profile)" };
      }

      // Load videos từ competitor store để lấy channelId của mỗi video.
      const allVideos = competitorStore.loadVideos();
      const byId = new Map();
      for (const v of allVideos) {
        if (v && v.videoId) byId.set(String(v.videoId), v);
      }

      // Lấy tên GPM profile (best-effort): nếu không gọi được thì lùi về id.
      let nameById = new Map();
      try {
        const gpmHost = getTrendGpmHost();
        if (gpmHost) {
          const list = await listGpmProfilesFull(gpmHost);
          for (const p of list) {
            if (p && p.id) nameById.set(String(p.id), String(p.name || "").trim());
          }
        }
      } catch (err) {
        console.error("[competitor:send-to-nurture] không lấy được tên GPM profile, dùng id:", err && err.message);
      }

      let addedCount = 0;

      for (const gpmProfileId of profileIds) {
        // Lấy bản ghi hiện có (nếu có) để giữ nguyên keywords/channels/videos cũ.
        const existingList = nurtureStore.loadProfiles();
        const existing = existingList.find((p) => String(p.gpmProfileId || "").trim() === gpmProfileId);
        const prevSource = existing && existing.source && typeof existing.source === "object" ? existing.source : {};
        const prevChannels = Array.isArray(prevSource.channels) ? prevSource.channels.slice() : [];
        const prevKeywords = Array.isArray(prevSource.keywords) ? prevSource.keywords.slice() : [];
        const prevVideos = Array.isArray(prevSource.videos) ? prevSource.videos.slice() : [];

        const newChannels = [];
        const newVideos = [];
        const channelSeen = new Set(prevChannels.map((c) => String(c || "").trim()).filter(Boolean));
        const videoSeen = new Set(prevVideos.map((v) => String(v || "").trim()).filter(Boolean));

        for (const vid of ids) {
          const v = byId.get(vid);
          const channelId = v && typeof v.channelId === "string" ? v.channelId.trim() : "";
          if (channelId) {
            const url = `https://www.youtube.com/channel/${channelId}`;
            if (!channelSeen.has(url)) {
              channelSeen.add(url);
              newChannels.push(url);
            }
          }
          if (!videoSeen.has(vid)) {
            videoSeen.add(vid);
            newVideos.push(vid);
            addedCount += 1;
          }
        }

        const channels = [...prevChannels, ...newChannels];
        const videos = [...prevVideos, ...newVideos];
        const keywords = prevKeywords;

        // Xác định type: "mixed" khi có nhiều hơn một nhóm (channels/keywords/videos cùng tồn tại).
        const hasChannels = channels.length > 0;
        const hasKeywords = keywords.length > 0;
        const hasVideos = videos.length > 0;
        const kinds = [hasChannels, hasKeywords, hasVideos].filter(Boolean).length;
        const type = kinds > 1 ? "mixed" : prevSource.type || (hasChannels ? "channels" : hasKeywords ? "keywords" : hasVideos ? "videos" : "mixed");

        const name = nameById.get(gpmProfileId) || existing?.name || gpmProfileId;

        nurtureStore.upsertProfile({
          gpmProfileId,
          name,
          source: { type, channels, keywords, videos },
        });
      }

      return { ok: true, added: addedCount, profiles: profileIds.length };
    } catch (err) {
      return { ok: false, error: err && err.message ? err.message : String(err) };
    }
  });
}
