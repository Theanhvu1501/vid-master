// Đi qua các bước của hộp thoại chỉnh sửa video trong YouTube Studio:
//   kênh thường:  Chi tiết -> Yếu tố video -> Kiểm tra -> Chế độ hiển thị
//   kênh BKT:     Chi tiết -> KIẾM TIỀN -> Yếu tố video -> Kiểm tra -> Chế độ hiển thị
// Kênh đã bật kiếm tiền (BKT) có thêm bước, nên bấm "Next" một số lần cố định (đúng cho kênh thường) sẽ
// kẹt giữa chừng ở kênh BKT.
//
// Thay vì đếm số lần bấm, bấm Next lặp lại cho tới khi THẤY dấu hiệu của bước đích, có trần số lần để không
// lặp vô hạn. Mỗi bước đi qua được ghi log, và nếu Next bị khoá (bước bắt buộc điền, vd bảng đánh giá phù hợp
// với nhà quảng cáo) thì dừng ngay với thông báo rõ ràng thay vì treo tới hết thời gian chờ.
//
// LƯU Ý: các selector ở đây chưa được kiểm chứng trên một kênh BKT thật.

import { sel, findVisible, findAny } from "./ui-selectors.js";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Selector lấy từ cấu hình (admin sửa trên web), là DANH SÁCH theo thứ tự ưu tiên. Đọc lúc dùng để luôn là bản mới nhất.
const nextSel = () => sel("nextButton");

/**
 * Bấm Next cho tới khi `isTarget()` trả true.
 * @param {object} io  { click(sel), visible(sel), enabled(sel), step(): Promise<string>, wait(ms) }
 * @param {object} o   { isTarget, maxSteps, label, log, pause, enableTries }
 * @returns {Promise<{ reached: boolean, clicks: number, steps: string[], reason: ""|"max"|"no-next"|"disabled" }>}
 */
export async function clickNextUntil(io, { isTarget, maxSteps = 8, log = () => {}, label = "bước đích", pause = 1200, enableTries = 5, beforeNext = null, onBlocked = null } = {}) {
  const steps = [];
  let clicks = 0;
  const fail = (reason, msg) => { log(`⚠️ ${msg} — các bước đã qua: ${steps.join(" → ") || "(không rõ)"}`); return { reached: false, clicks, steps, reason }; };

  for (;;) {
    if (await isTarget()) return { reached: true, clicks, steps, reason: "" };
    if (clicks >= maxSteps) return fail("max", `đã bấm Next ${clicks} lần mà chưa tới ${label}`);
    if (!(await io.visible(nextSel()))) return fail("no-next", `không còn nút Next trước khi tới ${label}`);
    // Việc cần làm ở bước hiện tại trước khi Next (vd kênh BKT: đặt Kiếm tiền = Tắt). Lỗi ở đây chỉ ghi log.
    if (beforeNext) { try { await beforeNext(); } catch (e) { log(`⚠️ ${String(e?.message || e).slice(0, 160)}`); } }

    // Next có thể khoá ngắn lúc bước vừa tải: chờ một chút trước khi kết luận là bị khoá thật.
    let ready = await io.enabled(nextSel());
    for (let i = 0; !ready && i < enableTries; i++) { await io.wait(800); ready = await io.enabled(nextSel()); }
    // Next bị khoá: cho bên gọi gỡ (vd đặt Kiếm tiền = Tắt ở kênh có bước Kiếm tiền) rồi kiểm lại.
    if (!ready && onBlocked) {
      try { await onBlocked(); } catch (e) { log(`⚠️ ${String(e?.message || e).slice(0, 160)}`); }
      for (let i = 0; !ready && i <= enableTries; i++) { ready = await io.enabled(nextSel()); if (!ready) await io.wait(800); }
    }
    if (!ready) return fail("disabled", `nút Next đang bị khoá, không qua được bước hiện tại để tới ${label}`);

    let name = "";
    try { name = await io.step(); } catch { /* không đọc được tên bước thì thôi */ }
    steps.push(name || `bước ${clicks + 1}`);
    await io.click(nextSel());
    clicks++;
    await io.wait(pause);
  }
}

/** Số lần Next TỐI ĐA cho phép: kênh BKT có thêm bước Kiếm tiền (và đôi khi bước phụ) nên được nhiều hơn. */
export function maxNextClicks({ monetized = false } = {}) {
  return monetized ? 8 : 5;
}

/** Thông báo lỗi cho người dùng khi không tới được bước đích. */
export function walkError(res, label, { monetized = false } = {}) {
  const where = res.steps.length ? ` (đã qua: ${res.steps.join(" → ")})` : "";
  const kind = monetized ? "kênh BKT" : "kênh thường";
  if (res.reason === "disabled") {
    return `không tới được ${label}: nút Next bị khoá${where}. ` +
      (monetized
        ? 'Kênh BKT bị khoá ở bước Kiếm tiền (app đã thử đặt Kiếm tiền = Tắt nhưng không được) — kiểm tra log "Kiếm tiền" và làm tay bước đó cho video này.'
        : "Bước hiện tại có thể bắt buộc điền thông tin; nếu kênh đã bật kiếm tiền, hãy bật \"Kênh BKT\" trong Sheet.");
  }
  if (res.reason === "no-next") return `không tới được ${label}: hết nút Next${where} (${kind})`;
  return `không tới được ${label} sau ${res.clicks} lần bấm Next${where} (${kind})` +
    (monetized ? "" : '; nếu kênh đã bật kiếm tiền (có thêm bước) hãy bật "Kênh BKT" trong Sheet');
}

