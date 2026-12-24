import { createRequire } from "module";
// Thư viện nặng: chỉ nạp khi thật sự dùng tới (xem tests/lazy-heavy-libs.test.js), để mở app không gánh sẵn.
const lazyRequire = createRequire(import.meta.url);
let googleLib = null;
const google = () => (googleLib ||= lazyRequire("googleapis").google);
import fs from "fs";

const SCOPES = ["https://www.googleapis.com/auth/spreadsheets"];

// Cờ bật/tắt mà TRỐNG = TẮT (khác truthy ở trên, nơi trống = bật). Dùng cho các cột chỉ bật khi người dùng
// chủ động ghi: "có", "yes", "true", "1", "x", "bật", "✓"...
function isOn(v) {
  const s = String(v ?? "").trim().toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/đ/g, "d");
  return ["co", "c", "yes", "y", "true", "1", "x", "on", "bat", "✓", "✔", "☑"].includes(s);
}

function truthy(v) {
  const s = String(v ?? "").trim().toLowerCase();
  if (s === "") return true; // trống = bật
  return s === "true" || s === "1" || s === "yes";
}

function num(v) {
  const s = String(v ?? "").trim();
  if (s === "") return undefined;
  const n = parseFloat(s);
  return Number.isNaN(n) ? undefined : n;
}

// Trống/không rõ = false (khác truthy: trống = true, dùng cho các cột bật/tắt tùy chọn)
function boolFalse(v) {
  const s = String(v ?? "").trim().toLowerCase();
  return s === "true" || s === "1" || s === "yes";
}

// Chuẩn hoá tên cột: bỏ dấu tiếng Việt, đổi đ->d, hạ chữ thường, gộp khoảng trắng.
function norm(s) {
  return String(s ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d").replace(/Đ/g, "d")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");
}

