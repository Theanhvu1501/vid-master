import test from "node:test";
import assert from "node:assert/strict";
import { describeDownloadError } from "../sheet/download-error.js";

test("lấy dòng ERROR của yt-dlp từ stderr, bỏ tiền tố ERROR:", () => {
  const e = { message: "Command failed with exit code 1", stderr: "WARNING: something\nERROR: [youtube] abc: Video unavailable\n" };
  assert.equal(describeDownloadError(e), "[youtube] abc: Video unavailable");
});

test("stderr không có dòng ERROR -> lấy toàn bộ (đã rút gọn)", () => {
  const e = { stderr: "Sign in to confirm you're not a bot" };
  assert.equal(describeDownloadError(e), "Sign in to confirm you're not a bot");
});

test("không có stderr nhưng có stdout -> dùng stdout", () => {
  const e = { message: "", stdout: "ERROR: HTTP Error 403: Forbidden" };
  assert.equal(describeDownloadError(e), "HTTP Error 403: Forbidden");
});

test("chỉ có message 'Command failed' vô nghĩa, không stderr -> vẫn trả message (hơn Unknown)", () => {
  const e = { message: "Command failed with exit code 1" };
  assert.equal(describeDownloadError(e), "Command failed with exit code 1");
});

test("message thật (không phải Command failed) được giữ", () => {
  assert.equal(describeDownloadError(new Error("Không tìm thấy file tải về cho URL: x")), "Không tìm thấy file tải về cho URL: x");
});

test("lỗi là chuỗi / null -> không bao giờ rỗng", () => {
  assert.equal(describeDownloadError("proxy connection refused"), "proxy connection refused");
  assert.equal(describeDownloadError(null), "Lỗi không rõ");
  assert.equal(describeDownloadError({}), "Lỗi không rõ");
});

test("rút gọn khoảng trắng và cắt độ dài", () => {
  const long = "ERROR: " + "x".repeat(500);
  const out = describeDownloadError({ stderr: long });
  assert.ok(out.length <= 300);
  assert.ok(!out.includes("\n"));
});

test("yt-dlp.exe không chạy được: lỗi rỗng của youtube-dl-exec được đổi thành lý do thật, không còn 'Unknown error'", async () => {
  const { describeSpawnFailure } = await import("../sheet/download-error.js");
  const { create } = (await import("youtube-dl-exec")).default;
  // Tái hiện đúng lỗi ngoài thực tế: file yt-dlp.exe không còn -> thư viện ném Error("") kèm code ENOENT.
  let err = null;
  try { await create("C:/khong-co/yt-dlp.exe")("https://www.youtube.com/watch?v=x", { skipDownload: true }); } catch (e) { err = e; }
  assert.ok(err, "phải ném lỗi");
  assert.equal(err.message, "", "thư viện nuốt mất nội dung lỗi (nguồn gốc của 'Unknown error')");
  assert.match(describeSpawnFailure(err), /Không tìm thấy yt-dlp\.exe.*\[ENOENT\]/);
  assert.match(describeDownloadError(err), /\[ENOENT\]/);

  assert.match(describeSpawnFailure({ code: "EPERM", syscall: "spawn" }), /antivirus.*\[EPERM\]/);
  assert.match(describeSpawnFailure({ code: "UNKNOWN", syscall: "spawn" }), /bị hỏng.*\[UNKNOWN\]/);
  assert.match(describeSpawnFailure({ code: "EMFILE", syscall: "spawn yt-dlp.exe" }), /\[EMFILE\]/);
  assert.match(describeSpawnFailure({ exitCode: 3221225781, stderr: "", stdout: "" }), /0xC0000135.*Visual C\+\+/);
  assert.match(describeSpawnFailure({ exitCode: 1, stderr: "" }), /mã 1 \(0x1\) mà không báo gì\.$/);
  assert.match(describeSpawnFailure({ exitCode: null, signalCode: "SIGTERM" }), /bị tắt giữa chừng/);
  assert.equal(describeSpawnFailure({ exitCode: 0 }), "");
  assert.equal(describeSpawnFailure(null), "");
  // Có stderr thật thì vẫn ưu tiên lời của yt-dlp
  assert.equal(describeDownloadError({ message: "", stderr: "ERROR: Video unavailable", exitCode: 1 }), "Video unavailable");
});
