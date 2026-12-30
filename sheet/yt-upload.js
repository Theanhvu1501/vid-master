// Điều khiển YouTube Studio bằng playwright (gắn vào trình duyệt GPM qua CDP).
// 4 bước: b1 upload video → b2 đợi upload 100% → b3 thay thumb → b4 lên lịch.
//
// SELECTOR gom hết vào SEL bên dưới để dễ sửa khi UI/ngôn ngữ khác.
// Nguồn tham chiếu (đã chạy được): github.com/secondphantom/node-youtube-video-uploader-playwright
// → Hãy đối chiếu với script GPM Automate của bạn (03.auto_change_thumb / 04.auto_schedule)
//   và chỉnh SEL cho khớp UI thật của bạn nếu có chỗ lệch.

import fs from "fs";
import path from "path";
import { clickNextUntil, maxNextClicks, pageIo, walkError, monetizationOffStep } from "./studio-wizard.js";
import { sel, findVisible, findAny, refreshSelectors } from "./ui-selectors.js";

const listText = (s) => [].concat(s || []).join("  |  ") || "(trống)";

// ─────────────────────────────────────────────────────────────
// SELECTOR — KHÔNG sửa ở đây nữa. Admin sửa trên web (Cấu hình → Selector YouTube Studio);
// bộ mặc định đóng gói nằm ở ui-selectors.js. SEL.x trả DANH SÁCH selector dự phòng, đọc lúc dùng.
// ─────────────────────────────────────────────────────────────
export const SEL = new Proxy({}, { get: (_, k) => (typeof k === "string" ? sel(k) : undefined) });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Nghỉ ngẫu nhiên để bớt "máy móc" (nhân-tính-hoá).
function rand(min, max) {
  return Math.floor(min + Math.random() * (max - min));
}
async function humanPause(min = 600, max = 1500) {
  await sleep(rand(min, max));
}

// Di chuột kiểu người tới element trước khi click (đường đi nhiều bước như GPM).
async function humanMouseTo(page, el) {
  try {
    // Cuộn element vào tầm nhìn nếu cần.
    await el.scrollIntoViewIfNeeded();
    const box = await el.boundingBox();
    if (box) {
      // Nhắm 1 điểm ngẫu nhiên trong element (tránh mép, giống người).
      const x = box.x + box.width * (0.3 + Math.random() * 0.4);
      const y = box.y + box.height * (0.3 + Math.random() * 0.4);
      // Di chuột qua nhiều bước (interpolate) thay vì nhảy thẳng.
      await page.mouse.move(x, y, { steps: rand(10, 25) });
      await humanPause(80, 220);
    }
  } catch {
    // Không lấy được toạ độ (element ẩn…) → bỏ qua, click thường vẫn chạy.
  }
}

// Chờ 1 selector xuất hiện rồi click (poll). Trả false + log nếu quá số lần thử.
async function existClick(
  page,
  selector,
  { intervalMs = 500, maxTries = Infinity, label = String(selector), log = () => {}, optional = false } = {},
) {
  let tries = 0;
  let lastErr = null;
  let sawHidden = 0;
  while (tries < maxTries) {
    // selector = danh sách dự phòng: thử lần lượt, lấy phần tử ĐANG HIỆN đầu tiên (bỏ qua bản trùng id bị ẩn/che).
    const hit = await findVisible(page, selector);
    const el = hit.el;
    sawHidden = Math.max(sawHidden, hit.matched);
    if (el) {
      const via = hit.index > 0 ? ` [selector dự phòng #${hit.index + 1}: ${hit.selector}]` : "";
      await humanMouseTo(page, el); // di chuột kiểu người trước
      try {
        await el.click({ timeout: 8000 });
        log(`   ✓ click: ${label}${via}`);
        return true;
      } catch (e) {
        lastErr = e;
        // Bị che/đang animate → click cưỡng bức, rồi click bằng JS. Không để treo 30s rồi văng lỗi.
        try { await el.click({ force: true, timeout: 5000 }); log(`   ✓ click (force): ${label}${via}`); return true; } catch { /* thử JS */ }
        try { await el.evaluate((n) => n.click()); log(`   ✓ click (JS): ${label}${via}`); return true; } catch { /* thử lại vòng sau */ }
      }
    }
    tries++;
    await sleep(intervalMs);
  }
  if (optional && !lastErr) { log(`   – không có ${label} (bình thường)`); return false; }
  log(lastErr
    ? `   ✗ thấy nhưng KHÔNG click được: ${label} (${String(lastErr.message || lastErr).split("\n")[0].slice(0, 120)})`
    : sawHidden
      ? `   ✗ có ${sawHidden} phần tử khớp nhưng đều ĐANG ẨN: ${label}  →  selector: ${listText(selector)}`
      : `   ✗ KHÔNG thấy (sai selector? sửa trên web: Cấu hình → Selector YouTube Studio): ${label}  →  selector: ${listText(selector)}`);
  return false;
}

