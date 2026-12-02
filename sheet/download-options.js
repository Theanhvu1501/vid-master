// Bộ cờ yt-dlp cho luồng tải theo Sheet — CHÉP LẠI y hệt luồng tải thủ công
// (download.js) vì luồng đó đang tải được, còn bên Sheet trước đây khoá cứng 720p,
// không có cookies và không có JS runtime nên hay trượt.
//
// CỐ Ý CHÉP chứ không import ngược từ download.js: download.js là script chạy bằng
// tiến trình node riêng, đọc config qua biến môi trường và có state ở cấp module —
// nối nó vào tiến trình Electron chỉ để dùng chung vài hằng số là đổi luôn cả đường
// chạy đang ổn định. Sửa cờ tải thì sửa CẢ HAI FILE.
//
// Khác biệt duy nhất so với download.js là dạng tham số --js-runtime, xem jsRuntimeArg().

import fs from "fs";
import path from "path";
import { parseExtractorArgs } from "./ytdlp-config.js";

// Giống download.js: ưu tiên 1080p mp4/avc, rồi tụt dần. Chuỗi fallback là phần
// quan trọng — khoá cứng một mức (bản cũ để height=720) thì video không có đúng
// mức đó là trượt cả URL.
export const DOWNLOAD_FORMAT =
  "bestvideo[height<=1080][ext=mp4][vcodec^=avc]+bestaudio[ext=m4a]/best[height<=1080][ext=mp4][vcodec^=avc]/bestvideo[ext=mp4][vcodec^=avc]+bestaudio[ext=m4a]/best[ext=mp4][vcodec^=avc]";

export const DOWNLOAD_HEADERS = [
  "referer:youtube.com",
  "user-agent:Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/139.0.0.0 Safari/537.36",
];

// Giới hạn byte cho tên file khi tải về Drive (Drive giới hạn 255 byte, tiếng Nhật/
// Trung/Hàn mỗi ký tự 3 byte nên phải cắt ngắn hơn).
const DRIVE_FILENAME_LIMITS = {
  jp: 240,
  cn: 240,
  kr: 240,
  th: 255,
  ar: 255,
  vi: 255,
  en: 255,
  default: 240,
};

export function getDriveFilenameLimit(language) {
  return DRIVE_FILENAME_LIMITS[language] || DRIVE_FILENAME_LIMITS.default;
}

// yt-dlp nhận --js-runtime RUNTIME[:PATH]. Truyền đường dẫn trần thì nó cắt ở dấu ":"
// đầu tiên và hiểu ổ đĩa "D" là tên runtime -> "Ignoring unsupported JavaScript
// runtime(s): d" -> "JS runtimes: none". Mất JS runtime thì YouTube chỉ trả về vài
// format và không có cảnh báo nào đáng chú ý, nên phải ghi rõ tên runtime là node.
export function jsRuntimeArg(nodePath) {
  const v = String(nodePath ?? "").trim();
  if (!v) return null;
  if (/^[A-Za-z0-9]+:(?![\\/])/.test(v)) return v; // đã ở dạng runtime[:path]
  if (!path.isAbsolute(v)) return v; // tên trần: "node", "deno"...
  return `node:${v}`;
}

// Chép từ download.js: bản đóng gói không có node hệ thống nên phải dùng bin/node.exe
// đi kèm; chạy dev thì "node" trong PATH.
export function getNodeExecutable(baseDir) {
  const dir = String(baseDir ?? "");
  const isPackaged = dir.includes("app.asar") || dir.includes("resources");
  if (!isPackaged) return "node";

  const candidates = [
    path.join(dir, "bin", "node.exe"),
    path.join(dir, "..", "bin", "node.exe"),
    path.join(dir, "..", "..", "bin", "node.exe"),
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return path.normalize(p);
  }
  return "node";
}

// Khác getNodeExecutable: bgutil KHÔNG có bản "hệ thống" để lùi về, dev hay đóng gói
// đều phải trỏ vào bin/ đi kèm, nên dò bin/ ở cả hai trường hợp.
export function resolveBinDir(baseDir) {
  const dir = String(baseDir ?? "");
  if (!dir) return null;
  const candidates = [
    path.join(dir, "bin"),
    path.join(dir, "..", "bin"),
    path.join(dir, "..", "..", "bin"),
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return path.normalize(p);
  }
  return null;
}