// Bước Kiếm tiền của kênh BKT. Selector lấy từ cấu hình (mỗi khóa là danh sách dự phòng), đọc lúc dùng.
export const MONETIZATION = {
  get host() { return sel("monetizationHost"); },
  get triggers() { return sel("monetizationTrigger"); },
  get off() { return sel("monetizationOff"); },
  get save() { return sel("monetizationSave"); },
  get cancel() { return sel("monetizationCancel"); },
};

/** Đọc chữ hiện trên ô Kiếm tiền -> "off" | "on" | "" (không rõ). */
export function monetizationState(text) {
  const t = ` ${String(text || "").replace(/\s+/g, " ").trim()} `;
  const off = /\s(Tắt|Off)\s/i.test(t), on = /\s(Bật|On)\s/i.test(t);
  return off && !on ? "off" : on && !off ? "on" : "";
}

/**
 * Trả về hàm `beforeNext` cho clickNextUntil: khi đang ở bước Kiếm tiền thì đặt Kiếm tiền = TẮT
 * (giống người dùng làm tay ở kênh BKT; bật lại sau khi đã thay thumb + lên lịch). Chỉ làm một lần.
 * Không ở bước Kiếm tiền -> không làm gì. Không đặt được -> chỉ log (Next sẽ báo khoá nếu thật sự bị chặn).
 */
export function monetizationOffStep(page, { log = () => {}, delay = sleep } = {}) {
  let done = false;
  const visible = async (list) => (await findVisible(page, list)).el;
  // ytcp-button khoá bằng thuộc tính disabled / aria-disabled="true" (bấm vào không có tác dụng gì).
  const usable = async (e) => !!e && (await e.evaluate((n) => !(n.hasAttribute("disabled") || n.getAttribute("aria-disabled") === "true")).catch(() => false));
  // Radio "Tắt" có trong DOM kể cả khi hộp chọn đang đóng -> đọc thẳng trạng thái, không cần mở hộp.
  const offChecked = async () => {
    const r = (await findAny(page, MONETIZATION.off)).el;
    return !!r && (await r.evaluate((n) => n.getAttribute("aria-checked") === "true" || n.hasAttribute("checked")).catch(() => false));
  };
  const dialogOpen = async () => !!(await visible(MONETIZATION.off));
  // Đóng hộp chọn: "Xong" nếu bấm được (có thay đổi), không thì "Hủy", cuối cùng Esc.
  // Hộp còn mở thì nó đè lên nút Next -> bấm Next treo (lỗi "waiting for locator('#next-button')").
  const closeDialog = async () => {
    for (let i = 0; i < 3 && (await dialogOpen()); i++) {
      const save = await visible(MONETIZATION.save);
      if (save && (await usable(save))) await save.click();
      else {
        const cancel = await visible(MONETIZATION.cancel);
        if (cancel) await cancel.click(); else await page.keyboard.press("Escape");
      }
      for (let j = 0; j < 6 && (await dialogOpen()); j++) await delay(400);
    }
    if (await dialogOpen()) { await page.keyboard.press("Escape"); await delay(500); }
    if (await dialogOpen()) throw new Error("Kiếm tiền: không đóng được hộp chọn Bật/Tắt");
  };

  return async function beforeNext() {
    if (await dialogOpen()) await closeDialog(); // luôn dọn hộp chọn còn mở trước khi bấm Next
    if (done) return;
    const host = await visible(MONETIZATION.host);
    if (!host) return; // không ở bước Kiếm tiền
    if (await offChecked()) { done = true; log("   ✓ Kiếm tiền đang là Tắt (giữ nguyên)"); return; }

    log("   … bước Kiếm tiền: đặt Kiếm tiền = Tắt");
    const trig = await visible(MONETIZATION.triggers);
    await (trig || host).click();
    for (let i = 0; i < 10 && !(await dialogOpen()); i++) await delay(500);
    if (!(await dialogOpen())) throw new Error("Kiếm tiền: bấm ô Kiếm tiền nhưng không thấy hộp chọn Bật/Tắt");

    const off = await visible(MONETIZATION.off);
    if (!(await offChecked())) await off.click();
    await delay(600);
    await closeDialog();
    done = true;
    log((await offChecked()) ? "   ✓ đã đặt Kiếm tiền = Tắt" : "   ⚠️ đã thử đặt Kiếm tiền = Tắt nhưng chưa chắc đã lưu");
    await delay(800);
  };
}

/** Tạo `io` từ một Playwright page (tách ra để phần logic ở trên test được mà không cần trình duyệt). */
// sel ở đây là MỘT selector hoặc DANH SÁCH selector dự phòng (lấy cái đầu tiên đang hiện).
export function pageIo(page, { delay = sleep } = {}) {
  const el = async (s) => (await findVisible(page, s)).el || (await findAny(page, s)).el;
  return {
    click: async (s) => {
      const e = (await findVisible(page, s)).el;
      if (!e) throw new Error(`không thấy phần tử đang hiện: ${[].concat(s).join(" | ")}`);
      await e.click({ timeout: 15000 });
    },
    // "thấy" = có trong DOM VÀ đang hiển thị (nút Next ẩn ở bước cuối vẫn còn trong DOM).
    visible: async (s) => !!(await findVisible(page, s)).el,
    enabled: async (s) => {
      const e = await el(s);
      if (!e) return false;
      return e.evaluate((n) => !(n.disabled || n.hasAttribute("disabled") || n.getAttribute("aria-disabled") === "true")).catch(() => true);
    },
    wait: delay,
    // Tên bước hiện tại: nhãn của bước đang được chọn trên thanh tiến trình của hộp thoại.
    step: async () => {
      const e = (await findAny(page, sel("stepBadgeSelected"))).el;
      return e ? ((await e.innerText().catch(() => "")) || "").trim().replace(/\s+/g, " ").slice(0, 40) : "";
    },
  };
}