// canonical (tên máy) -> danh sách tên hiển thị tiếng Việt được chấp nhận.
const HEADER_ALIASES = {
  sheetName: ["tên kênh"],
  enabled: ["bật", "kích hoạt"],
  uploadEnabled: ["upload", "up youtube", "up yt", "đăng youtube", "đăng yt", "tự động đăng"],
  videosPerDay: ["video mỗi ngày", "số video mỗi ngày"],
  renderMode: ["kiểu render", "chế độ render"],
  presetName: ["preset", "bố cục"],
  chromaPalette: ["bảng màu tự dò", "palette"],
  chromaColor: ["màu phông", "màu chroma"],
  chromaSimilarity: ["độ nhạy chroma"],
  opacity: ["độ mờ"],
  keepColors: ["màu giữ lại"],
  keepCrop: ["bật cắt (giữ màu)", "cắt (giữ màu)"],
  keepHeight: ["chiều cao cắt (giữ màu)"],
  keepYOffset: ["vị trí y (giữ màu)"],
  keepSimilarity: ["độ nhạy giữ màu"],
  keepAddDarkLayer: ["lớp nền tối"],
  cropHeight: ["chiều cao cắt"],
  cropYOffset: ["vị trí y cắt"],
  personEnabled: ["dùng ảnh người", "bật ảnh người"],
  personPath: ["ảnh người", "đường dẫn ảnh người"],
  personPos: ["vị trí ảnh người"],
  personScale: ["phóng ảnh người", "tỉ lệ ảnh người"],
  bgBlurEnabled: ["làm mờ nền", "bật làm mờ nền"],
  bgBlur: ["độ mờ nền"],
  mainScale: ["tỉ lệ video", "tỷ lệ video"],
  mainOpacity: ["độ đục video"],
  frameEnabled: ["dùng khung", "bật khung"],
  framePath: ["khung", "đường dẫn khung"],
  frameScale: ["phóng khung", "hệ số khung"],
  effectEnabled: ["dùng hiệu ứng", "bật hiệu ứng"],
  effectPath: ["hiệu ứng", "đường dẫn hiệu ứng"],
  effectOpacity: ["độ mạnh hiệu ứng"],
  effectBlend: ["cách ghép hiệu ứng", "blend hiệu ứng"],
  effectKeyThreshold: ["ngưỡng khử nền tối", "ngưỡng khử nền đen"],
  dualFrameBgPath: ["ảnh nền khung đôi", "nền khung đôi"],
  dualFrameFrameEnabled: ["dùng khung viền", "bật khung viền"],
  dualFrameFramePath: ["khung viền", "đường dẫn khung viền"],
  dualFrameFrameScale: ["phóng khung viền", "hệ số khung viền"],
  dualFrameMainX: ["khung to x"],
  dualFrameMainY: ["khung to y"],
  dualFrameMainWidth: ["khung to rộng", "khung to chiều rộng"],
  dualFrameMainHeight: ["khung to cao", "khung to chiều cao"],
  dualFrameMainOpacity: ["độ đục khung to"],
  dualFrameSmallX: ["khung nhỏ x"],
  dualFrameSmallY: ["khung nhỏ y"],
  dualFrameSmallWidth: ["khung nhỏ rộng", "khung nhỏ chiều rộng"],
  dualFrameSmallHeight: ["khung nhỏ cao", "khung nhỏ chiều cao"],
  dualFrameSmallOpacity: ["độ đục khung nhỏ"],
  dualFrameSmallRadius: ["độ bo viền khung nhỏ", "bo viền khung nhỏ"],
  proxy: ["proxy tải", "proxy"],
  gpmProfileId: ["gpm profile id", "gpm", "profile gpm"],
  account: ["tk", "tài khoản"],
  profileProxy: ["proxy profile", "proxy gpm", "proxy trình duyệt"],
  monetized: ["kênh bkt", "bkt", "bật kiếm tiền", "đã bật kiếm tiền", "kiếm tiền", "monetized"],
  autoProfile: ["tạo profile", "tự tạo profile", "auto profile"],
  autoChannel: ["tạo channel", "tự tạo channel", "tạo kênh", "auto channel"],
  autoStatus: ["trạng thái tự động hóa", "trạng thái tự động hoá", "trạng thái auto"],
  channelTitle: ["tên hiển thị", "tên kênh hiển thị", "channel title"],
  channelDesc: ["mô tả kênh", "channel description"],
  videoDesc: ["mô tả video", "mô tả video mặc định"],
  videoTags: ["tag", "tags", "thẻ tag"],
  channelHandle: ["handle kênh", "handle", "link channel"],
  chromeVersion: ["phiên bản chrome", "chrome version", "version chrome", "bản chrome"],
  postTimes: ["giờ đăng", "lịch đăng", "post times", "giờ post"],
  channelUrl: ["link kênh", "url kênh"],
  sourceHandle: ["@handle nguồn", "handle nguồn", "kênh nguồn", "nguồn kênh chính", "nguồn kênh"],
  videoSource: ["nguồn video", "kiểu nguồn"],
  subscribers: ["sub", "subs", "người đăng ký"],
  totalViews: ["tổng view", "tổng lượt xem"],
  videoCount: ["số video"],
  statsUpdatedAt: ["cập nhật lúc"],
};

// Khe của lớp trong preset -> tên cột Sheet ghi đè đường dẫn asset cho từng kênh. Cả ba khoá
// đều dùng LẠI đúng cột đã có (framePath/personPath/effectPath) nên sheet đang chạy không
// phải đổi gì — không có cột nào mới ở đây.
//
// KHÔNG có khe "nen": lớp nền của composer luôn là input [0] cố định theo hợp đồng với
// renderOne (background luôn "0:v" — xem sourceLabel trong layer-compiler.js), không đọc
// source.path bao giờ. Từng có khe "nen" -> cột "backgroundSlot" ở đây và slot: "nen" gắn
// trên cả 5 preset dựng sẵn, nhưng applySlotOverrides ghi vào source.path của lớp background
// thì compilePreset không bao giờ đọc lại — ghi đè vô tác dụng âm thầm (finding I5). Làm
// đúng ("nền theo từng kênh" thật) đòi hỏi đổi input [0] theo preset, xung đột với hợp đồng
// chỉ số [0]/[1] cố định của renderOne — để lại cho một bước thiết kế riêng, không vá tạm ở
// đây. validatePreset giờ từ chối preset nào gắn slot lên loại nguồn không đọc source.path
// (xem PATH_READING_TYPES trong layer-compiler.js) nên lỗi này không quay lại được.
const SLOT_COLUMNS = {
  khung: "framePath",
  anh_nguoi: "personPath",
  hieu_ung: "effectPath",
};

