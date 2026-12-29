// Tự động tạo channel YouTube: chuyển thể từ script GPM 02.auto_create_channel.
// Hai phần như script gốc: (1) Cài đặt kênh (tag, nội dung dành cho trẻ em, mặc định khi tải lên),
// (2) Tuỳ chỉnh kênh (tên, handle, mô tả) rồi Xuất bản.
//
// LƯU Ý: selector chép từ script GPM cũ, CHƯA kiểm chứng với giao diện YouTube Studio hiện tại.
// Script gốc có khai báo thư mục banner/avatar nhưng KHÔNG có bước tải ảnh nào, nên bản này cũng
// chưa tải avatar/banner.

import { createRequire } from "node:module";
import { forEachProfile, loginOne, checkCancelled, randomDelay } from "./youtube-automation.js";

const ChannelPlan = createRequire(import.meta.url)("../assistant/channel-plan.cjs");

const xp = (s) => `xpath=${s.trim()}`;
const T = 30000; // thời gian chờ tối đa cho mỗi thao tác (ms)

/** Mã kênh (UC...) đọc từ địa chỉ trang YouTube Studio, vd https://studio.youtube.com/channel/UCxxxx/editing/profile. Không có thì "". */
export function channelIdFromUrl(url) {
  const m = /\/channel\/(UC[A-Za-z0-9_-]{10,})/.exec(String(url || ""));
  return m ? m[1] : "";
}

// Nút "Tạo kênh" trong hộp thoại YouTube hiện cho tài khoản Google CHƯA có kênh. CHƯA KIỂM CHỨNG trên
// tài khoản thật: các bộ chọn dưới đây là phỏng đoán theo giao diện YouTube, thử lần lượt từ cụ thể tới chung.
const CREATE_CHANNEL_BUTTONS = [
  "ytd-channel-creation-dialog-renderer #create-channel-button",
  "#create-channel-button",
  'tp-yt-paper-dialog button[aria-label*="Create channel" i]',
  'button:has-text("Create channel")',
  'button:has-text("Tạo kênh")',
];

/**
 * Bảo đảm tài khoản đang đăng nhập có kênh YouTube. Đã có thì không làm gì.
 * Chưa có: bấm nút "Tạo kênh" trong hộp thoại của YouTube (giữ tên mặc định; tên thật do createChannelOne đặt sau).
 * Không tạo được thì ném lỗi rõ ràng để người dùng tạo tay rồi bấm Thử lại.
 * @returns {Promise<{created:boolean}>}
 */
export async function ensureChannel(page, log, wait = randomDelay) {
  const STUDIO = "https://studio.youtube.com";
  await page.goto(STUDIO, { waitUntil: "domcontentloaded", timeout: 60000 });
  await wait(3000, 5000);
  if (channelIdFromUrl(page.url())) { log("tài khoản đã có kênh YouTube"); return { created: false }; }

  log("tài khoản chưa có kênh — tạo kênh YouTube mới");
  const clickCreate = async () => {
    for (const selector of CREATE_CHANNEL_BUTTONS) {
      const btn = page.locator(selector).first();
      if (await btn.isVisible().catch(() => false)) { await btn.click({ timeout: T }); return true; }
    }
    return false;
  };
  let clicked = await clickCreate();
  if (!clicked) {
    // Studio không tự mở hộp thoại -> vào thẳng trang tạo kênh của YouTube.
    await page.goto("https://www.youtube.com/create_channel", { waitUntil: "domcontentloaded", timeout: 60000 });
    await wait(3000, 5000);
    clicked = await clickCreate();
  }
  if (clicked) await wait(6000, 9000);
  checkCancelled();
  await page.goto(STUDIO, { waitUntil: "domcontentloaded", timeout: 60000 });
  await wait(3000, 5000);
  if (!channelIdFromUrl(page.url())) {
    throw new Error(clicked
      ? "đã bấm Tạo kênh nhưng YouTube chưa tạo (có thể đòi xác minh thêm) — mở profile trong GPM, tạo kênh tay rồi bấm Thử lại"
      : "tài khoản chưa có kênh YouTube và app không tìm thấy nút Tạo kênh — mở profile trong GPM, tạo kênh tay rồi bấm Thử lại");
  }
  log("đã tạo kênh YouTube");
  return { created: true };
}

/**
 * Studio có báo handle vừa gõ là không dùng được không (đã có người dùng, sai định dạng...).
 * CHƯA kiểm chứng với giao diện Studio thật: đoán theo cấu trúc ô nhập của Polymer (thuộc tính invalid / phần tử báo lỗi
 * trong khối ytcp-channel-editing-channel-handle). Đọc không được thì coi như không bị từ chối, giống hành vi cũ.
 */
async function handleRejected(page) {
  try {
    const box = "ytcp-channel-editing-channel-handle";
    const n = await page.locator(`${box} [invalid], ${box} .error, ${box} [class*="error-text"], ${box} [class*="invalid"]`).count();
    return n > 0;
  } catch { return false; }
}

