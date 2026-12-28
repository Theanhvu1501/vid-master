// Thư mục của một kênh trên máy: <thư mục gốc các kênh>/<tên kênh>/{backgrounds,overlays,output,inputs}.
// Lượt đăng hàng ngày cũng tự tạo overlays/output/inputs khi kênh chạy lần đầu (ensureDirs trong electron-main.js);
// ở đây tạo SỚM, ngay lúc thêm kênh, và tạo cả backgrounds để người dùng có chỗ bỏ video nền vào.

import fs from "fs";
import path from "path";

export const CHANNEL_SUBDIRS = ["backgrounds", "overlays", "output", "inputs"];
const BAD_NAME = /[\\/:*?"<>|]/;

/**
 * Tạo các thư mục của kênh nếu chưa có. Không bao giờ xóa hay ghi đè gì.
 * @returns {{ ok:true, dir:string, created:string[] } | { ok:false, error:string }}
 */
export function ensureChannelFolders(channelsRoot, name) {
  const root = String(channelsRoot || "").trim();
  const n = String(name || "").trim();
  if (!root) return { ok: false, error: "chưa đặt thư mục gốc các kênh (tab Kênh → cài đặt)" };
  if (!n || BAD_NAME.test(n) || n === "." || n === "..") return { ok: false, error: `tên kênh "${n}" không dùng làm tên thư mục được` };
  try {
    const dir = path.join(root, n);
    const created = [];
    for (const sub of CHANNEL_SUBDIRS) {
      const d = path.join(dir, sub);
      if (!fs.existsSync(d)) { fs.mkdirSync(d, { recursive: true }); created.push(sub); }
    }
    return { ok: true, dir, created };
  } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
}
