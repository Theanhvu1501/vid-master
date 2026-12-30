// Nhờ nguồn AI (Cài đặt chung) viết MỘT bình luận cho video đang xem ở Nuôi kênh.
// Cùng cách với assistant/generate.js: AI nộp qua công cụ, app tự kiểm (sheet/nurture-comment.js) và bắt sửa nếu chưa đạt.
// Chỉ gửi cho AI thông tin công khai của video (tiêu đề, kênh, mô tả, vài bình luận); không gửi tên tài khoản hay profile.

import { COMMENT_SYSTEM, buildCommentPrompt, cleanComment, pickStyle } from "../sheet/nurture-comment.js";

const MAX_SUBMITS = 3;
const SCHEMA = { type: "object", properties: { comment: { type: "string", description: "Nội dung bình luận, một dòng." } }, required: ["comment"] };

/**
 * @param {{provider:object, config:object, video:object, signal?:AbortSignal, workDir?:string, rng?:()=>number}} o
 * @returns {Promise<{ok:true, text:string, style:string}|{ok:false, message:string}>}
 */
export async function writeComment({ provider, config, video, signal, workDir, rng = Math.random }) {
  if (!video || !String(video.title || "").trim()) return { ok: false, message: "không đọc được tiêu đề video" };
  const pick = pickStyle(rng);
  let accepted = "", lastReason = "", submits = 0;
  const tool = {
    name: "submit_comment",
    description: "Nộp bình luận đã viết. Nếu công cụ báo chưa đạt, viết lại theo lý do được nêu rồi nộp lại.",
    schema: SCHEMA,
    label: () => "nộp bình luận",
    run: async (input) => {
      if (accepted) return "Đã nhận rồi. Hãy kết thúc.";
      submits++;
      const r = cleanComment(input && input.comment, video.comments);
      if (r.ok) { accepted = r.text; return "Đã nhận. Việc của bạn đã xong, hãy kết thúc."; }
      lastReason = r.reason;
      if (submits >= MAX_SUBMITS) return "Vẫn chưa đạt, dừng tại đây: " + r.reason;
      return "Chưa nhận: " + r.reason + ". Viết lại rồi nộp lại.";
    },
  };
  try {
    await provider.runTurn({
      session: provider.createSession(), config, system: COMMENT_SYSTEM, tools: [tool],
      userText: buildCommentPrompt(video, pick), emit: () => {}, signal, workDir,
      shouldStop: () => !!accepted || submits >= MAX_SUBMITS,
    });
  } catch (err) {
    if (!accepted) return { ok: false, message: "AI lỗi: " + String(provider.explain ? provider.explain(err) : (err && err.message) || err).split("\n")[0] };
  }
  if (accepted) return { ok: true, text: accepted, style: pick.style.id + "/" + pick.habit.id };
  return { ok: false, message: lastReason ? "AI viết chưa đạt: " + lastReason : "AI không nộp bình luận nào" };
}

/**
 * Hàm viết bình luận dùng cho runner: lấy nguồn AI ở Cài đặt chung, mỗi lúc chỉ gọi AI một lượt
 * (nhiều profile chạy song song thì xếp hàng), không bao giờ ném lỗi.
 * @param {{ready:()=>object}} svc  getAssistantService(ctx)
 * @param {()=>string} workDir
 */
export function makeCommentWriter(svc, workDir) {
  let chain = Promise.resolve();
  return (video, signal) => {
    const job = chain.then(async () => {
      if (signal && signal.aborted) return { ok: false, message: "đã dừng" };
      const rd = svc.ready();
      if (!rd.ok) return { ok: false, message: rd.error };
      try { return await writeComment({ provider: rd.provider, config: rd.cfg, video, signal, workDir: workDir() }); }
      catch (e) { return { ok: false, message: String((e && e.message) || e) }; }
    });
    chain = job.catch(() => {});
    return job;
  };
}
