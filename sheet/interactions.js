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

/**
 * Profile có đang đăng nhập YouTube không (xem trên trang YouTube đang mở).
 * true = thấy ảnh đại diện tài khoản; false = thấy nút "Đăng nhập"; null = không rõ (trang chưa vẽ xong, bố cục lạ).
 */
export async function checkSignedIn(page) {
  try {
    const r = await page.evaluate(() => ({
      avatar: !!document.querySelector("ytd-masthead #avatar-btn, button#avatar-btn"),
      signin: !!document.querySelector('ytd-masthead a[href*="ServiceLogin"]'),
    }));
    if (r && r.avatar) return true;
    if (r && r.signin) return false;
    return null;
  } catch { return null; }
}

// ── Bình luận do AI viết (sheet/nurture-comment.js soạn đề, assistant/comment.js gọi AI) ──────────────

const COMMENT_BOX_SELECTORS = ["ytd-comments #simplebox-placeholder", "ytd-comments #placeholder-area", "#simplebox-placeholder"];
const COMMENT_EDITOR_SELECTORS = ["ytd-commentbox #contenteditable-root", "#contenteditable-root"];
const COMMENT_SUBMIT_SELECTORS = ["ytd-commentbox #submit-button button", "ytd-commentbox #submit-button", "#submit-button button"];

/** Cuộn dần xuống tới khi ô bình luận hiện ra (YouTube chỉ nạp phần bình luận khi cuộn tới). */
async function scrollToComments(page, sleepFn) {
  for (let i = 0; i < 12; i++) {
    const box = await findFirst(page, COMMENT_BOX_SELECTORS);
    if (box) { try { await box.scrollIntoViewIfNeeded?.(); } catch { /* vẫn dùng được */ } return box; }
    try { await page.mouse.wheel(0, 500 + Math.floor(Math.random() * 300)); } catch { try { await page.evaluate(() => window.scrollBy(0, 600)); } catch { /* bỏ qua */ } }
    await sleepFn(700 + Math.floor(Math.random() * 500));
  }
  return null;
}

/**
 * Đọc những gì người xem thấy trên trang video: tiêu đề, tên kênh, mô tả, vài bình luận đầu.
 * Không ném lỗi; không đọc được tiêu đề thì trả title rỗng.
 * @returns {Promise<{title:string, channel:string, description:string, comments:string[], commentsOff:boolean}>}
 */
export async function readVideoContext(page, sleepFn = sleep) {
  const empty = { title: "", channel: "", description: "", comments: [], commentsOff: false };
  try {
    const box = await scrollToComments(page, sleepFn);
    await sleepFn(1200);
    const data = await page.evaluate(() => {
      const txt = (sel) => { const n = document.querySelector(sel); return n ? (n.textContent || "").replace(/\s+/g, " ").trim() : ""; };
      return {
        title: txt("ytd-watch-metadata h1") || document.title.replace(/\s*-\s*YouTube\s*$/i, "").replace(/^\(\d+\)\s*/, "").trim(),
        channel: txt("ytd-watch-metadata #channel-name a") || txt("#owner #channel-name"),
        description: txt("#description-inline-expander").slice(0, 900),
        comments: [...document.querySelectorAll("ytd-comment-thread-renderer #content-text")].slice(0, 6).map((n) => (n.textContent || "").replace(/\s+/g, " ").trim()).filter(Boolean),
      };
    });
    return { ...empty, ...(data || {}), commentsOff: !box };
  } catch {
    return empty;
  }
}

