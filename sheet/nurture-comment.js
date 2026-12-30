/**
 * Bình luận do AI viết cho Nuôi kênh — phần thuần (không chạm trình duyệt, không gọi AI):
 *   - pickStyle: mỗi bình luận nhận MỘT kiểu viết chọn ngẫu nhiên bằng code, để các bình luận không na ná nhau
 *     (để AI tự chọn thì nó lặp một kiểu).
 *   - buildCommentPrompt: đề bài gửi AI từ những gì đọc được trên trang video.
 *   - cleanComment: lọc câu AI trả về trước khi đăng; câu lộ chất máy thì bỏ, không đăng.
 */

/** Các kiểu viết của người xem thật. `weight` = độ hay gặp. */
export const STYLES = [
  { id: "react", weight: 5, brief: "Một phản ứng ngắn về MỘT chi tiết cụ thể trong video (không khen chung chung). 4-12 từ." },
  { id: "detail", weight: 4, brief: "Nhắc đúng một ý hoặc một đoạn trong video và nói vì sao bạn để ý tới nó. 10-22 từ." },
  { id: "question", weight: 3, brief: "Một câu hỏi thật mà người xem sẽ thắc mắc sau khi xem, liên quan trực tiếp tới nội dung. 6-16 từ." },
  { id: "relate", weight: 3, brief: "Liên hệ nhanh tới trải nghiệm của chính bạn về đúng chủ đề này. 10-24 từ." },
  { id: "opinion", weight: 2, brief: "Một ý kiến riêng, có thể hơi khác với video nhưng lịch sự. 10-22 từ." },
  { id: "joke", weight: 1, brief: "Một câu đùa nhẹ, tự nhiên, bám vào nội dung video. 5-14 từ." },
];

/** Thói quen gõ của người thật, cũng chọn ngẫu nhiên. */
export const HABITS = [
  { id: "plain", weight: 5, brief: "Viết bình thường, có thể bỏ dấu chấm cuối câu." },
  { id: "lower", weight: 3, brief: "Viết thường toàn bộ, không viết hoa đầu câu, không chấm cuối câu." },
  { id: "emoji", weight: 2, brief: "Kết thúc bằng đúng một emoji hợp ngữ cảnh." },
  { id: "casual", weight: 2, brief: "Dùng một từ nói chuyện đời thường của ngôn ngữ đó (kiểu nói miệng), không trang trọng." },
];

function weighted(list, rng) {
  const total = list.reduce((s, x) => s + x.weight, 0);
  let r = rng() * total;
  for (const x of list) { r -= x.weight; if (r < 0) return x; }
  return list[list.length - 1];
}
/** @returns {{style:object, habit:object}} */
export function pickStyle(rng = Math.random) { return { style: weighted(STYLES, rng), habit: weighted(HABITS, rng) }; }

const clip = (s, n) => { const t = String(s || "").replace(/\s+/g, " ").trim(); return t.length > n ? t.slice(0, n) + "…" : t; };

export const COMMENT_SYSTEM = [
  "Bạn viết MỘT bình luận YouTube như một người xem bình thường vừa xem xong video.",
  "Nguyên tắc:",
  "- Viết bằng đúng ngôn ngữ của tiêu đề video và của các bình luận mẫu (video tiếng Nhật thì viết tiếng Nhật, tiếng Anh thì tiếng Anh...).",
  "- Chỉ dựa vào thông tin được cung cấp. Không bịa chi tiết video không có (mốc thời gian, con số, tên người).",
  "- Nghe như người thật gõ vội: ngắn, tự nhiên, có thể không tròn câu. Không văn mẫu, không liệt kê, không gạch đầu dòng.",
  "- Cấm các câu khen rỗng dùng cho video nào cũng được (kiểu \"video hay quá\", \"great video\", \"thanks for sharing\").",
  "- Không hashtag, không link, không @ai, không mời đăng ký kênh, không quảng cáo, không nhắc tới AI hay việc được nhờ viết.",
  "- Không dùng dấu gạch ngang dài, không dấu ngoặc kép bao cả câu, không quá một emoji.",
  "- Không lặp lại ý hay câu chữ của các bình luận mẫu.",
  "Nộp bình luận bằng công cụ submit_comment. Không viết gì khác.",
].join("\n");

/**
 * @param {{title:string, channel?:string, description?:string, comments?:string[]}} video  đọc từ trang video
 * @param {{style:object, habit:object}} pick  kết quả pickStyle
 */