// Ô nhập: ưu tiên cái đang hiện, không có thì lấy cái có trong DOM (giữ hành vi cũ).
async function findInput(page, selector) {
  return (await findVisible(page, selector)).el || (await findAny(page, selector)).el;
}

// Chờ 1 selector xuất hiện (KHÔNG click). Trả true nếu thấy, false + log nếu quá số lần thử.
async function waitForSelector(page, selector, { intervalMs = 500, maxTries = 40, label = String(selector), log = () => {} } = {}) {
  let tries = 0;
  while (tries < maxTries) {
    if ((await findAny(page, selector)).el) { log(`   ✓ thấy: ${label}`); return true; }
    tries++;
    await sleep(intervalMs);
  }
  log(`   … chờ mãi không thấy: ${label} (${listText(selector)}) — vẫn tiếp tục`);
  return false;
}

// Gõ vào ô contenteditable/input kiểu người (focus → gõ có delay). Trả false + log nếu không thấy.
async function humanType(
  page,
  selector,
  text,
  { intervalMs = 500, maxTries = 60, label = String(selector), log = () => {} } = {},
) {
  let el = null;
  let tries = 0;
  while (!(el = await findInput(page, selector)) && tries < maxTries) {
    tries++;
    await sleep(intervalMs);
  }
  if (!el) {
    log(`   ✗ KHÔNG thấy ô nhập (sai selector?): ${label}  →  selector: ${listText(selector)}`);
    return false;
  }
  await el.click();
  await humanPause(200, 500);
  await page.keyboard.type(String(text), { delay: rand(30, 90) });
  log(`   ✓ nhập "${text}" vào ${label}`);
  return true;
}

// Như humanType nhưng XOÁ dữ liệu cũ trong ô trước khi gõ (Ctrl+A → Delete).
async function clearAndType(
  page,
  selector,
  text,
  { intervalMs = 500, maxTries = 60, label = String(selector), log = () => {} } = {},
) {
  let el = null;
  let tries = 0;
  while (!(el = await findInput(page, selector)) && tries < maxTries) {
    tries++;
    await sleep(intervalMs);
  }
  if (!el) {
    log(`   ✗ KHÔNG thấy ô nhập (sai selector?): ${label}  →  selector: ${listText(selector)}`);
    return false;
  }
  await humanMouseTo(page, el);
  await el.click();
  await humanPause(150, 400);
  // Xoá sạch nội dung có sẵn.
  await page.keyboard.press("Control+A");
  await humanPause(80, 200);
  await page.keyboard.press("Delete");
  await humanPause(120, 300);
  await page.keyboard.type(String(text), { delay: rand(60, 140) });
  log(`   ✓ (xoá cũ) nhập "${text}" vào ${label}`);
  return true;
}