/** Tìm câu vừa gửi trong mấy bình luận trên cùng (YouTube chèn bình luận mới của mình lên đầu). Chờ tối đa ~6 giây. */
async function findPostedComment(page, body, sleepFn) {
  for (let i = 0; i < 12; i++) {
    try {
      const r = await page.evaluate((text) => {
        const norm = (x) => String(x || "").replace(/\s+/g, " ").trim();
        for (const th of [...document.querySelectorAll("ytd-comment-thread-renderer")].slice(0, 4)) {
          const t = th.querySelector("#content-text");
          if (!t || norm(t.textContent) !== norm(text)) continue;
          const a = th.querySelector('a[href*="lc="]');
          const m = a ? /[?&]lc=([\w.-]+)/.exec(a.getAttribute("href") || "") : null;
          return { found: true, commentId: m ? m[1] : "" };
        }
        return null;
      }, body);
      if (r && r.found) return { found: true, commentId: String(r.commentId || "") };
    } catch { /* trang đang vẽ lại, thử tiếp */ }
    await sleepFn(500);
  }
  return { found: false, commentId: "" };
}

/**
 * Gõ và gửi một bình luận trên trang video đang mở, theo nhịp của người thật (gõ từng ký tự, có lúc ngừng).
 * Chỉ báo thành công khi ô soạn đóng lại sau khi bấm gửi. Sau đó tìm chính câu vừa gửi trong danh sách bình luận:
 * thấy thì `confirmed: true` kèm `commentId` (để mở thẳng tới bình luận bằng link ...&lc=<id>). Không ném lỗi. `sleepFn` chỉ dùng cho test.
 * Lưu ý: YouTube vẫn hiện bình luận bị giữ ẩn cho chính người viết, nên `confirmed` nghĩa là YouTube đã nhận, chưa chắc người khác thấy.
 * @returns {Promise<{ok:boolean, message?:string, confirmed?:boolean, commentId?:string}>}
 */
export async function postComment(page, text, rng = Math.random, sleepFn = sleep) {
  try {
    const body = String(text || "").trim();
    if (!body) return { ok: false, message: "bình luận trống" };
    const box = await scrollToComments(page, sleepFn);
    if (!box) return { ok: false, message: "video tắt bình luận hoặc không thấy ô bình luận" };
    await sleepFn(600 + Math.floor(rng() * 1200));
    await box.click();
    let editor = null;
    for (let i = 0; i < 20 && !editor; i++) { editor = await findFirst(page, COMMENT_EDITOR_SELECTORS); if (!editor) await sleepFn(200); }
    if (!editor) return { ok: false, message: "ô soạn bình luận không mở — có thể chưa đăng nhập hoặc chưa có kênh" };
    await editor.click();
    for (const ch of body) {
      await page.keyboard.type(ch);
      // người gõ không đều tay: đa số 50-170ms mỗi phím, thỉnh thoảng dừng nghĩ sau dấu cách hoặc dấu câu
      let wait = 50 + Math.floor(rng() * 120);
      if (/[\s,.!?]/.test(ch) && rng() < 0.18) wait += 300 + Math.floor(rng() * 900);
      await sleepFn(wait);
    }
    await sleepFn(700 + Math.floor(rng() * 1500));
    const send = await findFirst(page, COMMENT_SUBMIT_SELECTORS);
    if (!send) return { ok: false, message: "không tìm thấy nút gửi bình luận" };
    await send.click();
    // Gửi xong thì YouTube đóng ô soạn. Ô vẫn còn = chưa gửi được (bị chặn, cần xác minh...).
    for (let i = 0; i < 40; i++) {
      await sleepFn(250);
      const still = await findFirst(page, COMMENT_EDITOR_SELECTORS);
      let visible = false;
      try { visible = !!still && (await still.isVisible()); } catch { visible = false; }
      if (!visible) {
        const seen = await findPostedComment(page, body, sleepFn);
        try { await page.evaluate(() => window.scrollTo({ top: 0, behavior: "smooth" })); } catch { /* bỏ qua */ }
        return { ok: true, confirmed: seen.found, commentId: seen.commentId };
      }
    }
    return { ok: false, message: "YouTube chưa nhận bình luận (ô soạn không đóng sau khi bấm gửi)" };
  } catch (err) {
    return { ok: false, message: String(err?.message || err) };
  }
}
