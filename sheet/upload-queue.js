// Hàng đợi upload lên YouTube qua GPM — serial theo từng kênh.
// Render xong 1 video → enqueue → (tuần tự) lấy thumb trong overlays theo title,
// cấp giờ lịch (ngày mai), rồi upload+thumb+lịch bằng yt-upload.
// Một kênh chỉ xử lý 1 video tại một thời điểm; video sau chờ trong hàng đợi.
//
// Xong một kênh (runner gọi endChannel + chuỗi của kênh cạn) → chụp trang Nội dung
// của kênh đó và gửi MỘT tin mang cả ảnh lẫn kết quả của riêng kênh đó. Cuối lượt
// gửi thêm digest tổng. (Trước đây gộp mọi ảnh vào một album, nhưng Telegram chỉ
// hiển thị một caption cho cả album nên kết quả của các kênh còn lại bị ẩn.)

import path from "path";
import fs from "fs";
import { connectProfile, closeProfile } from "./gpm-client.js";
import { findThumbnailForVideo } from "./thumb-match.js";
import { assignTomorrowSlots, formatSchedule } from "./schedule-slots.js";
import { uploadAndSchedule, resumeDraft } from "./yt-upload.js";
import { captureContentPage } from "./yt-capture.js";
import { ST, formatUploadedError } from "./resume-plan.js";

const STEP_TEXT = { b1: "nạp file video", b2: "đợi upload xong", b3: "thay thumbnail", b4: "lên lịch", b5: "bấm Xong" };

/**
 * Một lỗi upload -> khối log dễ đọc: bước nào, lỗi gì, video đã lên YouTube chưa, app sẽ làm gì tiếp.
 * (thuần, test được)
 */
export function describeFailure({ sheetName, title, msg, onYoutube = false, videoId = "", step = "", resume = false }) {
  const stepTxt = step ? `${STEP_TEXT[step] || step} (${step})` : "chuẩn bị / mở Studio";
  let video, next;
  if (!onYoutube) {
    video = "CHƯA lên YouTube";
    next = "lượt chạy sau tự upload lại (tối đa 3 lần), hoặc bấm “Thử lại”";
  } else if (!videoId) {
    video = "ĐÃ lên YouTube (bản nháp) nhưng không đọc được ID";
    next = "không tự chạy lại để tránh up trùng — vào Studio xử lý tay";
  } else if (step === "b1" || step === "b2") {
    video = `bản nháp ${videoId} CHƯA tải lên đủ`;
    next = "vào Studio xoá bản nháp này rồi bấm “Làm lại”";
  } else {
    video = `ĐÃ lên YouTube (bản nháp ${videoId})`;
    next = `lượt chạy sau tự làm tiếp bản nháp từ bước ${STEP_TEXT[step] || step} (tối đa 3 lần, KHÔNG up lại file), hoặc bấm “Thử lại”`;
  }
  return [
    `❌ [${sheetName}] ${resume ? "Làm tiếp bản nháp" : "Upload"} lỗi: ${title}`,
    `   • Bước : ${stepTxt}`,
    `   • Lỗi  : ${String(msg).split("\n")[0]}`,
    `   • Video: ${video}`,
    `   • Tiếp : ${next}`,
  ].join("\n");
}

/**
 * Chuẩn bị 1 job (thuần, test được): tìm thumbnail trong overlays theo title + cấp slot lịch.
 * @returns {{ videoPath, thumbnailPath: string|null, scheduleISO: string|null }}
 */
export function prepareJob({ videoPath, overlaysDir, postTimes, usedSlots, now, listFiles }) {
  const names = (listFiles(overlaysDir) || []);
  const files = names.map((f) => path.join(overlaysDir, f));
  const thumbnailPath = findThumbnailForVideo(videoPath, files); // khớp <title>.jpg trong overlays
  const [scheduleISO = null] = assignTomorrowSlots(postTimes, usedSlots || [], now, 1);
  return { videoPath, thumbnailPath, scheduleISO };
}

