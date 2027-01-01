// Tạo kênh tự động — hàng đợi tài khoản chạy giãn giờ: tạo profile GPM -> đăng nhập -> tạo kênh -> AI soạn
// tên/mô tả/tag -> cài đặt kênh -> treo nuôi theo ngày -> (tuỳ chọn) thêm vào Kênh để đăng hàng ngày.
//
// File này nạp trễ như các nhóm khác (ipc/lazy-groups.js). Riêng khi hàng đợi đang BẬT từ lần mở app trước,
// electron-main.js nạp nhóm này sau khi app lên để bộ lập lịch chạy tiếp mà không cần mở tab.
//
// An toàn:
//  - Mật khẩu/2FA/proxy chỉ nằm trong job.secret đã mã hóa (sheet/onboard-store.js); không ra log, không xuống giao diện.
//  - Mỗi lúc chỉ làm MỘT việc; mỗi profile GPM được giữ khóa dùng chung (sheet/gpm-lock.js) trong lúc mở.
//  - Log của nhóm này KHÔNG ghi ra file log và không báo lên web giám sát (có email tài khoản).

import { BrowserWindow, safeStorage, app } from "electron";
import { makeCommentWriter } from "../assistant/comment.js";
import { createRequire } from "module";
import { connectProfile, closeProfile, createGpmProfile, listGpmProfilesFull, testGpmConnection } from "../sheet/gpm-client.js";
import { withGpmProfileLock } from "../sheet/gpm-lock.js";
import { loginOne, resetCancel } from "../sheet/youtube-automation.js";
import { createChannelOne, ensureChannel, uploadChannelArt } from "../sheet/create-channel.js";
import { toGpmProxy, resolveChromeVersion, STUDIO_URL } from "../sheet/add-channel.js";
import { parseChannelInput } from "../sheet/trend-watch.js";
import * as trendApi from "../sheet/trend-api.js";
import * as competitorStore from "../sheet/competitor-store.js";
import { scanCompetitorChannels } from "../sheet/competitor-scan.js";
import { resolveYoutubeApiKey, resolveStockKeys } from "../sheet/shared-settings.js";
import { prepareChannelArt } from "../sheet/channel-art.js";
import { resolveFfmpegPaths } from "../sheet/render-core.js";
import * as nurtureStore from "../sheet/nurture-store.js";
import { runNurture } from "../sheet/nurture-runner.js";
import { collectCandidates } from "../sheet/nurture-collect.js";
import { watchVideo } from "../sheet/watch-session.js";
import { planInteractions, likeVideo, dislikeVideo, trySuggestionComment, readVideoContext, postComment, checkSignedIn } from "../sheet/interactions.js";
import * as store from "../sheet/onboard-store.js";
import { runCreate, runNurtureSession, finalize, RetryLater } from "../sheet/onboard-runner.js";
import { getAssistantService } from "../assistant/service.js";
import { createManualStore } from "../sheet/channel-manual.js";
import { ensureChannelFolders } from "../sheet/channel-folders.js";
import * as twitchApi from "../sheet/twitch-api.js";
import { createProxyPool } from "../sheet/proxy-pool.js";
import * as twitchStore from "../sheet/twitch-store.js";
import { downloadVodRotating } from "../sheet/twitch-download.js";
import { fillBackgrounds, backgroundsNeeded, countBackgrounds } from "../sheet/twitch-backgrounds.js";
import path from "path";
import { featureAllowed } from "../sheet/feature-gate.js";

const nodeRequire = createRequire(import.meta.url);
const Plan = nodeRequire("../sheet/onboard-plan.cjs");
const ChannelPlan = nodeRequire("../assistant/channel-plan.cjs");
const ChannelClone = nodeRequire("../sheet/channel-clone.cjs");
const { STATUS } = Plan;

const TICK_MS = 15000;
const MAX_LOG = 400;