function acceptedNorms(canonical) {
  return [norm(canonical), ...(HEADER_ALIASES[canonical] || []).map(norm)];
}

// Dòng header là dòng đầu tiên có ô khớp tên cột "sheetName" — bỏ qua dòng
// nhóm-mode phía trên nếu có. Trả -1 nếu không tìm thấy.
function findHeaderRowIndex(values) {
  const snNorms = acceptedNorms("sheetName");
  return values.findIndex((row) =>
    Array.isArray(row) && row.some((c) => snNorms.includes(norm(c))));
}

// Tìm chỉ số cột theo tên. Ô header có thể bị GỘP DỌC với dòng nhóm-mode phía
// trên; Sheets API chỉ trả chữ ở ô trên cùng, để dòng header rỗng. Nên tìm ở
// dòng header trước (nó luôn thắng), không thấy mới ngó lên dòng nhóm.
function findColIndex(values, hIdx, name) {
  const accepted = acceptedNorms(name);
  const inRow = (row) =>
    Array.isArray(row) ? row.findIndex((c) => accepted.includes(norm(c))) : -1;
  const i = inRow(values[hIdx]);
  if (i >= 0) return i;
  return hIdx > 0 ? inRow(values[hIdx - 1]) : -1;
}

export function parseConfigRows(values) {
  if (!Array.isArray(values) || !values.length) return [];
  // Tìm dòng header: dòng đầu tiên có ô khớp tên "sheetName" (Anh hoặc Việt),
  // bỏ qua dòng nhóm-mode phía trên nếu có.
  let hIdx = findHeaderRowIndex(values);
  if (hIdx < 0) hIdx = 0;
  const idx = (name) => findColIndex(values, hIdx, name);
  const col = (row, name) => {
    const i = idx(name);
    return i >= 0 ? String(row[i] ?? "").trim() : "";
  };
  const out = [];
  for (let r = hIdx + 1; r < values.length; r++) {
    const row = values[r] || [];
    const sheetName = col(row, "sheetName");
    if (!sheetName) continue;
    const cfg = {};
    const opacity = num(col(row, "opacity"));
    if (opacity !== undefined) cfg.opacity = opacity;
    const chromaColor = col(row, "chromaColor");
    if (chromaColor) cfg.chromaColor = chromaColor;
    const chromaSim = num(col(row, "chromaSimilarity"));
    if (chromaSim !== undefined) cfg.chromaSimilarity = chromaSim;
    const keepColors = col(row, "keepColors");
    if (keepColors) cfg.keepColors = keepColors.split(",").map((s) => s.trim()).filter(Boolean);
    const keepCropRaw = col(row, "keepCrop");
    if (keepCropRaw) cfg.keepCrop = boolFalse(keepCropRaw);
    const keepHeight = num(col(row, "keepHeight"));
    if (keepHeight !== undefined) cfg.keepHeight = keepHeight;
    const keepYOffset = num(col(row, "keepYOffset"));
    if (keepYOffset !== undefined) cfg.keepYOffset = keepYOffset;
    const keepSimilarity = num(col(row, "keepSimilarity"));
    if (keepSimilarity !== undefined) cfg.keepSimilarity = keepSimilarity;
    const keepAddDarkLayerRaw = col(row, "keepAddDarkLayer");
    if (keepAddDarkLayerRaw) cfg.keepAddDarkLayer = boolFalse(keepAddDarkLayerRaw);
    const cropHeight = num(col(row, "cropHeight"));
    if (cropHeight !== undefined) cfg.cropHeight = cropHeight;
    const cropYOffset = num(col(row, "cropYOffset"));
    if (cropYOffset !== undefined) cfg.cropYOffset = cropYOffset;

    // Mode crop: lớp ảnh người đứng sát mép trên dải crop.
    const personEnabledRaw = col(row, "personEnabled");
    if (personEnabledRaw) cfg.personEnabled = boolFalse(personEnabledRaw);
    const personPath = col(row, "personPath");
    if (personPath) cfg.personPath = personPath;
    const personPos = norm(col(row, "personPos"));
    if (["left", "center", "right", "random"].includes(personPos)) cfg.personPos = personPos;
    const personScale = num(col(row, "personScale"));
    if (personScale !== undefined) cfg.personScale = personScale;
    // Mode blurFrame: 3 công tắc + tham số của từng lớp
    const bgBlurEnabledRaw = col(row, "bgBlurEnabled");
    if (bgBlurEnabledRaw) cfg.bgBlurEnabled = boolFalse(bgBlurEnabledRaw);
    const bgBlur = num(col(row, "bgBlur"));
    if (bgBlur !== undefined) cfg.bgBlur = bgBlur;
    const mainScale = num(col(row, "mainScale"));
    if (mainScale !== undefined) cfg.mainScale = mainScale;
    const mainOpacity = num(col(row, "mainOpacity"));
    if (mainOpacity !== undefined) cfg.mainOpacity = mainOpacity;
    const frameEnabledRaw = col(row, "frameEnabled");
    if (frameEnabledRaw) cfg.frameEnabled = boolFalse(frameEnabledRaw);
    const framePath = col(row, "framePath");
    if (framePath) cfg.framePath = framePath;
    const frameScale = num(col(row, "frameScale"));
    if (frameScale !== undefined) cfg.frameScale = frameScale;
    const effectEnabledRaw = col(row, "effectEnabled");
    if (effectEnabledRaw) cfg.effectEnabled = boolFalse(effectEnabledRaw);
    const effectPath = col(row, "effectPath");
    if (effectPath) cfg.effectPath = effectPath;
    const effectOpacity = num(col(row, "effectOpacity"));
    if (effectOpacity !== undefined) cfg.effectOpacity = effectOpacity;
    const effectBlend = norm(col(row, "effectBlend"));
    if (["normal", "screen", "lumakey"].includes(effectBlend))
      cfg.effectBlend = effectBlend;
    const effectKeyThreshold = num(col(row, "effectKeyThreshold"));
    if (effectKeyThreshold !== undefined) cfg.effectKeyThreshold = effectKeyThreshold;
    // Mode dualFrame: ảnh nền + khung to (video overlay) + khung nhỏ (video nền) + khung viền
    const dualFrameBgPath = col(row, "dualFrameBgPath");
    if (dualFrameBgPath) cfg.dualFrameBgPath = dualFrameBgPath;
    const dualFrameFrameEnabledRaw = col(row, "dualFrameFrameEnabled");
    if (dualFrameFrameEnabledRaw) cfg.dualFrameFrameEnabled = boolFalse(dualFrameFrameEnabledRaw);
    const dualFrameFramePath = col(row, "dualFrameFramePath");
    if (dualFrameFramePath) cfg.dualFrameFramePath = dualFrameFramePath;
    const dualFrameFrameScale = num(col(row, "dualFrameFrameScale"));
    if (dualFrameFrameScale !== undefined) cfg.dualFrameFrameScale = dualFrameFrameScale;
    const dualFrameMainX = num(col(row, "dualFrameMainX"));
    if (dualFrameMainX !== undefined) cfg.dualFrameMainX = dualFrameMainX;
    const dualFrameMainY = num(col(row, "dualFrameMainY"));
    if (dualFrameMainY !== undefined) cfg.dualFrameMainY = dualFrameMainY;
    const dualFrameMainWidth = num(col(row, "dualFrameMainWidth"));
    if (dualFrameMainWidth !== undefined) cfg.dualFrameMainWidth = dualFrameMainWidth;
    const dualFrameMainHeight = num(col(row, "dualFrameMainHeight"));
    if (dualFrameMainHeight !== undefined) cfg.dualFrameMainHeight = dualFrameMainHeight;
    const dualFrameMainOpacity = num(col(row, "dualFrameMainOpacity"));
    if (dualFrameMainOpacity !== undefined) cfg.dualFrameMainOpacity = dualFrameMainOpacity;
    const dualFrameSmallX = num(col(row, "dualFrameSmallX"));
    if (dualFrameSmallX !== undefined) cfg.dualFrameSmallX = dualFrameSmallX;
    const dualFrameSmallY = num(col(row, "dualFrameSmallY"));
    if (dualFrameSmallY !== undefined) cfg.dualFrameSmallY = dualFrameSmallY;
    const dualFrameSmallWidth = num(col(row, "dualFrameSmallWidth"));
    if (dualFrameSmallWidth !== undefined) cfg.dualFrameSmallWidth = dualFrameSmallWidth;
    const dualFrameSmallHeight = num(col(row, "dualFrameSmallHeight"));
    if (dualFrameSmallHeight !== undefined) cfg.dualFrameSmallHeight = dualFrameSmallHeight;
    const dualFrameSmallOpacity = num(col(row, "dualFrameSmallOpacity"));
    if (dualFrameSmallOpacity !== undefined) cfg.dualFrameSmallOpacity = dualFrameSmallOpacity;
    const dualFrameSmallRadius = num(col(row, "dualFrameSmallRadius"));
    if (dualFrameSmallRadius !== undefined) cfg.dualFrameSmallRadius = dualFrameSmallRadius;
    const chromaPalette = col(row, "chromaPalette")
      .split(",")
      .map((p) => p.trim().replace("#", "").toUpperCase())
      .filter((p) => /^[0-9A-F]{6}$/.test(p));
    const vsNorm = norm(col(row, "videoSource"));
    const videoSource = ["tai may", "local", "may", "file"].includes(vsNorm) ? "local" : "download";
    // Ô trống KHÔNG thành khoá: giữ slotOverrides chỉ chứa thứ người dùng thật sự đặt, để
    // đọc log và debug thấy ngay kênh nào ghi đè gì. (applySlotOverrides cũng tự bỏ qua giá
    // trị rỗng, nên đây là lớp phòng thủ thứ hai chứ không phải rào duy nhất.)
    const slotOverrides = {};
    for (const [slot, columnKey] of Object.entries(SLOT_COLUMNS)) {
      const v = col(row, columnKey);
      if (v) slotOverrides[slot] = v;
    }
    const channel = {
      sheetName,
      enabled: truthy(col(row, "enabled")),
      uploadEnabled: truthy(col(row, "uploadEnabled")),
      videosPerDay: num(col(row, "videosPerDay")) || 0,
      renderMode: col(row, "renderMode") || "topTransparent",
      cfg,
      proxy: col(row, "proxy"),
      gpmProfileId: col(row, "gpmProfileId"),
      postTimes: col(row, "postTimes"),
      // Kênh đã bật kiếm tiền (BKT): hộp thoại có thêm bước nên phải đi qua bằng cách khác. TRỐNG = kênh thường.
      monetized: isOn(col(row, "monetized")),
      rowIndex: r + 1, // 1-based, dùng thẳng trong A1 notation
      channelUrl: col(row, "channelUrl"),
      sourceHandle: col(row, "sourceHandle"),
      videoSource,
      presetName: col(row, "presetName"),
      slotOverrides,
    };
    if (chromaPalette.length) channel.chromaPalette = chromaPalette;
    out.push(channel);
  }
  return out;
}

