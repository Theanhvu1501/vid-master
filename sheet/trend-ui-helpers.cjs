/* Hàm THUẦN cho giao diện tab Nghiên cứu Trend (không đụng DOM/mạng) để test được.
 * Dùng như script thường trong trình duyệt (window.TrendHelpers) và require() trong test. */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.TrendHelpers = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  /** Chuẩn hóa để so khớp tìm kiếm: bỏ dấu tiếng Việt, đ -> d, hạ chữ thường, gộp khoảng trắng. */
  function foldText(s) {
    return String(s ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/đ/g, "d").replace(/Đ/g, "d")
      .toLowerCase().replace(/\s+/g, " ").trim();
  }

  function formatNumber(n) {
    const v = Number(n);
    if (!Number.isFinite(v)) return "0";
    if (v >= 1e9) return (v / 1e9).toFixed(1) + "B";
    if (v >= 1e6) return (v / 1e6).toFixed(1) + "M";
    if (v >= 1e3) return (v / 1e3).toFixed(1) + "K";
    return String(Math.round(v));
  }

  /** "vừa xong", "5 phút trước"... ; chưa có thì "Chưa quét". */
  function formatAgo(iso, now = Date.now()) {
    if (!iso) return "Chưa quét";
    const t = new Date(iso).getTime();
    if (!Number.isFinite(t)) return "Chưa quét";
    const d = Math.max(0, now - t);
    if (d < 60000) return "vừa xong";
    if (d < 3600000) return Math.floor(d / 60000) + " phút trước";
    if (d < 86400000) return Math.floor(d / 3600000) + " giờ trước";
    if (d < 7 * 86400000) return Math.floor(d / 86400000) + " ngày trước";
    return new Date(t).toLocaleDateString("vi-VN");
  }

  /** Giá trị ô "Đăng trong" -> mốc ISO cho publishedAfter. "all"/lạ -> null (không giới hạn). */
  function publishWindowToISO(v, now = Date.now()) {
    const H = 3600000, D = 86400000;
    const ms = { "24h": 24 * H, "48h": 48 * H, "7d": 7 * D, "30d": 30 * D }[v];
    return ms ? new Date(now - ms).toISOString() : null;
  }

  /** Lỗi từ IPC có tiền tố "Error invoking remote method '...': Error: " — bỏ đi cho người dùng đọc. */
  function cleanIpcError(e) {
    const m = String((e && e.message) || e || "Lỗi không rõ");
    return m.replace(/^Error invoking remote method '[^']*':\s*(Error:\s*)?/i, "").trim() || "Lỗi không rõ";
  }

  function scoreClass(score) {
    const s = Number(score) || 0;
    return s >= 10 ? "high" : s >= 5 ? "medium" : "low";
  }

  /**
   * Gom profile GPM theo group để hiện trong ô chọn, có lọc theo từ khóa (tên, id, tên group; không phân biệt dấu/hoa thường).
   * groups: mảng [{id,name}] hoặc map { id: name }. Trả [{ key, name, items }], group có tên xếp theo bảng chữ cái,
   * nhóm "Chung" (không có group) xếp cuối. Không đổi dữ liệu đầu vào.
   */
  function groupGpmProfiles(profiles, groups, query) {
    const gname = new Map();
    if (Array.isArray(groups)) for (const g of groups) gname.set(String(g.id), String(g.name || ""));
    else if (groups && typeof groups === "object") for (const [k, v] of Object.entries(groups)) gname.set(String(k), String(v || ""));
    const q = foldText(query);
    const byGroup = new Map();
    for (const p of Array.isArray(profiles) ? profiles : []) {
      const gk = p.groupId === undefined || p.groupId === null || p.groupId === "" ? "__none" : String(p.groupId);
      const gn = gk === "__none" ? "Chung" : (gname.get(gk) || gk);
      if (q && !(foldText(p.name).includes(q) || foldText(p.id).includes(q) || foldText(gn).includes(q))) continue;
      if (!byGroup.has(gk)) byGroup.set(gk, { key: gk, name: gn, items: [] });
      byGroup.get(gk).items.push(p);
    }
    return [...byGroup.values()].sort((a, b) => {
      if (a.key === "__none") return 1;
      if (b.key === "__none") return -1;
      return a.name.localeCompare(b.name, "vi");
    });
  }

  /** Dòng hiển thị của profile GPM đang chọn: "Tên (Group)"; không có trong danh sách (GPM tắt) thì hiện mã. */
  function gpmLabel(profiles, groups, id) {
    const sid = String(id ?? "").trim();
    if (!sid) return "";
    const p = (profiles || []).find((x) => String(x.id) === sid);
    if (!p) return "Profile " + sid.slice(0, 8) + "…";
    const g = groupGpmProfiles([p], groups, "")[0];
    return `${p.name || p.id} (${g ? g.name : "Chung"})`;
  }

  return { foldText, formatNumber, formatAgo, publishWindowToISO, cleanIpcError, scoreClass, groupGpmProfiles, gpmLabel };
});