export function buildCommentPrompt(video, pick) {
  const v = video || {}, lines = [];
  lines.push("Tiêu đề video: " + clip(v.title, 200));
  if (v.channel) lines.push("Kênh: " + clip(v.channel, 80));
  if (v.description) lines.push("Mô tả (trích): " + clip(v.description, 700));
  const samples = (v.comments || []).map((c) => clip(c, 160)).filter(Boolean).slice(0, 6);
  if (samples.length) lines.push("Vài bình luận người khác đã viết (để biết ngôn ngữ và giọng điệu, KHÔNG chép lại):\n" + samples.map((c) => "- " + c).join("\n"));
  lines.push("");
  lines.push("Kiểu bình luận lần này: " + pick.style.brief);
  lines.push("Cách gõ: " + pick.habit.brief);
  return lines.join("\n");
}

const GENERIC = /^(great|nice|good|awesome|amazing|cool) (video|content|work|job)[.!]*$|^(video|clip) (hay|tuyệt|đỉnh)( quá| lắm| thật)?[.!]*$|^thanks? (for sharing|you)[.!]*$|^(hay|tuyệt vời|cảm ơn)( quá| bạn| ad)?[.!]*$/i;
// Câu khen rỗng ở các ngôn ngữ hay gặp: cả câu chỉ là một trong các cụm này (không tính dấu câu, emoji) thì bỏ.
const normPhrase = (x) => String(x || "").toLowerCase().normalize("NFC").replace(/[^\p{L}\p{M}\p{N}]+/gu, " ").trim();
const GENERIC_PHRASES = new Set([
  "great video", "nice video", "good video", "awesome video", "amazing video", "cool video", "love this video", "love this", "love it", "i love it", "nice", "great", "cool", "awesome", "amazing", "wow", "good job", "great job", "nice job", "nice work", "great work", "well done", "great content", "thanks for sharing", "thank you", "thanks", "thank you for sharing", "thanks for the video", "very good", "so good", "first",
  "video hay", "video hay quá", "hay quá", "hay", "tuyệt vời", "tuyệt", "quá hay", "quá đỉnh", "đỉnh", "cảm ơn", "cảm ơn bạn", "cảm ơn ad", "video rất hay", "rất hay",
  "最高", "すごい", "凄い", "いい動画", "良い動画", "素晴らしい", "ありがとう", "ありがとうございます", "面白い", "面白かった", "神動画", "いいね",
  "좋아요", "최고", "최고예요", "대박", "감사합니다", "잘 봤습니다", "잘봤습니다", "좋은 영상", "좋은 영상 감사합니다", "영상 감사합니다", "멋져요",
  "好看", "太棒了", "很好", "谢谢分享", "謝謝分享", "赞", "讚", "厉害", "厲害",
  "buen video", "buen vídeo", "excelente video", "gran video", "muy bueno", "muy buen video", "me encanta", "gracias", "gracias por compartir", "excelente",
  "ótimo vídeo", "bom vídeo", "muito bom", "obrigado", "obrigada", "adorei", "top",
  "mantap", "keren", "bagus", "video bagus", "terima kasih", "mantul",
  "สุดยอด", "ดีมาก", "ขอบคุณครับ", "ขอบคุณค่ะ", "ชอบมาก",
  "tolles video", "super video", "danke", "super", "super vidéo", "merci", "génial", "bravo",
  "классное видео", "отличное видео", "супер", "спасибо", "класс",
].map(normPhrase));
// ── Ngôn ngữ: câu AI viết phải cùng hệ chữ với video (không chỉ dặn AI, mà app tự đối chiếu) ──────────────
const SCRIPTS = [
  ["kana", /[\u3040-\u30ff\uff66-\uff9f]/gu, "tiếng Nhật"], ["hangul", /[\uac00-\ud7af\u1100-\u11ff\u3130-\u318f]/gu, "tiếng Hàn"], ["han", /\p{Script=Han}/gu, "chữ Hán"],
  ["cyrillic", /\p{Script=Cyrillic}/gu, "chữ Kirin (tiếng Nga...)"], ["thai", /\p{Script=Thai}/gu, "tiếng Thái"], ["arabic", /\p{Script=Arabic}/gu, "chữ Ả Rập"],
  ["devanagari", /\p{Script=Devanagari}/gu, "chữ Hindi"], ["latin", /\p{Script=Latin}/gu, "chữ Latinh"],
];
const SCRIPT_NAME = Object.fromEntries(SCRIPTS.map(([id, , name]) => [id, name]));
// Chữ chỉ tiếng Việt mới có (đ, ă, ơ, ư và các nguyên âm mang dấu thanh riêng của tiếng Việt).
const VIET = /[đăơưĐĂƠƯ\u1ea0-\u1ef9]/gu;

/**
 * Hệ chữ chiếm đa số trong một đoạn. Có kana thì coi là tiếng Nhật dù nhiều chữ Hán (tiếng Nhật trộn cả hai).
 * @returns {{script:string, letters:number, viet:number}} script "" = không đủ chữ để kết luận
 */