// Tìm chỉ số cột (0-based) của các cột `names`; cột không có thì vắng mặt trong `cols`.
export function locateConfigColumns(values, names) {
  if (!Array.isArray(values) || !values.length) return { headerRowIndex: -1, cols: {} };
  const hIdx = findHeaderRowIndex(values);
  if (hIdx < 0) return { headerRowIndex: -1, cols: {} };
  const cols = {};
  for (const n of names) { const i = findColIndex(values, hIdx, n); if (i >= 0) cols[n] = i; }
  return { headerRowIndex: hIdx, cols };
}

export const STATS_KEYS = ["subscribers", "totalViews", "videoCount", "statsUpdatedAt"];

// Tìm chỉ số cột (0-based) của 4 cột stats. Cột không có trong Sheet thì vắng
// mặt trong `cols` — app không bao giờ tự tạo cột.
export function findStatsColumns(values) {
  if (!Array.isArray(values) || !values.length) return { headerRowIndex: -1, cols: {} };
  const hIdx = findHeaderRowIndex(values);
  if (hIdx < 0) return { headerRowIndex: -1, cols: {} };
  const cols = {};
  for (const name of STATS_KEYS) {
    const i = findColIndex(values, hIdx, name);
    if (i >= 0) cols[name] = i;
  }
  return { headerRowIndex: hIdx, cols };
}

