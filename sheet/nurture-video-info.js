/**
 * Lấy thông tin công khai của một video YouTube (tiêu đề, kênh, mô tả, vài bình luận nổi bật) bằng yt-dlp,
 * cho ô "Viết thử" ở Nuôi kênh: AI nhận đúng những gì nó nhận lúc chạy thật, không cần mở trình duyệt.
 */

import { execFile as nodeExecFile } from "node:child_process";

/** Bóc videoId 11 ký tự từ link YouTube (watch, youtu.be, shorts, live, embed). Không phải link thì trả "". */
export function videoIdFromInput(input) {
  const s = String(input || "").trim();
  if (!/^(https?:\/\/)?([\w-]+\.)?(youtube\.com|youtu\.be)\//i.test(s)) return "";
  const m = /[?&]v=([\w-]{11})(?![\w-])/.exec(s) || /(?:youtu\.be|\/shorts|\/live|\/embed)\/([\w-]{11})(?![\w-])/.exec(s);
  return m ? m[1] : "";
}

/**
 * @param {{ytdlpPath:string, videoId:string, execFile?:Function, timeoutMs?:number}} o  `execFile` chỉ để test
 * @returns {Promise<{ok:true, video:{title:string, channel:string, description:string, comments:string[]}}|{ok:false, message:string}>}
 */
export function fetchVideoInfo({ ytdlpPath, videoId, execFile = nodeExecFile, timeoutMs = 60000 }) {
  return new Promise((resolve) => {
    if (!/^[\w-]{11}$/.test(String(videoId || ""))) return resolve({ ok: false, message: "link video không hợp lệ" });
    const args = ["-J", "--no-playlist", "--skip-download", "--no-warnings", "--write-comments",
      "--extractor-args", "youtube:max_comments=6,6,0,0;comment_sort=top", "https://www.youtube.com/watch?v=" + videoId];
    execFile(ytdlpPath, args, { timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024, windowsHide: true }, (err, stdout) => {
      let j = null;
      try { j = JSON.parse(String(stdout || "")); } catch { /* yt-dlp không trả JSON */ }
      if (!j || !j.title) return resolve({ ok: false, message: "không đọc được video" + (err && err.killed ? " (quá thời gian chờ)" : " — kiểm tra lại link, hoặc dán tiêu đề thay cho link") });
      const one = (x, n) => String(x || "").replace(/\s+/g, " ").trim().slice(0, n);
      resolve({ ok: true, video: {
        title: one(j.title, 300), channel: one(j.channel || j.uploader, 120), description: one(j.description, 900),
        comments: (Array.isArray(j.comments) ? j.comments : []).map((c) => one(c && c.text, 200)).filter(Boolean).slice(0, 6),
      } });
    });
  });
}