export function scriptOf(text) {
  const t = String(text || "").normalize("NFC"), n = {};
  let letters = 0, best = "";
  for (const [id, re] of SCRIPTS) { n[id] = (t.match(re) || []).length; letters += n[id]; }
  for (const [id] of SCRIPTS) if (n[id] > (n[best] || 0)) best = id;
  if (n.kana >= 2 && (best === "han" || n.kana * 4 >= n[best])) best = "kana";
  return { script: letters >= 2 ? best : "", letters, viet: (t.match(VIET) || []).length };
}

/**
 * Bình luận có lệch ngôn ngữ so với video không. Chỉ bắt các ca chắc chắn: khác hẳn hệ chữ, hoặc tiếng Việt trên video không phải tiếng Việt.
 * Hai thứ tiếng cùng chữ Latinh (Anh / Tây Ban Nha...) thì app không phân biệt được, vẫn dựa vào lời dặn cho AI.
 * @returns {string} "" = ổn; ngược lại là lý do để báo cho AI viết lại
 */
export function languageMismatch(comment, video) {
  const v = video || {}, samples = (v.comments || []).slice(0, 6).join(" ");
  // Tiêu đề hay bị chèn chữ tiếng Anh; bình luận của người xem mới cho biết khán giả gõ tiếng gì -> ưu tiên bình luận mẫu nếu đủ dài.
  const s = scriptOf(samples), ref = s.letters >= 20 ? s : scriptOf([v.title, samples].join(" "));
  const c = scriptOf(comment);
  if (!ref.script || !c.script) return "";
  const same = (a, b) => a === b || (a === "kana" && b === "han") || (a === "han" && b === "kana");
  if (!same(ref.script, c.script)) return `video này dùng ${SCRIPT_NAME[ref.script]}, bình luận phải viết bằng đúng ngôn ngữ đó (bạn đang viết ${SCRIPT_NAME[c.script]})`;
  if (ref.script === "latin" && ref.letters >= 20 && ref.viet === 0 && c.viet > 0) return "video này không phải tiếng Việt, bình luận phải viết bằng đúng ngôn ngữ của video";
  if (ref.script === "latin" && ref.letters >= 20 && ref.viet >= 3 && c.viet === 0 && c.letters >= 25) return "video này là tiếng Việt, bình luận phải viết bằng tiếng Việt có dấu";
  return "";
}

const AI_TELL = /\b(as an ai|language model|i can(?:'|no)t (?:watch|view)|chatgpt|claude)\b|là một (ai|trí tuệ nhân tạo|mô hình)|tôi không thể xem/i;
const EMOJI = /\p{Extended_Pictographic}/gu;

/**
 * Lọc câu AI trả về. Sửa được thì sửa (bỏ ngoặc kép bao ngoài, gộp dòng), không thì từ chối kèm lý do.
 * @param {string} raw
 * @param {string[]} [existing] bình luận đã có trên video, để không đăng câu trùng
 * @param {object} [video] thông tin video (tiêu đề, bình luận mẫu) để đối chiếu ngôn ngữ; bỏ trống thì không đối chiếu
 * @returns {{ok:true, text:string}|{ok:false, reason:string}}
 */
export function cleanComment(raw, existing = [], video = null) {
  let t = String(raw == null ? "" : raw).replace(/\s+/g, " ").trim();
  t = t.replace(/^["'“”‘’«»「『]+|["'“”‘’«»」』]+$/g, "").trim();
  t = t.replace(/\s*[—–]\s*/g, ", ");
  if (!t) return { ok: false, reason: "bình luận trống" };
  if (t.length < 3) return { ok: false, reason: "bình luận quá ngắn" };
  if (t.length > 220) return { ok: false, reason: "bình luận quá dài (tối đa 220 ký tự)" };
  if (/https?:\/\/|www\.|\.(com|net|org|vn|io)\b/i.test(t)) return { ok: false, reason: "không được có link" };
  if (/(^|\s)[#@][\p{L}\p{N}_]+/u.test(t)) return { ok: false, reason: "không được có hashtag hay @tên" };
  if (AI_TELL.test(t)) return { ok: false, reason: "không được nhắc tới AI" };
  if (GENERIC.test(t) || GENERIC_PHRASES.has(normPhrase(t))) return { ok: false, reason: "câu khen chung chung, video nào cũng dùng được; hãy bám vào nội dung video này" };
  if ((t.match(EMOJI) || []).length > 1) return { ok: false, reason: "tối đa một emoji" };
  if (/(subscribe|đăng ký kênh|sub (cho|kênh)|check out my)/i.test(t)) return { ok: false, reason: "không được mời đăng ký hay quảng cáo" };
  const norm = (x) => String(x || "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  const n = norm(t);
  if ((existing || []).some((c) => norm(c) === n)) return { ok: false, reason: "trùng với một bình luận đã có" };
  const lang = video ? languageMismatch(t, video) : "";
  if (lang) return { ok: false, reason: lang };
  return { ok: true, text: t };
}