// Nạp file vào input[type=file] qua CDP DOM.setFileInputFiles — truyền ĐƯỜNG DẪN, không truyền
// nội dung → KHÔNG dính giới hạn 50MB của connectOverCDP. Tìm cả trong shadow DOM (pierce).
async function setFileViaCDP(page, cssSelector, filePath) {
  const absPath = path.isAbsolute(filePath) ? filePath : path.resolve(filePath);
  const cdp = await page.context().newCDPSession(page);
  try {
    await cdp.send("DOM.enable");
    await cdp.send("DOM.getDocument", { depth: 0 });
    const { searchId, resultCount } = await cdp.send("DOM.performSearch", {
      query: cssSelector,
      includeUserAgentShadowDOM: true,
    });
    if (!resultCount) {
      await cdp.send("DOM.discardSearchResults", { searchId }).catch(() => {});
      return false;
    }
    const { nodeIds } = await cdp.send("DOM.getSearchResults", { searchId, fromIndex: 0, toIndex: resultCount });
    await cdp.send("DOM.setFileInputFiles", { files: [absPath], nodeId: nodeIds[0] });
    await cdp.send("DOM.discardSearchResults", { searchId }).catch(() => {});
    return true;
  } finally {
    try { await cdp.detach(); } catch { /* ignore */ }
  }
}

// Nạp file: ưu tiên CDP theo path (chịu được file lớn); fallback click nút mở hộp thoại (file nhỏ).
// Trả về true nếu nạp được, false + log nếu không.
async function setFile(page, { inputSelector, triggerSelector, filePath, label, log = () => {} }) {
  // Cách 1: CDP DOM.setFileInputFiles theo path — không lo file >50MB, tìm được cả trong shadow DOM.
  // inputSelector là danh sách dự phòng (có thể rỗng = không dùng cách này).
  for (const one of [].concat(inputSelector || [])) {
    try {
      if (await setFileViaCDP(page, one, filePath)) {
        log(`   ✓ nạp ${label} qua CDP path (${one})`);
        return true;
      }
      log(`   … không thấy input (${one}) qua CDP`);
    } catch (e) {
      log(`   … CDP nạp file lỗi (${one}: ${e.message})`);
    }
  }
  // Cách 2: click nút → bắt filechooser (chỉ hợp file nhỏ <50MB, vd thumbnail).
  if ([].concat(triggerSelector || []).length) {
    log(`   … thử nút mở hộp thoại chọn file: ${label}`);
    const chooserPromise = page.waitForEvent("filechooser", { timeout: 15000 }).catch(() => null);
    const clicked = await existClick(page, triggerSelector, { maxTries: 30, label, log });
    if (!clicked) return false;
    const chooser = await chooserPromise;
    if (!chooser) {
      log(`   ✗ click được nhưng hộp thoại chọn file không mở: ${label}`);
      return false;
    }
    await chooser.setFiles(filePath);
    log(`   ✓ nạp ${label} qua hộp thoại`);
    return true;
  }
  return false;
}

// b2: đợi upload đạt 100% (hoặc chuyển sang trạng thái xử lý → coi như xong upload).
// KHÔNG có trần tổng: upload chậm mà vẫn nhích % thì chạy tới khi xong. Chỉ dừng khi
// % đứng quá lâu (mạng/proxy chết) hoặc chưa từng thấy % nào (upload không khởi động được).
// Lỗi ở đây đi theo đường cũ: bản nháp đã tồn tại trên YouTube nên queue không retry.
export async function waitUploadComplete(
  page,
  { intervalMs = 2000, stallMs = 20 * 60 * 1000, startTimeoutMs = 10 * 60 * 1000 } = {},
) {
  const start = Date.now();
  let sawProgress = false;
  let lastPct = null;
  let lastChangeAt = start;
  let lastText = null; // dòng trạng thái Studio hiện gần nhất, để lỗi nói rõ đang kẹt ở đâu
  while (true) {
    const el = (await findAny(page, SEL.uploadProgressLabel)).el;
    if (el) {
      const txt = (await el.innerText().catch(() => "")) || "";
      const m = txt.match(/(\d+)\s*%/);
      lastText = txt.replace(/\s+/g, " ").trim().slice(0, 120);
      if (m) {
        const pct = Number(m[1]);
        if (pct >= 100) return; // đã 100%
        if (!sawProgress) {
          sawProgress = true;
          lastPct = pct;
          lastChangeAt = Date.now();
        } else if (pct !== lastPct) {
          lastPct = pct; // vẫn đang nhích → dời mốc "đứng tiến độ"
          lastChangeAt = Date.now();
        }
      } else if (sawProgress) {
        return; // label còn nhưng không còn % → đã xong upload, sang xử lý
      }
    }
    const now = Date.now();
    if (sawProgress && now - lastChangeAt > stallMs) {
      throw new Error(
        `Upload đứng ở ${lastPct}% quá ${Math.round(stallMs / 60000)} phút — dừng để queue chạy tiếp (kiểm tra mạng/proxy GPM).`,
      );
    }
    if (!sawProgress && now - start > startTimeoutMs) {
      throw new Error(
        `Không thấy tiến độ upload sau ${Math.round(startTimeoutMs / 60000)} phút — kiểm tra dialog Studio / file / mạng.`
          + (lastText === null ? " (Studio không hiện dòng trạng thái upload nào.)" : ` (Studio đang hiện: "${lastText}")`),
      );
    }
    await sleep(intervalMs);
  }
}

