/**
 * Kiểm xem một profile GPM đã có kênh YouTube chưa. CHỈ ĐỌC: mở YouTube Studio rồi nhìn địa chỉ trang, không bấm gì, không tạo kênh.
 *   - Studio chuyển sang trang đăng nhập Google        -> "loggedout"
 *   - Địa chỉ có /channel/UC...                         -> "has" (kèm mã kênh, tên kênh nếu đọc được)
 *   - Vẫn ở youtube.com mà không có mã kênh            -> "none" (tài khoản đã đăng nhập nhưng chưa tạo kênh)
 *   - Còn lại (trang lỗi, proxy chết, trang lạ)        -> "unknown"
 * Phần chạm trình duyệt đi qua `deps` để test không cần GPM thật.
 */

export const CHANNEL_STATUSES = ["has", "none", "loggedout", "unknown"];

/** Phân loại theo địa chỉ trang sau khi mở Studio. Thuần, để test. */
export function classifyStudioUrl(url) {
  const text = String(url || "");
  let host = "";
  try { host = new URL(text).hostname.toLowerCase(); } catch { return { status: "unknown", channelId: "" }; }
  if (host === "accounts.google.com" || host.endsWith(".accounts.google.com")) return { status: "loggedout", channelId: "" };
  const m = /\/channel\/(UC[A-Za-z0-9_-]{10,})/.exec(text);
  if (m && (host === "studio.youtube.com" || host.endsWith(".youtube.com"))) return { status: "has", channelId: m[1] };
  if (host === "youtube.com" || host.endsWith(".youtube.com")) return { status: "none", channelId: "" };
  return { status: "unknown", channelId: "" };
}

const defaultSleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Mở Studio trên `page` và phân loại. Studio tự chuyển hướng vài nhịp (studio -> /channel/UC... hoặc -> trang đăng nhập),
 * nên chờ tới khi địa chỉ đứng yên rồi mới kết luận; "none" phải thấy hai lần liên tiếp mới tin.
 * @returns {Promise<{ status, channelId, channelName }>}
 */
export async function checkChannelOnPage(page, { sleep = defaultSleep, settleMs = 2000, maxWaitMs = 20000 } = {}) {
  await page.goto("https://studio.youtube.com", { waitUntil: "domcontentloaded", timeout: 60000 });
  let last = { status: "unknown", channelId: "" }, same = 0;
  for (let waited = 0; waited <= maxWaitMs; waited += settleMs) {
    await sleep(settleMs);
    const now = classifyStudioUrl(page.url());
    if (now.status === "has" || now.status === "loggedout") { last = now; break; }
    same = now.status === last.status ? same + 1 : 0;
    last = now;
    if (same >= 3) break;   // địa chỉ đứng yên ~4 nhịp liền: không còn chuyển hướng nữa
  }
  let channelName = "";
  if (last.status === "has") {
    try { channelName = String(await page.evaluate(() => { const n = document.querySelector("#entity-name"); return n ? n.textContent : ""; }) || "").trim().slice(0, 120); }
    catch { /* tên kênh chỉ để hiển thị, không đọc được thì thôi */ }
  }
  return { ...last, channelName };
}

/**
 * Kiểm lần lượt nhiều profile (mỗi lúc một profile). Profile đang bận việc khác thì bỏ qua, giữ kết quả cũ.
 * @param {{ profiles:{id:string,name?:string}[], gpmHost:string, signal?:AbortSignal, onProgress?:Function,
 *   deps:{ connectProfile, closeProfile, withProfileLock, save, checkOnPage?, now? } }} o
 * @returns {Promise<{ results:object[], stopped:boolean }>}
 */
export async function runChannelCheck({ profiles, gpmHost, deps, onProgress, signal } = {}) {
  const emit = (e) => { try { onProgress && onProgress(e); } catch { /* giao diện đã đóng */ } };
  const now = deps.now || (() => Date.now());
  const check = deps.checkOnPage || checkChannelOnPage;
  const results = [];
  const list = profiles || [];
  for (let i = 0; i < list.length; i++) {
    if (signal && signal.aborted) return { results, stopped: true };
    const p = list[i], id = String(p.id);
    emit({ type: "checking", profileId: id, name: p.name || id, index: i + 1, total: list.length });
    let rec;
    try {
      rec = await deps.withProfileLock(id, async () => {
        let browser = null;
        try {
          const conn = await deps.connectProfile(gpmHost, id);
          browser = conn && conn.browser;
          const r = await check(conn.page);
          return { status: r.status, channelId: r.channelId || "", channelName: r.channelName || "", checkedAt: now(), error: "" };
        } finally {
          try { await deps.closeProfile(gpmHost, id, { browser }); } catch { /* đóng hụt: lần mở sau app tự dọn */ }
        }
      }, "kiểm kênh YouTube");
      deps.save(id, rec);
    } catch (e) {
      // Không mở được profile (đang bận, GPM lỗi, proxy chết): không ghi đè kết quả cũ, chỉ báo lỗi của lượt này.
      rec = { status: "error", channelId: "", channelName: "", checkedAt: now(), error: String((e && e.message) || e).split("\n")[0] };
    }
    results.push({ profileId: id, ...rec });
    emit({ type: "checked", profileId: id, name: p.name || id, index: i + 1, total: list.length, result: rec });
  }
  return { results, stopped: false };
}

const pad2 = (n) => String(n).padStart(2, "0");
/** Ngày theo giờ máy, dạng 2026-12-31. */
export const localDay = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`; };

/**
 * Lịch tự kiểm kênh: mỗi ngày một lượt, chỉ trong `windowHours` giờ kể từ `hour` (qua khỏi khung đó thì bỏ ngày ấy,
 * để không đóng ngang profile người dùng đang mở tay vào giờ làm việc). Chỉ kiểm profile CHƯA ghi "có kênh" và chưa kiểm trong `recentMs` gần đây.
 * @returns {{ run:boolean, day:string, due:string[] }} run=false: chưa tới giờ / hôm nay chạy rồi
 */
export function planAutoCheck({ profiles, checks, now, hour = 4, lastDay = "", windowHours = 3, recentMs = 20 * 3600000 } = {}) {
  const day = localDay(now), h = new Date(now).getHours(), start = ((Number(hour) % 24) + 24) % 24;
  const inWindow = ((h - start + 24) % 24) < windowHours;
  if (!inWindow || lastDay === day) return { run: false, day, due: [] };
  const due = [];
  for (const p of profiles || []) {
    const id = String(p.id), c = (checks || {})[id];
    if (c && c.status === "has") continue;
    if (c && c.checkedAt && now - c.checkedAt < recentMs) continue;
    due.push(id);
  }
  return { run: true, day, due };
}
