// Nhờ nguồn AI (Cài đặt chung) viết MỘT bình luận cho video đang xem ở Nuôi kênh.
// Cùng cách với assistant/generate.js: AI nộp qua công cụ, app tự kiểm (sheet/nurture-comment.js) và bắt sửa nếu chưa đạt.
// Chỉ gửi cho AI thông tin công khai của video (tiêu đề, kênh, mô tả, vài bình luận); không gửi tên tài khoản hay profile.

import { COMMENT_SYSTEM, buildCommentPrompt, cleanComment, pickStyle } from "../sheet/nurture-comment.js";

const MAX_SUBMITS = 3;
const SCHEMA = { type: "object", properties: { comment: { type: "string", description: "Nội dung bình luận, một dòng." } }, required: ["comment"] };

/**
 * @param {{provider:object, config:object, video:object, signal?:AbortSignal, workDir?:string, rng?:()=>number}} o
 *   `fault: true` = chính nguồn AI hỏng (khác với AI viết ra câu không đạt).
 * @returns {Promise<{ok:true, text:string, style:string}|{ok:false, message:string, fault?:boolean}>}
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
      const r = cleanComment(input && input.comment, video.comments, video);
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
    if (!accepted) return { ok: false, fault: true, message: "AI lỗi: " + String(provider.explain ? provider.explain(err) : (err && err.message) || err).split("\n")[0] };
  }
  if (accepted) return { ok: true, text: accepted, style: pick.style.id + "/" + pick.habit.id };
  return { ok: false, message: lastReason ? "AI viết chưa đạt: " + lastReason : "AI không nộp bình luận nào" };
}

/**
 * Hàm viết bình luận dùng cho runner: lấy nguồn AI ở Cài đặt chung, mỗi lúc chỉ gọi AI một lượt
 * (nhiều profile chạy song song thì xếp hàng), không bao giờ ném lỗi.
 * @param {{ready:()=>object}} svc  getAssistantService(ctx)
 * @param {()=>string} workDir
 * @param {(r:object)=>void} [onResult]  gọi sau mỗi lần viết (để theo dõi nguồn AI còn sống không)
 */
export function makeCommentWriter(svc, workDir, onResult) {
  let chain = Promise.resolve();
  return (video, signal) => {
    const job = chain.then(async () => {
      if (signal && signal.aborted) return { ok: false, message: "đã dừng" };
      let r;
      const rd = svc.ready();
      if (!rd.ok) r = { ok: false, fault: true, message: rd.error };
      else {
        try { r = await writeComment({ provider: rd.provider, config: rd.cfg, video, signal, workDir: workDir() }); }
        catch (e) { r = { ok: false, fault: true, message: String((e && e.message) || e) }; }
      }
      if (signal && signal.aborted) return r; // bị dừng giữa chừng: không tính là AI hỏng
      try { if (typeof onResult === "function") onResult(r); } catch { /* chỉ là theo dõi */ }
      return r;
    });
    chain = job.catch(() => {});
    return job;
  };
}