/**
 * Bản soạn kênh do AI nộp (và người dùng đã duyệt) cho từng profile: kiểm tra lại bằng đúng bộ luật của giao diện
 * TRƯỚC khi mở bất kỳ profile nào. Trả { profiles (plan đã chuẩn hóa), errors }. Hàm thuần.
 */
export function preparePlanProfiles(list) {
  const errors = [], profiles = [], titles = [], handles = [];
  for (const p of Array.isArray(list) ? list : []) {
    const id = String(p?.id ?? "").trim(), name = String(p?.name ?? "");
    const label = String(p?.label || name || id);
    if (!id) { errors.push(`${label || "(không tên)"}: thiếu Profile ID`); continue; }
    const plan = ChannelPlan.normalizePlan(p.plan);
    for (const e of ChannelPlan.validatePlan(plan, { taken: { titles, handles } })) errors.push(`${label}: ${e}`);
    titles.push(plan.title); handles.push(...plan.handles);
    profiles.push({ id, name, label, plan });
  }
  if (!profiles.length && !errors.length) errors.push("Chưa có kênh nào để tạo");
  return { profiles, errors };
}

/**
 * plan: { title, description, videoDescription, tags, handle | handles[] }.
 * handles là danh sách dự phòng: cái đầu bị Studio từ chối thì thử cái kế; hết danh sách thì báo lỗi và KHÔNG xuất bản.
 * Trả { message, channelId, handle } (channelId rỗng nếu không đọc được từ địa chỉ trang).
 */
export async function createChannelOne(page, plan, log, wait = randomDelay) {
  if (!plan?.title) throw new Error("thiếu tên kênh");
  const handles = (Array.isArray(plan.handles) && plan.handles.length ? plan.handles : [plan.handle]).map((h) => String(h || "").trim()).filter(Boolean);
  let usedHandle = "";

  await page.goto("https://studio.youtube.com", { waitUntil: "domcontentloaded", timeout: 60000 });
  await wait(2000, 3000);

  // ===== Phần 1: Cài đặt kênh =====
  log("cài đặt kênh (tag, mặc định tải lên)");
  await page.click("#settings-item", { timeout: T });
  await wait(1000, 2000);
  await page.click("#channel", { timeout: T });
  await wait(1000, 2000);
  if (plan.tags) {
    await page.locator("#text-input").first().fill(plan.tags, { timeout: T });
    await wait(1000, 2000);
  }
  await page.click(xp('//*[@id="tabsContent"]/tp-yt-paper-tab[2]'), { timeout: T }); // tab Nâng cao
  await wait(1000, 2000);
  await page.click(xp('(//*[@id="radioContainer"])[2]'), { timeout: T });              // không dành cho trẻ em
  await wait(1000, 2000);
  await page.click(xp('//*[@id="uploads"]'), { timeout: T });                          // mặc định khi tải lên
  await wait(1000, 2000);
  if (plan.videoDescription) {
    await page.locator(xp('//*[@id="description-textarea"]/div/textarea')).fill(plan.videoDescription, { timeout: T });
    await wait(1000, 2000);
  }
  await page.click("#privacy-select", { timeout: T });
  await wait(1000, 2000);
  await page.click("#text-item-2", { timeout: T });                                    // chế độ Không công khai
  await wait(1000, 2000);
  if (plan.tags) {
    // Script gốc điền tag lần hai vào ô #text-input của mục mặc định tải lên (ô sau cùng trên trang).
    await page.locator("#text-input").last().fill(plan.tags, { timeout: T });
    await wait(1000, 2000);
  }
  await page.click("#submit-button", { timeout: T });                                  // Lưu
  await wait(5000, 8000);

  // ===== Phần 2: Tuỳ chỉnh kênh =====
  log("tuỳ chỉnh kênh (tên, handle, mô tả)");
  await page.click("#menu-paper-icon-item-7", { timeout: T });                         // Tuỳ chỉnh kênh
  await wait(4000, 6000);
  // Tìm theo thẻ bao chứ không theo chữ gợi ý trong ô: Studio của tài khoản mới hiện theo ngôn ngữ của proxy
  // (đã gặp thật: tiếng Việt, ô ghi "Nhập tên kênh" nên tìm 'Enter channel name' là hết giờ).
  const nameInput = page.locator("ytcp-channel-editing-channel-name input").first();
  await nameInput.click({ timeout: T });
  await nameInput.fill(plan.title, { timeout: T });
  await wait(1000, 2000);
  if (handles.length) {
    const handleInput = page.locator(xp('//ytcp-channel-editing-channel-handle//input'));
    for (const h of handles) {
      await handleInput.click({ timeout: T });
      await handleInput.fill(h, { timeout: T });
      await wait(3000, 4000);
      if (!(await handleRejected(page))) { usedHandle = h; break; }
      log(`handle "${h}" không dùng được, thử cái kế`);
    }
    if (!usedHandle) throw new Error(`cả ${handles.length} handle đều bị YouTube từ chối (${handles.join(", ")}) — chưa xuất bản phần tên/handle/mô tả`);
  }
  if (plan.description) {
    await page.locator(xp('//*[@id="textbox"]')).first().fill(plan.description, { timeout: T });
    await wait(1000, 2000);
  }
  await page.click("#publish-button", { timeout: T });                                 // Xuất bản
  await wait(4000, 6000);
  let channelId = "";
  try { if (typeof page.url === "function") channelId = channelIdFromUrl(page.url()); } catch { /* không đọc được thì để trống */ }
  return { message: "đã tạo channel", channelId, handle: usedHandle };
}