// Định dạng ngày/giờ theo locale để điền vào picker (text phải khớp ngôn ngữ UI).
function formatScheduleForPicker(scheduleISO, locale) {
  const m = String(scheduleISO).match(
    /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/,
  );
  if (!m) throw new Error(`scheduleISO không hợp lệ: ${scheduleISO}`);
  const d = new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], 0, 0);
  if (d <= new Date()) throw new Error("Giờ lịch phải ở tương lai.");
  const dateStr = new Intl.DateTimeFormat(locale, {
    dateStyle: "medium",
  }).format(d);
  const timeStr = new Intl.DateTimeFormat(locale, {
    timeStyle: "short",
  }).format(d);
  return { dateStr, timeStr };
}

/**
 * Upload 1 video rồi thay thumbnail + lên lịch (serial, trọn vẹn 1 video).
 * @param {object} args
 * @param {import('playwright-core').Page} args.page - page từ trình duyệt GPM (CDP).
 * @param {string} args.videoPath - đường dẫn file video.
 * @param {string} args.title - tiêu đề.
 * @param {string} [args.description] - mô tả.
 * @param {string} [args.thumbnailPath] - đường dẫn file thumbnail.
 * @param {string} args.scheduleISO - giờ lịch "YYYY-MM-DDTHH:MM:00" (từ schedule-slots).
 * @param {string} [args.locale="vi"] - ngôn ngữ UI YouTube (để định dạng ngày/giờ picker).
 * @param {(msg:string)=>void} [args.log] - callback log.
 */
// Các bước có thể làm tiếp trên bản nháp đã có (không cần up lại file).
export const STEP_LABEL = { b1: "nạp file video", b2: "đợi upload xong", b3: "thay thumbnail", b4: "lên lịch", b5: "bấm Xong" };
/** Bước nào làm tiếp được bằng cách mở lại bản nháp: từ thay thumb trở đi (b2 hỏng = file chưa lên đủ). */
export const canResumeFrom = (step) => step === "b3" || step === "b4" || step === "b5";

// Gắn bước đang làm + ID video vào lỗi để hàng đợi ghi rõ "lỗi ở bước nào" và làm tiếp đúng bước đó.
function tagError(e, st) {
  const err = e instanceof Error ? e : new Error(String(e));
  if (!err.step) err.step = st.step;
  if (!err.videoId && st.videoId) err.videoId = st.videoId;
  return err;
}

/** Đọc ID video (11 ký tự) từ link youtu.be / watch?v= đang hiện trong hộp thoại. Không thấy -> "". */
export function videoIdFromUrl(u) {
  const m = String(u || "").match(/(?:youtu\.be\/|[?&]v=|\/video\/)([\w-]{11})(?![\w-])/);
  return m ? m[1] : "";
}
async function readVideoId(page, { tries = 20, intervalMs = 1500 } = {}) {
  for (let i = 0; i < tries; i++) {
    const href = await page.evaluate(() => {
      const a = [...document.querySelectorAll('a[href*="youtu.be/"], a[href*="watch?v="]')].find((x) => x.offsetParent !== null);
      return a ? a.href : "";
    }).catch(() => "");
    const id = videoIdFromUrl(href);
    if (id) return id;
    await sleep(intervalMs);
  }
  return "";
}