// bin/bgutil chép từ bản portable (xem scripts/setup-bgutil.mjs). Thiếu thì trả null
// để lời gọi tải không cờ PO token — chậm và dễ dính bot-check, nhưng vẫn chạy, hơn
// là ném lỗi chặn cả app.
//
// pluginDir phải là thư mục MẸ của <tên-package>/yt_dlp_plugins/. Đã đo trên
// yt-dlp.exe 2026.08.19: chỉ layout này được nạp, hai layout còn lại đều cho
// "Plugin directories: none":
//   --plugin-dirs <DIR>  với  <DIR>/bgutil-pot/yt_dlp_plugins/extractor/*.py   OK
//   <DIR>/yt_dlp_plugins/extractor/*.py                                        KHÔNG
//   cwd/yt-dlp-plugins/<pkg>/yt_dlp_plugins/extractor/*.py                     KHÔNG
// bgutil nằm ở HAI chỗ khác nhau tuỳ dev hay đóng gói:
//   dev       -> <repo>/bin/bgutil
//   đóng gói  -> <resources>/bgutil
// Không đi chung đường với ffmpeg/node trong bin/ được vì electron-builder tự chèn
// luật "!**/node_modules" loại mọi node_modules lồng nhau: qua ngả files thì
// bin/bgutil/server/node_modules (262 gói) bị lột sạch, còn lại mỗi main.js không có
// express/jsdom/youtubei.js -> server không lên -> dính bot-check trở lại. Nên nó
// đi đường extraResources (chép nguyên văn) và rơi cạnh resources/, không vào bin/.
//
// Cả tiến trình Electron lẫn download.js (tiến trình node riêng) đều có baseDir là
// resources/app.asar.unpacked khi đóng gói, nên "../bgutil" đúng cho cả hai.
function bgutilRootCandidates(baseDir) {
  const dir = String(baseDir ?? "");
  if (!dir) return [];
  return [
    path.join(dir, "bin", "bgutil"), // dev
    path.join(dir, "..", "bgutil"), // đóng gói: resources/bgutil
    path.join(dir, "..", "..", "bgutil"),
    path.join(dir, "..", "bin", "bgutil"),
    path.join(dir, "..", "..", "bin", "bgutil"),
  ];
}

export function getBgutilPaths(baseDir) {
  const empty = { serverDir: null, pluginDir: null, scriptPath: null };

  // Chỉ nhận thư mục có ĐỦ server lẫn plugin: thiếu một trong hai thì chép sang cũng
  // không tải được, mà lỗi lại chỉ hiện lúc tải chứ không phải lúc khởi động.
  const root = bgutilRootCandidates(baseDir).find(
    (c) =>
      fs.existsSync(path.join(c, "server", "build", "main.js")) &&
      fs.existsSync(path.join(c, "plugins")),
  );
  if (!root) return empty;

  const serverDir = path.join(root, "server");
  const pluginDir = path.join(root, "plugins");
  const scriptPath = path.join(serverDir, "build", "generate_once.js");

  return {
    serverDir: fs.existsSync(serverDir) ? serverDir : null,
    pluginDir: fs.existsSync(pluginDir) ? pluginDir : null,
    scriptPath: fs.existsSync(scriptPath) ? scriptPath : null,
  };
}

// Đọc settings.download trong projects/<tên>.json — đúng nơi tab "Tải video" ghi
// xuống, để tải theo Sheet ăn cùng một cấu hình với tải thủ công.
// Thiếu file / JSON hỏng -> mặc định, không ném lỗi: cấu hình sai không được làm
// chết cả lượt chạy tự động.
export function loadDownloadConfig(projectsDir, projectName) {
  const fallback = {
    cookiesFile: null,
    cookiesFolder: null,
    downloadDrive: false,
    driveLanguage: "jp",
    descFolder: null,
    proxy: null,
  };
  try {
    const raw = fs.readFileSync(path.join(projectsDir, `${projectName}.json`), "utf-8");
    const cfg = JSON.parse(raw)?.settings?.download;
    if (!cfg) return fallback;

    const proxyRaw = typeof cfg.proxy === "string" ? cfg.proxy.trim() : cfg.proxy;
    const proxy =
      proxyRaw && proxyRaw !== "null" && proxyRaw !== "undefined" ? proxyRaw : null;

    return {
      cookiesFile: cfg.cookiesFile || null,
      // Thư mục nhiều cookie: có thì xoay vòng khi bị chặn, rỗng thì lùi về file đơn
      // -> project cũ (chỉ có cookiesFile) mở lên vẫn chạy y như trước.
      cookiesFolder: cfg.cookiesFolder || null,
      downloadDrive: cfg.downloadDrive === undefined ? false : !!cfg.downloadDrive,
      driveLanguage: cfg.driveLanguage || "jp",
      descFolder: cfg.descFolder || null,
      proxy,
    };
  } catch {
    return fallback;
  }
}

