/**
 * Kho của quy trình Tạo kênh tự động: hàng đợi tài khoản + cài đặt giãn giờ, lưu trong .onboard/state.json.
 *
 * Mật khẩu, 2FA, mail khôi phục và proxy gốc của từng tài khoản nằm trong `job.secret` — một chuỗi đã
 * MÃ HÓA bằng khóa của hệ điều hành (crypto do tiến trình chính truyền vào, xem ipc/onboard.js).
 * Không trường nào trong số đó được ghi thô ra đĩa, ra log hay gửi xuống giao diện.
 */

import fs from "fs";
import path from "path";
import crypto from "crypto";
import { createRequire } from "module";

const nodeRequire = createRequire(import.meta.url);
const Plan = nodeRequire("./onboard-plan.cjs");

let _electronApp = null;
let _electronChecked = false;
function getElectronApp() {
  if (_electronChecked) return _electronApp;
  _electronChecked = true;
  try { if (process.versions && process.versions.electron) _electronApp = nodeRequire("electron").app; } catch { /* chạy ngoài electron */ }
  return _electronApp;
}

/** Thư mục lưu. Env ONBOARD_DATA_DIR ghi đè cho test. */
export function getDataDir() {
  const override = process.env.ONBOARD_DATA_DIR;
  let dir;
  if (override) dir = path.resolve(override);
  else {
    let base = process.cwd();
    const electronApp = getElectronApp();
    if (electronApp) base = electronApp.isPackaged ? electronApp.getPath("userData") : process.cwd();
    dir = path.join(base, ".onboard");
  }
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  return dir;
}
const stateFile = () => path.join(getDataDir(), "state.json");

const EMPTY = () => ({ settings: Plan.normalizeSettings({}), active: false, nextStartAt: 0, jobs: [], usedPhotos: [] });
/** Thư mục chứa ảnh đại diện/banner đã tải cho một tài khoản. */
export const artDir = (jobId) => path.join(getDataDir(), "art", String(jobId).replace(/[^A-Za-z0-9-]/g, ""));

export function loadState() {
  try {
    const raw = JSON.parse(fs.readFileSync(stateFile(), "utf8"));
    return {
      settings: Plan.normalizeSettings(raw.settings),
      active: !!raw.active,
      nextStartAt: Number(raw.nextStartAt) || 0,
      jobs: Array.isArray(raw.jobs) ? raw.jobs.filter((j) => j && j.id && j.email) : [],
      // id ảnh đã gắn cho kênh nào đó, để hai kênh không dùng trùng ảnh (giữ 2000 cái gần nhất)
      usedPhotos: Array.isArray(raw.usedPhotos) ? raw.usedPhotos.map(String).slice(-2000) : [],
    };
  } catch { return EMPTY(); }
}

/** Ghi qua file tạm rồi đổi tên, để mất điện giữa chừng không làm hỏng hàng đợi. */
export function saveState(state) {
  const file = stateFile();
  const tmp = file + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2), "utf8");
  fs.renameSync(tmp, file);
  return state;
}

// ---- bí mật của từng tài khoản ----

/**
 * @param {{ available:()=>boolean, encrypt:(t:string)=>string, decrypt:(t:string)=>string }} box
 * Máy không mã hóa được (hiếm) thì KHÔNG lưu: ném lỗi rõ ràng thay vì ghi mật khẩu thô ra đĩa.
 */
export function sealSecret(box, secret) {
  if (!box || !box.available()) throw new Error("Máy này không mã hóa được dữ liệu nên app không lưu mật khẩu. Không thêm được tài khoản.");
  return "enc:" + box.encrypt(JSON.stringify(secret || {}));
}
export function openSecret(box, sealed) {
  const s = String(sealed || "");
  if (!s.startsWith("enc:")) throw new Error("Không đọc được thông tin đăng nhập đã lưu của tài khoản này. Xóa dòng rồi thêm lại.");
  try { return JSON.parse(box.decrypt(s.slice(4))); }
  catch { throw new Error("Không giải mã được thông tin đăng nhập (có thể file được chép từ máy khác). Xóa dòng rồi thêm lại."); }
}

/** Tạo bản ghi tài khoản mới từ một dòng đã đọc (Plan.parseLine().data). */
export function newJob(box, data, now = Date.now()) {
  return {
    id: crypto.randomUUID(),
    email: data.email,
    competitor: data.competitor,
    proxyMasked: Plan.maskProxyText(data.proxy),
    profileName: Plan.profileNameOf(data.email),
    secret: sealSecret(box, { password: data.password, recoveryEmail: data.recoveryEmail, twoFactorSecret: data.twoFactorSecret, proxy: data.proxy }),
    status: Plan.STATUS.QUEUED, step: "", error: "", note: "",
    done: {},            // các bước đã xong: { competitor, profile, plan, login, channel, setup, nurtureReg }
    createdAt: now, startedAt: 0, finishedAt: 0,
  };
}