// Lấy cấu hình selector mới nhất trước khi thao tác (không bao giờ ném lỗi; lỗi thì dùng bản đã lưu / mặc định).
async function loadSelectors(log) {
  const info = await refreshSelectors();
  log(`Selector: ${info.source === "server" ? `cấu hình web phiên bản ${info.version}` : info.source === "cache" ? `bản đã lưu trên máy (phiên bản ${info.version})` : "bộ mặc định của app"}`);
}

export async function uploadAndSchedule(args) {
  const st = { step: "b1", videoId: "" };
  await loadSelectors(args?.log || (() => {}));
  try { return await uploadInner(args, st); }
  catch (e) { throw tagError(e, st); }
}

async function uploadInner({
  page,
  videoPath,
  title,
  description,
  thumbnailPath,
  scheduleISO,
  locale = "vi",
  monetized = false, // kênh đã bật kiếm tiền (BKT): hộp thoại có thêm bước
  customTitle = "", // tiêu đề riêng (vd AI viết); rỗng = giữ tiêu đề YouTube tự điền theo tên file
  log = () => {},
  onUploaded = () => {}, // gọi khi video đã bắt đầu upload (để queue biết KHÔNG retry — tránh trùng)
  onStep = () => {},     // gọi ở mỗi mốc (để ghi ngược trạng thái vào Sheet)
}, st) {
  // Kiểm tra tham số đầu vào bắt buộc.
  if (!page) throw new Error("Thiếu page (trình duyệt GPM).");
  if (!videoPath) throw new Error("Thiếu videoPath.");
  if (!scheduleISO) throw new Error("Thiếu scheduleISO.");

  // Kiểm tra file tồn tại (để phân biệt lỗi "sai path" với lỗi "sai SEL").
  if (!fs.existsSync(videoPath)) throw new Error(`SAI PATH: file video không tồn tại: ${videoPath}`);
  if (thumbnailPath && !fs.existsSync(thumbnailPath)) {
    log(`⚠ SAI PATH: file thumbnail không tồn tại: ${thumbnailPath} → sẽ bỏ qua bước thumb.`);
    thumbnailPath = null;
  }
  log(`Paths OK → video: ${videoPath}`);
  log(`          thumb: ${thumbnailPath || "(không có)"} | lịch: ${scheduleISO}`);

  // ══════════════════════════════════════════════════════════
  // b1: UPLOAD VIDEO
  // ══════════════════════════════════════════════════════════
  log("b1: mở Studio và bắt đầu upload…");
  // Mở trang YouTube Studio (dùng phiên đã login sẵn của profile GPM).
  await page.goto("https://studio.youtube.com", {
    waitUntil: "domcontentloaded",
    timeout: 60_000,
  });
  await humanPause(800, 1600);
  // Bấm nút "Tạo" (góc trên phải). Nếu không thấy → sai selector hoặc chưa login.
  if (!(await existClick(page, SEL.createIcon, { maxTries: 60, label: "nút Tạo", log })))
    throw new Error("Không thấy nút Tạo — kiểm tra selector 'createIcon' trên web (Cấu hình → Selector YouTube Studio) hoặc chưa login GPM.");
  await humanPause(1000, 1800);
  // Trong menu vừa mở, chọn "Tải video lên".
  await existClick(page, SEL.uploadMenuItem, { maxTries: 30, label: "menu Tải video lên", log });
  // Đợi hộp thoại upload hiện ra (đừng nạp file quá sớm khi dialog chưa dựng xong).
  log("b1: đợi hộp thoại upload hiện…");
  await waitForSelector(page, SEL.videoFileInput, { maxTries: 40, log, label: "input file video" });
  await humanPause(1500, 2800);
  // Nạp file video: ưu tiên input[type=file] ẩn, fallback nút chọn file.
  const okVideo = await setFile(page, {
    inputSelector: SEL.videoFileInput,
    triggerSelector: SEL.selectFilesButton,
    filePath: videoPath,
    label: "video",
    log,
  });
  if (!okVideo) throw new Error("Không nạp được file video — kiểm tra selector 'videoFileInput' / 'selectFilesButton' trên web.");
  log("b1: đã nạp file video.");
  onUploaded(); // video đã lên YouTube (bản nháp) → từ đây lỗi thì KHÔNG retry để tránh trùng
  st.step = "b2";
  await onStep("b1: đã tải file video");
  // Ghi lại ID video để lỗi ở bước sau còn mở lại đúng bản nháp mà làm tiếp (không up lại).
  st.videoId = await readVideoId(page, { tries: 10 });
  log(st.videoId ? `b1: ID video = ${st.videoId}` : "b1: chưa đọc được ID video, sẽ thử lại sau khi upload xong");
  await humanPause(2000, 3200);

  // ══════════════════════════════════════════════════════════
  // b2: ĐỢI UPLOAD 100%
  // (bắt buộc trước khi thay thumb — nút thumbnail chỉ sẵn sàng khi upload xong)
  // ══════════════════════════════════════════════════════════
  log("b2: đợi upload đạt 100%…");
  await waitUploadComplete(page);
  log("b2: upload xong.");
  if (!st.videoId) { st.videoId = await readVideoId(page, { tries: 10 }); if (st.videoId) log(`b2: ID video = ${st.videoId}`); }
  st.step = "b3";
  await onStep("b2: upload xong");

  // Tiêu đề: YouTube tự điền = tên file. Chỉ gõ đè khi có tiêu đề riêng (vd do AI viết) khác tên file.
  // Lỗi ở bước này KHÔNG được làm hỏng upload: video đã lên rồi, cùng lắm giữ tiêu đề mặc định.
  if (customTitle) {
    try {
      const okTitle = await clearAndType(page, SEL.title, customTitle, { log, label: "ô tiêu đề", maxTries: 20 });
      if (!okTitle) log("⚠ Không đặt được tiêu đề riêng → giữ tiêu đề mặc định của YouTube.");
      else await onStep("đã đặt tiêu đề");
    } catch (e) { log(`⚠ Lỗi khi đặt tiêu đề (${String(e?.message || e).slice(0, 100)}) → giữ tiêu đề mặc định.`); }
  }
  // Điền mô tả nếu có.
  // if (description) {
  //   await humanPause();
  //   await humanType(page, SEL.description, description);
  // }

  return await finishSteps({ page, thumbnailPath, scheduleISO, locale, monetized, log, onStep }, st);
}

