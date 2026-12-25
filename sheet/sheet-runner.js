import path from "path";
import { todayStr, computeRemaining, recordRendered, remainingFrom } from "./runner-state.js";
import { resolveRenderConcurrency } from "./render-concurrency.js";
import { decideAction, skipText, ST, MAX_ATTEMPTS, isUploadedError, canResumeDraft, parseUploadedError } from "./resume-plan.js";

const STEP_TEXT = { b1: "nạp file video", b2: "đợi upload xong", b3: "thay thumbnail", b4: "lên lịch", b5: "bấm Xong" };
import { describeDownloadError } from "./download-error.js";
import { getEntry, setEntry, clearEntry } from "./resume-state.js";
import { normalizeProxy } from "./proxy.js";
import { describeProxy } from "./download-proxy.js";
import { loadPreset, applySlotOverrides } from "./preset-store.js";
import { validatePreset } from "./layer-compiler.js";
import { resetGpuState } from "./render-core.js";
import { planCleanup, formatBytes, CLEAN_EXTS } from "./cleanup-output.js";
import { testRenderChannel } from "./test-render-channel.js";
import {
  CONCAT_WAIT, CONCAT_DONE_SUFFIX, isConcatWaiting, concatWaitText, concatDoneText,
  processConcatQueue,
} from "./merge-videos.js";

export function pickRandomBackground(files, rand = Math.random) {
  if (!files.length) return null;
  return files[Math.min(files.length - 1, Math.floor(rand() * files.length))];
}

// Khoảng chờ ngẫu nhiên (ms) giữa các lần tải để tránh bị nghi là bot.
// Mặc định 60–120s; đặt downloadDelayMaxMs<=0 để tắt.
export function pickDownloadDelay(config = {}, rand = Math.random) {
  const min = config.downloadDelayMinMs ?? 60000;
  const max = config.downloadDelayMaxMs ?? 120000;
  if (max <= 0) return 0;
  if (max <= min) return Math.max(0, min);
  return Math.floor(min + rand() * (max - min));
}

// Cờ AI của kênh đi kèm job upload: bật/tắt + rule + hình mẫu.
const aiOfChannel = (ch) => ({
  name: String(ch?.sheetName ?? ch?.name ?? "").slice(0, 100),
  aiTitle: ch?.aiTitle === true,
  aiTitleRule: String(ch?.aiTitleRule || ""),
  aiThumbRule: String(ch?.aiThumbRule || ""),
  aiThumbSamples: Array.isArray(ch?.aiThumbSamples) ? ch.aiThumbSamples : [],
});

