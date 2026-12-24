// Template đầy đủ ⚙config: lấy file gốc (59 cột, màu theo mode, ghi chú từng cột, ô đóng băng) rồi THÊM các cột
// tự động hoá bằng cách sửa thẳng XML trong file xlsx. Không đọc-ghi lại bằng thư viện bảng tính vì sẽ mất
// màu/ghi chú (xlsx bản miễn phí không giữ style, exceljs không nạp được file này).

import fs from "fs";
import JSZip from "jszip";
import { createRequire } from "module";
// Thư viện nặng: chỉ nạp khi thật sự dùng tới (xem tests/lazy-heavy-libs.test.js), để mở app không gánh sẵn.
const lazyRequire = createRequire(import.meta.url);
let xlsxLib = null;
const xlsx = () => (xlsxLib ||= lazyRequire("xlsx"));
import { COLUMN_LABELS as L, COLUMN_GROUPS } from "./channel-sheet.js";

const escXml = (t) => String(t).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const argb = (hex) => "FF" + String(hex).replace("#", "").toUpperCase();
const withXlsx = (p) => (/\.xlsx$/i.test(p) ? p : `${p}.xlsx`);

// Kiểu ô của template gốc dùng làm khuôn: dải nhóm (dòng 1) và tiêu đề cột (dòng 2).
const BAND_XF = 11;
const HEAD_XF = 15;

// Bản "để nhập vào app" (nút Excel mẫu ở tab Kênh): KHÔNG thêm các cột tự động hoá/tài khoản của luồng Google Sheet cũ,
// mà thêm đúng những trường web nhận mà file gốc còn thiếu, mỗi nhóm một màu riêng. Tên cột = nhãn trong channel-schema.js.
// (Hình mẫu thumbnail là ảnh nên thêm trong app, không nhập qua Excel.)
const IMPORT_EXTRA_GROUPS = [
  { id: "bkt", label: "KIẾM TIỀN", band: "#9CCC65", tint: "#E3F1CF", labels: ["Kênh BKT"] },
  { id: "ai", label: "AI — tối ưu title + thumbnail", band: "#8D6E63", tint: "#E6DAD5", labels: ["AI tối ưu title + thumbnail", "Rule viết title", "Rule vẽ thumbnail"] },
];
// Lời hướng dẫn cũ nói về Google Sheet + service account: không còn đúng với luồng nhập Excel trong app.
const GUIDE_FIXES = [
  ["Mỗi kênh phải có 1 tab trùng đúng Tên kênh — cột A là danh sách URL. Xem tab mẫu mau_dualFrame.",
    "Khi nhập vào app chỉ đọc tab ⚙config (tab đầu). Video của từng kênh thêm trong app. Tab mau_dualFrame chỉ là ví dụ danh sách URL, không được nhập."],
  ["Chia sẻ spreadsheet cho email trong file service-account JSON, quyền Editor.",
    "Không cần chia sẻ Google Sheet: lưu file này rồi bấm 📥 Nhập Excel ở tab Kênh (xem trước rồi mới ghi). Cột tài khoản và user/mật khẩu proxy không được lưu lên web."],
];
const GUIDE_NEW_ROWS = [
  ["KIẾM TIỀN", "(cột Kênh BKT) TRUE nếu kênh đã bật kiếm tiền."],
  ["AI — tối ưu title + thumbnail", "(3 cột) bật AI, rule viết title, rule vẽ thumbnail. Hình mẫu thumbnail thêm trong app, không nhập qua Excel."],
];

// Tìm đường dẫn file XML của một tab theo tên (qua workbook.xml + rels), không giả định số thứ tự.
function findSheetPath(wbXml, relXml, sheetName) {
  const tag = (wbXml.match(/<sheet [^>]*>/g) || []).find((x) => x.includes(`name="${sheetName}"`));
  const rid = tag && (tag.match(/r:id="([^"]+)"/) || [])[1];
  const rel = (relXml.match(/<Relationship [^>]*>/g) || []).find((x) => x.includes(`Id="${rid}"`));
  const target = rel && (rel.match(/Target="([^"]+)"/) || [])[1];
  return target && (target.startsWith("/") ? target.slice(1) : `xl/${target}`);
}