// b3 → b4 → Xong: dùng chung cho upload mới và cho "làm tiếp bản nháp" (resumeDraft).
async function finishSteps({ page, thumbnailPath, scheduleISO, locale = "vi", monetized = false, log = () => {}, onStep = () => {}, skipThumb = false }, st) {
  // ══════════════════════════════════════════════════════════
  // b3: THAY THUMBNAIL
  // ══════════════════════════════════════════════════════════
  st.step = "b3";
  // Kết quả thumbnail trả về cho hàng đợi: lỗi thumb không làm hỏng video, nhưng phải báo ra trạng thái (trước đây bị ✅ che mất).
  let thumb = skipThumb ? "skipped" : thumbnailPath ? "failed" : "none";
  if (thumbnailPath && !skipThumb) {
    log("b3: thay thumbnail…");
    await humanPause();
    // Nạp ảnh thumbnail: thử input ẩn của thumbnail, fallback nút thêm ảnh.
    // Lỗi thumbnail KHÔNG được làm hỏng cả video (bản nháp đã lên) → cảnh báo rồi đi tiếp lên lịch.
    let okThumb = false;
    try {
      okThumb = await setFile(page, {
        inputSelector: SEL.thumbnailFileInput, // để trống nếu chưa biết → dùng nút bên dưới
        triggerSelector: SEL.addThumbnail,
        filePath: thumbnailPath,
        label: "thumbnail",
        log,
      });
    } catch (e) {
      log(`⚠ b3: lỗi khi nạp thumbnail (${String(e?.message || e).split("\n")[0].slice(0, 120)})`);
    }
    if (!okThumb) {
      log("⚠ b3: KHÔNG đặt được thumbnail — vẫn lên lịch tiếp, cần thay thumbnail tay cho video này.");
      await onStep("⚠ b3: chưa thay được thumbnail (cần thay tay)");
    } else {
      // Đợi ảnh thumbnail upload xong rồi mới qua bước sau (tránh click khi chưa xong).
      log("b3: đã chọn ảnh, đợi thumbnail upload xong…");
      await humanPause(5000, 8000);
      log("b3: xong thumbnail.");
      thumb = "ok";
      await onStep("b3: đã thay thumbnail");
    }
  }

  // ══════════════════════════════════════════════════════════
  // b4: LÊN LỊCH
  // ══════════════════════════════════════════════════════════
  st.step = "b4";
  log(`b4: lên lịch ${scheduleISO}…`);
  await humanPause();
  // Tới bước "Hiển thị" (Visibility) — nơi có tuỳ chọn lên lịch.
  // Kênh thường: nhảy thẳng bằng thanh bước. Kênh BKT: có thêm bước Kiếm tiền nên nhảy thẳng thường không
  // được, hoặc bị chặn nếu chưa qua bước đó → đi từng bước bằng Next cho tới khi thấy ô "Lên lịch".
  const io = pageIo(page);
  const atVisibility = async () => io.visible(SEL.scheduleRadio);
  // Kênh thường: thử nhảy thẳng. Không tới được (kênh thực ra đã BKT nhưng cờ "Kênh BKT" đang tắt, hoặc
  // bước Kiếm tiền chặn nhảy) -> tự đi từng bước bằng Next; gặp bước Kiếm tiền thì đặt = Tắt. Không phụ thuộc cờ nữa.
  if (!monetized) {
    await existClick(page, SEL.stepReview, { maxTries: 20, label: "bước Hiển thị", log });
    for (let i = 0; i < 6 && !(await atVisibility()); i++) await sleep(500);
  }
  if (!(await atVisibility())) {
    log(monetized
      ? "b4: kênh BKT — đi qua từng bước bằng Next (bước Kiếm tiền đặt = Tắt)…"
      : "b4: không nhảy thẳng được tới bước Hiển thị (có thể kênh có bước Kiếm tiền) — đi từng bước bằng Next…");
    const w = await clickNextUntil(io, {
      isTarget: atVisibility, maxSteps: maxNextClicks({ monetized: true }), label: "bước Hiển thị", log,
      beforeNext: monetizationOffStep(page, { log }),
    });
    log(`b4: ${w.clicks} lần Next, các bước: ${w.steps.join(" → ") || "(không rõ)"}`);
    if (!w.reached) throw new Error(walkError(w, "bước Hiển thị", { monetized }));
  }
  await humanPause(1000, 1800);
  // Chỉ lấy GIỜ (bỏ nhập ngày theo yêu cầu — ngày để mặc định của YouTube).
  const { timeStr } = formatScheduleForPicker(scheduleISO, locale);
  log(`b4: chỉ đặt GIỜ="${timeStr}" (ngày để mặc định của YouTube).`);
  // Mở/chọn khối "Lên lịch".
  if (!(await existClick(page, SEL.scheduleRadio, { maxTries: 30, label: "ô Lên lịch", log })))
    throw new Error("Không thấy ô Lên lịch ở bước Hiển thị.");
  await humanPause(1000, 1800);
  // Nhập GIỜ — XOÁ dữ liệu cũ trước rồi mới gõ.
  if (!(await clearAndType(page, SEL.timePickerInput, timeStr, { label: "ô giờ", log })))
    throw new Error("Không thấy ô nhập giờ lịch.");
  await humanPause(400, 900);
  await page.keyboard.press("Enter");
  log("b4: đã đặt giờ.");
  await onStep("b4: đã đặt giờ lịch");

  // --- NHẬP NGÀY: đang TẮT theo yêu cầu. Bật lại nếu cần đặt ngày cụ thể: ---
  // const { dateStr } = formatScheduleForPicker(scheduleISO, locale);
  // await existClick(page, SEL.datepickerTrigger, { maxTries: 30, label: "mở lịch ngày", log });
  // await clearAndType(page, SEL.datePickerInput, dateStr, { label: "ô ngày", log });
  // await page.keyboard.press("Enter");

  // ══════════════════════════════════════════════════════════
  // HOÀN TẤT — bấm Xong + đóng các hộp thoại có thể hiện
  // ══════════════════════════════════════════════════════════
  st.step = "b5";
  await humanPause();
  // Bấm "Xong" để lưu.
  if (!(await existClick(page, SEL.doneButton, { maxTries: 60, label: "nút Xong", log })))
    throw new Error("Không thấy nút Xong để lưu lịch.");
  // Nếu hiện hộp thoại cảnh báo tiền-kiểm → bấm nút xác nhận (không phải lúc nào cũng có).
  await existClick(page, SEL.prechecksWarningPrimary, {
    intervalMs: 1000,
    maxTries: 10,
    label: "dialog cảnh báo",
    log,
    optional: true,
  });
  // Nếu hiện hộp thoại "video vẫn đang xử lý" → đóng (chờ tối đa ~60s).
  await existClick(page, SEL.stillProcessingClose, {
    intervalMs: 1000,
    maxTries: 60,
    label: "dialog đang xử lý",
    log,
    optional: true,
  });
  log("✅ Xong video này.");
  return { ok: true, thumb };
}