export function createSheetRunner(deps) {
  const {
    config, sheetsApi, downloader, copyLocalOverlay, listLocalInputs, renderer, listBackgrounds,
    ensureDirs, stateStore, emit, now, pLimitFn, rand, unlink, detectChroma, sleep, listFilesWithStat,
    uploadQueue, refreshStats, resumeStore, fileExists, checkGpm,
    // Chỉ nhánh testRenderNow dùng: cắt clip ngắn, mở file kết quả, tạo folder test/.
    cutClip, openFile, ensureDir,
    // Step AI title + thumbnail (tuỳ chọn): async ({channel,title,descriptionPath,thumbPath,gpmHost,profileId}) -> {title,thumbChanged}. Không bao giờ chặn flow.
    aiOptimizer,
  } = deps;
  let timer = null;
  let running = false;
  // Kết quả preflight GPM của lượt hiện tại: null = chưa hỏi/không cần hỏi,
  // chuỗi = lý do GPM không dùng được (dùng luôn làm nội dung ghi vào cột C).
  let gpmDownReason = null;

  // "enqueued" | "skipped" (kênh/cấu hình không đủ) | "gpm-down" (hạ tầng chết) | "upload-disabled" (kênh tắt upload).
  function enqueueUpload(ch, item, info, overlaysDir) {
    // Kiểm tra uploadEnabled trước - nếu kênh không bật upload thì bỏ qua
    if (ch.uploadEnabled === false) return "upload-disabled";
    if (!(uploadQueue && config.gpmEnabled && ch.gpmProfileId && ch.postTimes)) return "skipped";
    if (gpmDownReason) return "gpm-down";
    uploadQueue.enqueue({
      sheetName: ch.sheetName,
      gpmHost: config.gpmHost,
      profileId: ch.gpmProfileId,
      videoPath: info.outputPath,
      overlaysDir,
      title: info.title,
      postTimes: ch.postTimes,
      monetized: !!ch.monetized,
      locale: config.gpmLocale,
      rowIndex: item.rowIndex,
      sourceUrl: item.url,
      customTitle: String(info.customTitle || ""),
      ai: aiOfChannel(ch),
      ...(info.resume?.videoId ? { resume: { videoId: info.resume.videoId, step: info.resume.step } } : {}),
    });
    return "enqueued";
  }

  // Video đã render xong nhưng chưa upload được vì lý do ngoài nó (GPM chưa mở…).
  // Bắt buộc phải ghi dấu vào cột C: để trống thì decideAction trả "skip" và video
  // biến mất khỏi mọi lượt sau, dù file output vẫn còn nguyên.
  async function markUploadWaiting(sheetName, rowIndex, reason) {
    try {
      await sheetsApi.setUploadStatus(sheetName, rowIndex, `${ST.WAIT_UPLOAD} ${reason}`);
    } catch { /* ignore */ }
  }

  // yt-dlp lưu thumb cùng basename với video: <title>.mp4 -> <title>.jpg
  function thumbOf(videoPath) {
    return String(videoPath).replace(/\.[^.]+$/, ".jpg");
  }

  // yt-dlp --write-description lưu mô tả cùng basename: <title>.mp4 -> <title>.description
  function descOf(videoPath) {
    return String(videoPath).replace(/\.[^.]+$/, ".description");
  }

  // Tăng biến đếm rồi lưu. load/save đồng bộ, KHÔNG await ở giữa: pLimit chạy
  // song song, await ở giữa sẽ mất lượt tăng.
  function bumpAttempts(sheetName, url, field) {
    const rs = resumeStore.load();
    const prev = getEntry(rs, sheetName, url);
    const next = setEntry(rs, sheetName, url, { [field]: (prev?.[field] ?? 0) + 1 });
    resumeStore.save(rs);
    return next[field];
  }

  function patchEntry(sheetName, url, patch) {
    const rs = resumeStore.load();
    setEntry(rs, sheetName, url, patch);
    resumeStore.save(rs);
  }

  function dropEntry(sheetName, url) {
    const rs = resumeStore.load();
    clearEntry(rs, sheetName, url);
    resumeStore.save(rs);
  }

  // ─── Xử lý nối video cho kênh sau khi render xong ─────────────────────────────
  // Gom video đang "chờ nối" (cột C = "⏳ chờ nối ..."), đủ nhóm → nối → upload.
  async function processConcatForChannel(ch, overlaysDir, outputDir) {
    const concatCount = ch.concatCount || 0;
    if (concatCount <= 1) return;

    // Đọc lại danh sách video để lấy những video đang chờ nối
    const urls = await sheetsApi.readChannelUrls(ch.sheetName);
    const rs = resumeStore.load();

    // Lọc video: cột B = done, cột C = "⏳ chờ nối..." hoặc trống (vừa render xong chưa kịp đánh dấu)
    // và có file output
    const pendingVideos = [];
    for (const item of urls) {
      if (item.status !== ST.DONE) continue;
      const c = String(item.uploadStatus ?? "").trim();
      // Chỉ lấy video chờ nối hoặc video vừa render (chưa có trạng thái upload)
      if (!isConcatWaiting(c) && c !== "" && !c.startsWith(concatWaitText(1, concatCount).slice(0, 10))) continue;

      const entry = getEntry(rs, ch.sheetName, item.url);
      if (!entry?.outputPath || !fileExists(entry.outputPath)) continue;

      pendingVideos.push({
        url: item.url,
        rowIndex: item.rowIndex,
        uploadStatus: item.uploadStatus,
        outputPath: entry.outputPath,
        title: entry.title || path.basename(entry.outputPath, ".mp4"),
        thumbPath: thumbOf(entry.outputPath), // thumbnail cùng tên với video
        aiTitle: entry.aiTitle || "",
      });
    }

    if (!pendingVideos.length) return;

    emit({ type: "log", message: `[${ch.sheetName}] Có ${pendingVideos.length} video chờ nối (cần ${concatCount} video/nhóm)` });

    // Gọi hàm xử lý nối
    const { concatenated, stillWaiting } = await processConcatQueue({
      sheetName: ch.sheetName,
      concatCount,
      concatUseThumbs: ch.concatUseThumbs || false,
      concatThumbDuration: ch.concatThumbDuration || 3,
      pendingVideos,
      outputDir,
      tempDir: outputDir,
      log: (msg) => emit({ type: "log", message: msg }),
    });

    // Cập nhật trạng thái video chưa đủ nhóm
    for (const { url, rowIndex, waitIndex } of stillWaiting) {
      try {
        await sheetsApi.setUploadStatus(ch.sheetName, rowIndex, concatWaitText(waitIndex, concatCount));
      } catch { /* ignore */ }
    }

    // Xử lý các video đã nối xong
    for (const concat of concatenated) {
      emit({ type: "log", message: `[${ch.sheetName}] Video nối: ${path.basename(concat.outputPath)} (từ ${concat.sourceVideos.length} video)` });

      // Đánh dấu các video nguồn là "đã nối"
      for (const src of concat.sourceVideos) {
        try {
          // Lấy status hiện tại để giữ thông tin (vd: "✅ 2025-01-15 10:30")
          const currentItem = urls.find((u) => u.url === src.url);
          const newStatus = concatDoneText(currentItem?.uploadStatus || "");
          await sheetsApi.setUploadStatus(ch.sheetName, src.rowIndex, newStatus);
        } catch { /* ignore */ }
      }

      // Upload video đã nối (sử dụng thông tin của video đầu tiên)
      const firstSrc = concat.sourceVideos[0];
      const fakeItem = { url: firstSrc.url, rowIndex: firstSrc.rowIndex };

      // Lưu thông tin video nối vào resume để retry upload biết
      patchEntry(ch.sheetName, firstSrc.url, {
        stage: "concatenated",
        outputPath: concat.outputPath,
        title: concat.title,
        concatSources: concat.sourceVideos.map((s) => s.url),
      });

      const uploadResult = enqueueUpload(ch, fakeItem, {
        outputPath: concat.outputPath,
        title: concat.title,
        customTitle: pendingVideos.find((v) => v.url === firstSrc.url)?.aiTitle || "",
      }, overlaysDir);

      if (uploadResult === "gpm-down") {
        await markUploadWaiting(ch.sheetName, firstSrc.rowIndex, gpmDownReason);
      } else if (uploadResult === "enqueued") {
        emit({ type: "video-concatenated", channel: ch.sheetName, outputPath: concat.outputPath, sourceCount: concat.sourceVideos.length });
      }
    }
  }

  async function runChannel(ch, today) {
    if (!ch.enabled) return;
    let failedVideos = 0; // video hỏng ở bước tải/render lượt này (lỗi máy/mạng, khác với lỗi upload) -> báo trong tổng kết kênh
    // finally ở cuối hàm: mọi đường thoát sớm (proxy sai, không có background…) đều
    // phải báo hàng đợi rằng lượt này hết job cho kênh, để nó chốt tin của kênh.
    try {
      // Proxy hỏng -> dừng kênh. Tải thẳng bằng IP thật là kết cục tệ nhất cho
      // người dùng đang dựa vào proxy để né bot-check.
      let proxy = "";
      if (ch.videoSource !== "local" && String(ch.proxy ?? "").trim()) {
        try {
          proxy = normalizeProxy(ch.proxy);
        } catch (err) {
          emit({ type: "error", channel: ch.sheetName, message: String(err?.message || err) });
          return;
        }
        // Ghi rõ proxy tải lấy từ đâu và có user/mật khẩu hay không (KHÔNG in mật khẩu): lỗi 407 nhìn log là biết ngay nguyên nhân.
        const SRC = { own: "riêng của kênh", gpm: "GPM profile", web: "địa chỉ trên web" };
        emit({ type: "log", message: `[${ch.sheetName}] proxy tải: ${describeProxy(ch.proxy)} — ${SRC[ch.proxySource] || "không rõ nguồn"}` });
        if (ch.gpmProxyError) emit({ type: "log", message: `[${ch.sheetName}] ⚠️ GPM không trả lời nên đang dùng proxy trên web (không có user/mật khẩu). Bật GPM hoặc đặt proxy tải riêng cho kênh.` });
      }

      const channelRoot = path.join(config.channelsRoot, ch.sheetName);
      const { backgroundsDir, overlaysDir, outputDir, inputsDir } = ensureDirs(channelRoot);
      const backgrounds = listBackgrounds(backgroundsDir);
      if (!backgrounds.length) {
        emit({ type: "error", channel: ch.sheetName, message: "Chưa có background (.mp4) trong folder kênh." });
        return;
      }

      // Kênh local: tự điền tên file trong inputs/ vào cột A (như fetchSourceUrlsFor
      // làm với URL). Người dùng chỉ thả file, không gõ tay.
      if (ch.videoSource === "local") {
        const localFiles = listLocalInputs(inputsDir);
        // Dedup theo tên file (khớp chuỗi tuyệt đối) — KHÔNG dùng pickNewUrls vì nó
        // rút video-id từ URL YouTube, không hiểu tên file .mp4.
        const existing = new Set((await sheetsApi.readChannelUrls(ch.sheetName)).map((r) => r.url));
        const fresh = localFiles.filter((f) => !existing.has(f));
        if (fresh.length) await sheetsApi.appendUrls(ch.sheetName, fresh);
      }

      // Hạn mức ngày: đếm từ danh sách video của kênh (nguồn server, có bản sao trên đĩa khi mất mạng), không từ file riêng ở máy.
      // Nguồn không có renderedToday (vd. test/nguồn cũ) thì dùng runner-state.json như trước.
      const state = stateStore.load();
      const remaining = typeof sheetsApi.renderedToday === "function"
        ? (await sheetsApi.readChannelUrls(ch.sheetName), remainingFrom(sheetsApi.renderedToday(ch.sheetName, today), ch.videosPerDay))
        : computeRemaining(state[ch.sheetName], ch.videosPerDay, today);

      const urls = await sheetsApi.readChannelUrls(ch.sheetName);
      const rs = resumeStore.load();
      const planned = urls.map((item) => {
        const entry = getEntry(rs, ch.sheetName, item.url);
        const action = decideAction({
          statusB: item.status,
          statusC: item.uploadStatus,
          attempts: entry?.attempts ?? 0,
          uploadAttempts: entry?.uploadAttempts ?? 0,
          resumeAttempts: entry?.resumeAttempts ?? 0,
          overlayExists: !!(entry?.filePath && fileExists(entry.filePath)),
          outputExists: !!(entry?.outputPath && fileExists(entry.outputPath)),
        });
        return { item, entry, action };
      });

      // Dọn dẹp TRƯỚC khi lập renderWork.
      // 1) Ô B bị xoá tay (statusB === "") -> người dùng muốn làm lại từ đầu: xoá overlay
      //    cũ (nếu còn) + xoá hẳn entry resume (reset attempts). Không làm bước này thì
      //    action "full" sau đó tải đè lên file đã tồn tại -> yt-dlp (noOverwrites) bỏ
      //    qua, không tạo file mới -> downloadOne không tìm thấy file vừa tải -> kẹt mãi.
      //    KHÔNG áp dụng cho "render-only": nó cần chính overlay đó để render.
      // 2) Phòng thủ thêm: mọi action "full" khác mà overlay cũ vẫn còn trên đĩa cũng bị
      //    xoá trước khi tải lại — idempotent (lỗi tải: filePath đã null; đã tải + file
      //    mất thì unlink là no-op).
      // 3) Video hoàn tất trọn vẹn (B=done, C bắt đầu "✅") -> entry resume không còn tác
      //    dụng gì nữa: xoá entry (KHÔNG xoá file — output/overlay do người dùng tự dọn).
      for (const { item, entry, action } of planned) {
        if (action === "render-only") continue;
        if (item.status === "" && entry) {
          if (entry.filePath) {
            for (const f of [entry.filePath, thumbOf(entry.filePath)]) {
              if (fileExists(f)) { try { unlink(f); } catch { /* ignore */ } }
            }
          }
          const rsClear = resumeStore.load();
          clearEntry(rsClear, ch.sheetName, item.url);
          resumeStore.save(rsClear);
        } else if (action === "full" && entry?.filePath && fileExists(entry.filePath)) {
          for (const f of [entry.filePath, thumbOf(entry.filePath)]) {
            if (fileExists(f)) { try { unlink(f); } catch { /* ignore */ } }
          }
        } else if (item.status === ST.DONE && String(item.uploadStatus ?? "").trim().startsWith("✅") && entry) {
          dropEntry(ch.sheetName, item.url);
        }
      }

      // Tự dọn video cũ (tuỳ chọn, mặc định tắt) — xem sheet/cleanup-output.js.
      // Đặt SAU vòng dọn dẹp bên trên chứ không trước: chính vòng đó vừa xoá entry của
      // những video đã upload xong, và mất entry mới là dấu hiệu "file này hết nhiệm vụ".
      // Chạy trước nó thì video hôm qua phải đợi thêm một lượt nữa mới được dọn.
      if (config.cleanupEnabled && listFilesWithStat) {
        // Đọc lại resume sau các lần xoá entry phía trên. Mọi outputPath/filePath còn được
        // trỏ tới đều là việc dang dở (chờ upload, upload lỗi, overlay chờ render lại).
        const rsKeep = resumeStore.load();
        const keepPaths = Object.values(rsKeep[ch.sheetName] ?? {})
          .flatMap((e) => [e?.outputPath, e?.filePath])
          .filter(Boolean);
        let count = 0;
        let bytes = 0;
        for (const [dir, exts] of [[outputDir, CLEAN_EXTS.output], [overlaysDir, CLEAN_EXTS.overlays]]) {
          let victims = [];
          try {
            victims = planCleanup({
              files: listFilesWithStat(dir), keepPaths, now: now(),
              keepDays: config.cleanupKeepDays, exts,
            });
          } catch (e) {
            emit({ type: "log", message: `[${ch.sheetName}] không đọc được ${dir} để dọn: ${String(e?.message || e).slice(0, 120)}` });
            continue;
          }
          for (const v of victims) {
            // File đang bị ffmpeg/trình duyệt giữ (EBUSY) chỉ là lượt sau dọn lại —
            // không được để nó cắt ngang cả khâu dọn, càng không được giết lượt chạy.
            try { unlink(v.path); count += 1; bytes += v.size || 0; } catch { /* ignore */ }
          }
        }
        if (count) {
          emit({ type: "log", message: `[${ch.sheetName}] dọn ${count} file cũ, giải phóng ${formatBytes(bytes)}` });
        }
      }

      // upload-only KHÔNG tốn quota render: chạy hết, không qua slice(0, remaining).
      for (const { item, entry, action } of planned) {
        if (action === "upload-exhausted") {
          const reason = String(item.uploadStatus).replace(/^❌\s*lỗi:\s*/i, "").trim();
          try { await sheetsApi.setUploadStatus(ch.sheetName, item.rowIndex, skipText(reason)); } catch { /* ignore */ }
          emit({ type: "log", message: `[${ch.sheetName}] bỏ upload sau ${MAX_ATTEMPTS} lần: ${entry?.title ?? item.url}` });
          continue;
        }
        if (action === "upload-resume") {
          // Tự làm tiếp bản nháp đã up (lỗi ở bước thumb/lên lịch/Xong): mở đúng bản nháp theo ID, không nạp lại file.
          // Trạng thái vẫn là "❌ đã up…" lúc chờ trong hàng đợi -> phải hỏi hàng đợi, không thì lượt sau enqueue lần nữa.
          if (uploadQueue?.hasPending?.(ch.sheetName, item.url)) continue;
          if (!entry?.outputPath) continue; // thiếu thông tin video trên máy (đổi máy/xóa dữ liệu) -> để người dùng làm tay
          const rsm = parseUploadedError(item.uploadStatus);
          const n = (entry?.resumeAttempts ?? 0) + 1;
          const res = enqueueUpload(ch, item, { outputPath: entry?.outputPath, title: entry?.title ?? item.url, customTitle: entry?.aiTitle, resume: rsm }, overlaysDir);
          if (res === "enqueued") {
            bumpAttempts(ch.sheetName, item.url, "resumeAttempts");
            emit({ type: "log", message: `[${ch.sheetName}] ↻ TỰ LÀM TIẾP bản nháp ${rsm.videoId} từ bước ${STEP_TEXT[rsm.step] || rsm.step} (lần ${n}/${MAX_ATTEMPTS}): ${entry?.title ?? item.url}` });
            emit({ type: "channel-status", channel: ch.sheetName, status: "làm tiếp bản nháp", url: item.url });
          }
          continue;
        }
        if (action === "skip" && isUploadedError(item.uploadStatus) && (entry?.resumeAttempts ?? 0) >= MAX_ATTEMPTS && !entry?.resumeGaveUpLogged) {
          emit({ type: "log", message: `[${ch.sheetName}] ⛔ đã tự làm tiếp bản nháp ${MAX_ATTEMPTS} lần vẫn lỗi — chờ anh kiểm tra trong Studio rồi bấm "Thử lại": ${entry?.title ?? item.url}` });
          patchEntry(ch.sheetName, item.url, { resumeGaveUpLogged: true });
          continue;
        }
        if (action !== "upload-only" && action !== "upload-wait") continue;
        const res = enqueueUpload(ch, item, { outputPath: entry.outputPath, title: entry.title, customTitle: entry.aiTitle }, overlaysDir);
        if (res === "enqueued") {
          // upload-wait = lỗi hạ tầng lượt trước, không phải lỗi của video này → không tính lượt.
          if (action === "upload-only") bumpAttempts(ch.sheetName, item.url, "uploadAttempts");
          emit({ type: "channel-status", channel: ch.sheetName, status: "thử lại upload", url: item.url });
        } else if (res === "gpm-down") {
          await markUploadWaiting(ch.sheetName, item.rowIndex, gpmDownReason);
          emit({ type: "log", message: `[${ch.sheetName}] hoãn upload lại (${gpmDownReason}): ${entry?.title ?? item.url}` });
        } else {
          emit({ type: "log", message: `[${ch.sheetName}] bỏ qua upload lại (GPM tắt hoặc kênh thiếu profile/giờ đăng): ${entry?.title ?? item.url}` });
        }
      }

      // Việc render bị quota cắt; việc upload-only thì không (Task 7 dùng tiếp).
      const renderWork = planned
        .filter((p) => p.action === "full" || p.action === "render-only")
        .slice(0, remaining);

      if (!renderWork.length) {
        emit({ type: "channel-status", channel: ch.sheetName, status: remaining <= 0 ? "đủ hôm nay" : "hết URL mới" });
        return;
      }

      // Composer: nạp + KIỂM preset MỘT LẦN cho cả kênh, TRƯỚC khi tải video nào (bản vá
      // theo review — I1a). Trước đây việc này nằm trong vòng lặp per-item, SAU khi mỗi video
      // đã tải xong (stage đã là "render"): một tên preset gõ sai làm mất hết lượt tải yt-dlp,
      // băng thông proxy và hạn mức rate-limit của cả renderWork trước khi thất bại lần lượt
      // từng video. Nạp sớm ở đây thì hỏng preset chỉ tốn một lần kiểm, không tốn lượt tải nào
      // — đúng spec "Preset không tồn tại/không có đúng 1 lớp overlay -> bỏ qua KÊNH đó".
      let composerPreset = null;
      if (ch.renderMode === "composer") {
        const preset = loadPreset(config.presetsDir, ch.presetName);
        const check = preset ? validatePreset(preset) : null;
        const msg = !preset
          ? `không đọc được preset "${ch.presetName || "(trống)"}"`
          : !check.ok
            ? `preset "${ch.presetName || "(trống)"}" không hợp lệ: ${check.errors.join("; ")}`
            : null;
        if (msg) {
          emit({ type: "error", channel: ch.sheetName, message: msg });
          emit({ type: "channel-status", channel: ch.sheetName, status: "lỗi preset" });
          // Ghi rõ trạng thái lỗi vào ô Sheet của TỪNG item đã lên kế hoạch, dù CHƯA tải video
          // nào của chúng — giữ tính hiển thị trong Sheet, đúng như trước đây, nhưng không đổi
          // bằng một lượt tải lãng phí mỗi item.
          for (const { item } of renderWork) {
            try {
              await sheetsApi.setUrlStatus(ch.sheetName, item.rowIndex, `${ST.ERR_RENDER} ${msg}`.slice(0, 200));
            } catch { /* ignore */ }
          }
          return;
        }
        composerPreset = preset;
      }

      // Số video dựng cùng lúc: số riêng của kênh (đặt trong form cấu hình kênh) > số chung (cài đặt) > 2.
      // Các kênh chạy lần lượt, nên đây cũng là số ffmpeg chạy cùng lúc của cả app trong lúc dựng kênh này.
      const renderSlots = resolveRenderConcurrency(config.renderConcurrencyFor?.(ch.sheetName), config.renderConcurrency);
      if (renderWork.length > 1) emit({ type: "log", message: `[${ch.sheetName}] Dựng tối đa ${renderSlots} video cùng lúc` });
      const limit = pLimitFn(renderSlots);
      const downloadLimit = pLimitFn(1);
      let firstDownload = true;

      await Promise.all(renderWork.map(({ item, entry, action }) => limit(async () => {
        let stage = "download";
        let dl = null;
        try {
          if (action === "render-only") {
            dl = { filePath: entry.filePath, title: entry.title };
          } else if (ch.videoSource === "local") {
            // Kênh local: item.url = tên file ở cột A. Copy inputs/<file> làm overlay.
            emit({ type: "channel-status", channel: ch.sheetName, status: "đang lấy file", url: item.url });
            dl = copyLocalOverlay(item.url, inputsDir, overlaysDir);
            patchEntry(ch.sheetName, item.url, { stage: "downloaded", filePath: dl.filePath, title: dl.title });
            await sheetsApi.setUrlStatus(ch.sheetName, item.rowIndex, ST.DOWNLOADED);
          } else {
            emit({ type: "channel-status", channel: ch.sheetName, status: "đang tải", url: item.url });
            dl = await downloadLimit(async () => {
              if (!firstDownload) {
                const delay = pickDownloadDelay(config, rand);
                if (delay > 0 && sleep) {
                  emit({ type: "channel-status", channel: ch.sheetName, status: `chờ ${Math.round(delay / 1000)}s trước khi tải`, url: item.url });
                  await sleep(delay);
                }
              }
              firstDownload = false;
              return downloader(item.url, overlaysDir, { proxy, wantDescription: ch.aiTitle === true });
            });
            patchEntry(ch.sheetName, item.url, { stage: "downloaded", filePath: dl.filePath, title: dl.title });
            await sheetsApi.setUrlStatus(ch.sheetName, item.rowIndex, ST.DOWNLOADED);
          }

          // Step AI title + thumbnail: chỉ chạy một lần cho mỗi video (lưu kết quả vào resume để retry không tốn thêm hạn mức).
          let aiTitle = String(entry?.aiTitle || "");
          if (ch.aiTitle === true && aiOptimizer && !entry?.aiDone) {
            emit({ type: "channel-status", channel: ch.sheetName, status: "AI tối ưu title + thumbnail", url: item.url });
            try {
              const r = await aiOptimizer({ channel: ch, title: dl.title, descriptionPath: descOf(dl.filePath), thumbPath: thumbOf(dl.filePath), gpmHost: config.gpmHost, profileId: ch.gpmProfileId });
              aiTitle = String(r?.title || "");
              if (!aiTitle) emit({ type: "log", message: `[${ch.sheetName}] AI bỏ qua (${r?.skipped || "không đổi"}) → dùng title/thumbnail gốc.` });
            } catch (e) {
              emit({ type: "log", message: `[${ch.sheetName}] AI lỗi (${String(e?.message || e).slice(0, 120)}) → dùng title/thumbnail gốc.` });
            }
            patchEntry(ch.sheetName, item.url, { aiDone: true, aiTitle });
          }

          stage = "render";
          const bg = pickRandomBackground(backgrounds, rand);
          const outputPath = path.join(outputDir, `${dl.title}.mp4`);
          const cfg = { ...ch.cfg };
          if (config.videoSpeed != null) cfg.videoSpeed = config.videoSpeed;
          if (ch.renderMode === "chromaKeyAuto" && ch.chromaPalette?.length) {
            try {
              cfg.chromaColor = await detectChroma(dl.filePath, ch.chromaPalette);
            } catch (err) {
              emit({ type: "log", message: `Dò màu thất bại (${ch.sheetName}), dùng chromaColor cố định: ${String(err?.message || err).slice(0, 120)}` });
            }
          }
          if (ch.renderMode === "composer") {
            // Preset đã được nạp + kiểm MỘT LẦN cho cả kênh, trước Promise.all (xem khối
            // composerPreset phía trên) — ở đây chỉ còn việc áp ghi đè theo khe cho item này.
            cfg.preset = applySlotOverrides(composerPreset, ch.slotOverrides);
          }
          emit({ type: "channel-status", channel: ch.sheetName, status: "đang render", url: item.url });
          await renderer({
            overlayFile: dl.filePath, backgroundFile: path.join(backgroundsDir, bg),
            outputPath, renderMode: ch.renderMode, cfg,
            useGPU: config.useGPU, gpuVideoCodec: config.gpuVideoCodec,
            onProgress: (m) => {
              // renderOne đẩy CẢ mọi dòng stderr của ffmpeg qua onProgress, nên phải lọc —
              // nối thẳng là log ngập. Mọi cảnh báo trong codebase đều mở đầu bằng "⚠️".
              if (String(m).startsWith("⚠️")) {
                emit({ type: "log", message: `[${ch.sheetName}] ${m}` });
              }
            },
          });

          await sheetsApi.setUrlStatus(ch.sheetName, item.rowIndex, ST.DONE);
          // stateStore.load/save are synchronous — no await between them, so concurrent
          // pLimit tasks cannot interleave this load-modify-save (no lost increments).
          const s = stateStore.load();
          recordRendered(s, ch.sheetName, today);
          stateStore.save(s);
          patchEntry(ch.sheetName, item.url, { stage: "rendered", outputPath, title: dl.title, aiTitle });
          try { unlink(dl.filePath); } catch { /* ignore */ }
          emit({ type: "video-rendered", channel: ch.sheetName, outputPath, sourceUrl: item.url, title: dl.title });

          // Nếu kênh bật nối video (concatCount > 1): đánh dấu "chờ nối" thay vì upload ngay.
          // Video sẽ được xử lý nối sau khi tất cả video trong lượt render xong.
          const concatCount = ch.concatCount || 0;
          if (concatCount > 1) {
            // Đếm video đang chờ nối để hiện đúng thứ tự (sẽ cập nhật lại sau vòng render)
            await sheetsApi.setUploadStatus(ch.sheetName, item.rowIndex, concatWaitText(1, concatCount));
          } else {
            if (enqueueUpload(ch, item, { outputPath, title: dl.title, customTitle: aiTitle }, overlaysDir) === "gpm-down") {
              await markUploadWaiting(ch.sheetName, item.rowIndex, gpmDownReason);
            }
          }
        } catch (e) {
          // Lấy lý do THẬT: yt-dlp ghi lỗi vào e.stderr, còn e.message thường chỉ là "Command failed..." -> "Unknown error".
          const msg = (stage === "download" ? describeDownloadError(e) : String(e?.message || e)).slice(0, 200);
          const attempts = bumpAttempts(ch.sheetName, item.url, "attempts");
          if (stage === "download") {
            // Tải hỏng: bỏ mọi dấu vết file (mp4 lẫn thumb) để lượt sau tải lại sạch.
            // (.part dở dang do yt-dlp tự nối tiếp, không đụng tới.)
            const rs2 = resumeStore.load();
            const e2 = getEntry(rs2, ch.sheetName, item.url);
            if (e2?.filePath) {
              for (const p of [e2.filePath, thumbOf(e2.filePath)]) {
                try { unlink(p); } catch { /* ignore */ }
              }
            }
            setEntry(rs2, ch.sheetName, item.url, { stage: null, filePath: null });
            resumeStore.save(rs2);
          }
          const prefix = stage === "download" ? ST.ERR_DL : ST.ERR_RENDER;
          const text = attempts >= MAX_ATTEMPTS ? skipText(msg) : `${prefix} ${msg}`;
          try { await sheetsApi.setUrlStatus(ch.sheetName, item.rowIndex, text); } catch { /* ignore */ }
          failedVideos++;
          emit({ type: "error", channel: ch.sheetName, url: item.url, message: msg });
        }
      })));

      // ─── Xử lý nối video (nếu kênh bật concatCount > 1) ───────────────────────
      const concatCount = ch.concatCount || 0;
      if (concatCount > 1) {
        await processConcatForChannel(ch, overlaysDir, outputDir);
      }
    } catch (e) {
      emit({ type: "error", channel: ch.sheetName, message: String(e?.message || e).slice(0, 200) });
    } finally {
      // Không await: việc chụp+gửi chạy nền để runner đi tiếp kênh sau ngay.
      if (uploadQueue) uploadQueue.endChannel(ch.sheetName, { failed: failedVideos });
    }
  }

  async function runNow(sheetName) {
    if (running) {
      emit({ type: "log", message: "Bỏ qua: lượt chạy trước chưa xong" });
      return;
    }
    running = true;
    if (uploadQueue) uploadQueue.beginRun(); // tạm ngưng gửi digest trong lúc chạy
    // gpuBroken (render-core.js) là biến mức MODULE: GPU hỏng ở video đầu tiên của lượt trước
    // sẽ tắt GPU cho toàn bộ phần đời còn lại của tiến trình Electron, kể cả những kênh có
    // preset/cấu hình hoàn toàn đúng ở lượt SAU. resetGpuState() là cơ chế duy nhất khoanh
    // vùng thiệt hại đó — gọi lại ở ĐẦU MỖI LƯỢT để một lần GPU chết không lỗi tận số vĩnh
    // viễn tới cuối phiên làm việc; nếu GPU vẫn hỏng thật thì lượt này lại tự tắt nó y như cũ.
    resetGpuState();
    try {
      const today = todayStr(now());
      // Hỏi GPM MỘT lần cho cả lượt. GPM chết mà cứ enqueue thì mỗi video phải chờ
      // 10 lần thử CDP × 1s rồi mới hỏng — và người dùng nhận N thông báo lỗi giống
      // nhau thay vì một câu "chưa mở GPM".
      gpmDownReason = null;
      if (config.gpmEnabled && checkGpm) {
        try {
          if ((await checkGpm()) === false) gpmDownReason = "chưa kết nối được GPM";
        } catch (e) {
          gpmDownReason = `chưa kết nối được GPM (${String(e?.message || e).slice(0, 120)})`;
        }
        if (gpmDownReason) emit({ type: "error", message: `${gpmDownReason} — video sẽ render bình thường và tự upload ở lượt sau.` });
      }
      let channels = await sheetsApi.readConfigSheet();
      if (sheetName) channels = channels.filter((c) => c.sheetName === sheetName);
      for (const ch of channels) await runChannel(ch, today);
      emit({ type: "done" });
      // Làm mới số liệu kênh SAU khi lượt render đã tính là xong. Lỗi ở đây chỉ
      // ghi log — không được làm lượt chạy trông như thất bại.
      if (refreshStats) {
        try {
          await refreshStats();
        } catch (e) {
          emit({ type: "log", message: `Làm mới số liệu kênh thất bại: ${String(e?.message || e).slice(0, 200)}` });
        }
      }
    } finally {
      running = false;
      // Lượt chạy xong → digest sẽ gửi 1 lần khi hàng đợi upload cũng rỗng.
      if (uploadQueue) uploadQueue.endRun();
    }
  }

  // ─── Đăng lại thủ công ──────────────────────────────────────────────────────
  // Video đã render nhưng upload hỏng (kể cả đã chạm trần 3 lượt -> "bỏ qua:") không có
  // đường nào chạy lại: xoá ô C thì decideAction trả skip, xoá ô B thì phải tải + render
  // lại từ đầu. Hàm này chỉ đẩy lại đúng file đã render vào hàng đợi upload.
  // Spec: docs/superpowers/specs/2026-11-11-retry-upload-thu-cong-design.md
  const RETRY_INTENT = `${ST.WAIT_UPLOAD} đăng lại thủ công`;

  async function retryUploads(sheetName, urls) {
    const name = String(sheetName ?? "").trim();
    const list = [...new Set((Array.isArray(urls) ? urls : [])
      .map((u) => String(u ?? "").trim())
      .filter(Boolean))];
    const fail = (error) => ({ ok: false, queued: 0, skipped: [], error });

    if (!name) return fail("Thiếu tên kênh.");
    if (!list.length) return fail("Không có video nào để đăng lại.");
    if (!uploadQueue) return fail("Chưa có hàng đợi upload.");
    // Một lượt đang chạy có thể vừa nhặt chính URL này qua nhánh upload-only -> enqueue nữa
    // là hai job cho một video.
    if (running) return fail("Đang chạy một lượt — đợi lượt xong rồi bấm lại.");

    let ch;
    try {
      const channels = await sheetsApi.readConfigSheet();
      ch = channels.find((c) => c.sheetName === name);
    } catch (e) {
      return fail(`Không đọc được ⚙config: ${String(e?.message || e).slice(0, 200)}`);
    }
    if (!ch) return fail(`Không thấy kênh "${name}" trong ⚙config.`);
    if (ch.uploadEnabled === false) return fail("Kênh đang tắt upload.");
    if (!(config.gpmEnabled && ch.gpmProfileId && ch.postTimes)) {
      return fail("Kênh thiếu GPM profile / giờ đăng, hoặc GPM đang tắt.");
    }
    // Preflight y như runNow: GPM chết thì báo một câu, đừng enqueue để từng video chờ
    // 10 lần thử CDP rồi mới hỏng.
    if (checkGpm) {
      try {
        if ((await checkGpm()) === false) return fail("Chưa kết nối được GPM — mở GPM rồi bấm lại.");
      } catch (e) {
        return fail(`Chưa kết nối được GPM — ${String(e?.message || e).slice(0, 120)}`);
      }
    }

    let rows = [];
    try {
      rows = await sheetsApi.readChannelUrls(name);
    } catch (e) {
      return fail(`Không đọc được Sheet: ${String(e?.message || e).slice(0, 200)}`);
    }
    const byUrl = new Map(rows.map((r) => [r.url, r]));
    const rs = resumeStore.load();
    const skipped = [];
    const candidates = [];
    for (const url of list) {
      const row = byUrl.get(url);
      if (!row) { skipped.push({ url, reason: "không thấy URL trong Sheet" }); continue; }
      if (String(row.status ?? "").trim() !== ST.DONE) {
        skipped.push({ url, reason: "chưa render xong" });
        continue;
      }
      // Người dùng có thể vừa lên lịch bằng tay, hoặc lượt chạy vừa xong: ghi ⏸ đè lên ✅
      // là biến một video đã đăng thành "chờ" vĩnh viễn.
      if (String(row.uploadStatus ?? "").trim().startsWith("✅")) {
        skipped.push({ url, reason: "đã lên lịch rồi" });
        continue;
      }
      // Video đã lên YouTube (bản nháp) rồi mới lỗi: KHÔNG up lại file (sẽ thành bản trùng).
      // Có ID + lỗi ở bước thumb/lên lịch -> làm tiếp đúng bản nháp đó từ bước lỗi; không thì phải làm tay.
      let resume = null;
      if (isUploadedError(row.uploadStatus)) {
        if (!canResumeDraft(row.uploadStatus)) {
          const p = parseUploadedError(row.uploadStatus);
          skipped.push({ url, reason: !p?.videoId
            ? "video đã lên YouTube nhưng app không có ID bản nháp — xử lý tay trong Studio để tránh up trùng"
            : "video hỏng lúc đang tải file lên — xoá bản nháp trên Studio rồi bấm Làm lại" });
          continue;
        }
        resume = parseUploadedError(row.uploadStatus);
      }
      // Upload còn tiếp tục chạy sau khi runNow() trả về (cờ `running` đã tắt) -> phải hỏi
      // hàng đợi, không thì cùng một video bị enqueue hai lần.
      if (uploadQueue.hasPending?.(name, url)) {
        skipped.push({ url, reason: "đang trong hàng đợi" });
        continue;
      }
      const entry = getEntry(rs, name, url);
      if (!entry?.outputPath) {
        skipped.push({ url, reason: "không có đường dẫn file đã render" });
        continue;
      }
      if (!fileExists(entry.outputPath)) {
        skipped.push({ url, reason: "file đã render không còn trên đĩa" });
        continue;
      }
      candidates.push({ url, row, entry, resume });
    }

    if (!candidates.length) {
      emit({ type: "log", message: `[${name}] không có video nào đăng lại được (${skipped.length} bỏ qua)` });
      return { ok: true, queued: 0, skipped };
    }

    const overlaysDir = path.join(config.channelsRoot, name, "overlays");
    // beginRun xoá cache slot / url đã lên lịch của cả lượt. Thiếu bước này, retry đọc cache
    // cũ (không thấy slot vừa dùng) -> hai video cùng một giờ, hoặc job tự bỏ vì "Sheet báo
    // đã lên lịch".
    uploadQueue.beginRun?.();
    try {
      for (const { url, row, entry, resume } of candidates) {
        // Người dùng chủ động đăng lại -> video phải có lại đủ lượt thử tự động.
        const rs2 = resumeStore.load();
        setEntry(rs2, name, url, { uploadAttempts: 0, resumeAttempts: 0, resumeGaveUpLogged: false });
        resumeStore.save(rs2);
        // Ghi ý định TRƯỚC khi enqueue: tắt app giữa chừng thì lượt sau vẫn thấy ⏸ mà nhặt
        // lại qua nhánh upload-wait (không tính lượt).
        // Làm tiếp bản nháp: GIỮ nguyên trạng thái "❌ đã up … id=…" cho tới khi xong (tắt app giữa chừng vẫn
        // còn ID để làm tiếp; ghi ⏸ là mất ID và lượt sau sẽ up lại file -> bản trùng).
        const intent = resume ? `↻ làm tiếp bản nháp ${resume.videoId} từ bước ${resume.step}` : RETRY_INTENT;
        if (!resume) {
          try { await sheetsApi.setUploadStatus(name, row.rowIndex, RETRY_INTENT); } catch { /* ignore */ }
        }
        emit({ type: "upload-status", channel: name, status: intent, title: entry.title, url });
        uploadQueue.enqueue({
          sheetName: name,
          gpmHost: config.gpmHost,
          profileId: ch.gpmProfileId,
          videoPath: entry.outputPath,
          overlaysDir,
          title: entry.title,
          postTimes: ch.postTimes,
          monetized: !!ch.monetized,
          locale: config.gpmLocale,
          rowIndex: row.rowIndex,
          sourceUrl: url,
          customTitle: String(entry.aiTitle || ""),
          ai: aiOfChannel(ch),
          ...(resume ? { resume: { videoId: resume.videoId, step: resume.step } } : {}),
        });
      }
      // Để tin báo riêng của kênh (ảnh + kết quả) vẫn chạy như một lượt bình thường.
      uploadQueue.endChannel?.(name);
    } finally {
      uploadQueue.endRun?.();
    }
    emit({ type: "log", message: `[${name}] đăng lại thủ công ${candidates.length} video…` });
    return { ok: true, queued: candidates.length, skipped };
  }

  // Nút "Test render": mỗi kênh tải 1 video, cắt ngắn, render, mở lên xem. Không upload,
  // không ghi Sheet, không tính quota — xem sheet/test-render-channel.js.
  // Dùng CHUNG cờ `running` với runNow: hai đường đều nuốt CPU/GPU bằng ffmpeg và đều gọi
  // yt-dlp, chạy chồng nhau là tranh tài nguyên và ăn hai lần rate-limit của YouTube.
  async function testRenderNow(sheetName) {
    if (running) {
      emit({ type: "log", message: "Bỏ qua test render: lượt chạy trước chưa xong" });
      return;
    }
    running = true;
    resetGpuState();
    try {
      let channels = await sheetsApi.readConfigSheet();
      channels = channels.filter((c) => c.enabled);
      if (sheetName) channels = channels.filter((c) => c.sheetName === sheetName);
      let first = true;
      for (const ch of channels) {
        // Rải các lượt tải như luồng thật: bấm "test tất cả" mà nã yt-dlp liên tiếp là
        // tự chuốc bot-check cho đúng những kênh đang muốn xem thử.
        if (!first) {
          const delay = pickDownloadDelay(config, rand);
          if (delay > 0 && sleep) {
            emit({ type: "channel-status", channel: ch.sheetName, status: `test: chờ ${Math.round(delay / 1000)}s trước khi tải` });
            await sleep(delay);
          }
        }
        first = false;
        try {
          await testRenderChannel(ch, {
            config, sheetsApi, downloader, copyLocalOverlay, listLocalInputs, cutClip, renderer,
            openFile, listBackgrounds, ensureDirs, ensureDir, detectChroma, loadPreset, emit, unlink, rand,
            // Tiêm chứ không để test-render-channel.js import ngược lên đây: import vòng
            // hai chiều tuy chạy được (cả hai đều là function declaration nên ESM hoist qua)
            // nhưng đổi một bên sang const arrow là vỡ ngay ở thời điểm nạp module.
            pickBackground: pickRandomBackground,
          });
          emit({ type: "channel-status", channel: ch.sheetName, status: "test xong" });
        } catch (e) {
          // Kênh này hỏng không được kéo theo kênh sau: người dùng bấm "test tất cả" là
          // muốn xem được kênh nào hay kênh nấy.
          emit({ type: "error", channel: ch.sheetName, message: String(e?.message || e).slice(0, 200) });
        }
      }
      emit({ type: "done" });
    } finally {
      running = false;
    }
  }

  function start(intervalMs) {
    stop();
    runNow().catch((e) => emit({ type: "error", message: String(e?.message || e) }));
    timer = setInterval(() => runNow().catch((e) => emit({ type: "error", message: String(e?.message || e) })), intervalMs);
  }
  function stop() { if (timer) { clearInterval(timer); timer = null; } }

  /**
   * Thử lại các video lỗi của một kênh theo yêu cầu của người dùng.
   *  - Lỗi tải/render hoặc "bỏ qua sau N lần": đưa về "làm lại từ đầu" (xóa cột B + số lần thử + file dở) để lượt chạy sau nhặt lại.
   *  - Lỗi upload (cột C ❌, video đã render): chuyển sang retryUploads có sẵn (chỉ upload lại, không tải/render lại).
   * Không tự chạy lượt mới và không động tới video đang chạy/đang upload. Trả { ok, reset, uploads, skipped, error? }.
   * @param {string} sheetName
   * @param {string[]=} urls  rỗng/thiếu = mọi video lỗi của kênh
   */
  async function retryFailed(sheetName, urls) {
    const name = String(sheetName ?? "").trim();
    const fail = (error) => ({ ok: false, reset: 0, uploads: 0, skipped: [], error });
    if (!name) return fail("Thiếu tên kênh.");
    if (running) return fail("Đang chạy một lượt — đợi lượt xong rồi bấm lại.");
    let rows;
    try { rows = await sheetsApi.readChannelUrls(name); }
    catch (e) { return fail(`Không đọc được danh sách video: ${String(e?.message || e).slice(0, 160)}`); }
    const want = Array.isArray(urls) && urls.length ? new Set(urls.map((u) => String(u ?? "").trim()).filter(Boolean)) : null;
    const skipped = [], toReset = [], toUpload = [];
    for (const row of rows) {
      const url = String(row.url ?? "").trim();
      if (!url || (want && !want.has(url))) continue;
      const b = String(row.status ?? "").trim(), c = String(row.uploadStatus ?? "").trim();
      if (c.startsWith("⏳")) { skipped.push({ url, reason: "đang upload" }); continue; }
      if (uploadQueue?.hasPending?.(name, url)) { skipped.push({ url, reason: "đang trong hàng đợi" }); continue; }
      if (b.startsWith(ST.ERR_DL) || b.startsWith(ST.ERR_RENDER) || b.startsWith(ST.SKIP)) toReset.push(row);
      else if (b === ST.DONE && c.startsWith("❌")) toUpload.push(url);
      else if (want) skipped.push({ url, reason: "video này không ở trạng thái lỗi" });
    }
    for (const row of toReset) {
      const rs = resumeStore.load();
      const e = getEntry(rs, name, row.url);
      if (e?.filePath) for (const f of [e.filePath, thumbOf(e.filePath)]) { if (fileExists(f)) { try { unlink(f); } catch { /* file dở: lượt sau tải lại */ } } }
      clearEntry(rs, name, row.url); // xóa attempts/uploadAttempts/AI: làm lại như video mới
      resumeStore.save(rs);
      try { await sheetsApi.setUrlStatus(name, row.rowIndex, ""); } catch { /* ghi lại ở lượt sau */ }
      try { await sheetsApi.setUploadStatus(name, row.rowIndex, ""); } catch { /* ignore */ }
    }
    let uploads = 0;
    if (toUpload.length) {
      const r = await retryUploads(name, toUpload);
      if (r.ok) { uploads = r.queued; skipped.push(...r.skipped); } else skipped.push(...toUpload.map((url) => ({ url, reason: r.error })));
    }
    emit({ type: "log", message: `[${name}] thử lại: ${toReset.length} video làm lại từ đầu, ${uploads} video đăng lại` });
    return { ok: true, reset: toReset.length, uploads, skipped };
  }

  return { runNow, testRenderNow, start, stop, retryUploads, retryFailed, isRunning: () => running, isWatching: () => !!timer };
}