export async function writeFullSheetSample(srcPath, filePath, { forImport = false } = {}) {
  const zip = await JSZip.loadAsync(fs.readFileSync(srcPath));

  // Tìm file XML của tab ⚙config qua workbook.xml + rels (không giả định đó là sheet1.xml).
  const wbXml = await zip.file("xl/workbook.xml").async("string");
  const relXml = await zip.file("xl/_rels/workbook.xml.rels").async("string");
  const sheetTag = (wbXml.match(/<sheet [^>]*>/g) || []).find((t) => t.includes('name="⚙config"'));
  const rid = sheetTag && (sheetTag.match(/r:id="([^"]+)"/) || [])[1];
  const relTag = (relXml.match(/<Relationship [^>]*>/g) || []).find((t) => t.includes(`Id="${rid}"`));
  const target = relTag && (relTag.match(/Target="([^"]+)"/) || [])[1];
  const sheetPath = target && (target.startsWith("/") ? target.slice(1) : `xl/${target}`);
  if (!sheetPath || !zip.file(sheetPath)) throw new Error("Template đầy đủ không có tab ⚙config");

  let sheet = await zip.file(sheetPath).async("string");
  let styles = await zip.file("xl/styles.xml").async("string");

  // Tiêu đề cột đang có (dòng 2) và cột cuối cùng của sheet.
  const row2 = (sheet.match(/<row r="2"[\s\S]*?<\/row>/) || [""])[0];
  const existing = new Set([...row2.matchAll(/<t[^>]*>([^<]*)<\/t>/g)].map((m) => m[1].trim().toLowerCase()));
  const dim = sheet.match(/<dimension ref="[A-Z]+\d+:([A-Z]+)(\d+)"/);
  if (!dim) throw new Error("Template đầy đủ: không đọc được vùng dữ liệu của ⚙config");
  const lastCol = xlsx().utils.decode_col(dim[1]);

  // Cột cần thêm, gom theo nhóm màu (đúng thứ tự COLUMN_GROUPS) để các cột cùng nhóm nằm liền nhau.
  const missing = (names) => names.filter((n) => n && !existing.has(n.toLowerCase()));
  const groups = (forImport
    ? IMPORT_EXTRA_GROUPS.map((g) => ({ g, labels: missing(g.labels) }))
    : COLUMN_GROUPS.map((g) => ({ g, labels: missing(g.keys.map((k) => L[k])) })))
    .filter((x) => x.labels.length);
  const out = withXlsx(filePath);
  if (!groups.length && !forImport) { fs.copyFileSync(srcPath, out); return out; }

  // --- styles: mỗi nhóm thêm 2 fill (dải nhóm đậm, tiêu đề nhạt) và 2 kiểu ô nhân bản từ khuôn của template ---
  const fillsTag = styles.match(/<fills count="(\d+)">/);
  const xfsTag = styles.match(/<cellXfs count="(\d+)">/);
  if (!fillsTag || !xfsTag) throw new Error("Template đầy đủ: styles.xml không đúng cấu trúc dự kiến");
  let fillCount = +fillsTag[1];
  let xfCount = +xfsTag[1];
  const xfList = styles.match(/<cellXfs[^>]*>([\s\S]*?)<\/cellXfs>/)[1].match(/<xf [^>]*?\/>|<xf [^>]*[^\/]>[\s\S]*?<\/xf>/g) || [];
  if (xfList.length <= HEAD_XF) throw new Error("Template đầy đủ: thiếu kiểu ô mẫu để nhân bản");
  const cloneWithFill = (xf, fillId) => xf.replace(/fillId="\d+"/, `fillId="${fillId}"`).replace(/ applyFill="\d"/, "").replace(/^<xf /, '<xf applyFill="1" ');

  const newFills = [], newXfs = [], style = {};
  for (const { g } of groups) {
    const bandFill = fillCount++;
    const tintFill = fillCount++;
    newFills.push(`<fill><patternFill patternType="solid"><fgColor rgb="${argb(g.band)}" /></patternFill></fill>`);
    newFills.push(`<fill><patternFill patternType="solid"><fgColor rgb="${argb(g.tint)}" /></patternFill></fill>`);
    style[g.id] = { band: xfCount++, head: xfCount++ };
    newXfs.push(cloneWithFill(xfList[BAND_XF], bandFill), cloneWithFill(xfList[HEAD_XF], tintFill));
  }
  styles = styles
    .replace(fillsTag[0], `<fills count="${fillCount}">`).replace("</fills>", `${newFills.join("")}</fills>`)
    .replace(xfsTag[0], `<cellXfs count="${xfCount}">`).replace("</cellXfs>", `${newXfs.join("")}</cellXfs>`);

  // --- sheet: ô dòng 1 (dải nhóm), dòng 2 (tên cột), độ rộng cột, gộp ô dải nhóm, mở rộng vùng lọc ---
  let r1 = "", r2 = "", colsXml = "", merges = "", mergeN = 0, c = lastCol + 1;
  for (const { g, labels } of groups) {
    const first = c;
    labels.forEach((label, idx) => {
      const name = xlsx().utils.encode_col(c);
      r1 += idx === 0
        ? `<c r="${name}1" s="${style[g.id].band}" t="inlineStr"><is><t>${escXml(g.label)}</t></is></c>`
        : `<c r="${name}1" s="${style[g.id].band}" />`;
      r2 += `<c r="${name}2" s="${style[g.id].head}" t="inlineStr"><is><t>${escXml(label)}</t></is></c>`;
      colsXml += `<col width="${Math.max(14, Math.min(26, label.length + 6))}" customWidth="1" min="${c + 1}" max="${c + 1}" />`;
      c++;
    });
    if (labels.length > 1) { merges += `<mergeCell ref="${xlsx().utils.encode_col(first)}1:${xlsx().utils.encode_col(c - 1)}1" />`; mergeN++; }
  }
  const newLast = xlsx().utils.encode_col(c - 1);

  const append = (xml, rowNum, cells) => {
    const re = new RegExp(`(<row r="${rowNum}"[\\s\\S]*?)</row>`);
    if (!re.test(xml)) throw new Error(`Template đầy đủ: không thấy dòng ${rowNum} của ⚙config`);
    return xml.replace(re, (_m, head) => `${head}${cells}</row>`);
  };
  sheet = append(append(sheet, 1, r1), 2, r2)
    .replace("</cols>", `${colsXml}</cols>`)
    .replace(/<dimension ref="[A-Z]+\d+:[A-Z]+(\d+)"/, `<dimension ref="A1:${newLast}$1"`)
    .replace(/<autoFilter ref="([A-Z]+\d+):[A-Z]+(\d+)"/, `<autoFilter ref="$1:${newLast}$2"`);
  if (mergeN) {
    const mc = sheet.match(/<mergeCells count="(\d+)">/);
    sheet = mc
      ? sheet.replace(mc[0], `<mergeCells count="${+mc[1] + mergeN}">`).replace("</mergeCells>", `${merges}</mergeCells>`)
      : sheet.replace("</sheetData>", `</sheetData><mergeCells count="${mergeN}">${merges}</mergeCells>`);
  }

  if (forImport) {
    // Dòng ví dụ để Bật/Upload = FALSE: lỡ nhập nguyên mẫu cũng không có kênh nào tự chạy hay tự đăng.
    for (const label of ["Bật", "Upload"]) {
      const col = (sheet.match(new RegExp(`<c r="([A-Z]+)2"[^>]*><is><t>${label}</t>`)) || [])[1];
      if (!col) continue;
      sheet = sheet.replace(new RegExp(`(<c r="${col}(?:[3-9]|[1-9]\\d+)"[^>]*><is><t>)TRUE(</t>)`, "g"), "$1FALSE$2");
    }
    // Tab Hướng dẫn: sửa lời cũ về Google Sheet, thêm mô tả hai nhóm màu mới.
    const guidePath = findSheetPath(wbXml, relXml, "Hướng dẫn");
    if (guidePath && zip.file(guidePath)) {
      let guide = await zip.file(guidePath).async("string");
      for (const [from, to] of GUIDE_FIXES) guide = guide.split(escXml(from)).join(escXml(to));
      const lastRow = Math.max(...[...guide.matchAll(/<row r="(\d+)"/g)].map((m) => +m[1]));
      const rowsXml = GUIDE_NEW_ROWS.map(([a, b], i) => {
        const n = lastRow + 1 + i;
        return `<row r="${n}"><c r="B${n}" s="57" t="inlineStr"><is><t>${escXml(a)}</t></is></c><c r="C${n}" s="58" t="inlineStr"><is><t>${escXml(b)}</t></is></c></row>`;
      }).join("");
      guide = guide.replace("</sheetData>", `${rowsXml}</sheetData>`)
        .replace(/<dimension ref="([A-Z]+\d+):([A-Z]+)\d+"/, `<dimension ref="$1:$2${lastRow + GUIDE_NEW_ROWS.length}"`);
      zip.file(guidePath, guide, { createFolders: false });
    }
  }

  // createFolders:false: không để JSZip thêm mục thư mục rỗng, file giữ sạch như bản gốc.
  zip.file(sheetPath, sheet, { createFolders: false });
  zip.file("xl/styles.xml", styles, { createFolders: false });
  fs.writeFileSync(out, await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE", createFolders: false }));
  return out;
}