/**
 * Tạo hàng đợi upload. Các dep có thể bơm để test.
 * Nguồn sự thật là SHEET (cột C) — không dùng file JSON:
 *   readChannelUploads(sheetName) → { scheduledUrls: Set<string>, usedSlots: string[] }
 *   (đọc 1 lần/lượt/kênh rồi cache trong bộ nhớ; ghi cột C là lưu bền vững).
 */
export function createUploadQueue({
  readChannelUploads = async () => ({ scheduledUrls: new Set(), usedSlots: [] }),
  connect = connectProfile,
  closeConn = closeProfile,
  runUpload = uploadAndSchedule,
  runResume = resumeDraft,             // làm tiếp bản nháp đã up (job.resume = { videoId, step })
  now = () => new Date(),
  listFiles = (dir) => { try { return fs.readdirSync(dir); } catch { return []; } },
  log = () => {},
  emit = () => {},                     // (evt) — phát sự kiện trạng thái lên UI ({type:"upload-status",...})
  notifyDigest = null,                 // async (results[]) — gửi digest tổng khi hàng đợi rảnh
  notifyChannel = null,                // async (sheetName, results[], image: Buffer|null) — tin của 1 kênh
  capture = captureContentPage,        // (page, opts) → Buffer PNG (tiêm để test)
  setUploadStatus = async () => {},    // async (sheetName, rowIndex, status) — ghi ngược vào Sheet
  lockProfile = async () => () => {},   // async (profileId) -> release. Chặn việc mở lại profile khi bước AI đang dùng nó
  // async (profileId, job) -> release. Giữ profile GPM suốt MỘT video (khóa dùng chung gpm-lock): việc khác (thay thumb, lên lịch,
  // quét trend, nuôi kênh) không được mở lại profile giữa lúc đang upload — mở lại là đóng trình duyệt, video thành "Upload interrupted".
  holdProfile = async () => () => {},
  titleProvider = null,                // async (job) → { title, usedAi } — AI viết title (tuỳ chọn). Lỗi/treo thì dùng title gốc, KHÔNG chặn upload
  titleTimeoutMs = 45_000,             // chờ AI tối đa bấy lâu rồi bỏ qua
  retries = 3,                         // số lần thử lại khi lỗi (chỉ khi CHƯA bắt đầu upload)
  retryDelayMs = 3000,
  flushMs = 3000,                      // chờ rảnh bao lâu trước khi gửi digest
  idleCloseMs = 600_000,               // rảnh bao lâu thì đóng trình duyệt GPM (0 = không đóng)
  // Một profile vừa mở HỎNG (GPM từ chối, proxy chết, không nối được CDP) thì trong bấy lâu KHÔNG mở lại:
  // các video còn lại của kênh đó chuyển thẳng sang ⏸ chờ. Không có ngưỡng này thì kênh có 10 video chờ
  // là 10 lần liên tiếp bật Chrome lên rồi hỏng. Ngắn hơn chu kỳ quét (mặc định 5 phút) để lượt sau vẫn thử lại.
  connectCooldownMs = 120_000,
  clockMs = () => Date.now(),
  sleepFn = (ms) => new Promise((r) => setTimeout(r, ms)),
} = {}) {
  const chains = new Map();       // sheetName -> Promise (chuỗi serial theo kênh)
  const conns = new Map();        // profileId -> { browser, page, gpmHost } (tái dùng kết nối)
  const connectFailed = new Map(); // profileId -> { at, message } (lần mở hỏng gần nhất, xem connectCooldownMs)
  const channelCache = new Map(); // sheetName -> { scheduledUrls, usedSlots } (đọc từ Sheet 1 lần/lượt)
  const results = [];             // kết quả từ lượt bận hiện tại (để gộp digest)
  const lastProfile = new Map();  // sheetName -> { gpmHost, profileId } (để biết chụp bằng profile nào)
  const pendingByChannel = new Map(); // sheetName -> số job đang chờ/chạy của kênh đó
  const pendingUrls = new Map();      // sheetName -> Map(sourceUrl, số job) — chặn enqueue trùng
  const channelEnded = new Set();     // sheetName — runner đã báo lượt này hết job cho kênh
  const reported = new Set();         // sheetName — đã gửi tin của kênh trong lượt này
  const summarized = new Set();       // sheetName — đã phát sự kiện tổng kết kênh trong lượt này
  const channelFailed = new Map();    // sheetName -> số video hỏng ở bước tải/render lượt này (runner báo qua endChannel)
  const reportTasks = new Set();      // Promise của các tin đang chụp/gửi
  let pending = 0;                // số job đang chờ/chạy
  let flushTimer = null;
  let idleTimer = null;           // hẹn giờ đóng trình duyệt khi rảnh
  let closing = null;             // Promise đang-đóng (chặn getConn mở lại giữa chừng)
  let runActive = false;          // lượt chạy (tải+render) còn đang diễn ra → chưa gửi digest

  // Đọc trạng thái upload của kênh từ Sheet (cache trong lượt); lần sau tái dùng.
  async function getChannelUploads(sheetName) {
    if (channelCache.has(sheetName)) return channelCache.get(sheetName);
    const data = await readChannelUploads(sheetName);
    const cache = {
      scheduledUrls: data.scheduledUrls instanceof Set ? data.scheduledUrls : new Set(data.scheduledUrls || []),
      usedSlots: [...(data.usedSlots || [])],
    };
    channelCache.set(sheetName, cache);
    return cache;
  }

  // Chờ lượt đóng đang diễn ra kết thúc rồi mới mở lại. Không có dòng `await closing`
  // thì một job tới đúng lúc closeIdleConns() đang await sẽ mở lại profile, và lời gọi
  // close đang bay dở hạ luôn tiến trình Chrome vừa mở.
  async function getConn(gpmHost, profileId) {
    if (closing) await closing;
    // Kiểm tra connection còn sống không (browser/page có thể bị đóng bởi user hoặc crash)
    const existing = conns.get(profileId);
    if (existing) {
      try {
        // Kiểm tra browser còn kết nối không
        if (existing.browser?.isConnected?.() === false) {
          log(`Browser của profile ${profileId} đã mất kết nối, mở lại...`);
          conns.delete(profileId);
        } else {
          return existing;
        }
      } catch {
        // Lỗi khi kiểm tra → connection chết, xóa và mở lại
        log(`Connection của profile ${profileId} không còn hợp lệ, mở lại...`);
        conns.delete(profileId);
      }
    }
    // connectProfile tự đóng phiên đang mở của profile trước khi start (gpm-client): phải đợi bước AI trả profile xong.
    const failed = connectFailed.get(profileId);
    if (failed && connectCooldownMs > 0 && clockMs() - failed.at < connectCooldownMs) {
      throw new Error(`${failed.message} (profile vừa mở hỏng, lượt sau thử lại)`);
    }
    const release = await lockProfile(profileId);
    let c;
    try { c = await connect(gpmHost, profileId); }
    catch (e) {
      connectFailed.set(profileId, { at: clockMs(), message: String(e?.message || e).split("\n")[0].slice(0, 140) });
      throw e;
    } finally { release(); }
    connectFailed.delete(profileId);
    conns.set(profileId, { ...c, gpmHost });
    return conns.get(profileId);
  }

  function cancelClose() { if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; } }

  async function closeIdleConns() {
    if (runActive || pending > 0) return; // hẹn giờ dài, lượt chạy mới có thể đã bắt đầu
    // Còn tin nào đang chụp thì tuyệt đối không giết trình duyệt của nó — hẹn lại.
    if (reportTasks.size) { scheduleClose(); return; }
    const entries = [...conns.entries()];
    conns.clear();                        // xoá TRƯỚC vòng await: không job nào đọc trúng browser sắp bị giết
    for (const [profileId, c] of entries) {
      try {
        await closeConn(c.gpmHost, profileId, c);
        log(`Đã đóng trình duyệt GPM (profile ${profileId})`);
      } catch (e) {
        log(`Đóng profile ${profileId} thất bại: ${e?.message || e}`);
      }
    }
  }

  // Rảnh → hẹn giờ đóng. Huỷ hẹn nếu có job mới trước khi hết giờ.
  function scheduleClose() {
    if (!idleCloseMs || !conns.size) return;
    cancelClose();
    idleTimer = setTimeout(() => {
      idleTimer = null;
      closing = closeIdleConns().finally(() => { closing = null; });
    }, idleCloseMs);
    // unref: hẹn giờ 10 phút này KHÔNG được giữ tiến trình sống. Electron chạy sẵn nên
    // hẹn giờ vẫn nổ đúng lúc; còn tiến trình nào chỉ còn mỗi nó thì được phép thoát.
    idleTimer.unref?.();
  }

  async function writeStatus(sheetName, rowIndex, status) {
    if (rowIndex == null) return;
    try { await setUploadStatus(sheetName, rowIndex, status); } catch { /* ignore */ }
  }

  // Cập nhật cả UI (bảng) lẫn Sheet cùng lúc.
  function emitUpload(channel, status, extra = {}) {
    try { emit({ type: "upload-status", channel, status, ...extra }); } catch { /* ignore */ }
  }

  // Khi hàng đợi rảnh → gửi 1 digest gộp các kết quả từ lượt bận.
  // Chờ các tin từng kênh gửi xong trước, để digest tổng là tin CUỐI.
  function scheduleFlush() {
    if (flushTimer) clearTimeout(flushTimer);
    flushTimer = setTimeout(async () => {
      if (runActive || pending > 0 || !results.length) return; // lượt chạy chưa xong → chưa gửi
      await Promise.all([...reportTasks].map((p) => p.catch(() => {})));
      const batch = results.splice(0, results.length);
      if (notifyDigest) {
        try { await notifyDigest(batch); } catch (e) { log(`Lỗi gửi Telegram: ${e?.message || e}`); }
      }
    }, flushMs);
  }

  // Kênh vừa xong → gửi tin của riêng kênh đó (ảnh trang Nội dung + kết quả).
  // Lọc `results` và ghi `reported` TRƯỚC mọi await: hai lời gọi tới cùng lúc (từ
  // endChannel và từ job cuối) không thể gửi hai lần, và digest có splice `results`
  // giữa chừng thì tin của kênh cũng đã giữ được bản sao của mình.
  // Tổng kết MỘT kênh khi kênh xong hẳn (runner đã báo hết job và không còn video đang upload): phát đúng MỘT sự kiện
  // "channel-summary" mang số video thành công / lỗi upload / chờ đăng / lỗi tải-render. Chạy bất kể công tắc Telegram có ảnh.
  // Trả về kết quả của kênh (để tin Telegram có ảnh dùng tiếp) hoặc null nếu chưa tới lúc / không có gì để báo.
  // Ghi `summarized` TRƯỚC mọi await để hai lời gọi tới cùng lúc không phát hai lần.
  function summarizeChannel(sheetName) {
    if (!channelEnded.has(sheetName)) return null;               // runner chưa báo hết job
    if ((pendingByChannel.get(sheetName) ?? 0) > 0) return null;  // còn video đang upload
    if (summarized.has(sheetName)) return null;
    const mine = results.filter((r) => r.sheetName === sheetName);
    const failed = channelFailed.get(sheetName) ?? 0;
    if (!mine.length && !failed) return null;                    // kênh chẳng làm gì lượt này → không báo
    summarized.add(sheetName);
    const ok = mine.filter((r) => r.ok).length;
    const waiting = mine.filter((r) => !r.ok && r.waiting).length;
    const draft = mine.filter((r) => !r.ok && r.draft).length;   // đã lên YouTube, chưa xong thumb/lịch (đếm riêng)
    const uploadErr = mine.filter((r) => !r.ok && !r.waiting && !r.draft).length;
    try { emit({ type: "channel-summary", channel: sheetName, ok, uploadErr, draft, waiting, failed }); } catch { /* ignore */ }
    return mine;
  }

  // Kênh vừa xong → gửi tin của riêng kênh đó (ảnh trang Nội dung + kết quả).
  // Lọc `results` và ghi `reported` TRƯỚC mọi await: hai lời gọi tới cùng lúc (từ
  // endChannel và từ job cuối) không thể gửi hai lần, và digest có splice `results`
  // giữa chừng thì tin của kênh cũng đã giữ được bản sao của mình.
  function maybeReportChannel(sheetName) {
    const mine = summarizeChannel(sheetName);                     // luôn phát tổng kết, kể cả khi tắt công tắc ảnh
    if (!notifyChannel) return;                                  // tắt công tắc → khỏi tốn ~20s chụp
    if (!mine || !mine.length) return;                           // không có video mới → không gửi tin ảnh
    if (reported.has(sheetName)) return;
    reported.add(sheetName);

    const task = sendChannelReport(sheetName, mine).finally(() => reportTasks.delete(task));
    reportTasks.add(task);
  }

  // Chụp + gửi. Mọi lỗi chỉ ghi log: mất ảnh không được làm mất kết quả.
  async function sendChannelReport(sheetName, mine) {
    // Chụp mất ~20s. scheduleClose() vừa chạy ở finally của job cuối, nên với
    // gpmIdleCloseMin nhỏ, closeIdleConns() có thể nổ giữa lúc đang chụp và giết page.
    cancelClose();
    let image = null;
    const p = lastProfile.get(sheetName);
    const c = p && conns.get(p.profileId);
    if (!c) log(`[${sheetName}] không chụp được trang Nội dung — trình duyệt GPM đã đóng`);
    else {
      try { image = await capture(c.page, { log }); }
      catch (e) { log(`[${sheetName}] chụp trang Nội dung lỗi: ${e?.message || e}`); }
    }
    try { await notifyChannel(sheetName, mine, image); }
    catch (e) { log(`[${sheetName}] lỗi gửi Telegram: ${e?.message || e}`); }
    scheduleClose(); // gửi xong mới tính lại giờ đóng trình duyệt
  }

  // Runner báo: lượt này hết job cho kênh này (gọi ở finally của runChannel).
  // Đồng bộ và không bao giờ ném lỗi — runner gọi trong finally, không await.
  function endChannel(sheetName, info = {}) {
    const failed = Number(info?.failed) || 0;
    if (failed > 0) channelFailed.set(sheetName, failed); else channelFailed.delete(sheetName);
    channelEnded.add(sheetName);
    try { maybeReportChannel(sheetName); } catch (e) { log(`[${sheetName}] lỗi báo kênh: ${e?.message || e}`); }
  }

  // Đánh dấu "chưa upload được, lượt sau làm lại" — CHỈ gọi ở những đường chắc chắn
  // chưa gửi byte nào lên YouTube. Ghi ⏸ vào cột C thay vì để nguyên "⏳ đang upload":
  // decideAction coi ⏳ là "có thể đã upload dở" nên sẽ bỏ qua vĩnh viễn, còn ⏸ thì
  // lượt sau nhặt lại qua nhánh upload-wait mà không tính vào uploadAttempts.
  async function markWaiting(sheetName, rowIndex, title, sourceUrl, msg, resume = null) {
    // Làm tiếp bản nháp mà chưa chạy được: giữ trạng thái "đã up … id=…" (⏸ sẽ làm lượt sau up lại file -> bản trùng).
    const text = resume?.videoId ? formatUploadedError({ videoId: resume.videoId, step: resume.step, msg: `chưa làm tiếp được (${msg})` }) : `${ST.WAIT_UPLOAD} ${msg}`;
    results.push({ sheetName, title, ok: false, error: msg, waiting: true });
    emitUpload(sheetName, text, { title, ok: false, url: sourceUrl });
    await writeStatus(sheetName, rowIndex, text);
    log(`⏸ [${sheetName}] ${title}: ${msg}`);
  }

  // Giữ profile GPM trong suốt một video; việc khác đang dùng profile thì ĐỢI (không bỏ video).
  async function runJob(job) {
    let release = () => {};
    try { release = await holdProfile(job.profileId, job); }
    catch (e) { log(`[${job.sheetName}] không giữ được profile GPM (${e?.message || e}) — vẫn chạy tiếp`); }
    try { return await runJobInner(job); } finally { release(); }
  }

  async function runJobInner(job) {
    const { sheetName, gpmHost, profileId, videoPath, overlaysDir, title, postTimes, locale, rowIndex, sourceUrl, monetized = false, customTitle: jobCustomTitle = "", resume = null } = job;
    lastProfile.set(sheetName, { gpmHost, profileId });

    // ── Giai đoạn CHUẨN BỊ ────────────────────────────────────────────────────
    // Mọi lỗi ở đây (Sheet lỗi, GPM chưa mở, profile đang mở tay, CDP không nối
    // được…) đều xảy ra TRƯỚC khi runUpload chạy → an toàn để lượt sau thử lại.
    let ch, thumbnailPath, scheduleISO, page;
    try {
      // Nguồn sự thật = Sheet cột C (đọc 1 lần/lượt, cache).
      ch = await getChannelUploads(sheetName);

      // Đã lên lịch rồi (cột C của URL này là "✅ lên lịch…") → bỏ qua (tránh up trùng).
      if (sourceUrl && ch.scheduledUrls.has(sourceUrl)) {
        log(`[${sheetName}] bỏ qua (Sheet báo đã lên lịch): ${title}`);
        return;
      }

      ({ thumbnailPath, scheduleISO } = prepareJob({
        videoPath, overlaysDir, postTimes, usedSlots: ch.usedSlots, now: now(), listFiles,
      }));

      // Hết slot ngày mai → để video chờ lượt sau. Phải ghi ⏸, không thì cột C rỗng
      // và decideAction trả "skip" — video bị bỏ quên chứ không hề "chờ lượt sau".
      if (!scheduleISO) {
        log(`[${sheetName}] hết slot ngày mai — để chờ: ${title}`);
        await markWaiting(sheetName, rowIndex, title, sourceUrl, "hết slot ngày mai", resume);
        return;
      }

      log(`[${sheetName}] upload "${title}" → lịch ${scheduleISO}${thumbnailPath ? "" : " (⚠ không thấy thumb)"}`);
      const busy = resume?.videoId ? `⏳ đang làm tiếp bản nháp ${resume.videoId}` : "⏳ đang upload";
      emitUpload(sheetName, busy, { title, url: sourceUrl });
      await writeStatus(sheetName, rowIndex, busy);
      ({ page } = await getConn(gpmHost, profileId));
    } catch (e) {
      await markWaiting(sheetName, rowIndex, title, sourceUrl, String(e?.message || e).slice(0, 200), resume);
      return;
    }

    // AI viết title: gọi MỘT lần cho video này (retry upload không gọi lại → không tốn hạn mức). Mọi lỗi/treo → title gốc.
    let customTitle = String(jobCustomTitle || "");
    if (titleProvider) {
      try {
        const r = await Promise.race([
          Promise.resolve(titleProvider(job)),
          new Promise((_, rej) => { const t = setTimeout(() => rej(new Error("AI quá thời gian chờ")), titleTimeoutMs); t.unref?.(); }),
        ]);
        if (r && r.usedAi && typeof r.title === "string" && r.title.trim() && r.title.trim() !== String(title ?? "").trim()) customTitle = r.title.trim();
      } catch (e) { log(`[${sheetName}] AI không viết được title (${String(e?.message || e).slice(0, 120)}) → dùng title gốc.`); }
    }

    // Mỗi bước: cập nhật cả bảng UI lẫn Sheet.
    const onStep = (msg) => { emitUpload(sheetName, msg, { title, url: sourceUrl }); return writeStatus(sheetName, rowIndex, msg); };

    // Retry: chỉ thử lại khi CHƯA bắt đầu upload (tránh tạo bản nháp trùng trên YouTube).
    let uploaded = false;
    let lastErr = null;
    let done = null; // { ok, thumb: "ok"|"failed"|"none"|"skipped" } từ yt-upload
    // Làm tiếp bản nháp: KHÔNG tự thử lại ở đây. Lượt quét kênh (sheet-runner) đã tự làm tiếp tối đa MAX_ATTEMPTS lượt;
    // thử lại cả ở đây nữa thì nhân lên 3 × 3 = 9 lần mở Studio cho cùng một lỗi (vd nút thumbnail treo mãi).
    const maxTries = resume?.videoId ? 1 : retries;
    for (let attempt = 1; attempt <= maxTries; attempt++) {
      try {
        // Kiểm tra page còn sống không, nếu không thì lấy lại connection mới
        if (page.isClosed?.() || conns.get(profileId)?.browser?.isConnected?.() === false) {
          log(`[${sheetName}] Page/browser đã đóng, đang kết nối lại...`);
          conns.delete(profileId);
          ({ page } = await getConn(gpmHost, profileId));
        }
        if (resume?.videoId) {
          // Làm tiếp bản nháp đã có: không nạp file -> không tạo bản trùng, nên thử lại nhiều lần vẫn an toàn.
          done = await runResume({
            page, videoId: resume.videoId, fromStep: resume.step || "b4", thumbnailPath, scheduleISO, locale, monetized, log, onStep,
          });
        } else {
          done = await runUpload({
            page, videoPath, title, customTitle, thumbnailPath, scheduleISO, locale, monetized, log,
            onUploaded: () => { uploaded = true; },
            onStep,
          });
        }
        lastErr = null;
        break;
      } catch (e) {
        lastErr = e;
        if (uploaded) break; // đã bắt đầu upload → không retry
        // Browser/page bị đóng giữa chừng: bỏ connection chết để lần thử sau mở lại từ đầu
        if (/Target page, context or browser has been closed|Target closed|browser has been closed/i.test(String(e?.message || e))) {
          conns.delete(profileId);
        }
        if (attempt < maxTries) {
          const where = e?.step ? ` ở bước ${STEP_TEXT[e.step] || e.step}` : "";
          log(`⚠️ [${sheetName}] ${title}: lỗi${where} — ${String(e?.message || e).split("\n")[0].slice(0, 200)} → tự thử lại ngay (lần ${attempt + 1}/${maxTries})`);
          await sleepFn(retryDelayMs * attempt);
        }
      }
    }

    if (lastErr) {
      // Lỗi Playwright kèm cả "call log" nhiều dòng: chỉ giữ dòng đầu (đúng nguyên nhân) cho trạng thái/log.
      const msg = String(lastErr?.message || lastErr).split("\n")[0].replace(/\s+/g, " ").trim().slice(0, 200);
      // Đã nạp file lên YouTube rồi mới lỗi (thumb/lịch/bước BKT…): bản nháp ĐÃ có trên kênh.
      // Ghi trạng thái riêng để lượt sau KHÔNG tự upload lại (trước đây ghi "❌ lỗi:" nên lượt
      // sau coi là lỗi upload thường và up lại tới 3 lần -> 1 video thành 4-5 bản trên kênh).
      const onYoutube = uploaded || !!resume?.videoId; // bản nháp đã có trên kênh
      const videoId = lastErr?.videoId || resume?.videoId || "";
      const step = lastErr?.step || resume?.step || "";
      const status = onYoutube ? formatUploadedError({ videoId, step, msg }) : `❌ lỗi: ${msg}`;
      results.push({ sheetName, title, ok: false, draft: onYoutube, error: onYoutube ? status.replace(/^❌\s*/, "") : msg });
      emitUpload(sheetName, status, { title, ok: false, url: sourceUrl });
      await writeStatus(sheetName, rowIndex, status);
      log(describeFailure({ sheetName, title, msg, onYoutube, videoId, step, resume: !!resume?.videoId }));
      if (onYoutube && sourceUrl) ch.scheduledUrls.add(sourceUrl); // trong lượt này cũng không enqueue lại
      return;
    }

    // Thành công → cập nhật cache (để video kế cùng kênh lấy slot khác) + digest + ghi Sheet.
    ch.usedSlots.push(scheduleISO);
    if (sourceUrl) ch.scheduledUrls.add(sourceUrl);
    results.push({ sheetName, title, ok: true, scheduleISO });
    // Video lên lịch được nhưng thiếu thumbnail: vẫn là ✅ (không làm lại video), nhưng ghi rõ để thay tay.
    const thumbNote = done?.thumb === "failed" ? "chưa thay được thumbnail" : done?.thumb === "none" ? "không có file thumbnail" : "";
    if (thumbNote) results[results.length - 1].noThumb = true;
    const schedText = `✅ lên lịch ${formatSchedule(scheduleISO)}${thumbNote ? ` · ⚠ ${thumbNote}` : ""}`;
    emitUpload(sheetName, schedText, { title, ok: true, url: sourceUrl });
    await writeStatus(sheetName, rowIndex, schedText);
    log(`[${sheetName}] ✅ đã lên lịch: ${title}${thumbNote ? ` — ⚠ ${thumbNote}, cần thay thumbnail tay trong Studio` : ""}`);
  }

  // Enqueue 1 video; các video cùng kênh chạy TUẦN TỰ.
  function enqueue(job) {
    cancelClose(); // đồng bộ, trước mọi await: có việc mới thì đừng đóng trình duyệt
    pending++;
    pendingByChannel.set(job.sheetName, (pendingByChannel.get(job.sheetName) ?? 0) + 1);
    trackUrl(job.sheetName, job.sourceUrl, +1);
    const prev = chains.get(job.sheetName) || Promise.resolve();
    const next = prev
      .then(() => runJob(job))
      .catch((e) => log(`❌ [${job.sheetName}] ${e?.message || e}`))
      .finally(() => {
        pending--;
        pendingByChannel.set(job.sheetName, (pendingByChannel.get(job.sheetName) ?? 1) - 1);
        trackUrl(job.sheetName, job.sourceUrl, -1);
        if (pending === 0) { scheduleFlush(); scheduleClose(); } // rảnh → gửi digest + hẹn đóng
        // Sau scheduleClose: cancelClose() bên trong sẽ huỷ đúng cái hẹn vừa đặt.
        maybeReportChannel(job.sheetName);
      });
    chains.set(job.sheetName, next);
    return next;
  }

  // Đếm job theo (kênh, url). Cần vì `upload` còn tiếp tục chạy sau khi runNow() trả về
  // (cờ running của runner đã tắt): đường "đăng lại thủ công" phải biết URL này còn trong
  // hàng đợi hay không, nếu không sẽ enqueue hai lần cho cùng một video.
  function trackUrl(sheetName, url, delta) {
    if (!url) return;
    let m = pendingUrls.get(sheetName);
    if (!m) { m = new Map(); pendingUrls.set(sheetName, m); }
    const n = (m.get(url) ?? 0) + delta;
    if (n > 0) m.set(url, n);
    else m.delete(url);
    if (!m.size) pendingUrls.delete(sheetName);
  }

  function hasPending(sheetName, url) {
    return (pendingUrls.get(sheetName)?.get(url) ?? 0) > 0;
  }

  // Đợi mọi hàng đợi + mọi tin đang gửi xong (test/shutdown).
  async function drain() {
    await Promise.all([...chains.values()].map((p) => p.catch(() => {})));
    await Promise.all([...reportTasks].map((p) => p.catch(() => {})));
  }

  // Runner báo: bắt đầu 1 lượt chạy (tải+render) → tạm ngưng gửi digest + đọc lại Sheet mới.
  function beginRun() {
    cancelClose();
    runActive = true;
    channelCache.clear();
    channelEnded.clear();
    reported.clear();
    summarized.clear();
    channelFailed.clear();
  }
  // Runner báo: lượt chạy xong → cho phép gửi digest khi upload cũng rỗng.
  function endRun() { runActive = false; if (pending === 0) { scheduleFlush(); scheduleClose(); } }

  return { enqueue, drain, prepareJob, beginRun, endRun, endChannel, hasPending };
}
