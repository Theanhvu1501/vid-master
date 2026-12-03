/**
 * Quyết định và thực hiện like/dislike/comment cho nuôi kênh.
 *
 * - planInteractions: hàm thuần, dùng rng tiêm vào để deterministic.
 * - likeVideo/dislikeVideo/trySuggestionComment: helper trình duyệt (Playwright page),
 *   không bao giờ ném lỗi ra ngoài.
 */

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ── Selectors cho like/dislike (spec §6.6) ───────────────────────────────────
const LIKE_SELECTORS = [
  "#top-level-buttons-computed like-button-view-model button",
  "like-button-view-model button",
  "#segmented-like-button button",
  'button[aria-label*="like" i]',
  'xpath=//*[@id="top-level-buttons-computed"]//like-button-view-model//button',
];

const DISLIKE_SELECTORS = [
  "dislike-button-view-model button",
  "#segmented-dislike-button button",
  'button[aria-label*="dislike" i]',
];

// ── planInteractions ─────────────────────────────────────────────────────────

/**
 * Quyết định hành động cho một video.
 *
 * Quy tắc:
 *  - Không like và dislike cùng lúc.
 *  - Bỏ qua like khi state.likes >= maxLikes hoặc remainingLikesToday <= 0.
 *  - Bỏ qua comment khi state.comments >= maxComments hoặc remainingCommentsToday <= 0.
 *  - Dùng rng() (trả [0,1)) để quyết định theo tỉ lệ.
 */
export function planInteractions(cfg, rng = Math.random) {
  const {
    likeRate = 0.2,
    dislikeRate = 0,
    commentRate = 0.1,
    maxLikes = 3,
    maxComments = 1,
    remainingLikesToday,
    remainingCommentsToday,
    state = {},
  } = cfg || {};

  const likes = state.likes || 0;
  const comments = state.comments || 0;

  const canLike =
    likes < maxLikes &&
    (remainingLikesToday == null || remainingLikesToday > 0);

  const canComment =
    comments < maxComments &&
    (remainingCommentsToday == null || remainingCommentsToday > 0);

  // Roll từng hành động riêng để deterministic khi inject rng.
  const like = canLike && rng() < likeRate;
  const dislike = !like && rng() < dislikeRate;
  const comment = canComment && rng() < commentRate;

  return { like, dislike, comment };
}

// ── Browser helpers ──────────────────────────────────────────────────────────

/**
 * Tìm phần tử đầu tiên khớp trong danh sách selector, trả về null nếu không thấy.
 */
async function findFirst(page, selectors) {
  for (const sel of selectors) {
    try {
      const el = await page.$(sel);
      if (el) return el;
    } catch {
      // selector lỗi thì bỏ qua, thử tiếp
    }
  }
  return null;
}

/**
 * Kiểm tra nút đã được bấm chưa (aria-pressed="true").
 */
async function isPressed(el) {
  try {
    const val = await el.getAttribute("aria-pressed");
    return val === "true";
  } catch {
    return false;
  }
}

/**
 * Like video trên trang YouTube hiện tại.
 * - Nghỉ 1–3s trước khi bấm.
 * - Kiểm tra aria-pressed để không bấm lại / không unlike.
 * - Sau khi bấm, tìm lại nút và chỉ báo thành công khi aria-pressed="true".
 *   (Click có thể bị chặn hoặc mở hộp đăng nhập, khi đó like không xảy ra.)
 * - Không ném lỗi. `sleepFn` chỉ dùng cho test.
 */
export async function likeVideo(page, rng = Math.random, sleepFn = sleep) {
  try {
    const delay = 1000 + Math.floor(rng() * 2000);
    await sleepFn(delay);
    const btn = await findFirst(page, LIKE_SELECTORS);
    if (!btn) return { ok: false, message: "không tìm thấy nút like" };
    if (await isPressed(btn)) return { ok: true, already: true, message: "đã like rồi" };
    await btn.click();

    // YouTube render lại nút sau click: tìm lại phần tử mới thay vì đọc node cũ.
    for (let i = 0; i < 10; i++) {
      const cur = (await findFirst(page, LIKE_SELECTORS)) || btn;
      if (await isPressed(cur)) return { ok: true };
      await sleepFn(150);
    }
    return { ok: false, message: "nút like không bật — có thể chưa đăng nhập hoặc YouTube chặn" };
  } catch (err) {
    return { ok: false, message: String(err?.message || err) };
  }
}

/**
 * Dislike video trên trang YouTube hiện tại.
 * - Nghỉ 1–3s trước khi bấm.
 * - Kiểm tra aria-pressed để không bấm lại.
 * - Không ném lỗi.
 */
export async function dislikeVideo(page, rng = Math.random) {
  try {
    const delay = 1000 + Math.floor(rng() * 2000);
    await sleep(delay);
    const btn = await findFirst(page, DISLIKE_SELECTORS);
    if (!btn) return { ok: false, message: "không tìm thấy nút dislike" };
    if (await isPressed(btn)) return { ok: true, already: true, message: "đã dislike rồi" };
    await btn.click();
    return { ok: true };
  } catch (err) {
    return { ok: false, message: String(err?.message || err) };
  }
}

/**
 * Thử comment bằng gợi ý có sẵn (do extension chèn).
 * - Adapter tắt → { ok: false, message: "adapter tắt" }.
 * - Thiếu selector gợi ý → bỏ qua an toàn.
 * - Bắt mọi lỗi, không ném.
 */
export async function trySuggestionComment(page, adapter, rng = Math.random) {
  try {
    if (!adapter || !adapter.enabled) {
      return { ok: false, message: "adapter tắt" };
    }

    // Mở ô comment nếu có selector.
    if (adapter.openSelector) {
      try {
        const opener = await page.$(adapter.openSelector);
        if (opener) await opener.click();
      } catch {
        // không mở được thì cứ tiếp tục, có thể ô đã mở sẵn
      }
    }

    const waitMs = adapter.waitMs || 4000;
    await sleep(waitMs);

    if (!adapter.suggestionSelector) {
      return { ok: false, message: "thiếu suggestionSelector" };
    }

    const suggestions = await page.$$(adapter.suggestionSelector);
    // Lọc phần tử hiển thị (visible).
    const visible = [];
    for (const s of suggestions) {
      try {
        if (await s.isVisible()) visible.push(s);
      } catch {
        // bỏ qua
      }
    }

    if (visible.length === 0) {
      return { ok: false, message: "không có gợi ý hiển thị" };
    }

    const pick = visible[Math.floor(rng() * visible.length)];
    await pick.scrollIntoViewIfNeeded?.();
    await pick.click();

    let sent = false;
    if (adapter.sendSelector) {
      const sendDelay = 500 + Math.floor(rng() * 1000);
      await sleep(sendDelay);
      try {
        const sendBtn = await page.$(adapter.sendSelector);
        if (sendBtn) {
          await sendBtn.click();
          sent = true;
        }
      } catch {
        // gửi lỗi thì vẫn ghi nhận đã chọn gợi ý
      }
    }

    return { ok: true, clickedSuggestion: true, sent };
  } catch (err) {
    return { ok: false, message: String(err?.message || err) };
  }
}
