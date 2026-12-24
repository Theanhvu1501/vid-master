/**
 * Veo3 page helpers (minimal)
 * Only the functions the API image path needs.
 */
import { isVeo3LoginUrl } from './constants.js';

export function isLoginPage(url) {
  return isVeo3LoginUrl(url);
}

export async function readPageUserAgent(page) {
  return page.evaluate(() => navigator.userAgent).catch(async () => {
    // Trang không trả lời được (đang chuyển trang/đã đóng): hỏi thẳng trình duyệt qua CDP.
    const session = await page.context().browser().newBrowserCDPSession();
    try { return (await session.send('Browser.getVersion')).userAgent; }
    finally { await session.detach().catch(() => undefined); }
  });
}

/**
 * Mở một tab mới NGAY TRONG profile của Chrome (context mặc định, có cookie đăng nhập Google).
 * KHÔNG dùng browser.newPage(): với Playwright nó tạo một context ẩn danh MỚI, không có cookie nào,
 * nên Flow sẽ luôn đòi đăng nhập.
 */
export async function openTab(browser) {
  const context = browser.contexts()[0];
  if (!context) throw new Error('Chrome chưa có context mặc định (kết nối CDP chưa sẵn sàng).');
  return context.newPage();
}

/** Phiên CDP gắn với một tab (Playwright: tạo từ context, không phải từ page). */
export function cdpSessionFor(page) {
  return page.context().newCDPSession(page);
}

const EMAIL_PATTERN = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i;

export function findEmailInValue(value) {
  if (typeof value === 'string') {
    const match = value.match(EMAIL_PATTERN);
    return match?.[0] ?? null;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      const email = findEmailInValue(item);
      if (email) return email;
    }
    return null;
  }
  if (!value || typeof value !== 'object') return null;
  const entries = Object.entries(value);
  const prioritized = entries.filter(([key]) => /email|mail|account/i.test(key));
  for (const [, item] of prioritized) {
    const email = findEmailInValue(item);
    if (email) return email;
  }
  for (const [, item] of entries) {
    const email = findEmailInValue(item);
    if (email) return email;
  }
  return null;
}

/**
 * Read the logged-in Google account email from the Flow page (best effort).
 */
export async function readVeo3AccountEmail(page) {
  try {
    const data = await page.evaluate(() => {
      const win = window;
      return win.WIZ_global_data ?? null;
    });
    return findEmailInValue(data);
  } catch {
    return null;
  }
}
