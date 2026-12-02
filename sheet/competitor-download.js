// Tải video đối thủ kèm transcript/audio cho Sheet competitor.
// Dùng buildYtdlOptions + downloadWithRetry có sẵn; chỉ thêm logic chọn phụ đề
// và trích audio. Không gọi mạng trực tiếp — mọi thứ đi qua deps tiêm vào.

import path from "node:path";
import defaultFs from "node:fs";
import { buildYtdlOptions } from "./download-options.js";
import { downloadWithRetry } from "./download-retry.js";
import { describeDownloadError } from "./download-error.js";

// Ký tự Windows cấm trong tên file: < > : " / \ | ? *
const FORBIDDEN = /[<>:"/\\|?*]/g;

/**
 * Thay ký tự cấm bằng dấu cách, gom khoảng trắng, cắt theo max.
 */
export function sanitizeFilePart(name, max = 150) {
  let s = String(name || "").replace(FORBIDDEN, " ").replace(/\s+/g, " ").trim();
  if (s.length > max) s = s.slice(0, max);
  return s;
}

/**
 * Mẫu tên file yt-dlp cho video đối thủ:
 *   <outputDir>/<channelTitle>/%(title).150B [%(id)s].%(ext)s
 */
export function buildCompetitorOutputTemplate(outputDir, channelTitle) {
  const channelDir = sanitizeFilePart(channelTitle);
  return path.join(outputDir, channelDir, "% (title).150B [%(id)s].%(ext)s");
}

/**
 * Chuyển SRT thành text thuần: bỏ số thứ tự và dòng timestamp.
 */
export function srtToText(srt) {
  const lines = String(srt || "").split(/\r?\n/);
  const text = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (/^\d+$/.test(trimmed)) continue;
    if (/^\d{2}:\d{2}:\d{2}[,.\d{3}]*\s*-->\s*\d{2}:\d{2}:\d{2}/.test(trimmed)) continue;
    text.push(trimmed);
  }
  return text.join("\n");
}

/**
 * Tham số dòng lệnh ffmpeg để tách audio MP3 từ video.
 */
export function buildAudioArgs(videoPath, audioPath) {
  return ["-y", "-i", videoPath, "-vn", "-acodec", "libmp3lame", "-q:a", "2", audioPath];
}

// ---- helpers nội bộ ----

function findFilesWithId(dir, videoId, fs) {
  if (!fs.existsSync(dir)) return [];
  const tag = `[${videoId}]`;
  return fs.readdirSync(dir)
    .filter((f) => f.includes(tag))
    .map((f) => path.join(dir, f));
}

function pickBestSub(files) {
  const srts = files.filter((f) => f.endsWith(".srt"));
  if (srts.length === 0) return null;
  const vi = srts.find((f) => /\.vi\.srt$/i.test(f));
  if (vi) return vi;
  const en = srts.find((f) => /\.en\.srt$/i.test(f));
  if (en) return en;
  return srts[0];
}

/**
 * Tải một video đối thủ. Trả về { videoId, ok, files, errors, skipped? }.
 */
export async function downloadCompetitorVideo({ video, settings, paths, deps }) {
  const { videoId, title, channelTitle } = video;
  const dl = settings.download || {};
  const {
    ytdlpPath,
    ffmpegPath,
    cookiesFile,
    cookiePool,
    extractorArgs,
    pluginDirs,
    potBaseUrl,
    potScriptPath,
    jsRuntime,
    proxyUrl,
  } = paths || {};
  const { ytdlFactory, spawnFn, fs: fsDep = defaultFs } = deps || {};

  // video === false -> bỏ qua toàn bộ, không gọi yt-dlp
  if (dl.video === false) {
    return { videoId, ok: true, skipped: true, files: [], errors: [] };
  }

  const outputTemplate = buildCompetitorOutputTemplate(dl.folder, channelTitle);

  const ytdlOptions = buildYtdlOptions({
    outputTemplate,
    writeSubs: dl.transcript !== false,
    writeAutoSubs: dl.transcript !== false,
    subLangs: "vi.*,en.*",
    convertSubs: "srt",
    windowsFilenames: true,
    cookiesFile,
    extractorArgs,
    pluginDirs,
    potBaseUrl,
    potScriptPath,
    jsRuntime,
    proxyUrl,
  });
  // writeDescription không có tham số riêng trong buildYtdlOptions — bật trực tiếp.
  if (dl.description) ytdlOptions.writeDescription = true;

  const ytdl = typeof ytdlFactory === "function" ? ytdlFactory() : null;

  const url = `https://www.youtube.com/watch?v=${videoId}`;

  try {
    await downloadWithRetry(
      (cookie) => {
        const opts = { ...ytdlOptions };
        if (cookie) opts.cookies = cookie;
        return ytdl(url, opts);
      },
      cookiePool || null,
    );
  } catch (err) {
    return { videoId, ok: false, files: [], errors: [describeDownloadError(err)] };
  }

  // Sau khi tải, tìm file thực tế trong thư mục kênh
  const channelDir = path.join(dl.folder, sanitizeFilePart(channelTitle));
  const allFiles = findFilesWithId(channelDir, videoId, fsDep);
  const files = [];

  // Video (.mp4)
  const videoFile = allFiles.find((f) => f.endsWith(".mp4"));
  if (videoFile && fsDep.existsSync(videoFile)) files.push(videoFile);

  // Thumbnail (.jpg)
  if (dl.thumbnail) {
    const thumbFile = allFiles.find((f) => /\.jpe?g$/i.test(f));
    if (thumbFile && fsDep.existsSync(thumbFile)) files.push(thumbFile);
  }

  // Description
  if (dl.description) {
    const descFile = allFiles.find((f) => f.endsWith(".description"));
    if (descFile && fsDep.existsSync(descFile)) files.push(descFile);
  }

  // Transcript
  if (dl.transcript) {
    const bestSub = pickBestSub(allFiles);
    if (bestSub) {
      const base = videoFile
        ? videoFile.replace(/\.mp4$/i, "")
        : bestSub.replace(/\.(vi|en|[a-z]{2})?\.srt$/i, "");

      const srtDest = base + ".srt";
      if (path.resolve(bestSub) !== path.resolve(srtDest)) {
        fsDep.copyFileSync(bestSub, srtDest);
      }
      if (fsDep.existsSync(srtDest)) files.push(srtDest);

      const srtContent = fsDep.readFileSync(srtDest, "utf-8");
      const txtContent = srtToText(srtContent);
      const txtDest = base + ".txt";
      fsDep.writeFileSync(txtDest, txtContent);
      if (fsDep.existsSync(txtDest)) files.push(txtDest);
    }
  }

  // Audio
  const errors = [];
  if (dl.audio && videoFile && fsDep.existsSync(videoFile)) {
    const audioPath = videoFile.replace(/\.mp4$/i, ".mp3");
    const args = buildAudioArgs(videoFile, audioPath);
    try {
      await spawnFn(ffmpegPath, args);
      if (fsDep.existsSync(audioPath)) files.push(audioPath);
    } catch (err) {
      errors.push(`audio: ${err.message || err}`);
    }
  }

  return { videoId, ok: true, files, errors };
}