export function buildOutputTemplate(outputDir, { downloadDrive = false, driveLanguage = "jp" } = {}) {
  if (!downloadDrive) return path.join(outputDir, "%(title)s.%(ext)s");
  return path.join(outputDir, `%(title).${getDriveFilenameLimit(driveLanguage)}B.%(ext)s`);
}

// Dựng object options cho youtube-dl-exec. Khoá nào không có giá trị thì KHÔNG đặt
// vào object — youtube-dl-exec dịch mọi khoá thành cờ dòng lệnh, đặt khoá rỗng là
// truyền cờ rỗng.
export function buildYtdlOptions({
  outputDir,
  cookiesFile = null,
  proxyUrl = null,
  downloadDrive = false,
  driveLanguage = "jp",
  descDir = null,
  extractorArgs,
  jsRuntime = null,
  pluginDirs = null,
  potBaseUrl = null,
  potScriptPath = null,
  // --- phụ đề + mẫu tên file (tuỳ chọn) ---
  // Task 4 dựng bộ tải video đối thủ trên nền hàm này. Không truyền thì không có
  // cờ nào được thêm: hành vi cũ của luồng tải thủ công phải giữ nguyên.
  writeSubs = false,
  writeAutoSubs = false,
  subLangs = null,
  convertSubs = null,
  outputTemplate = null,
  windowsFilenames = false,
} = {}) {
  const options = {
    // Mẫu tên file do người gọi chỉ định được ưu tiên, kèm luôn: nó là chuỗi
    // template đầy đủ (đường dẫn + %(title)s/%(id)s/%(ext)s) chứ không phải
    // tên thư mục, nên không ghép path.join.
    output: outputTemplate
      ? outputTemplate
      : buildOutputTemplate(outputDir, { downloadDrive, driveLanguage }),
    format: DOWNLOAD_FORMAT,
    mergeOutputFormat: "mp4",
    writeThumbnail: true,
    convertThumbnails: "jpg",
    addHeader: [...DOWNLOAD_HEADERS],
    limitRate: "2M",
    noOverwrites: true,
  };

  const extractor = parseExtractorArgs(extractorArgs);

  // Thư mục plugin bgutil. Không có nó thì yt-dlp báo "PO Token Providers: none" và
  // YouTube hoặc chặn thẳng, hoặc âm thầm chỉ trả về format rác.
  if (pluginDirs) options.pluginDirs = pluginDirs;

  // Địa chỉ server PO token. Truyền cả khi đúng cổng mặc định: plugin chỉ tự đoán
  // 127.0.0.1:4416, mà ta có thể đã phải nhảy sang 4417/4418 vì cổng bận.
  if (potBaseUrl) extractor.push(`youtubepot-bgutilhttp:base_url=${potBaseUrl}`);

  // Đường lùi khi server không chạy (server chết, hoặc chạy download.js thẳng từ CLI
  // nên không ai spawn server). Mặc định plugin tìm ở C:\Users\<user>\bgutil-ytdlp-pot-provider
  // — không tồn tại ở đây, nên không chỉ đường thì script mode báo "unavailable".
  if (potScriptPath) extractor.push(`youtubepot-bgutilscript:script_path=${potScriptPath}`);

  if (extractor.length) options.extractorArgs = extractor;

  const runtime = jsRuntimeArg(jsRuntime);
  if (runtime) options.jsRuntime = runtime;

  // File cookies mất/đổi chỗ thì tải thẳng không cookies, hơn là để yt-dlp chết vì
  // đường dẫn không tồn tại.
  if (cookiesFile && fs.existsSync(cookiesFile)) options.cookies = cookiesFile;

  if (descDir && fs.existsSync(descDir)) options.writeDescription = true;

  if (proxyUrl) options.proxy = proxyUrl;

  // Cờ phụ đề. CHỈ gắn khi giá trị truthy: dargs đổi false thành --no-<key> và
  // đổi "" thành cờ rỗng — cả hai đều là cờ sai, nên khoá phải vắng mặt hẳn.
  // camelCase được dargs tự đổi thành kebab-case:
  //   writeSubs -> --write-subs, writeAutoSubs -> --write-auto-subs,
  //   subLangs -> --sub-langs, convertSubs -> --convert-subs,
  //   windowsFilenames -> --windows-filenames.
  if (writeSubs) options.writeSubs = true;
  if (writeAutoSubs) options.writeAutoSubs = true;
  if (subLangs) options.subLangs = subLangs;
  if (convertSubs) options.convertSubs = convertSubs;
  if (windowsFilenames) options.windowsFilenames = true;

  return options;
}