export function parseUrlRows(values) {
  if (!Array.isArray(values)) return [];
  const out = [];
  for (let r = 0; r < values.length; r++) {
    const row = values[r] || [];
    const url = String(row[0] ?? "").trim();
    if (r === 0 && !/https?:\/\//i.test(url)) continue; // dòng header
    if (!url) continue;
    out.push({
      rowIndex: r + 1,
      url,
      status: String(row[1] ?? "").trim(),
      uploadStatus: String(row[2] ?? "").trim(),
    });
  }
  return out;
}

export function createSheetsClient(credentialsPath) {
  if (!fs.existsSync(credentialsPath))
    throw new Error(`Không tìm thấy file credentials: ${credentialsPath}`);
  const key = JSON.parse(fs.readFileSync(credentialsPath, "utf-8"));
  const auth = new google().auth.GoogleAuth({ credentials: key, scopes: SCOPES });
  return google().sheets({ version: "v4", auth });
}

export async function listSheetTabs(sheets, spreadsheetId) {
  const res = await sheets.spreadsheets.get({ spreadsheetId, fields: "sheets.properties.title" });
  return (res.data.sheets || []).map((s) => s.properties.title);
}

// Đọc thô tab ⚙config. Range = TÊN TAB TRỐNG KHÔNG, cố ý: Sheets trả về đúng vùng có dữ
// liệu của tab, không giới hạn số cột. Trước đây range ghi cứng "A:AZ" (52 cột) nên khi
// mode dualFrame đẩy bảng lên 59 cột thì 7 cột cuối — Giờ đăng, Link kênh, @handle nguồn
// và 4 cột stats — biến mất IM LẶNG khỏi cfg (API không trả thì app không biết là có).
// Ghi cứng bao nhiêu cột cũng chỉ là dời cái bẫy đi xa hơn, nên bỏ hẳn giới hạn.
export async function readConfigValues(sheets, spreadsheetId, configTab = "⚙config") {
  const res = await sheets.spreadsheets.values.get({ spreadsheetId, range: configTab });
  return res.data.values || [];
}

export async function readConfigSheet(sheets, spreadsheetId, configTab = "⚙config") {
  return parseConfigRows(await readConfigValues(sheets, spreadsheetId, configTab));
}

// Kiểm tra kết nối: đọc danh sách tab + tab ⚙config, trả về tóm tắt.
export async function testSheetConnection(sheets, spreadsheetId) {
  const tabs = await listSheetTabs(sheets, spreadsheetId);
  const channels = await readConfigSheet(sheets, spreadsheetId);
  return {
    tabs,
    channelCount: channels.length,
    enabledCount: channels.filter((c) => c.enabled).length,
    hasConfigTab: tabs.includes("⚙config"),
  };
}

export async function readChannelUrls(sheets, spreadsheetId, sheetName) {
  const res = await sheets.spreadsheets.values.get({ spreadsheetId, range: `${sheetName}!A:C` });
  return parseUrlRows(res.data.values || []);
}

export async function setUrlStatus(sheets, spreadsheetId, sheetName, rowIndex, status) {
  await sheets.spreadsheets.values.update({
    spreadsheetId,
    range: `${sheetName}!B${rowIndex}`,
    valueInputOption: "RAW",
    requestBody: { values: [[status]] },
  });
}

// Đọc cột A (url) + C (trạng thái upload) của tab kênh → [{ url, uploadStatus }].
// Dùng làm nguồn sự thật cho việc lên lịch (thay file JSON).
export async function readUploadStatuses(sheets, spreadsheetId, sheetName) {
  const res = await sheets.spreadsheets.values.get({ spreadsheetId, range: `${sheetName}!A:C` });
  const rows = res.data.values || [];
  const out = [];
  for (let r = 0; r < rows.length; r++) {
    const url = String(rows[r]?.[0] ?? "").trim();
    if (!/^https?:\/\//i.test(url)) continue; // bỏ dòng header/không phải url
    out.push({ url, uploadStatus: String(rows[r]?.[2] ?? "").trim() });
  }
  return out;
}

// Ghi trạng thái upload (các bước GPM) vào cột C của tab kênh, tách khỏi cột B (trạng thái render).
export async function setUploadStatus(sheets, spreadsheetId, sheetName, rowIndex, status) {
  await sheets.spreadsheets.values.update({
    spreadsheetId,
    range: `${sheetName}!C${rowIndex}`,
    valueInputOption: "RAW",
    requestBody: { values: [[status]] },
  });
}

// Chỉ số cột 0-based -> chữ cái cột A1 notation. 0->"A", 26->"AA".
export function colLetter(i) {
  let s = "";
  for (let n = i; n >= 0; n = Math.floor(n / 26) - 1) s = String.fromCharCode(65 + (n % 26)) + s;
  return s;
}

// Mở rộng số cột của lưới tab để ghi được cột mới (mặc định tab chỉ có 26 cột). Chỉ gọi khi người
// dùng chủ động bấm "Tạo cột còn thiếu". Trả số cột đã thêm.
export async function ensureGridColumns(sheets, spreadsheetId, tabTitle, needed) {
  const res = await sheets.spreadsheets.get({ spreadsheetId, fields: "sheets.properties(sheetId,title,gridProperties.columnCount)" });
  const sh = (res.data.sheets || []).map((x) => x.properties).find((p) => p.title === tabTitle);
  if (!sh) throw new Error(`Không thấy tab ${tabTitle}`);
  const have = sh.gridProperties?.columnCount ?? 0;
  if (have >= needed) return 0;
  await sheets.spreadsheets.batchUpdate({
    spreadsheetId,
    requestBody: { requests: [{ appendDimension: { sheetId: sh.sheetId, dimension: "COLUMNS", length: needed - have } }] },
  });
  return needed - have;
}

// Gộp ô + tô màu dải nhóm (dòng trên tiêu đề) và dòng tên cột cho các cột MỚI. spec lấy từ
// planColumnFormat(). Chỉ động vào đúng vùng cột mới; dải nhóm có sẵn nội dung thì bỏ qua dải đó.
export async function formatHeaderGroups(sheets, spreadsheetId, tabTitle, spec) {
  const meta = await sheets.spreadsheets.get({ spreadsheetId, fields: "sheets.properties(sheetId,title)" });
  const sh = (meta.data.sheets || []).map((x) => x.properties).find((p) => p.title === tabTitle);
  if (!sh) throw new Error(`Không thấy tab ${tabTitle}`);

  const rgb = (hex) => ({ red: parseInt(hex.slice(1, 3), 16) / 255, green: parseInt(hex.slice(3, 5), 16) / 255, blue: parseInt(hex.slice(5, 7), 16) / 255 });
  const DARK = { red: 0.13, green: 0.13, blue: 0.13 };
  const range = (row, g) => ({ sheetId: sh.sheetId, startRowIndex: row, endRowIndex: row + 1, startColumnIndex: g.startCol, endColumnIndex: g.endCol });
  const paint = (row, g, color) => ({
    repeatCell: {
      range: range(row, g),
      cell: { userEnteredFormat: { backgroundColor: rgb(color), horizontalAlignment: "CENTER", textFormat: { bold: true, foregroundColor: DARK } } },
      fields: "userEnteredFormat(backgroundColor,horizontalAlignment,textFormat)",
    },
  });

  const labels = [], requests = [];
  for (const g of spec.groups) {
    if (g.bandFree && spec.bandRow >= 0) {
      labels.push({ range: `${tabTitle}!${colLetter(g.startCol)}${spec.bandRow + 1}`, values: [[g.label]] });
      if (g.endCol - g.startCol > 1) requests.push({ mergeCells: { range: range(spec.bandRow, g), mergeType: "MERGE_ALL" } });
      requests.push(paint(spec.bandRow, g, g.band));
    }
    requests.push(paint(spec.headerRow, g, g.tint));
  }
  if (labels.length) {
    await sheets.spreadsheets.values.batchUpdate({ spreadsheetId, requestBody: { valueInputOption: "RAW", data: labels } });
  }
  if (requests.length) await sheets.spreadsheets.batchUpdate({ spreadsheetId, requestBody: { requests } });
  return requests.length;
}

// Ghi MỘT ô của tab ⚙config (rowIndex 1-based, colIndex 0-based).
export async function writeConfigCell(sheets, spreadsheetId, configTab, rowIndex, colIndex, value) {
  await sheets.spreadsheets.values.update({
    spreadsheetId,
    range: `${configTab}!${colLetter(colIndex)}${rowIndex}`,
    valueInputOption: "RAW",
    requestBody: { values: [[value]] },
  });
}

// Ghi 4 ô stats vào dòng `rowIndex` của tab ⚙config. Chỉ chạm các cột có trong
// `cols` — app không tạo cột mới. Trả số ô đã ghi.
export async function writeChannelStats(sheets, spreadsheetId, configTab, rowIndex, cols, stats) {
  const data = [];
  const push = (key, value) => {
    if (cols[key] === undefined) return;
    // Nếu giá trị undefined, bỏ qua để tránh ghi đè ô cũ với null
    if (value === undefined) return;
    data.push({ range: `${configTab}!${colLetter(cols[key])}${rowIndex}`, values: [[value]] });
  };
  push("subscribers", stats.hidden ? "—" : stats.subscribers);
  push("totalViews", stats.views);
  push("videoCount", stats.videoCount);
  push("statsUpdatedAt", stats.updatedAt);
  if (!data.length) return 0;
  await sheets.spreadsheets.values.batchUpdate({
    spreadsheetId,
    requestBody: { valueInputOption: "RAW", data },
  });
  return data.length;
}

// Nối URL vào cuối cột A của tab kênh. Cột B (trạng thái render) và C (trạng
// thái upload) không bị đụng, nên chạy lại nhiều lần là an toàn.
export async function appendUrls(sheets, spreadsheetId, sheetName, urls) {
  if (!urls?.length) return 0;
  await sheets.spreadsheets.values.append({
    spreadsheetId,
    range: `${sheetName}!A:A`,
    valueInputOption: "RAW",
    insertDataOption: "INSERT_ROWS",
    requestBody: { values: urls.map((u) => [u]) },
  });
  return urls.length;
}
