// Lấy ra lý do lỗi tải THẬT từ một lỗi do youtube-dl-exec / child_process ném ra.
// Vấn đề: thông tin thật của yt-dlp nằm trong e.stderr (và đôi khi e.stdout), còn e.message
// thường chỉ là "Command failed with exit code 1" hoặc rỗng -> hiện ra "Unknown error".
// Hàm thuần, test được. Trả chuỗi ngắn gọn, ưu tiên dòng "ERROR:" của yt-dlp.

const MAX = 300;

// Rút gọn và gom các khoảng trắng; cắt theo MAX ký tự.
function tidy(s) {
  return String(s || "").replace(/\s+/g, " ").trim().slice(0, MAX);
}

// yt-dlp in lỗi ra nhiều dòng; dòng hữu ích nhất bắt đầu bằng "ERROR:".
// Có thì lấy dòng ERROR đầu tiên (bỏ tiền tố "ERROR:"), không thì lấy toàn bộ text đã rút gọn.
function pickYtdlpLine(text) {
  const t = String(text || "");
  if (!t.trim()) return "";
  const err = t.split(/\r?\n/).map((l) => l.trim()).find((l) => /^ERROR:/i.test(l));
  if (err) return tidy(err.replace(/^ERROR:\s*/i, ""));
  return tidy(t);
}

// yt-dlp.exe KHÔNG CHẠY ĐƯỢC (hoặc chết mà không in gì): youtube-dl-exec nuốt lỗi spawn thành Error("") nên trước đây
// chỉ hiện "Unknown error". Mã lỗi thật vẫn nằm ở e.code / e.exitCode / e.signalCode -> đổi thành lời chỉ đúng chỗ hỏng.
const SPAWN_REASONS = {
  ENOENT: "Không tìm thấy yt-dlp.exe trong thư mục bin của app (thường do phần mềm diệt virus xoá/cách ly, hoặc lần cập nhật yt-dlp bị hỏng). Bấm cập nhật yt-dlp lại, hoặc cài lại app và thêm thư mục app vào danh sách loại trừ của antivirus.",
  EACCES: "Windows không cho chạy yt-dlp.exe (bị antivirus/Defender chặn hoặc thiếu quyền). Thêm thư mục app vào danh sách loại trừ rồi thử lại.",
  EPERM: "Windows không cho chạy yt-dlp.exe (bị antivirus/Defender chặn hoặc thiếu quyền). Thêm thư mục app vào danh sách loại trừ rồi thử lại.",
  EBUSY: "yt-dlp.exe đang bị chương trình khác giữ (đang cập nhật hoặc antivirus đang quét). Đợi một lát rồi thử lại.",
  UNKNOWN: "yt-dlp.exe bị hỏng, không chạy được (file tải dở hoặc bị chặn). Bấm cập nhật yt-dlp lại hoặc cài lại app.",
  EFTYPE: "yt-dlp.exe bị hỏng, không chạy được (file tải dở hoặc bị chặn). Bấm cập nhật yt-dlp lại hoặc cài lại app.",
};
export function describeSpawnFailure(e) {
  if (!e || typeof e !== "object") return "";
  const code = typeof e.code === "string" ? e.code.toUpperCase() : "";
  if (code && SPAWN_REASONS[code]) return SPAWN_REASONS[code] + " [" + code + "]";
  if (code && e.syscall && /spawn/i.test(String(e.syscall))) return "Không khởi chạy được yt-dlp.exe [" + code + "]. Kiểm tra antivirus và file bin/yt-dlp.exe.";
  if (e.signalCode) return "yt-dlp bị tắt giữa chừng (" + e.signalCode + "): thường do antivirus hoặc máy hết bộ nhớ.";
  if (typeof e.exitCode === "number" && e.exitCode !== 0) {
    const hex = "0x" + (e.exitCode >>> 0).toString(16).toUpperCase();
    const why = (e.exitCode >>> 0) === 0xC0000135 ? " — máy thiếu thư viện Windows (cài Visual C++ Redistributable 2015-2022 x64)"
      : (e.exitCode >>> 0) >= 0xC0000000 ? " — yt-dlp.exe bị treo/hỏng hoặc bị antivirus chặn" : "";
    return "yt-dlp thoát với mã " + e.exitCode + " (" + hex + ") mà không báo gì" + why + ".";
  }
  return "";
}

/**
 * @param {any} e  lỗi bắt được (Error của youtube-dl-exec: có thể kèm .stderr/.stdout)
 * @returns {string} lý do ngắn gọn, không bao giờ rỗng
 */
export function describeDownloadError(e) {
  if (e == null) return "Lỗi không rõ";
  // Ưu tiên stderr (nơi yt-dlp ghi lỗi thật), rồi stdout.
  const fromStd = pickYtdlpLine(e.stderr) || pickYtdlpLine(e.stdout);
  if (fromStd) return fromStd;
  // message của youtube-dl-exec thường vô nghĩa ("Command failed with exit code 1") -> chỉ dùng khi không còn gì khác.
  const msg = tidy(e.message || (typeof e === "string" ? e : ""));
  if (msg && !/^Command failed/i.test(msg)) return msg;
  const spawn = describeSpawnFailure(e);
  if (spawn) return spawn;
  if (msg) return msg; // vẫn còn hơn "Unknown error"
  return "Lỗi không rõ";
}
