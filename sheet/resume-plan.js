// Bộ quyết định thuần: đọc hai cột trạng thái của Sheet + sự tồn tại của file
// trên đĩa, trả về việc cần làm. Không I/O, không phụ thuộc — test được độc lập.

export const MAX_ATTEMPTS = 3;

export const ST = {
  DOWNLOADED: "đã tải",
  DONE: "done",
  ERR_DL: "lỗi tải:",
  ERR_RENDER: "lỗi render:",
  SKIP: "bỏ qua:",
  // Cột C: upload chưa chạy được vì lý do ngoài video (GPM chưa mở, hết slot…).
  // Chỉ được ghi khi CHẮC CHẮN chưa gửi byte nào lên YouTube -> lượt sau thử lại
  // an toàn, và không tính vào uploadAttempts.
  WAIT_UPLOAD: "⏸ chờ:",
  // Cột C: lỗi xảy ra SAU khi file video đã nạp lên YouTube (bản nháp đã có trên kênh).
  // Vẫn bắt đầu bằng ❌ để web/thống kê đếm là lỗi upload, nhưng KHÔNG được tự upload lại:
  // mỗi lần thử lại là thêm một bản trùng trên kênh (lỗi "1 video up 4-5 lần").
  UPLOADED_ERR: "❌ đã up (bản nháp)",
};

/** Cột C báo lỗi sau khi video đã lên YouTube -> không được tự đăng lại. */
export function isUploadedError(statusC) {
  return String(statusC ?? "").trim().startsWith(ST.UPLOADED_ERR);
}

const STEP_NAMES = { b1: "nạp file video", b2: "đợi upload xong", b3: "thay thumbnail", b4: "lên lịch", b5: "bấm Xong" };

/** "❌ đã up (bản nháp) id=XXXXXXXXXXX, lỗi ở bước lên lịch [b4]: <lỗi>" — ghi rõ bước để người dùng biết và để làm tiếp đúng bước. */
export function formatUploadedError({ videoId = "", step = "", msg = "" } = {}) {
  const where = step ? ` ở bước ${STEP_NAMES[step] || step} [${step}]` : "";
  return `${ST.UPLOADED_ERR}${videoId ? ` id=${videoId}` : ""}, lỗi${where}: ${msg}`;
}

/** Đọc ngược trạng thái ở trên -> { videoId, step } (thiếu thì chuỗi rỗng). */
export function parseUploadedError(statusC) {
  const s = String(statusC ?? "");
  if (!isUploadedError(s)) return null;
  return { videoId: (s.match(/\bid=([\w-]{11})(?![\w-])/) || [])[1] || "", step: (s.match(/\[(b[1-5])\]/) || [])[1] || "" };
}

/** Làm tiếp được bản nháp không: cần ID video và lỗi ở bước thumb/lên lịch/Xong (b2 hỏng = file chưa lên đủ). */
export function canResumeDraft(statusC) {
  const p = parseUploadedError(statusC);
  return !!(p && p.videoId && ["b3", "b4", "b5"].includes(p.step));
}

export function skipText(msg) {
  return `${ST.SKIP} ${msg} (đã thử ${MAX_ATTEMPTS} lần)`;
}

export function decideAction({
  statusB = "", statusC = "",
  attempts = 0, uploadAttempts = 0, resumeAttempts = 0,
  overlayExists = false, outputExists = false,
} = {}) {
  const b = String(statusB ?? "").trim();
  const c = String(statusC ?? "").trim();

  if (b.startsWith(ST.SKIP)) return "skip";

  if (b === ST.DONE) {
    const failed = c.startsWith("❌");
    const waiting = c.startsWith(ST.WAIT_UPLOAD);
    // Còn lại: chưa upload, ĐANG upload (⏳ — thử lại sẽ tạo video trùng), hoặc đã xong.
    if (!failed && !waiting) return "skip";
    // Bản nháp đã có trên YouTube: KHÔNG up lại file. Có ID + lỗi ở bước thumb/lên lịch -> tự làm tiếp
    // bản nháp đó (an toàn, không tạo bản trùng), tối đa MAX_ATTEMPTS lượt; hết lượt / thiếu ID -> chờ người dùng.
    if (isUploadedError(c)) return canResumeDraft(c) && resumeAttempts < MAX_ATTEMPTS ? "upload-resume" : "skip";
    if (!outputExists) return "skip";             // mất file render -> không upload lại được
    if (waiting) return "upload-wait";            // lỗi hạ tầng: thử lại mãi, không tính lượt
    return uploadAttempts >= MAX_ATTEMPTS ? "upload-exhausted" : "upload-only";
  }

  // Ô rỗng = người dùng muốn làm lại từ đầu; biến đếm cũ không còn ý nghĩa.
  if (b === "") return "full";

  if (attempts >= MAX_ATTEMPTS) return "skip";

  if (b === ST.DOWNLOADED || b.startsWith(ST.ERR_RENDER)) {
    return overlayExists ? "render-only" : "full";
  }
  if (b.startsWith(ST.ERR_DL)) return "full";

  return "skip"; // trạng thái lạ: không đoán
}
