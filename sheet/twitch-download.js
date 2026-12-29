/**
 * Tải một buổi live cũ (VOD) của Twitch bằng yt-dlp rồi dùng ffmpeg bỏ tiếng và cắt thành các file dài bằng nhau.
 * Cắt bằng chép luồng (không mã hóa lại) nên nhanh, nhưng điểm cắt rơi vào khung hình chính gần nhất:
 * mỗi phần dài xấp xỉ, lệch vài giây.
 */

import fs from "fs";
import path from "path";
import { spawn } from "child_process";

export const vodUrl = (id) => `https://www.twitch.tv/videos/${String(id).replace(/\D/g, "")}`;
const safe = (s) => String(s || "").replace(/[\\/:*?"<>|\x00-\x1f]/g, "").replace(/\s+/g, " ").trim().slice(0, 60);

/** Tên gốc của các file xuất ra cho một video: <ngày>_<mã video>. */
export function baseName(vod) {
  const day = /^\d{4}-\d{2}-\d{2}/.exec(String(vod.publishedAt || ""));
  return `${day ? day[0] : "video"}_${String(vod.id).replace(/\D/g, "")}`;
}
export const channelDir = (outputDir, login) => path.join(outputDir, safe(login) || "kenh");

/** Tham số yt-dlp: bản mp4 cao nhất không quá `height` (không có thì lấy bản tốt nhất), tải 8 mảnh cùng lúc. */
export function ytdlpArgs({ vodId, height, outFile, ffmpegPath, sections, proxy }) {
  const args = ["--no-playlist", "--newline", "--no-part", "-N", "8", "--retries", "10", "--fragment-retries", "10",
    "-f", `b[height<=${height}]/b`, "--remux-video", "mp4", "--ffmpeg-location", path.dirname(ffmpegPath), "-o", outFile];
  if (sections) args.push("--download-sections", sections);
  if (proxy) args.push("--proxy", proxy);
  args.push(vodUrl(vodId));
  return args;
}

/** Tham số ffmpeg: bỏ tiếng (nếu chọn), cắt mỗi `segmentMinutes` phút; 0 phút = một file. Chép luồng, không mã hóa lại. */
export function ffmpegArgs({ input, outDir, base, segmentMinutes, noAudio }) {
  const args = ["-y", "-loglevel", "error", "-i", input, "-map", "0:v:0"];
  if (noAudio) args.push("-an"); else args.push("-map", "0:a:0?");
  args.push("-c", "copy");
  if (segmentMinutes > 0) args.push("-f", "segment", "-segment_time", String(segmentMinutes * 60), "-segment_start_number", "1", "-reset_timestamps", "1", "-segment_format_options", "movflags=+faststart", path.join(outDir, `${base}_part%02d.mp4`));
  else args.push("-movflags", "+faststart", path.join(outDir, `${base}.mp4`));
  return args;
}

/** Đọc phần trăm từ một dòng tiến độ của yt-dlp ("[download]  12.3% of ..."); không phải dòng tiến độ thì null. */
export function parseProgress(line) {
  const m = /^\[download\]\s+(\d+(?:\.\d+)?)%/.exec(String(line || ""));
  return m ? Number(m[1]) : null;
}

function run(cmd, args, { signal, onLine } = {}) {
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) return reject(new Error("đã dừng"));
    const child = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    let tail = "", buf = "";
    const feed = (d) => {
      buf += d; const lines = buf.split(/\r?\n|\r/); buf = lines.pop();
      for (const l of lines) { if (l.trim()) { tail = l.trim(); if (onLine) onLine(l.trim()); } }
    };
    child.stdout.on("data", feed); child.stderr.on("data", feed);
    const kill = () => { try { child.kill(); } catch { /* đã thoát */ } };
    if (signal) signal.addEventListener("abort", kill, { once: true });
    child.on("error", reject);
    child.on("close", (code) => {
      if (signal) signal.removeEventListener("abort", kill);
      if (signal && signal.aborted) reject(new Error("đã dừng"));
      else if (code === 0) resolve();
      else reject(new Error(tail.replace(/^ERROR:\s*/, "") || `${path.basename(cmd)} thoát với mã ${code}`));
    });
  });
}

/**
 * Tải + cắt một video. File tạm nằm trong thư mục kênh và luôn được xóa, kể cả khi hỏng hay bị dừng.
 * @returns {Promise<string[]>} đường dẫn các file đã xuất
 */
export async function downloadVod({ vod, login, settings, paths, signal, onProgress, sections, proxy, dir: dirOverride, base: baseOverride, runFn = run }) {
  const dir = dirOverride || channelDir(settings.outputDir, login), base = baseOverride || baseName(vod);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, `${base}.tmp.mp4`);
  const made = () => fs.readdirSync(dir).filter((f) => f.startsWith(base) && f.endsWith(".mp4") && !f.endsWith(".tmp.mp4")).sort().map((f) => path.join(dir, f));
  try {
    let last = -1;
    await runFn(paths.ytdlpPath, ytdlpArgs({ vodId: vod.id, height: settings.height, outFile: tmp, ffmpegPath: paths.ffmpegPath, sections, proxy }), {
      signal, onLine: (l) => { const p = parseProgress(l); if (p != null && onProgress && Math.floor(p) !== last) { last = Math.floor(p); onProgress(last); } },
    });
    if (!fs.existsSync(tmp)) throw new Error("yt-dlp chạy xong nhưng không thấy file tải về");
    await runFn(paths.ffmpegPath, ffmpegArgs({ input: tmp, outDir: dir, base, segmentMinutes: settings.segmentMinutes, noAudio: settings.noAudio }), { signal });
    const files = made();
    if (!files.length) throw new Error("ffmpeg chạy xong nhưng không có file nào được xuất");
    return files;
  } catch (e) {
    for (const f of made()) { try { fs.unlinkSync(f); } catch { /* bỏ qua */ } }   // phần cắt dở không để lại
    throw e;
  } finally {
    try { fs.unlinkSync(tmp); } catch { /* không có file tạm */ }
  }
}

/**
 * Như downloadVod nhưng đi qua proxy xoay vòng: hỏng thì thử lại với proxy kế tiếp (tối đa `attempts` lần).
 * `nextProxy()` trả "" khi không có proxy nào -> tải thẳng, chỉ thử một lần.
 * `onTry(proxy, lần)` để người gọi ghi log (nhớ che mật khẩu).
 */
export async function downloadVodRotating({ nextProxy, attempts = 3, onTry, signal, ...rest }) {
  let lastErr = null;
  for (let n = 1; n <= attempts; n++) {
    const proxy = nextProxy ? nextProxy() : "";
    if (onTry) onTry(proxy, n);
    try { return await downloadVod({ ...rest, signal, proxy }); }
    catch (e) { lastErr = e; if ((signal && signal.aborted) || !proxy) break; }
  }
  throw lastErr;
}
