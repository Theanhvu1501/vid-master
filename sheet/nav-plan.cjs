// Menu trái gộp theo VIỆC — phần THUẦN (không đụng DOM), dùng chung cho giao diện (nav-groups.js) và test.
// Mỗi mục menu là một việc ("Tạo kênh"); các trang cũ của việc đó thành tab con ở đầu trang.
// Không trang nào bị bỏ hay bị giấu: chỉ đổi đường đi tới trang.
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.NavPlan = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  // Thứ tự trong mảng = thứ tự trên menu. Mục có `tab` là trang đứng riêng; mục có `items` là một nhóm gộp.
  // `aka`: tên cũ của trang, hiện mờ cạnh tên mới vì nhiều chỗ khác trong app (và người dùng cũ) vẫn gọi tên này.
  // item: { tab, sub?, label, aka?, desc? } — tab/sub khớp data-tab/data-sub của nút trong renderer.html.
  // `desc` trả lời "khi nào dùng cái này"; nhóm nào các tab con dễ nhầm nhau thì phải có.
  const MENU = Object.freeze([
    { tab: "channel-stats" },
    { tab: "sheet-watch" },
    { tab: "batches" },
    { id: "research", label: "Nghiên cứu", items: [
      { tab: "trend-research", label: "Trend", desc: "Video đang nổi theo ngách và quốc gia." },
      { tab: "competitor-video", label: "Video đối thủ", desc: "Kênh đối thủ đang đăng gì, video nào nhiều lượt xem." },
    ] },
    { id: "create-channel", label: "Tạo kênh", lead: "Chọn theo thứ bạn đang có:", items: [
      { tab: "onboard", label: "Từ tài khoản Gmail", aka: "Tạo kênh tự động", desc: "Mới chỉ có Gmail. App làm hết: tạo profile, đăng nhập, tạo kênh, AI đặt tên và mô tả, rồi nuôi kênh." },
      { tab: "ai-channel", label: "Từ profile đã đăng nhập", aka: "Tạo kênh bằng AI", desc: "Profile GPM đã đăng nhập sẵn. AI soạn tên, mô tả, tag; bạn xem và sửa rồi app mới ghi lên YouTube." },
      { tab: "automation", sub: "createchannel", label: "Từ file Excel", desc: "Bạn tự soạn tên và mô tả trong Excel, app điền lên YouTube. Không dùng AI." },
    ] },
    { id: "care", label: "Nuôi & chăm kênh", items: [
      { tab: "channel-nurture", label: "Nuôi kênh" },
      { tab: "automation", sub: "login", label: "Tự đăng nhập" },
      { tab: "automation", sub: "thumb", label: "Đổi thumbnail" },
      { tab: "automation", sub: "schedule", label: "Lên lịch" },
      { tab: "automation", sub: "proxycheck", label: "Kiểm tra proxy" },
    ] },
    { id: "download", label: "Tải về", items: [
      { tab: "download", label: "Tải video" },
      { tab: "stock-download", label: "Pexels & Pixabay" },
      { tab: "get-url", label: "Lấy URL" },
      { tab: "twitch", label: "Twitch" },
    ] },
    { id: "make", label: "Dựng video", items: [
      { tab: "render", label: "Render" },
      { tab: "composer", label: "Bố cục" },
      { tab: "video-snow", label: "Video từ ảnh" },
      { tab: "bg-video", label: "Video nền" },
      { tab: "veo3-image", label: "Ảnh Veo3" },
    ] },
    { id: "tools", label: "Công cụ video", items: [
      { tab: "trim", label: "Cắt video" },
      { tab: "cut-bg", label: "Cắt video nền" },
      { tab: "concat", label: "Ghép video" },
      { tab: "thumb", label: "Ảnh thu nhỏ" },
      { tab: "normalize", label: "Sửa tên ảnh" },
    ] },
    { tab: "shared-settings" },
  ]);

  const keyOf = (tab, sub) => String(tab || "") + (sub ? "/" + sub : "");
  const GROUPS = MENU.filter((m) => Array.isArray(m.items));

  /** Nhóm chứa trang (tab, sub), hoặc null nếu trang đứng riêng / không có trong sơ đồ. */
  function groupOf(tab, sub) {
    const k = keyOf(tab, sub);
    return GROUPS.find((g) => g.items.some((it) => keyOf(it.tab, it.sub) === k)) || null;
  }
  /** Mục (label, desc) của một trang trong nhóm của nó, hoặc null. */
  function itemOf(tab, sub) {
    const g = groupOf(tab, sub), k = keyOf(tab, sub);
    return g ? g.items.find((it) => keyOf(it.tab, it.sub) === k) : null;
  }
  /**
   * Trang sẽ mở khi bấm tên nhóm: trang dùng lần trước nếu còn được phép, không thì trang đầu tiên được phép.
   * @param {object} group  một phần tử của GROUPS
   * @param {string|null} lastKey  khóa "tab/sub" đã nhớ
   * @param {(key:string)=>boolean} allowed  trang có đang dùng được không (quyền)
   * @returns {string|null} khóa "tab/sub", hoặc null nếu cả nhóm không dùng được
   */
  function pickEntry(group, lastKey, allowed) {
    const keys = group.items.map((it) => keyOf(it.tab, it.sub)).filter((k) => !allowed || allowed(k));
    if (!keys.length) return null;
    return keys.includes(lastKey) ? lastKey : keys[0];
  }

  return { MENU, GROUPS, keyOf, groupOf, itemOf, pickEntry };
});
