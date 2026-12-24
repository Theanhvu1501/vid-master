// Tab Trend Research — các handler IPC của nhóm này.
// File này KHÔNG được nạp lúc mở app: electron-main.js chỉ đăng ký tên kênh (ipc/lazy-groups.js) và
// import file này ở lần gọi đầu tiên tới một kênh của nhóm. `ctx` là những thứ dùng chung do
// electron-main.js cấp (buildIpcContext); `ipcMain` trong ctx chỉ có handle().

import { clipboard, dialog } from "electron";
import * as trendStore from "../sheet/trend-store.js";
import * as trendApi from "../sheet/trend-api.js";
import { addWatchChannel, removeWatchChannel, checkWatchChannels, runScan, getDashboardData, searchByKeyword, sanitizeExportFilters, exportToExcel } from "../sheet/trend-research.js";
import { quotaLevel } from "../sheet/yt-quota.js";
import { analyzeVideos } from "../sheet/trend-ai-analysis.js";

export function register(ctx) {
  const { ipcMain, channelKeys, getTrendGpmHost, ytQuota } = ctx;

  ipcMain.handle("trend:quota", (event, { profileId } = {}) => {
    const p = trendStore.getProfile(profileId);
    if (!p || !p.apiKey) return { ok: true, hasKey: false };
    const st = ytQuota.status(p.apiKey);
    return { ok: true, hasKey: true, ...st, level: quotaLevel(st) };
  });

  ipcMain.handle("trend:watch-add", async (event, { profileId, input } = {}) => addWatchChannel(profileId, input));
  ipcMain.handle("trend:watch-remove", (event, { profileId, channelId } = {}) => removeWatchChannel(profileId, channelId));
  ipcMain.handle("trend:watch-check", async (event, { profileId, channelId } = {}) => checkWatchChannels(profileId, { onlyChannelId: channelId || null, log: (m) => console.log("[trend:watch]", m) }));

  ipcMain.handle("trend:list-profiles", () => {
    // Trả về profiles với apiKey thay bằng hasApiKey (không gửi key thật xuống renderer)
    // Cũng bỏ seenHotIds (privacy/size) nhưng giữ hotCount
    trendStore.ensureDefaultRulesForAll(); // profile tạo từ trước khi có tính năng rule: gắn bộ rule mặc định một lần
    return trendStore.loadProfiles().map(trendStore.toPublicProfile);
  });

  ipcMain.handle("trend:add-profile", (event, profile) => {
    const created = trendStore.addProfile(profile);
    trendStore.ensureDefaultRules(created.id);
    return trendStore.toPublicProfile(trendStore.getProfile(created.id));
  });

  ipcMain.handle("trend:update-profile", (event, { id, updates }) => {
    // Nếu apiKey là empty/undefined, không cập nhật (giữ key cũ)
    const { apiKey, ...rest } = updates;
    const safeUpdates = apiKey ? { ...rest, apiKey } : rest;
    const updated = trendStore.updateProfile(id, safeUpdates);
    // updateProfile returns null for unknown id; toPublicProfile(null) returns null
    return trendStore.toPublicProfile(updated);
  });

  ipcMain.handle("trend:delete-profile", (event, id) => {
    trendStore.deleteProfile(id);
    return { ok: true };
  });

  ipcMain.handle("trend:clear-hot", (event, { profileId }) => {
    // Validate profileId is a non-empty string
    if (typeof profileId !== "string" || !profileId.trim()) {
      return { ok: false, error: "profileId phải là chuỗi không rỗng" };
    }
    // Check profile exists
    const profile = trendStore.getProfile(profileId);
    if (!profile) {
      return { ok: false, error: "Profile không tồn tại" };
    }
    trendStore.clearHotCount(profileId);
    return { ok: true };
  });

  ipcMain.handle("trend:test-api-key", async (event, apiKey) => {
    return await trendApi.testApiKey(apiKey);
  });

  ipcMain.handle("trend:run-scan", async (event, profileId) => {
    const gpmHost = getTrendGpmHost();
    return await runScan(profileId, {
      gpmHost,
      log: (msg) => {
        console.log(`[Trend] ${msg}`);
        event.sender.send("trend:progress", { message: msg });
      },
      onProgress: (p) => event.sender.send("trend:progress", p),
    });
  });

  ipcMain.handle("trend:get-dashboard", (event, { profileId, filters }) => {
    return getDashboardData(profileId, filters);
  });

  ipcMain.handle("trend:search", async (event, { profileId, keyword, options }) => {
    return await searchByKeyword(profileId, keyword, options);
  });

  ipcMain.handle("trend:related", async (event, { profileId, videoUrl, options }) => {
    // Tìm video liên quan từ 1 video gốc (đối thủ)
    const trendApi = await import("../sheet/trend-api.js");
    const videoId = trendApi.extractVideoId(videoUrl);
    if (!videoId) throw new Error("Link YouTube không hợp lệ. Hỗ trợ: youtube.com/watch?v=..., youtu.be/..., youtube.com/shorts/...");
    const profile = trendStore.getProfile(profileId);
    if (!profile || !profile.apiKey) throw new Error("Profile không có API key");
    return await trendApi.getRelatedVideos(profile.apiKey, videoId, options);
  });

  // Gom video từ cột gợi ý bên phải trong lúc train/quét (đếm số lần thấy), rồi lưu một lượt khi xong
  function newSuggestedCollector() {
    const m = new Map();
    return {
      add: (list) => { for (const v of list || []) if (v && v.videoId) m.set(v.videoId, { videoId: v.videoId, seenCount: ((m.get(v.videoId) || {}).seenCount || 0) + 1 }); },
      list: () => [...m.values()],
    };
  }

  // Train kênh trắng: xem video theo từ khóa để YouTube gợi ý
  ipcMain.handle("trend:train", async (event, { profileId, gpmProfileId, keywords, videosPerKeyword }) => {
    const { trainProfile } = await import("../sheet/trend-train.js");
    const { saveRecommendedVideos } = await import("../sheet/trend-research.js");
    const send = (data) => ctx.mainWindow?.webContents?.send("trend:train-progress", data);
    const col = newSuggestedCollector();
    const r = await trainProfile({ gpmProfileId, gpmHost: getTrendGpmHost(), keywords, videosPerKeyword, onProgress: send, onSuggested: col.add });
    const sug = col.list();
    if (profileId && sug.length) {
      try {
        send({ step: "save", message: "Đang lưu " + sug.length + " video từ cột gợi ý..." });
        const saved = await saveRecommendedVideos(profileId, sug, { source: "suggested" });
        return { ...r, suggestedFound: sug.length, suggestedSaved: saved.saved };
      } catch (e) { return { ...r, suggestedFound: sug.length, suggestedSaved: 0, saveError: e.message }; }
    }
    return { ...r, suggestedFound: sug.length, suggestedSaved: 0 };
  });

  // Quét sâu trang chủ của kênh trắng, lưu video kèm số liệu
  ipcMain.handle("trend:homepage", async (event, { profileId, rounds } = {}) => {
    const profile = trendStore.getProfile(profileId);
    if (!profile) throw new Error("Profile không tồn tại");
    if (!profile.gpmProfileId) throw new Error("Profile chưa chọn GPM profile");
    const { getHomepageVideos } = await import("../sheet/trend-train.js");
    const { saveRecommendedVideos } = await import("../sheet/trend-research.js");
    const send = (data) => ctx.mainWindow?.webContents?.send("trend:train-progress", data);
    const col = newSuggestedCollector();
    const r = await getHomepageVideos({ gpmProfileId: profile.gpmProfileId, gpmHost: getTrendGpmHost(), rounds: Math.min(Math.max(parseInt(rounds, 10) || 4, 1), 10), onProgress: send, onSuggested: col.add });
    if (!r.ok) return r;
    send({ step: "save", message: "Đang lấy view/sub và mức thường ngày của kênh cho " + r.videos.length + " video..." });
    const home = await saveRecommendedVideos(profileId, r.videos, { source: "homepage" });
    let sugSaved = 0;
    const sug = col.list();
    if (sug.length) { try { sugSaved = (await saveRecommendedVideos(profileId, sug, { source: "suggested" })).saved; } catch { /* trang chủ đã lưu rồi, phần gợi ý lỗi thì bỏ */ } }
    trendStore.updateProfile(profileId, { lastScanAt: new Date().toISOString() });
    return { ok: true, found: r.videos.length, saved: home.saved, withBaseline: home.withBaseline, suggestedSaved: sugSaved };
  });

  // Rule bắt trend sớm của profile (chuẩn hóa ở main, giao diện không tự ghi thẳng vào kho)
  ipcMain.handle("trend:set-rules", async (event, { profileId, rules } = {}) => {
    const { saveRules } = await import("../sheet/trend-research.js");
    return saveRules(profileId, rules);
  });

  // Làm mới số liệu video đã lưu (view/sub/mức thường ngày) để có tốc độ tăng view và sửa số liệu thiếu
  ipcMain.handle("trend:refresh", async (event, { profileId, maxAgeDays } = {}) => {
    const { refreshStoredVideos } = await import("../sheet/trend-research.js");
    const days = Math.min(Math.max(parseInt(maxAgeDays, 10) || 30, 1), 365);
    return await refreshStoredVideos(profileId, { maxAgeDays: days, log: (m) => console.log("[trend:refresh]", m) });
  });

  // Mở 1 video bằng đúng GPM profile của kênh trắng
  ipcMain.handle("trend:open-video", async (event, { profileId, videoId } = {}) => {
    const profile = trendStore.getProfile(profileId);
    if (!profile) throw new Error("Profile không tồn tại");
    const { openVideoInProfile } = await import("../sheet/trend-train.js");
    return await openVideoInProfile({ gpmProfileId: profile.gpmProfileId, gpmHost: getTrendGpmHost(), videoId });
  });

  // Copy link video vào clipboard (chỉ nhận mã video hợp lệ, tự dựng link, không nhận chuỗi tùy ý)
  ipcMain.handle("trend:copy-link", (event, { videoId } = {}) => {
    if (!/^[a-zA-Z0-9_-]{11}$/.test(String(videoId || ""))) throw new Error("Mã video không hợp lệ");
    clipboard.writeText("https://www.youtube.com/watch?v=" + videoId);
    return { ok: true };
  });

  ipcMain.handle("trend:export", async (event, { profileId, filters }) => {
    // Validate profileId
    if (typeof profileId !== "string" || !profileId) {
      return { ok: false, error: "Profile ID không hợp lệ" };
    }
    // Check profile exists
    const profile = trendStore.getProfile(profileId);
    if (!profile) {
      return { ok: false, error: "Profile không tồn tại" };
    }
    // Sanitize filters
    const safeFilters = sanitizeExportFilters(filters);

    const result = await dialog.showSaveDialog(ctx.mainWindow, {
      defaultPath: `trend-videos-${new Date().toISOString().slice(0, 10)}.xlsx`,
      filters: [{ name: "Excel", extensions: ["xlsx"] }],
    });
    if (result.canceled) return { ok: false, canceled: true };

    try {
      const filePath = await exportToExcel(profileId, safeFilters, result.filePath);
      return { ok: true, path: filePath };
    } catch (err) {
      return { ok: false, error: err.message || "Lỗi xuất file Excel" };
    }
  });

  // ================= Trend AI Analysis =================
  // Khóa AI cho trend analysis lưu với tên đặc biệt __trend-ai__ trong channelKeys store.
  // Dùng chung cơ chế với khóa AI theo kênh, nhưng không bị prune khi danh sách kênh thay đổi
  // (vì channelKeys.prune hiện KHÔNG được gọi ở đâu trong codebase).

  const TREND_AI_KEY_NAME = "__trend-ai__";

  ipcMain.handle("trend:ai-key-get", () => {
    // Trả về { ok, hasKey, keyHint } - KHÔNG trả về khóa thật
    return { ok: true, ...channelKeys.view(TREND_AI_KEY_NAME) };
  });

  ipcMain.handle("trend:ai-key-set", (_event, { key } = {}) => {
    return channelKeys.set(TREND_AI_KEY_NAME, key);
  });

  ipcMain.handle("trend:ai-key-clear", () => {
    return channelKeys.clear(TREND_AI_KEY_NAME);
  });

  async function runTrendAnalysis({ profileId, videoIds, options } = {}) {
    // Validate profileId
    if (typeof profileId !== "string" || !profileId) {
      return { ok: false, error: "Profile ID không hợp lệ" };
    }

    // Check profile exists
    const profile = trendStore.getProfile(profileId);
    if (!profile) {
      return { ok: false, error: "Profile không tồn tại" };
    }

    // Get AI key (from dedicated trend AI slot)
    const apiKey = channelKeys.get(TREND_AI_KEY_NAME);
    if (!apiKey) {
      return { ok: false, error: "Chưa cấu hình Gemini API key cho phân tích AI" };
    }

    // Có video do YouTube đề xuất: phân tích từ BẢN TỔNG HỢP (so sánh nhóm nổi bật với phần còn lại), không phải 10 tiêu đề thô
    try {
      const { buildDigest } = await import("../sheet/trend-digest.js");
      const { buildDigestPrompt } = await import("../sheet/trend-ai-analysis.js");
      const { countryTimezone } = await import("../sheet/trend-digest.js");
      const { fetchThumbImages } = await import("../sheet/trend-ai-analysis.js");
      const wantImages = !options || options.thumbnails !== false;
      const onlyRule = (options && typeof options.ruleId === "string") ? (profile.rules || []).filter((r) => r.id === options.ruleId) : (profile.rules || []);
      const digest = buildDigest(trendStore.loadVideos(profileId), { rules: onlyRule, tz: countryTimezone(profile.country) });
      if (digest && digest.tooFew) {
        return { ok: false, error: "Chưa đủ dữ liệu để phân tích: mới có " + digest.poolSize + " video được YouTube đề xuất, chưa chọn nổi 3 video nổi bật. Hãy quét thêm (Quét sâu trang chủ) rồi thử lại." };
      }
      // Thumbnail: tải mẫu (nổi bật + đối chứng) để AI nhìn. Lỗi tải ảnh thì phân tích tiếp không có ảnh, không dừng cả lượt.
      let images = [], imageMeta = [];
      if (digest && !digest.tooFew && wantImages && digest.thumbSamples) {
        const items = [
          ...digest.thumbSamples.winners.map((v, i) => ({ label: "W" + (i + 1), group: "nổi bật", ...v })),
          ...digest.thumbSamples.rest.map((v, i) => ({ label: "R" + (i + 1), group: "đối chứng", ...v })),
        ];
        const got = await fetchThumbImages(items.map((it) => ({ label: it.label, url: it.thumbnail })));
        const ok = new Set(got.map((g) => g.label));
        images = got;
        imageMeta = items.filter((it) => ok.has(it.label));
      }
      const prompt = digest ? buildDigestPrompt(digest, { images: imageMeta }) : "";
      if (prompt) {
        const result = await analyzeVideos([], { apiKey, prompt, images });
        return result.ok ? { ...result, basis: { pool: digest.poolSize, winners: digest.winnersCount, definition: digest.definition, usedFallback: digest.usedFallback, images: images.length, timezone: digest.posting ? digest.posting.tz : null } } : result;
      }
    } catch (err) {
      console.error("[trend:analyze] tổng hợp lỗi, dùng cách cũ:", err?.message);
    }

    // Load videos from store (NOT from renderer to prevent prompt injection)
    // Use sanitized filters similar to export, limit to 10 videos
    const safeFilters = sanitizeExportFilters({});
    safeFilters.limit = 10;

    let videos = trendStore.queryVideos(profileId, safeFilters);

    // If videoIds provided, filter to only those IDs (but still from store data)
    if (Array.isArray(videoIds) && videoIds.length > 0) {
      const idSet = new Set(videoIds.map(String));
      videos = videos.filter((v) => idSet.has(String(v.videoId)));
    }

    if (!videos || videos.length === 0) {
      return { ok: false, error: "Không có video để phân tích. Vui lòng quét dữ liệu trước." };
    }

    try {
      const result = await analyzeVideos(videos, { apiKey });
      return result; // { ok: true, insights } or { ok: false, code, error }
    } catch (err) {
      // Should not happen since analyzeVideos never throws, but just in case
      return { ok: false, error: err?.message || "Lỗi không xác định khi phân tích" };
    }
  }

  // Mỗi profile chỉ chạy một lần phân tích tại một thời điểm (tránh bấm 2 lần tốn hạn mức Gemini)
  const analyzingProfiles = new Set();

  ipcMain.handle("trend:analyze", async (event, args = {}) => {
    const profileId = args && args.profileId;
    if (typeof profileId !== "string" || !profileId) return { ok: false, error: "Profile ID không hợp lệ" };
    if (analyzingProfiles.has(profileId)) return { ok: false, error: "Profile này đang được phân tích, đợi xong rồi thử lại." };
    analyzingProfiles.add(profileId);
    try {
      const result = await runTrendAnalysis(args);
      if (result && result.ok && result.insights) {
        const profile = trendStore.getProfile(profileId);
        const rid = args.options && args.options.ruleId;
        const rule = rid && profile ? (profile.rules || []).find((r) => r.id === rid) : null;
        try { return { ...result, saved: trendStore.addAnalysis(profileId, { scopeLabel: rule ? "Rule: " + rule.name : "Tất cả rule đang bật", basis: result.basis || null, insights: result.insights }) }; }
        catch (e) { console.error("[trend:analyze] không lưu được kết quả:", e?.message); }
      }
      return result;
    } finally { analyzingProfiles.delete(profileId); }
  });

  ipcMain.handle("trend:analyses-list", (event, { profileId } = {}) => trendStore.loadAnalyses(profileId));
  ipcMain.handle("trend:analyses-delete", (event, { profileId, id } = {}) => trendStore.deleteAnalysis(profileId, id));
}