// ══════════════════════════════════════════════════════════
// LÀM TIẾP BẢN NHÁP — video đã lên YouTube nhưng hỏng ở bước thumb/lên lịch.
// Mở lại đúng bản nháp theo ID rồi chạy tiếp từ bước lỗi; KHÔNG nạp lại file video (không tạo bản trùng).
// ══════════════════════════════════════════════════════════
async function openDraftDialog(page, videoId, log) {
  const dialogOpen = async () => {
    return !!(await findVisible(page, SEL.draftDialogOpen)).el;
  };
  // Cách 1: trang Nội dung -> bấm vào tiêu đề bản nháp (Studio mở lại đúng hộp thoại upload nhiều bước).
  await page.goto("https://studio.youtube.com", { waitUntil: "domcontentloaded", timeout: 60_000 });
  await humanPause(1500, 2500);
  if (await existClick(page, SEL.contentMenu, { maxTries: 40, label: "menu Nội dung", log })) {
    await humanPause(2000, 3000);
    const link = `a#video-title[href*="/video/${videoId}/"]`;
    if (await existClick(page, link, { maxTries: 30, label: `bản nháp ${videoId}`, log })) {
      for (let i = 0; i < 30 && !(await dialogOpen()); i++) await sleep(500);
      if (await dialogOpen()) return;
    }
  }
  // Cách 2: mở thẳng trang sửa của video.
  log(`… không mở được bản nháp từ trang Nội dung, thử mở thẳng /video/${videoId}/edit`);
  await page.goto(`https://studio.youtube.com/video/${videoId}/edit`, { waitUntil: "domcontentloaded", timeout: 60_000 });
  for (let i = 0; i < 40 && !(await dialogOpen()); i++) await sleep(500);
  if (!(await dialogOpen())) throw new Error(`Không mở được hộp thoại của bản nháp ${videoId} (bản nháp có thể đã bị xoá hoặc đã lên lịch).`);
}