export function register(ctx) {
  const { ipcMain, getConfigDir, gpmHostOf, loadSheetSettings, webConfigured, webStore, YTDLP_PATH } = ctx;
  const svc = getAssistantService(ctx);
  const writeAiComment = makeCommentWriter(svc, () => app.getPath("userData"), (r) => nurtureStore.noteAiResult(r));
  const box = {
    available: () => safeStorage.isEncryptionAvailable(),
    encrypt: (t) => safeStorage.encryptString(t).toString("base64"),
    decrypt: (t) => safeStorage.decryptString(Buffer.from(t, "base64")),
  };
  const gpmHost = () => gpmHostOf(loadSheetSettings().gpmHost);
  const fail = (err) => ({ ok: false, error: String(err?.message || err) });

  let state = store.loadState();

  // Tắt app giữa lúc tải nền thì việc đó mất: bỏ cờ "đang tải" để người dùng bấm Tải nền chạy tiếp.

  for (const j of state.jobs) if (j.bgBusy) { j.bgBusy = false; j.bgNote = "tải nền bị ngắt khi tắt app, bấm Tải nền để tải tiếp"; }
  // App tắt giữa chừng: việc đang chạy dở quay lại hàng đợi, làm tiếp từ bước đã lưu.
  for (const j of state.jobs) if (j.status === STATUS.RUNNING) j.status = STATUS.QUEUED;
  let current = null;        // { jobId, kind: "create" | "nurture" } việc đang chạy
  let nurtureAbort = null;   // AbortController của phiên nuôi đang chạy
  let waitInfo = null;       // { until, reason } bộ lập lịch đang chờ gì
  const logs = [];

  const save = () => { try { store.saveState(state); } catch (e) { console.error("[onboard] không lưu được hàng đợi:", e && e.message); } };
  const send = (payload) => {
    try { for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.webContents.send("onboard:event", payload); } catch { /* cửa sổ đã đóng */ }
  };
  const publicState = () => ({
    settings: state.settings, active: state.active, nextStartAt: state.nextStartAt,
    jobs: state.jobs.map(Plan.publicJob), current, wait: waitInfo, logs: logs.slice(-MAX_LOG),
  });
  const changed = () => { save(); send({ type: "state", state: publicState() }); };
  const log = (msg) => {
    const line = `${new Date().toLocaleTimeString("vi-VN", { hour12: false })} ${msg}`;
    logs.push(line); if (logs.length > MAX_LOG) logs.splice(0, logs.length - MAX_LOG);
    send({ type: "log", line });
  };

  // ------------------------------------------------------------------ phần thật của từng bước

  /** Kênh đối thủ: đã có trong kho thì dùng lại; chưa có thì tra qua YouTube API, thêm vào kho và quét video. */
  async function ensureCompetitor(input) {
    const parsed = parseChannelInput(input);
    if (!parsed) throw new Error("không nhận ra kênh đối thủ — dùng link dạng youtube.com/@tên-kênh");
    if (parsed.type === "unsupported") throw new Error(parsed.reason);
    const norm = (h) => String(h || "").replace(/^@/, "").toLowerCase();
    let list = competitorStore.loadChannels();
    let ch = list.find((c) => (parsed.type === "id" && String(c.channelId) === parsed.value) || (parsed.type === "handle" && norm(c.handle) === norm(parsed.value)));
    const { key } = resolveYoutubeApiKey();
    if (!ch) {
      if (!key) throw new Error("chưa có YouTube API key — nhập ở tab Cài đặt chung");
      const info = await trendApi.resolveChannel(key, parsed);
      ch = competitorStore.loadChannels().find((c) => String(c.channelId) === String(info.channelId));
      if (!ch) {
        const res = competitorStore.addChannel({ ...info, input: String(input).trim() });
        if (!res.added) throw new Error(res.reason || "không thêm được kênh đối thủ");
        ch = res.list.find((c) => String(c.channelId) === String(info.channelId));
      }
    }
    // Chưa có video nào của kênh này thì quét một lượt; quét hỏng không chặn (AI vẫn soạn được, kém sát ngách hơn).
    const hasVideos = competitorStore.loadVideos().some((v) => String(v?.channelId) === String(ch.channelId));
    if (!hasVideos && key) {
      try {
        const settings = competitorStore.loadSettings();
        const r = await scanCompetitorChannels({ apiKey: key, channels: [ch], settings, deps: { getChannelRecentUploads: trendApi.getChannelRecentUploads } });
        if (r.videos && r.videos.length) competitorStore.upsertVideos(r.videos);
      } catch (e) { log(`⚠️ chưa quét được video của ${ch.title || ch.handle}: ${String(e?.message || e).split("\n")[0]}`); }
    }
    return ch;
  }

  /** Tạo profile GPM. Đã có đúng MỘT profile cùng tên thì dùng lại (lần chạy trước tạo xong nhưng chưa kịp lưu ID). */
  async function createProfile({ name, proxy }) {
    const host = gpmHost();
    const all = await listGpmProfilesFull(host);
    const same = all.filter((p) => String(p.name || "").trim().toLowerCase() === name.toLowerCase());
    if (same.length > 1) throw new Error(`GPM đã có ${same.length} profile cùng tên "${name}" — xoá bớt hoặc đổi tên trong GPM`);
    if (same.length === 1) return { id: same[0].id, name, reused: true };
    const rawProxy = proxy ? toGpmProxy(proxy) : "";
    const browserVersion = resolveChromeVersion("", all.map((p) => p.browserVersion).filter(Boolean));
    const r = await createGpmProfile(host, { name, rawProxy, browserVersion, startupUrl: STUDIO_URL });
    return { id: r.id, name, reused: false };
  }

  /** Tên và handle đã dùng: kênh trong app + các tài khoản khác trong hàng đợi. AI không được đặt trùng. */
  async function takenNames(exceptJobId) {
    const titles = [], handles = [];
    for (const j of state.jobs) {
      if (j.id === exceptJobId || !j.plan) continue;
      titles.push(j.plan.title); handles.push(...(j.plan.handles || []));
    }
    try { if (webConfigured()) { const r = await webStore().listChannelConfigs(); for (const c of (r && r.channels) || []) if (c && c.name) titles.push(c.name); } } catch { /* mất mạng: bỏ qua */ }
    return { titles, handles };
  }

  async function generatePlan({ competitorId, taken }) {
    const rd = svc.ready();
    if (!rd.ok) throw new Error(rd.error);
    const r = await svc.exclusive((signal) => svc.generateFor({ cfg: rd.cfg, provider: rd.provider, competitorId, count: 1, taken, signal }));
    if (r && r.busy) throw new RetryLater("AI đang bận soạn việc khác");
    if (!r || !r.ok || !r.plans || !r.plans[0]) throw new Error((r && r.error) || "AI không soạn được nội dung");
    return r.plans[0];
  }

  /** Mở profile, chạy fn(page, plog), rồi LUÔN đóng profile. Giữ khóa GPM dùng chung trong suốt thời gian đó. */
  async function withBrowser(p, fn) {
    const host = gpmHost();
    const plog = (m) => log(`[${p.name}] ${m}`);
    resetCancel();
    return withGpmProfileLock(p.id, async () => {
      let browser;
      try {
        plog("mở profile…");
        const conn = await connectProfile(host, p.id, { log: plog });
        browser = conn.browser;
        return await fn(conn.page, plog);
      } finally {
        if (browser) { try { await closeProfile(host, p.id, { browser }); plog("đã đóng profile"); } catch (e) { plog(`⚠️ đóng profile lỗi: ${e.message}`); } }
      }
    }, `Tạo kênh tự động · ${p.name}`);
  }

  /** Đăng ký profile vào Nuôi kênh, nguồn video là chính kênh đối thủ (xem video cùng ngách). */
  async function registerNurture({ gpmProfileId, name, competitorId, competitorHandle }) {
    const h = String(competitorHandle || "").replace(/^@/, "");
    const ref = h ? "@" + h : "https://www.youtube.com/channel/" + competitorId;
    nurtureStore.upsertProfile({ gpmProfileId, name, source: { type: "channels", channels: [ref], keywords: [], videos: [] } });
  }

  /** Một phiên nuôi cho một profile, dùng cài đặt của tab Nuôi kênh. Kết quả ghi vào lịch sử của tab đó. */
  async function nurtureOnce({ gpmProfileId }) {
    const profile = nurtureStore.loadProfiles().find((p) => String(p.gpmProfileId) === String(gpmProfileId));
    if (!profile) throw new Error("profile chưa có trong Nuôi kênh");
    const settings = { ...nurtureStore.loadSettings(), concurrency: 1 };
    nurtureAbort = new AbortController();
    try {
      const out = await runNurture({
        profiles: [profile], settings, gpmHost: gpmHost(), signal: nurtureAbort.signal,
        deps: {
          connectProfile, closeProfile, withProfileLock: withGpmProfileLock, collectCandidates, watchVideo,
          planInteractions, likeVideo, dislikeVideo, trySuggestionComment,
          readVideoContext, postComment, writeAiComment, checkSignedIn,
          commentedVideoIds: nurtureStore.commentedVideoIds, recordComment: nurtureStore.appendComment,
          totalsForDay: (_runs, pid, day) => nurtureStore.budgetUsed(pid, day), loadRuns: () => nurtureStore.loadRuns(),
        },
        onProgress: (p) => { try { for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.webContents.send("nurture:progress", p); } catch { /* bỏ qua */ } },
      });
      const r = (out.results || [])[0] || { ok: false, errors: ["không có kết quả"] };
      const stopped = !!(out.stopped || r.stopped);
      try {
        nurtureStore.appendRun({ profileId: r.profileId || profile.id, gpmProfileId, watched: r.watched || 0, liked: r.liked || 0, disliked: r.disliked || 0, commented: r.commented || 0, errors: r.errors || [], stopped });
        nurtureStore.upsertProfile({ id: profile.id, gpmProfileId, lastRunAt: new Date().toISOString(), lastResult: { ok: !!r.ok, stopped, watched: r.watched || 0, liked: r.liked || 0, disliked: r.disliked || 0, commented: r.commented || 0, errors: r.errors || [] } });
      } catch (e) { console.error("[onboard] ghi lịch sử nuôi lỗi:", e && e.message); }
      return { ...r, stopped };
    } finally { nurtureAbort = null; }
  }

  // ---------------------------------------------------------------- nền từ Twitch
  // Tải nền mất hàng giờ nên chạy RIÊNG, lần lượt từng kênh, không chặn việc tạo/nuôi các tài khoản khác.
  let bgChain = Promise.resolve();
  let bgAbort = null;
  const proxyPool = createProxyPool(box);
  const twitchProxies = () => twitchStore.proxiesFor(twitchStore.sharedState().settings.proxySource, { pool: proxyPool, own: twitchStore.loadProxies(box) });
  const nextTwitchProxy = twitchStore.createProxyRotor(twitchProxies);

  async function runBackgrounds(job) {
    const tag = `[${job.email}]`, s = state.settings;
    if (!job.channelDir) throw new Error("kênh chưa có thư mục trên máy (đặt thư mục gốc các kênh ở tab Kênh rồi bấm Tải nền)");
    const dir = path.join(job.channelDir, "backgrounds");
    const need = backgroundsNeeded({ videosPerDay: job.videosPerDay, days: s.bgDays, videosPerBackground: s.bgVideosPer, maxFiles: s.bgMaxFiles, existing: countBackgrounds(dir) });
    if (!need.missing) { log(`${tag} nền: đã đủ ${need.target} file`); return ""; }
    log(`${tag} nền: cần ${need.target} file (${job.videosPerDay} video/ngày × ${s.bgDays} ngày ÷ ${s.bgVideosPer}), còn thiếu ${need.missing}. Tải từ Twitch…`);
    const tw = twitchStore.sharedState();
    bgAbort = new AbortController();
    const signal = bgAbort.signal;
    const paths = { ytdlpPath: YTDLP_PATH, ffmpegPath: resolveFfmpegPaths().ffmpegPath };
    const r = await fillBackgrounds({
      dir, missing: need.missing, settings: tw.settings, state: tw, save: () => twitchStore.saveState(tw), api: twitchApi, signal, log: (m) => log(`${tag} ${m}`),
      download: (o) => downloadVodRotating({ ...o, paths, signal, nextProxy: nextTwitchProxy }),
    });
    log(`${tag} nền: ${r.missing ? "⚠️" : "✅"} thêm ${r.added} file` + (r.missing ? `, còn thiếu ${r.missing}` : ""));
    return r.missing ? `chưa đủ nền: còn thiếu ${r.missing}/${need.target} file` : "";
  }
  /** Xếp một kênh vào hàng tải nền. Hỏng thì ghi chú vào dòng tài khoản, bấm "Tải nền" để thử lại. */
  function queueBackgrounds(job) {
    if (job.bgBusy) return;
    job.bgBusy = true; job.bgNote = "đang chờ tải nền…";
    bgChain = bgChain.then(async () => {
      if (!state.jobs.includes(job)) return;
      job.bgNote = "đang tải nền từ Twitch…"; changed();
      try { job.bgNote = await runBackgrounds(job); }
      catch (e) { job.bgNote = "chưa tải được nền: " + String(e?.message || e).split("\n")[0]; log(`[${job.email}] ⚠️ ${job.bgNote}`); }
      finally { job.bgBusy = false; bgAbort = null; changed(); }
    });
  }

  /** Ghi chú của kênh mới: chủ đề do AI viết + làm theo kênh đối thủ nào. */
  function channelNote(job) {
    const h = String(job.competitorHandle || "").replace(/^@/, "");
    const from = job.competitorTitle || (h ? "@" + h : "");
    return [job.plan && job.plan.topic, from ? "Theo kênh: " + from + (h && job.competitorTitle ? " (@" + h + ")" : "") : ""].filter(Boolean).join(" · ");
  }


  /** Tải ảnh đại diện + banner từ kho ảnh miễn phí về thư mục riêng của tài khoản, không trùng ảnh với kênh khác. */
  async function prepareArt(job) {
    // Thử lần lượt: từ khóa người dùng chọn (AI / tên kênh / tự nhập), rồi các từ khóa dự phòng.
    const queries = Plan.artQueries(job, state.settings);
    let art = null, lastErr = null;
    for (const query of queries) {
      try {
        art = await prepareChannelArt({ query, dir: store.artDir(job.id), keys: resolveStockKeys(), used: state.usedPhotos || [], ffmpegPath: resolveFfmpegPaths().ffmpegPath });
        break;
      } catch (e) { lastErr = e; log(`[${job.email}] từ khóa ảnh "${query}" không dùng được: ${String(e?.message || e).split("\n")[0]}`); }
    }
    if (!art) throw lastErr || new Error("không có từ khóa tìm ảnh");
    state.usedPhotos = [...(state.usedPhotos || []), ...art.usedIds].slice(-2000);
    log(`[${job.email}] ảnh kênh theo từ khóa "${art.query}": ${art.credits.join("; ")}`);
    return art;
  }

  /** Thêm kênh vừa tạo vào danh sách Kênh: sao cấu hình từ kênh mẫu, gắn profile + kênh nguồn, bật đăng. */
  async function addToChannels(job, settings) {
    if (!webConfigured()) throw new Error("chưa đăng nhập tài khoản app");
    if (!settings.templateChannelId) throw new Error("chưa chọn kênh mẫu");
    const r = await webStore().listChannelConfigs();
    const channels = (r && r.channels) || [];
    const tpl = channels.find((c) => String(c.id) === String(settings.templateChannelId));
    if (!tpl) throw new Error("kênh mẫu không còn trong danh sách Kênh");
    if (channels.some((c) => String(c.gpmProfileId || "") === String(job.gpmProfileId))) throw new Error("profile này đã được gắn với một kênh trong app");
    const name = ChannelPlan.uniqueName(job.plan.title, channels.map((c) => c.name));
    const body = ChannelPlan.buildChannelBody({ cloneBody: ChannelClone.buildCloneBody(tpl, name), name, profileId: job.gpmProfileId, channelId: job.channelId, sourceHandle: job.competitorHandle, enable: true });
    const created = await webStore().createChannelConfig(body);
    // Hai việc phụ dưới đây hỏng thì chỉ báo ra log: kênh đã vào danh sách rồi, không được coi là thêm hỏng.
    const tag = `[${job.email}]`;
    const fo = ensureChannelFolders(loadSheetSettings().channelsRoot, name);
    if (fo.ok) log(`${tag} thư mục kênh: ${fo.dir}`); else log(`${tag} ⚠️ chưa tạo được thư mục kênh: ${fo.error}`);
    job.videosPerDay = Number(tpl.videosPerDay) || 1;
    job.channelDir = fo.ok ? fo.dir : "";
    if (settings.autoBackgrounds) queueBackgrounds(job);
    try {
      const note = channelNote(job);
      const r = created && created.id ? createManualStore(path.join(getConfigDir(), ".channel-manual.json")).set(created.id, { note }) : { ok: false, error: "server không trả ID kênh" };
      if (!r.ok) log(`${tag} ⚠️ chưa ghi được ghi chú kênh: ${r.error}`);
    } catch (e) { log(`${tag} ⚠️ chưa ghi được ghi chú kênh: ${String(e?.message || e).split("\n")[0]}`); }
    try { for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.webContents.send("channels:changed"); } catch { /* bỏ qua */ }
    return { name };
  }

  const deps = {
    ensureCompetitor, createProfile, takenNames, generatePlan, withBrowser, registerNurture, nurtureOnce, addToChannels, prepareArt,
    uploadArt: (page, art, plog) => uploadChannelArt(page, art, plog),
    login: (page, acct, plog) => loginOne(page, acct, plog),
    ensureChannel: (page, plog) => ensureChannel(page, plog),
    setupChannel: (page, plan, plog) => createChannelOne(page, plan, plog),
  };
  const runCtx = (job) => ({ secret: null, settings: state.settings, deps, log, save: changed, job });

  // ------------------------------------------------------------------ bộ lập lịch

  async function tick() {
    if (current || !state.active) return;
    if (!featureAllowed("onboard")) return; // không được cấp tab Onboard: hàng đợi đứng yên (không xóa việc)
    const now = Date.now();
    const next = Plan.pickNext({ jobs: state.jobs, settings: state.settings, nextStartAt: state.nextStartAt, now });
    if (next.type === "idle") {
      // Hết việc: tự tắt để lần mở app sau không nạp nhóm này vô ích.
      state.active = false; waitInfo = null; log("🏁 Hàng đợi đã hết việc."); changed(); return;
    }
    if (next.type === "wait") {
      const w = { until: next.until, reason: next.reason };
      if (!waitInfo || waitInfo.until !== w.until || waitInfo.reason !== w.reason) { waitInfo = w; send({ type: "state", state: publicState() }); }
      return;
    }
    waitInfo = null;
    const job = next.job;
    current = { jobId: job.id, kind: next.type };
    try {
      if (next.type === "nurture") {
        changed();
        await runNurtureSession(job, runCtx(job));
      } else {
        // Khoảng giãn tính từ lúc BẮT ĐẦU tài khoản này, đặt trước khi chạy để app tắt giữa chừng vẫn giữ nhịp.
        state.nextStartAt = Plan.nextStartAfter(now, state.settings);
        changed();
        const c = runCtx(job);
        try { c.secret = store.openSecret(box, job.secret); }
        catch (e) { job.status = STATUS.ERROR; job.error = String(e.message); log(`[${job.email}] ❌ ${job.error}`); return; }
        const r = await runCreate(job, c);
        if (r === "retry") state.nextStartAt = Date.now() + 2 * 60000; // AI bận: thử lại sau 2 phút, không tính là một tài khoản mới
      }
    } catch (e) {
      job.status = STATUS.ERROR; job.error = String(e?.message || e).split("\n")[0];
      log(`[${job.email}] ❌ ${job.error}`);
    } finally {
      current = null;
      changed();
    }
  }
  const timer = setInterval(() => { tick().catch((e) => console.error("[onboard] tick lỗi:", e && e.message)); }, TICK_MS);
  if (typeof timer.unref === "function") timer.unref();
  const kick = () => setTimeout(() => { tick().catch(() => {}); }, 50);

  const jobById = (id) => state.jobs.find((j) => j.id === String(id));
  const isCurrent = (id) => !!(current && current.jobId === String(id));

  // ------------------------------------------------------------------ IPC

  ipcMain.handle("onboard:get-state", async () => { try { return { ok: true, state: publicState() }; } catch (err) { return fail(err); } });

  // Kiểm tra trước khi chạy: thiếu thứ gì thì báo ngay ở đầu tab, khỏi đợi tới lúc tài khoản đầu tiên hỏng.
  ipcMain.handle("onboard:check", async () => {
    try {
      const poolStats = proxyPool.stats();
      const yt = resolveYoutubeApiKey();
      let ai; try { const rd = svc.ready(); ai = rd.ok ? { ok: true, name: svc.config.getPublic().name } : { ok: false, error: rd.error }; } catch (e) { ai = { ok: false, error: String(e?.message || e) }; }
      let gpm; try { const list = await testGpmConnection(gpmHost()); gpm = { ok: true, count: list.length, host: gpmHost() }; } catch (e) { gpm = { ok: false, host: gpmHost(), error: String(e?.message || e).split("\n")[0] }; }
      const sk = resolveStockKeys();
      return { ok: true, checks: { youtube: { ok: !!yt.key, label: yt.label }, ai, gpm, art: { ok: !!(sk.pexels || sk.pixabay), wanted: !!state.settings.channelArt }, pool: poolStats, crypto: { ok: box.available() }, account: { ok: !!webConfigured() } } };
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("onboard:add", async (_e, { text } = {}) => {
    try {
      const parsed = Plan.parseInput(text, state.jobs.map((j) => j.email));
      const good = parsed.rows.filter((r) => r.ok);
      if (!good.length) return { ok: false, error: parsed.rows.length ? "Không dòng nào hợp lệ." : "Chưa nhập dòng nào.", rows: parsed.rows.map(({ data, ...r }) => ({ ...r, email: data.email })) };
      const now = Date.now();
      // Dòng không ghi proxy: nếu bật thì nhận RIÊNG một proxy chưa gắn cho ai trong kho chung.
      let fromPool = 0, noProxy = 0;
      for (const r of good) {
        if (!r.data.proxy && state.settings.poolProxy) {
          const url = proxyPool.assign(r.data.email);
          if (url) { r.data.proxy = url; fromPool++; }
          else noProxy++;
        }
        state.jobs.push(store.newJob(box, r.data, now));
      }
      if (fromPool) log(`Đã giao ${fromPool} proxy từ kho chung cho các tài khoản không ghi proxy.`);
      if (noProxy) log(`⚠️ ${noProxy} tài khoản không có proxy vì kho chung đã hết proxy trống: profile sẽ dùng mạng của máy này.`);
      changed();
      return { ok: true, added: good.length, rows: parsed.rows.map(({ data, ...r }) => ({ ...r, email: data.email })), state: publicState() };
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("onboard:save-settings", async (_e, { settings } = {}) => {
    try { state.settings = Plan.normalizeSettings({ ...state.settings, ...(settings || {}) }); changed(); return { ok: true, state: publicState() }; }
    catch (err) { return fail(err); }
  });

  ipcMain.handle("onboard:start", async () => {
    try {
      if (!state.jobs.some((j) => j.status === STATUS.QUEUED || j.status === STATUS.NURTURING)) return { ok: false, error: "Hàng đợi không còn tài khoản nào cần chạy." };
      state.active = true; log("▶ Bắt đầu chạy hàng đợi."); changed(); kick();
      return { ok: true, state: publicState() };
    } catch (err) { return fail(err); }
  });

  // Tạm dừng: không nhận việc mới. Việc đang mở trình duyệt chạy nốt bước hiện tại (dừng ngang dễ hỏng tài khoản);
  // AI đang soạn và phiên nuôi đang chạy thì dừng ngay.
  ipcMain.handle("onboard:pause", async () => {
    try {
      state.active = false; waitInfo = null;
      if (current && current.kind === "nurture") { try { nurtureAbort?.abort(); } catch { /* đã xong */ } }
      log(current ? "⏸ Tạm dừng — việc đang làm dở sẽ chạy nốt bước hiện tại rồi dừng." : "⏸ Đã tạm dừng.");
      changed();
      return { ok: true, state: publicState() };
    } catch (err) { return fail(err); }
  });

  // Bỏ qua thời gian chờ giãn cách cho tài khoản kế tiếp (không bỏ qua hạn mức mỗi ngày).
  ipcMain.handle("onboard:skip-wait", async () => {
    try { state.nextStartAt = 0; changed(); kick(); return { ok: true, state: publicState() }; } catch (err) { return fail(err); }
  });

  ipcMain.handle("onboard:retry", async (_e, { id } = {}) => {
    try {
      const j = jobById(id);
      if (!j) return { ok: false, error: "Không tìm thấy tài khoản này." };
      if (j.status !== STATUS.ERROR) return { ok: false, error: "Tài khoản này không ở trạng thái lỗi." };
      // Profile đã bị xóa trong GPM (vào thùng rác) trước khi đăng nhập xong: bỏ ID cũ để lần chạy lại tạo profile mới.
      if (j.gpmProfileId && !j.done?.login) {
        try {
          const all = await listGpmProfilesFull(gpmHost());
          if (!all.some((p) => String(p.id) === String(j.gpmProfileId))) { j.gpmProfileId = ""; if (j.done) j.done.profile = false; log(`${j.email}: profile GPM cũ không còn, sẽ tạo profile mới.`); }
        } catch { /* GPM chưa mở: để nguyên, bước sau tự báo lỗi */ }
      }
      j.status = STATUS.QUEUED; j.error = ""; j.note = "";
      changed(); kick();
      return { ok: true, state: publicState() };
    } catch (err) { return fail(err); }
  });

  // Xóa khỏi hàng đợi. KHÔNG xóa profile GPM hay kênh YouTube đã tạo.
  ipcMain.handle("onboard:remove", async (_e, { id } = {}) => {
    try {
      if (isCurrent(id)) return { ok: false, error: "Tài khoản này đang chạy. Tạm dừng và đợi nó xong bước hiện tại rồi xóa." };
      const before = state.jobs.length;
      const gone = state.jobs.find((j) => j.id === String(id));
      state.jobs = state.jobs.filter((j) => j.id !== String(id));
      if (state.jobs.length === before) return { ok: false, error: "Không tìm thấy tài khoản này." };
      // Chưa tạo profile GPM thì proxy lấy từ kho chung chưa dính vào đâu: trả lại kho. Đã tạo profile thì giữ, vì profile đang dùng nó.
      if (gone && !gone.gpmProfileId) { try { proxyPool.release(gone.email); } catch { /* không trả được cũng không sao */ } }
      changed();
      return { ok: true, state: publicState() };
    } catch (err) { return fail(err); }
  });

  // Thêm tay vào Kênh cho tài khoản đã xong (chưa tick tự thêm, hoặc lần tự thêm bị lỗi).
  ipcMain.handle("onboard:fill-backgrounds", async (_e, { id } = {}) => {
    try {
      const j = jobById(id);
      if (!j) return { ok: false, error: "Không tìm thấy tài khoản này." };
      if (!j.appChannelName) return { ok: false, error: "Tài khoản này chưa được thêm vào Kênh nên chưa có thư mục nền." };
      if (j.bgBusy) return { ok: false, error: "Kênh này đang tải nền." };
      if (!j.channelDir) { const fo = ensureChannelFolders(loadSheetSettings().channelsRoot, j.appChannelName); if (!fo.ok) return { ok: false, error: fo.error }; j.channelDir = fo.dir; }
      queueBackgrounds(j); changed();
      return { ok: true, state: publicState() };
    } catch (err) { return fail(err); }
  });
  ipcMain.handle("onboard:stop-backgrounds", async () => { try { if (bgAbort) bgAbort.abort(); return { ok: true }; } catch (err) { return fail(err); } });

  ipcMain.handle("onboard:add-to-channels", async (_e, { id } = {}) => {
    try {
      const j = jobById(id);
      if (!j) return { ok: false, error: "Không tìm thấy tài khoản này." };
      if (j.status !== STATUS.DONE) return { ok: false, error: "Tài khoản này chưa tạo xong kênh." };
      if (j.appChannelName) return { ok: false, error: `Đã thêm vào Kênh với tên "${j.appChannelName}".` };
      try { const r = await addToChannels(j, state.settings); j.appChannelName = r.name; j.addError = ""; log(`[${j.email}] ✅ đã thêm vào Kênh với tên "${r.name}"`); }
      catch (e) { j.addError = String(e?.message || e).split("\n")[0]; changed(); return { ok: false, error: j.addError, state: publicState() }; }
      changed();
      return { ok: true, state: publicState() };
    } catch (err) { return fail(err); }
  });

  // Bỏ qua phần nuôi còn lại của một tài khoản: coi như xong ngay (và thêm vào Kênh nếu đã tick).
  ipcMain.handle("onboard:finish-now", async (_e, { id } = {}) => {
    try {
      const j = jobById(id);
      if (!j) return { ok: false, error: "Không tìm thấy tài khoản này." };
      if (j.status !== STATUS.NURTURING) return { ok: false, error: "Tài khoản này không ở giai đoạn nuôi." };
      if (isCurrent(id)) return { ok: false, error: "Phiên nuôi của tài khoản này đang chạy. Đợi nó xong rồi bấm lại." };
      await finalize(j, runCtx(j));
      changed();
      return { ok: true, state: publicState() };
    } catch (err) { return fail(err); }
  });

  save();
  if (state.active) { log("▶ Chạy tiếp hàng đợi từ lần mở app trước."); kick(); }
}
