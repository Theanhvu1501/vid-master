/* Clone kênh: tạo tên bản sao và dựng nội dung tạo kênh từ một kênh có sẵn. Hàm THUẦN (không đụng DOM/mạng) để test được.
 *
 * Quy tắc "y hệt": giữ mọi cấu hình của kênh gốc (cách render, lịch, nguồn video, toàn bộ tham số render, AI, preset...).
 * KHÔNG sao chép những thứ định danh riêng của từng kênh: GPM Profile, proxy, link kênh. Một GPM profile chỉ thuộc một kênh,
 * nên sao chép nó sẽ bị server từ chối; người dùng chọn lại khi sửa bản sao.
 *
 * Dùng như script thường trong trình duyệt (window.ChannelClone) và require() trong test.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.ChannelClone = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  const SUFFIX = "_clone";
  const MAX_NAME = 60; // giới hạn tên kênh của server (channel-schema validateName)

  // Trường lõi của kênh được sao chép nguyên văn. Cố ý KHÔNG có: name, gpmProfileId, proxy, channelUrl, id, version.
  const CORE_KEYS = ["enabled", "uploadEnabled", "videosPerDay", "renderMode", "videoSource", "sourceHandle", "postTimes", "monetized", "presetName"];
  // Thiết lập nối video: form tạo kênh vẫn gửi các khóa này nên bản sao cũng gửi, đúng như khi tạo tay.
  const CONCAT_KEYS = ["concatCount", "concatUseThumbs", "concatThumbDuration"];

  const deepCopy = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));

  /**
   * Tên bản sao: "<tên>_clone", nếu trùng thì "<tên>_clone2", "<tên>_clone3"... (không phân biệt hoa thường như server).
   * Luôn ≤ 60 ký tự: tên gốc quá dài thì cắt phần gốc, giữ nguyên hậu tố.
   */
  function cloneName(base, takenNames) {
    const taken = new Set(Array.from(takenNames || [], (n) => String(n).toLowerCase()));
    const root = String(base == null ? "" : base).trim() || "kenh";
    const make = (suffix) => root.slice(0, Math.max(1, MAX_NAME - suffix.length)).trimEnd() + suffix;
    let name = make(SUFFIX);
    for (let i = 2; taken.has(name.toLowerCase()) && i < 10000; i++) name = make(SUFFIX + i);
    return name;
  }

  /** Nội dung gửi lên server để tạo bản sao của kênh `c` (dạng kênh app nhận từ server) với tên `name`. */
  function buildCloneBody(c, name) {
    const src = c || {};
    const body = { name };
    for (const k of CORE_KEYS) if (src[k] !== undefined && src[k] !== null) body[k] = src[k];
    // Tham số render nằm phẳng trong body (server tự phân loại); sao chép sâu để sửa bản sao không đụng bản gốc.
    const params = deepCopy(src.params && typeof src.params === "object" ? src.params : {});
    for (const [k, v] of Object.entries(params)) body[k] = v;
    for (const k of CONCAT_KEYS) if (src[k] !== undefined && src[k] !== null) body[k] = src[k];
    return body;
  }

  return { cloneName, buildCloneBody, CORE_KEYS, CONCAT_KEYS, SUFFIX, MAX_NAME };
});