/**
 * Làm tiếp một video đã up (bản nháp) từ bước bị lỗi.
 * @param {{page, videoId:string, fromStep:"b3"|"b4"|"b5", thumbnailPath?, scheduleISO, locale?, monetized?, log?, onStep?}} args
 */
export async function resumeDraft({ page, videoId, fromStep = "b4", thumbnailPath, scheduleISO, locale = "vi", monetized = false, log = () => {}, onStep = () => {} }) {
  const st = { step: fromStep, videoId };
  await loadSelectors(log);
  try {
    if (!page) throw new Error("Thiếu page (trình duyệt GPM).");
    if (!videoId) throw new Error("Thiếu ID video của bản nháp.");
    if (!scheduleISO) throw new Error("Thiếu scheduleISO.");
    if (thumbnailPath && !fs.existsSync(thumbnailPath)) thumbnailPath = null;
    log(`↻ Làm tiếp bản nháp ${videoId} từ bước ${STEP_LABEL[fromStep] || fromStep} (không up lại file)…`);
    await openDraftDialog(page, videoId, log);
    await onStep(`↻ đã mở bản nháp ${videoId}`);
    await humanPause(1500, 2500);
    return await finishSteps({ page, thumbnailPath, scheduleISO, locale, monetized, log, onStep, skipThumb: fromStep !== "b3" }, st);
  } catch (e) { throw tagError(e, st); }
}
