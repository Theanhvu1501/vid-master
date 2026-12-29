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
  // Gom theo việc: kênh (tạo + nuôi), video (tải, dựng, công cụ, đăng), profile, proxy. `section` = tiêu đề nhỏ chia cột trang con.
  const MENU = Object.freeze([
    { tab: "channel-stats" },
    { tab: "sheet-watch" },
    { tab: "batches" },
    { id: "research", label: "Nghiên cứu", items: [
      { tab: "trend-research", label: "Trend", desc: "Video đang nổi theo ngách và quốc gia." },
      { tab: "competitor-video", label: "Video đối thủ", desc: "Kênh đối thủ đang đăng gì, video nào nhiều lượt xem." },
    ] },
    { id: "create-channel", label: "Tạo & nuôi kênh", items: [
      { section: "Tạo kênh mới — chọn theo thứ bạn đang có", tab: "onboard", label: "Từ tài khoản Gmail", aka: "Tạo kênh tự động", desc: "Mới chỉ có Gmail. App làm hết: tạo profile, đăng nhập, tạo kênh, AI đặt tên và mô tả, rồi nuôi kênh." },
      { tab: "ai-channel", label: "Từ profile đã đăng nhập", aka: "Tạo kênh bằng AI", desc: "Profile GPM đã đăng nhập sẵn. AI soạn tên, mô tả, tag; bạn xem và sửa rồi app mới ghi lên YouTube." },
      { tab: "automation", sub: "createchannel", label: "Từ file Excel", desc: "Bạn tự soạn tên và mô tả trong Excel, app điền lên YouTube. Không dùng AI." },
      { section: "Nuôi kênh", tab: "channel-nurture", label: "Nuôi kênh", desc: "Cho profile tự xem, like, bình luận như người thật để YouTube coi là kênh hoạt động bình thường." },
    ] },
    { id: "video", label: "Video", items: [
      { section: "Tải về", tab: "download", label: "Tải video", desc: "Tải video theo danh sách link trong file urls.txt." },
      { tab: "stock-download", label: "Pexels & Pixabay", desc: "Tìm theo từ khóa và tải video miễn phí bản quyền từ hai kho này." },
      { tab: "get-url", label: "Lấy URL", desc: "Lấy danh sách link video của một kênh YouTube để đem đi tải." },
      { tab: "twitch", label: "Twitch", desc: "Tải video Twitch về làm video nền cho kênh." },
      { section: "Dựng video", tab: "render", label: "Render", desc: "Dựng video hàng loạt theo số ngày và số video mỗi ngày." },
      { tab: "composer", label: "Bố cục", desc: "Tự xếp các lớp hình, chữ trên khung video rồi lưu làm mẫu." },
      { tab: "video-snow", label: "Video từ ảnh", desc: "Biến một thư mục ảnh thành các đoạn video có hiệu ứng tuyết phủ lên." },
      { tab: "bg-video", label: "Video nền", desc: "Ghép các đoạn ngắn thành video nền đủ độ dài." },
      { tab: "veo3-image", label: "Ảnh Veo3", desc: "Sinh ảnh theo prompt bằng Google Flow (Veo3), mỗi dòng prompt một ảnh." },
      { section: "Công cụ", tab: "trim", label: "Cắt video", desc: "Cắt bỏ đầu hoặc đuôi của mọi video trong một thư mục." },
      { tab: "cut-bg", label: "Cắt video nền", desc: "Xử lý video nền hàng loạt: cắt, làm mờ." },
      { tab: "concat", label: "Ghép video", desc: "Nối nhiều video trong một thư mục thành video dài, theo từng nhóm." },
      { tab: "thumb", label: "Ảnh thu nhỏ", desc: "Tạo thumbnail cho video, ghép thêm ảnh overlay." },
      { tab: "normalize", label: "Sửa tên ảnh", desc: "Sửa lại tên ảnh thumbnail trong thư mục cho đúng chuẩn." },
      { section: "Video đã tải lên kênh", tab: "automation", sub: "thumb", label: "Đổi thumbnail", desc: "Đổi thumbnail cho video đã lên lịch theo ảnh trùng tên, rồi gắn end screen." },
      { tab: "automation", sub: "schedule", label: "Lên lịch", desc: "Đặt lịch đăng cho các video Draft theo giờ đăng mỗi ngày." },
    ] },
    { id: "profile", label: "Profile", items: [
      { tab: "profiles", label: "Quản lý profile", desc: "Xem mọi profile GPM, đổi tên, nhóm, ghi chú và proxy. Sửa ở đây là đổi luôn trong GPM Login." },
      { tab: "automation", sub: "login", label: "Tự đăng nhập", desc: "Mở từng profile GPM và đăng nhập Gmail vào YouTube Studio. Tài khoản lấy từ file Excel." },
    ] },
    { id: "proxy", label: "Proxy", items: [
      { tab: "proxy-pool", label: "Kho proxy", desc: "Thêm proxy, xem hạn và tình trạng, nạp proxy vào kênh." },
      { tab: "automation", sub: "proxycheck", label: "Kiểm tra proxy của profile", desc: "Thử kết nối proxy đang nằm trong từng profile GPM: sống hay chết, IP thoát ra." },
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
