/**
 * Tình trạng Nuôi kênh — phần thuần: xếp loại lỗi của lần chạy gần nhất để người dùng biết lỗi nào phải tự xử lý,
 * và tóm tắt hôm nay đã chạy được bao nhiêu.
 */

const KINDS = [
  // action: true = người dùng phải làm gì đó thì mới hết; false = thường tự hết ở lượt sau
  { kind: "deleted", action: true, re: /PROFILE_IN_TRASH|profile[^"]*not[ _]?found|PROFILE_NOT_FOUND/i, label: "Profile đã bị xóa trong GPM", fix: "Bỏ profile này khỏi Nuôi kênh, hoặc khôi phục nó trong GPM." },
  { kind: "loggedout", action: true, re: /đăng xuất|chưa đăng nhập|not signed in/i, label: "Đã đăng xuất khỏi YouTube", fix: "Mở profile trong GPM và đăng nhập lại tài khoản Google." },
  { kind: "proxy", action: true, re: /proxy|ERR_(TUNNEL|CONNECTION|TIMED_OUT|NAME_NOT_RESOLVED|INTERNET|ADDRESS|SOCKS)/i, label: "Proxy không kết nối được", fix: "Kiểm tra hoặc đổi proxy của profile trong GPM." },
  { kind: "busy", action: false, re: /đang chạy một tác vụ khác/i, label: "Profile đang bận việc khác", fix: "Lượt sau sẽ chạy lại." },
  { kind: "closed", action: false, re: /has been closed|Target closed|browser.*disconnected|Session closed/i, label: "Trình duyệt bị đóng giữa chừng", fix: "Lượt sau sẽ chạy lại. Đừng đóng cửa sổ profile khi app đang chạy." },
  { kind: "gpm", action: false, re: /GPM HTTP|GPM error|GPM lỗi|GPM \(|ECONNREFUSED|fetch failed|không trả địa chỉ CDP/i, label: "GPM Login không mở được profile", fix: "Kiểm tra GPM Login đang mở; lượt sau sẽ chạy lại." },
];

/**
 * Xếp loại một thông báo lỗi. Bị dừng tay không tính là lỗi -> null.
 * @returns {{kind:string, label:string, fix:string, action:boolean, message:string}|null}
 */
export function classifyError(message) {
  const m = String(message == null ? "" : message).trim();
  if (!m || /^Đã dừng/i.test(m)) return null;
  const k = KINDS.find((x) => x.re.test(m));
  return k ? { kind: k.kind, label: k.label, fix: k.fix, action: k.action, message: m.slice(0, 300) } : { kind: "other", label: "Lỗi khác", fix: "Xem dòng lỗi trong nhật ký.", action: false, message: m.slice(0, 300) };
}

/**
 * Vấn đề hiện tại của từng profile, lấy từ kết quả lần chạy GẦN NHẤT (profile.lastResult): lần sau chạy ổn thì hết.
 * Nhiều lỗi thì ưu tiên lỗi cần người dùng xử lý.
 * @returns {Record<string, {kind,label,fix,action,message}>}  khóa là gpmProfileId
 */
export function issuesOf(profiles) {
  const out = {};
  for (const p of Array.isArray(profiles) ? profiles : []) {
    const id = String((p && p.gpmProfileId) || ""), r = p && p.lastResult;
    if (!id || !r || r.ok || !Array.isArray(r.errors)) continue;
    const found = r.errors.map(classifyError).filter(Boolean);
    const pick = found.find((x) => x.action) || found[0];
    if (pick) out[id] = pick;
  }
  return out;
}

/** Tóm tắt một ngày từ sổ ngày ({ [profileId]: {runs, liked, commented} }): số profile đã chạy, tổng like, tổng bình luận. */
export function daySummary(dayRecord) {
  const n = (v) => { const x = Math.floor(Number(v)); return Number.isFinite(x) && x > 0 ? x : 0; };
  let ran = 0, runs = 0, liked = 0, commented = 0;
  for (const rec of Object.values(dayRecord && typeof dayRecord === "object" ? dayRecord : {})) {
    if (!rec || typeof rec !== "object") continue;
    if (n(rec.runs)) ran++;
    runs += n(rec.runs); liked += n(rec.liked); commented += n(rec.commented);
  }
  return { ran, runs, liked, commented };
}