// Ô chọn file ảnh trong trang Tuỳ chỉnh kênh của Studio. Đã xem trên tài khoản thật: ytcp-banner-upload và
// ytcp-profile-image-upload; các tên phía sau là dự phòng.
const ART_HOSTS = {
  avatar: ["ytcp-profile-image-upload", "#profile-image-upload", '[id*="profile-image"]', '[id*="avatar"]'],
  banner: ["ytcp-banner-upload", "#banner-upload", '[id*="banner"]'],
};
const ART_DONE_BUTTONS = ["#editor-dialog #done-button", "ytcp-image-crop-dialog #done-button", "tp-yt-paper-dialog #done-button"];

/** Đưa một file ảnh vào ô chọn file của một mục (ảnh đại diện / banner) rồi bấm Xong ở hộp cắt ảnh. */
async function setArtImage(page, kind, file, wait) {
  let input = null;
  for (const host of ART_HOSTS[kind]) {
    const cand = page.locator(`${host} input[type="file"]`).first();
    if (await cand.count().catch(() => 0)) { input = cand; break; }
  }
  if (!input) throw new Error(`không tìm thấy ô tải ${kind === "avatar" ? "ảnh đại diện" : "banner"} trong Studio`);
  await input.setInputFiles(file, { timeout: T });
  // Hộp "Tùy chỉnh ảnh" chỉ hiện sau khi ảnh tải lên xong (banner 2560x1440 qua proxy có thể mất hàng chục giây).
  // Phải chờ nó hiện, bấm Xong, rồi chờ nó đóng: còn hộp này thì nút Xuất bản bị che và không bấm được.
  const doneBtn = page.locator(ART_DONE_BUTTONS.join(", ")).filter({ visible: true }).first();
  await doneBtn.waitFor({ state: "visible", timeout: 90000 });
  await wait(1500, 2500);
  await doneBtn.click({ timeout: T });
  await page.locator("#editor-dialog #done-button, ytcp-image-crop-dialog #done-button").filter({ visible: true }).first().waitFor({ state: "hidden", timeout: T }).catch(() => {});
  await wait(2000, 3000);
}

/**
 * Thay ảnh đại diện và banner của kênh đang đăng nhập rồi xuất bản.
 * Ảnh nào hỏng thì bỏ qua ảnh đó; không ảnh nào đặt được thì ném lỗi (người gọi coi là cảnh báo, không phải lỗi tạo kênh).
 * @param {{ avatar?:string, banner?:string }} art đường dẫn file ảnh đã cắt đúng cỡ
 * @returns {Promise<{ done:string[], failed:string[] }>}
 */
export async function uploadChannelArt(page, art, log, wait = randomDelay) {
  const id = channelIdFromUrl(page.url());
  if (id) await page.goto(`https://studio.youtube.com/channel/${id}/editing/profile`, { waitUntil: "domcontentloaded", timeout: 60000 });
  else {
    await page.goto("https://studio.youtube.com", { waitUntil: "domcontentloaded", timeout: 60000 });
    await wait(2000, 3000);
    await page.click("#menu-paper-icon-item-7", { timeout: T }); // Tuỳ chỉnh kênh
  }
  await wait(4000, 6000);
  const done = [], failed = [];
  for (const kind of ["banner", "avatar"]) {
    if (!art || !art[kind]) continue;
    checkCancelled();
    try { await setArtImage(page, kind, art[kind], wait); done.push(kind); log(`đã chọn ${kind === "avatar" ? "ảnh đại diện" : "banner"}`); }
    catch (e) { failed.push(kind); log(`⚠️ ${e.message}`); }
  }
  if (!done.length) throw new Error("chưa thay được ảnh nào (giao diện Studio khác với dự tính)");
  await page.click("#publish-button", { timeout: T });
  await wait(4000, 6000);
  return { done, failed };
}

/**
 * Chạy tạo channel trên các profile. Mỗi phần tử profiles cần: id, name, plan,
 * và `account` (tuỳ chọn): có thì đăng nhập trước nếu profile chưa đăng nhập.
 */
export async function runCreateChannel(o) {
  const log = o.onLog || console.log;
  if (!o.profiles?.length) throw new Error("Chưa chọn kênh nào");
  return forEachProfile({
    gpmHost: o.gpmHost, profiles: o.profiles, concurrency: o.concurrency || 1, log, onResult: o.onResult,
    work: async (page, p, plog) => {
      if (p.account) await loginOne(page, p.account, plog); // đã đăng nhập sẵn thì loginOne tự bỏ qua
      checkCancelled();
      return createChannelOne(page, p.plan, plog);
    },
  });
}
