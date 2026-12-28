/* Bản soạn kênh do AI nộp: chuẩn hóa, kiểm tra, chia profile cho kênh đối thủ, dựng nội dung thêm kênh.
 * Hàm THUẦN (không đụng DOM/mạng) để test được và để giao diện lẫn tiến trình chính dùng CHUNG một bộ luật:
 * giao diện tô đỏ ô sai, tiến trình chính kiểm tra lại trước khi mở profile.
 *
 * Dùng như script thường trong trình duyệt (window.ChannelPlan) và require() / import ở tiến trình chính.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.ChannelPlan = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  const LIMITS = { titleMin: 3, titleMax: 50, handleMin: 3, handleMax: 30, handleCount: 3, description: 1000, videoDescription: 1000, tags: 500 };
  const MAX_CHANNEL_NAME = 60; // giới hạn tên kênh trong app (giống channel-clone.cjs)
  const HANDLE_RE = /^[A-Za-z0-9._-]+$/;

  const str = (v) => (v == null ? "" : String(v)).trim();
  const low = (v) => str(v).toLowerCase();
  const cleanHandle = (v) => str(v).replace(/^@+/, "");

  /** Đưa một bản AI nộp (hoặc người dùng sửa) về đúng dạng. Không báo lỗi; kiểm tra là việc của validatePlan. */
  function normalizePlan(raw) {
    const src = raw && typeof raw === "object" ? raw : {};
    let handles = Array.isArray(src.handles) ? src.handles : (src.handle ? [src.handle] : []);
    handles = handles.map(cleanHandle).filter(Boolean);
    const tags = Array.isArray(src.tags) ? src.tags.map(str).filter(Boolean).join(", ") : str(src.tags);
    const plan = { title: str(src.title), handles, description: str(src.description), videoDescription: str(src.videoDescription), tags };
    // topic: một dòng nói kênh làm chủ đề gì (để ghi chú trong app). Không bắt buộc, không đưa lên YouTube.
    const topic = str(src.topic).replace(/\s+/g, " ").slice(0, 160);
    if (topic) plan.topic = topic;
    // imageQuery: từ khóa tiếng Anh để tìm ảnh đại diện/banner trên kho ảnh miễn phí. Không bắt buộc.
    const imageQuery = str(src.imageQuery).replace(/\s+/g, " ").slice(0, 60);
    if (imageQuery) plan.imageQuery = imageQuery;
    return plan;
  }

  /** Lỗi của MỘT bản (mảng câu tiếng Việt, rỗng = hợp lệ). `taken` = tên/handle không được trùng. */
  function validatePlan(plan, opts) {
    const p = normalizePlan(plan), errs = [];
    const taken = (opts && opts.taken) || {};
    const takenTitles = new Set((taken.titles || []).map(low).filter(Boolean));
    const takenHandles = new Set((taken.handles || []).map((h) => low(cleanHandle(h))).filter(Boolean));

    if (p.title.length < LIMITS.titleMin) errs.push(`tên kênh phải có ít nhất ${LIMITS.titleMin} ký tự`);
    else if (p.title.length > LIMITS.titleMax) errs.push(`tên kênh dài ${p.title.length} ký tự, tối đa ${LIMITS.titleMax}`);
    else if (takenTitles.has(low(p.title))) errs.push(`tên kênh "${p.title}" đã được dùng (kênh đối thủ, kênh khác trong mẻ hoặc kênh đang có)`);

    if (p.handles.length !== LIMITS.handleCount) errs.push(`cần đúng ${LIMITS.handleCount} handle, đang có ${p.handles.length}`);
    const seen = new Set();
    for (const h of p.handles) {
      if (h.length < LIMITS.handleMin || h.length > LIMITS.handleMax) errs.push(`handle "${h}" phải dài ${LIMITS.handleMin} đến ${LIMITS.handleMax} ký tự`);
      else if (!HANDLE_RE.test(h)) errs.push(`handle "${h}" chỉ được gồm chữ không dấu, số, dấu chấm, gạch dưới, gạch ngang`);
      else if (takenHandles.has(low(h))) errs.push(`handle "${h}" đã được dùng (kênh đối thủ hoặc kênh khác trong mẻ)`);
      else if (seen.has(low(h))) errs.push(`handle "${h}" bị lặp trong cùng một bản`);
      seen.add(low(h));
    }
    if (p.description.length > LIMITS.description) errs.push(`mô tả kênh dài ${p.description.length} ký tự, tối đa ${LIMITS.description}`);
    if (p.videoDescription.length > LIMITS.videoDescription) errs.push(`mô tả video dài ${p.videoDescription.length} ký tự, tối đa ${LIMITS.videoDescription}`);
    if (p.tags.length > LIMITS.tags) errs.push(`tag dài ${p.tags.length} ký tự, tối đa ${LIMITS.tags}`);
    return errs;
  }

  /**
   * Kiểm cả một lượt nộp: đúng số bản, từng bản hợp lệ, và các bản không trùng tên/handle của nhau.
   * Trả { ok, plans (đã chuẩn hóa), errors }. Sai số bản thì báo lỗi, KHÔNG cắt bớt hay độn thêm.
   */
  function validatePlans(plans, opts) {
    const count = opts && opts.count, taken = (opts && opts.taken) || {};
    const list = Array.isArray(plans) ? plans.map(normalizePlan) : [];
    const errors = [];
    if (!Array.isArray(plans)) errors.push("thiếu danh sách plans");
    else if (Number.isInteger(count) && list.length !== count) errors.push(`cần đúng ${count} bản, đang có ${list.length}`);
    const titles = (taken.titles || []).slice(), handles = (taken.handles || []).slice();
    list.forEach((p, i) => {
      for (const e of validatePlan(p, { taken: { titles, handles } })) errors.push(`Bản ${i + 1}: ${e}`);
      titles.push(p.title); handles.push(...p.handles); // bản sau không được trùng bản trước
    });
    return { ok: errors.length === 0, plans: list, errors };
  }

  /** Chia profile cho các kênh đối thủ theo thứ tự; phần dư dồn cho các kênh đầu. Trả { [competitorId]: profileId[] }. */
  function splitEvenly(profileIds, competitorIds) {
    const ps = Array.from(profileIds || []), cs = Array.from(competitorIds || []), out = {};
    if (!cs.length) return out;
    const base = Math.floor(ps.length / cs.length), extra = ps.length % cs.length;
    let at = 0;
    cs.forEach((c, i) => { const n = base + (i < extra ? 1 : 0); out[c] = ps.slice(at, at + n); at += n; });
    return out;
  }

  /** Tên kênh trong app: không trùng (không phân biệt hoa thường), tối đa 60 ký tự. Trùng thì thêm " 2", " 3"... */
  function uniqueName(base, takenNames) {
    const taken = new Set(Array.from(takenNames || [], low));
    // Tên kênh trong app cũng là tên thư mục trên máy: bỏ ký tự Windows cấm và dấu chấm/khoảng trắng ở cuối.
    const rootName = str(base).replace(/[\\/:*?"<>|]/g, " ").replace(/\s+/g, " ").replace(/[. ]+$/, "").trim() || "kenh";
    const make = (suffix) => rootName.slice(0, Math.max(1, MAX_CHANNEL_NAME - suffix.length)).trimEnd() + suffix;
    let name = make("");
    for (let i = 2; taken.has(name.toLowerCase()) && i < 10000; i++) name = make(" " + i);
    return name;
  }

  /**
   * Nội dung gửi server để thêm kênh vừa đặt xong vào danh sách Kênh.
   * cloneBody = ChannelClone.buildCloneBody(kênh mẫu, tên) (cấu hình render, lịch...). Mặc định TẮT cả chạy lẫn upload:
   * người dùng tự bật khi đã xem lại, trừ khi họ chọn "bật luôn".
   */
  function buildChannelBody(o) {
    const src = o || {};
    const body = Object.assign({}, src.cloneBody || {});
    body.name = str(src.name);
    body.gpmProfileId = str(src.profileId);
    const id = str(src.channelId);
    if (id) body.channelUrl = "https://www.youtube.com/channel/" + id;
    const sh = cleanHandle(src.sourceHandle);
    if (sh) body.sourceHandle = "@" + sh;
    body.enabled = !!src.enable;
    body.uploadEnabled = !!src.enable;
    return body;
  }

  return { LIMITS, MAX_CHANNEL_NAME, normalizePlan, validatePlan, validatePlans, splitEvenly, uniqueName, buildChannelBody };
});
