/* Tab "Nghiên cứu Trend": tìm video đang được YouTube đẩy (ít sub mà nhiều view) và ngách đang lên.
 *
 * Bố cục như tab Kênh/Mẻ: bên trái là BẢNG profile nghiên cứu, bấm một dòng thì chi tiết hiện bên phải (không popup),
 * có hai tab: Dashboard (xem video, lọc, tìm từ khóa, xuất Excel, phân tích AI) và Cấu hình (sửa profile).
 * Ô chọn GPM Profile là ô tìm kiếm có gợi ý (giống form kênh), hộp xóa dùng appConfirm chung của app.
 *
 * Giao diện chỉ dựng bằng DOM + textContent/value (không nội suy HTML): tiêu đề video, tên kênh đến từ YouTube/GPM.
 * Hàm thuần (định dạng, gom nhóm GPM) nằm ở sheet/trend-ui-helpers.cjs. Dùng như script thường: window.TrendUI.mount(root).
 */
(function () {
  "use strict";

  const H = window.TrendHelpers;
  const api = () => window.electronAPI && window.electronAPI.trend;

  // ------------------------------------------------------------------ dữ liệu cố định
  const COUNTRIES = [
    ["US", "United States", "🇺🇸"], ["VN", "Vietnam", "🇻🇳"], ["JP", "Japan", "🇯🇵"], ["KR", "South Korea", "🇰🇷"], ["TH", "Thailand", "🇹🇭"], ["ID", "Indonesia", "🇮🇩"],
    ["PH", "Philippines", "🇵🇭"], ["IN", "India", "🇮🇳"], ["GB", "United Kingdom", "🇬🇧"], ["DE", "Germany", "🇩🇪"], ["FR", "France", "🇫🇷"], ["BR", "Brazil", "🇧🇷"],
    ["MX", "Mexico", "🇲🇽"], ["RU", "Russia", "🇷🇺"], ["AU", "Australia", "🇦🇺"], ["CA", "Canada", "🇨🇦"],
  ].map(([code, name, flag]) => ({ code, name, flag }));
  const countryInfo = (code) => COUNTRIES.find((c) => c.code === code) || { code, name: code || "—", flag: "🌐" };

  const CATEGORIES = {
    "1": "Film & Animation", "2": "Autos & Vehicles", "10": "Music", "15": "Pets & Animals", "17": "Sports", "20": "Gaming",
    "22": "People & Blogs", "23": "Comedy", "24": "Entertainment", "25": "News & Politics", "26": "Howto & Style",
    "27": "Education", "28": "Science & Technology",
  };
  const SCANS = [1, 2, 4, 6, 12];

  // Icon nét mảnh cùng bộ với sidebar (lucide, viewBox 24)
  const ICONS = {
    plus: '<path d="M12 5v14"/><path d="M5 12h14"/>',
    trash: '<path d="M3 6h18"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>',
    play: '<polygon points="6 3 20 12 6 21 6 3"/>',
    chart: '<path d="M3 3v16a2 2 0 0 0 2 2h16"/><path d="M18 17V9"/><path d="M13 17V5"/><path d="M8 17v-3"/>',
    settings: '<path d="M20 7h-9"/><path d="M14 17H5"/><circle cx="17" cy="17" r="3"/><circle cx="7" cy="7" r="3"/>',
    search: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
    sparkles: '<path d="M9.94 14.34 8 20l-1.94-5.66L0.4 12.4l5.66-1.94L8 4.8l1.94 5.66 5.66 1.94z" transform="translate(2 0)"/><path d="M19 3v4"/><path d="M21 5h-4"/>',
    download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" x2="12" y1="15" y2="3"/>',
    refresh: '<path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/><path d="M8 16H3v5"/>',
    x: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
    flame: '<path d="M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.07-2.14-.22-4.05 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.15.43-2.29 1-3a2.5 2.5 0 0 0 2.5 2.5z"/>',
    trending: '<polyline points="22 7 13.5 15.5 8.5 10.5 2 17"/><polyline points="16 7 22 7 22 13"/>',
    external: '<path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>',
    key: '<path d="m21 2-9.6 9.6"/><circle cx="7.5" cy="15.5" r="5.5"/><path d="m21 2-2 2"/><path d="m18 5 3 3"/>',
    check: '<path d="M20 6 9 17l-5-5"/>',
    chevron: '<path d="m6 9 6 6 6-6"/>',
    tag: '<path d="M12 2H2v10l9.29 9.29c.94.94 2.48.94 3.42 0l6.58-6.58c.94-.94.94-2.48 0-3.42L12 2Z"/><path d="M7 7h.01"/>',
    globe: '<circle cx="12" cy="12" r="10"/><path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20"/><path d="M2 12h20"/>',
    zap: '<polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/>',
    info: '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/>',
    eye: '<path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/>',
    target: '<circle cx="12" cy="12" r="10"/><circle cx="12" cy="12" r="6"/><circle cx="12" cy="12" r="2"/>',
    edit: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/>',
    clock: '<circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/>',
    users: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
    gauge: '<path d="m12 14 4-4"/><path d="M3.34 19a10 10 0 1 1 17.32 0"/>',
    copy: '<rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/>',
  };

  // ------------------------------------------------------------------ DOM helper (không nội suy HTML)
  function el(tag, props = {}, ...kids) {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (k === "class") n.className = v;
      else if (k === "text") n.textContent = v;
      else if (k.startsWith("on") && typeof v === "function") n.addEventListener(k.slice(2), v);
      else if (v === true) n.setAttribute(k, "");
      else if (v !== false && v != null) n.setAttribute(k, String(v));
    }
    for (const kid of kids.flat()) if (kid != null && kid !== false) n.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
    return n;
  }
  function icon(name, cls = "") {
    const s = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    s.setAttribute("class", "ico " + cls); s.setAttribute("viewBox", "0 0 24 24"); s.setAttribute("aria-hidden", "true");
    s.innerHTML = ICONS[name] || ""; // chuỗi hằng của chính file này, không có dữ liệu ngoài
    return s;
  }
  const btn = (label, iconName, props = {}) => el("button", { type: "button", ...props }, iconName ? icon(iconName) : null, label ? el("span", { text: label }) : null);
  const toast = (m, kind = "success") => { if (typeof window.appToast === "function") window.appToast(m, { kind }); };
  const $ = (id) => document.getElementById(id);

  // ------------------------------------------------------------------ trạng thái
  const st = {
    root: null,
    profiles: [],
    loaded: false,
    curId: null,        // profile đang chọn ("new" = đang tạo)
    tab: "dash",        // dash | cfg
    dash: null,         // dữ liệu dashboard của profile đang chọn
    filters: { timeRange: "7d", maxSubs: 100000, categoryId: null, topic: null, ruleId: null, sortBy: "potentialScore" },
    ruleDraft: null,    // rule đang sửa (null = không sửa); { isNew, rule }
    refreshing: false,
    quota: null,        // hạn mức YouTube API hôm nay của profile đang chọn
    watch: { input: "", busy: false, checkingId: null, error: null }, // theo dõi kênh đối thủ
    search: { keyword: "", order: "viewCount", window: "7d", results: null, error: null, busy: false },
    related: { url: "", seed: null, results: null, error: null, busy: false }, // tìm video liên quan từ link đối thủ
    train: { keywords: "", rounds: 4, busy: false, progress: null, error: null, result: null }, // train kênh trắng
    scanning: new Set(),
    ai: { busyId: null, keyStatus: null, scope: "all", thumbs: true, list: [], viewId: null, error: null },
    gpm: { profiles: [], groups: [], ok: null, loading: false },
    cfgDraft: null,     // bản nháp form cấu hình (giữ khi vẽ lại)
  };
  const cur = () => st.profiles.find((p) => p.id === st.curId) || null;

  // ------------------------------------------------------------------ nạp dữ liệu
  async function loadProfiles() {
    try { st.profiles = await api().listProfiles(); } catch (e) { st.profiles = []; console.error("trend list:", e); }
    st.loaded = true;
  }
  async function loadDash() {
    if (!st.curId || st.curId === "new") { st.dash = null; return; }
    try { st.dash = await api().getDashboard(st.curId, st.filters); } catch (e) { st.dash = null; console.error("trend dash:", e); }
    loadQuota(true);
  }
  async function loadGpm(force = false) {
    if (st.gpm.loading || (!force && st.gpm.ok)) return;
    st.gpm.loading = true;
    try {
      const r = await window.electronAPI.sheet.gpmListProfilesFull();
      if (!r || !r.ok) throw new Error((r && r.error) || "GPM không trả lời");
      st.gpm.profiles = r.profiles || []; st.gpm.groups = r.groups || []; st.gpm.ok = true;
    } catch (e) { st.gpm.profiles = []; st.gpm.groups = []; st.gpm.ok = false; st.gpm.error = H.cleanIpcError(e); }
    finally { st.gpm.loading = false; }
  }

  // ------------------------------------------------------------------ khung chính
  function render() {
    if (!st.root) return;
    st.root.replaceChildren(
      el("div", { class: "tr-wrap" },
        toolbar(),
        el("div", { class: "tr-layout" },
          el("div", { class: "tr-list-wrap" }, profileList()),
          el("aside", { class: "tr-side", id: "tr-side", "aria-label": "Chi tiết profile" }, sidePanel()),
        ),
      ),
    );
  }

  function toolbar() {
    const total = st.profiles.reduce((s, p) => s + (p.hotCount || 0), 0);
    return el("div", { class: "tab-header tr-toolbar" },
      el("div", { class: "tr-title" }, icon("trending", "tr-title-ico"), el("div", {}, el("h2", { text: "Nghiên cứu Trend" }),
        el("p", { class: "tr-sub", text: "Tìm video ít sub mà nhiều view (YouTube đang đẩy) và ngách đang lên" + (total ? " · " + total + " video hot mới" : "") }))),
      el("div", { class: "tr-toolbar-actions" },
        btn("Quét tất cả", "play", { class: "btn btn-secondary", id: "tr-scan-all", title: "Quét lần lượt mọi profile đã có API key", onclick: scanAll, disabled: !st.profiles.some((p) => p.hasApiKey) }),
        btn("Thêm profile", "plus", { class: "btn btn-primary", id: "tr-add", onclick: startNew }),
      ),
    );
  }

  // ------------------------------------------------------------------ danh sách profile (card thay vì bảng để hiện nhiều info hơn)
  function profileList() {
    if (!st.loaded) return el("div", { class: "tr-loading" }, el("span", { class: "spinner large" }), "Đang tải…");
    if (!st.profiles.length) return emptyState();
    return el("div", { class: "tr-profiles" }, st.profiles.map(profileCard));
  }

  function emptyState() {
    return el("div", { class: "tr-welcome" },
      el("div", { class: "tr-welcome-header" },
        icon("trending", "tr-welcome-ico"),
        el("h3", { text: "Chào mừng đến với Nghiên cứu Trend" }),
        el("p", { text: "Tìm video YouTube đang được đẩy (ít sub mà nhiều view) để lấy ý tưởng nội dung." })),
      el("div", { class: "tr-welcome-steps" },
        el("div", { class: "tr-step" },
          el("div", { class: "tr-step-num" }, "1"),
          el("div", { class: "tr-step-content" },
            el("strong", { text: "Tạo YouTube API Key" }),
            el("p", { text: "Vào Google Cloud Console → Tạo project → Bật YouTube Data API v3 → Tạo API Key" }),
            el("a", { href: "https://console.cloud.google.com/apis/library/youtube.googleapis.com", target: "_blank", rel: "noopener", class: "tr-link" }, icon("external"), "Mở Google Cloud Console"))),
        el("div", { class: "tr-step" },
          el("div", { class: "tr-step-num" }, "2"),
          el("div", { class: "tr-step-content" },
            el("strong", { text: "Tạo profile nghiên cứu" }),
            el("p", { text: "Mỗi profile = 1 quốc gia + các chủ đề quan tâm. Có thể tạo nhiều profile để theo dõi nhiều thị trường." }))),
        el("div", { class: "tr-step" },
          el("div", { class: "tr-step-num" }, "3"),
          el("div", { class: "tr-step-content" },
            el("strong", { text: "Quét và phân tích" }),
            el("p", { text: "App tự động quét định kỳ hoặc bạn quét thủ công. Xem video tiềm năng, ngách đang lên, và phân tích AI." })))),
      el("div", { class: "tr-welcome-action" },
        btn("Tạo profile đầu tiên", "plus", { class: "btn btn-primary btn-lg", onclick: startNew })));
  }

  function profileCard(p) {
    const sel = p.id === st.curId, busy = st.scanning.has(p.id);
    const ci = countryInfo(p.country);
    const cats = (p.categories || []).slice(0, 3).map((id) => CATEGORIES[id] || id);
    return el("div", { class: "tr-card" + (sel ? " active" : ""), tabindex: "0", role: "button", "aria-current": sel ? "true" : null, onclick: () => select(p.id), onkeydown: (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); select(p.id); } } },
      el("div", { class: "tr-card-head" },
        el("div", { class: "tr-card-title" },
          el("span", { class: "tr-flag", text: ci.flag, title: ci.name }),
          el("strong", { text: p.name }),
          p.hotCount ? el("span", { class: "tr-hot", title: p.hotCount + " video mới có điểm cao" }, icon("flame"), String(p.hotCount)) : null),
        el("div", { class: "tr-card-actions" },
          btn("", busy ? null : "play", { class: "btn-icon" + (p.hasApiKey ? " ok" : ""), title: busy ? "Đang quét…" : "Quét ngay", disabled: busy || !p.hasApiKey, onclick: (e) => { e.stopPropagation(); runScan(p.id); } }, busy ? el("span", { class: "spinner" }) : null))),
      el("div", { class: "tr-card-meta" },
        el("span", {}, icon("globe"), ci.name),
        el("span", { title: "Lịch tự động quét (chỉ chạy khi app đang mở)" }, icon("clock"), scheduleText(p)),
        el("span", { class: p.hasApiKey ? "ok" : "warn" }, icon("key"), p.hasApiKey ? "Có API key" : "Chưa có key")),
      cats.length ? el("div", { class: "tr-card-cats" }, cats.map((c) => el("span", { class: "tr-cat-tag", text: c })), (p.categories || []).length > 3 ? el("span", { class: "tr-cat-more", text: "+" + ((p.categories || []).length - 3) }) : null) : null,
      el("div", { class: "tr-card-foot" },
        el("span", { class: "tr-muted" }, p.gpmProfileId ? "Có quét trang chủ (GPM)" : "Chỉ dùng API"),
        el("span", { class: "tr-muted" }, "Quét: " + H.formatAgo(p.lastScanAt))));
  }

  // ------------------------------------------------------------------ khung chi tiết
  function sidePanel() {
    const p = cur();
    if (st.curId === "new") return sideShell("Thêm profile mới", "Điền thông tin để tạo profile nghiên cứu trend", null, cfgForm(null));
    if (!p) return el("div", { class: "tr-side-empty" },
      icon("eye", "tr-side-empty-ico"),
      el("strong", { text: "Chọn profile để xem" }),
      el("p", { text: "Bấm vào một profile ở bên trái để xem dashboard hoặc sửa cấu hình." }));
    const ci = countryInfo(p.country);
    const sub = ci.flag + " " + ci.name + " · " + scheduleText(p) + " · Quét lần cuối: " + H.formatAgo(p.lastScanAt);
    return sideShell(p.name, sub, p, st.tab === "cfg" ? cfgForm(p) : st.tab === "ai" ? aiPanel() : st.tab === "watch" ? watchPanel() : dashPanel());
  }

  function sideShell(title, sub, p, body) {
    const head = el("div", { class: "cv-phead" },
      el("div", { class: "cv-ptitle" }, el("strong", { text: title }), el("span", { text: sub })),
      el("div", { class: "cv-pbtns" },
        p ? btn("", "play", { class: "btn-icon ok", title: "Quét ngay", disabled: st.scanning.has(p.id) || !p.hasApiKey, onclick: () => runScan(p.id) }) : null,
        btn("", "x", { class: "btn-icon", title: "Đóng", onclick: closeSide })),
    );
    const tabs = p ? el("div", { class: "cv-ptabs seg", role: "tablist" },
      tabBtn("dash", "chart", "Dashboard"), tabBtn("watch", "users", "Đối thủ"), tabBtn("ai", "sparkles", "Phân tích AI"), tabBtn("cfg", "settings", "Cấu hình")) : null;
    return el("div", { class: "tr-side-in" }, head, tabs, el("div", { class: "cv-pbody", id: "tr-body" }, body));
  }
  function tabBtn(id, ic, label) {
    return el("button", { type: "button", role: "tab", class: st.tab === id ? "active" : "", "aria-selected": String(st.tab === id), onclick: () => { st.tab = id; st.cfgDraft = null; render(); if (id === "ai") loadAiTab(); if (id === "watch") loadQuota(); if (id === "cfg") loadGpm().then(() => { if (st.tab === "cfg") refreshGpmList(); }); } }, icon(ic), el("span", { text: label }));
  }

  // ------------------------------------------------------------------ DASHBOARD
  function dashPanel() {
    if (!st.dash) return el("div", { class: "tr-loading" }, el("span", { class: "spinner large" }), "Đang tải dữ liệu…");
    const { videos = [], niches = [], stats = {} } = st.dash;
    const p = cur();
    const kids = [];

    // Cảnh báo chưa có key
    if (p && !p.hasApiKey) {
      kids.push(el("div", { class: "tr-alert warn" },
        icon("info"),
        el("div", {},
          el("strong", { text: "Chưa có YouTube API key" }),
          el("p", { text: "Vào tab Cấu hình để thêm API key rồi mới quét được." }))));
    }

    // Hạn mức YouTube API hôm nay (ước tính)
    const qb = quotaBar();
    if (qb) kids.push(qb);

    // Thống kê tổng quan
    kids.push(el("div", { class: "tr-stats-row" },
      statCard(H.formatNumber(stats.total || 0), "Video", "chart", "primary"),
      statCard(H.formatNumber(stats.last24h || 0), "Mới 24h", "zap", "success"),
      statCard((stats.avgPotentialScore || 0).toFixed(1), "Điểm TB", "trending", "warning")));

    // Bộ lọc + hành động
    kids.push(el("div", { class: "tr-filters" },
      sel("Đăng trong", "tr-f-time", [["24h", "24 giờ"], ["48h", "48 giờ"], ["7d", "7 ngày"], ["30d", "30 ngày"], ["all", "Tất cả"]], st.filters.timeRange || "all", (v) => setFilter("timeRange", v)),
      sel("Kênh dưới", "tr-f-subs", [["", "Mọi kênh"], ["1000", "1K sub"], ["10000", "10K sub"], ["100000", "100K sub"], ["1000000", "1M sub"]], st.filters.maxSubs == null ? "" : String(st.filters.maxSubs), (v) => setFilter("maxSubs", v === "" ? null : parseInt(v, 10))),
      sel("Thể loại", "tr-f-cat", [["", "Tất cả"], ...Object.entries(CATEGORIES)], st.filters.categoryId || "", (v) => setFilter("categoryId", v || null)),
      sel("Sắp xếp", "tr-f-sort", [["potentialScore", "Điểm tiềm năng"], ["outlierRatio", "Đột biến (so với kênh)"], ["velocity", "Tốc độ tăng view"], ["seenCount", "Số lần được đề xuất"], ["viewSubRatio", "View/Sub"], ["viewsPerDay", "View/ngày"], ["viewCount", "Tổng view"]], st.filters.sortBy, (v) => setFilter("sortBy", v)),
      el("div", { class: "tr-filter-btns" },
        btn(st.ai.busyId === st.curId ? "Đang phân tích…" : "AI", "sparkles", { class: "btn btn-secondary", id: "tr-ai", title: "Mở tab Phân tích AI: từ khóa tiêu đề đang trend, thumbnail, giờ đăng", onclick: () => { st.tab = "ai"; render(); loadAiTab(); } }),
        btn(st.refreshing ? "Đang làm mới…" : "Làm mới", "refresh", { class: "btn btn-secondary", title: "Cập nhật lại view/sub của các video đã lưu để có tốc độ tăng view (không tính là được đề xuất thêm)", disabled: st.refreshing || !(p && p.hasApiKey), onclick: refreshStored }),
        btn("Excel", "download", { class: "btn btn-secondary", title: "Xuất danh sách video ra Excel", onclick: exportExcel })),
    ));

    // Rule bắt trend sớm (kênh ít sub mà view cao = YouTube đang đẩy)
    kids.push(rulesBox());

    // Tìm video liên quan từ link đối thủ (tính năng chính!)
    kids.push(relatedBox());

    // Train kênh trắng (nếu có GPM profile)
    if (p && p.gpmProfileId) kids.push(trainBox());

    // Tìm kiếm theo từ khóa
    kids.push(searchBox());

    // Chủ đề đang TĂNG theo ngày: so kỳ này với kỳ trước
    kids.push(momentumBox());

    // Chủ đề đang lên: thống kê theo tag/từ khóa của chính các video đã thu thập (kênh đã train theo chủ đề nào thì ra chủ đề đó)
    const topics = (st.dash && st.dash.topics) || [];
    if (topics.length) {
      kids.push(el("div", { class: "tr-sec" }, el("h4", {}, icon("tag"), "Chủ đề đang lên",
        st.filters.topic ? el("button", { type: "button", class: "tr-link", onclick: () => setFilter("topic", null), text: "Bỏ lọc" }) : null),
        el("div", { class: "tr-niches" }, topics.slice(0, 15).map((t) => el("button", { type: "button", class: "tr-niche" + (st.filters.topic === t.topic ? " on" : ""), title: "Điểm trung bình " + t.avgScore + " · bấm để lọc",
          onclick: () => setFilter("topic", st.filters.topic === t.topic ? null : t.topic) }, el("span", { text: t.topic }), el("b", { text: String(t.count) }))))));
    }

    // Danh sách video
    kids.push(el("div", { class: "tr-sec" }, el("h4", {}, icon("flame"), "Video tiềm năng" + (videos.length ? " (" + videos.length + ")" : "")),
      videos.length ? el("div", { class: "tr-videos" }, videos.slice(0, 50).map((v, i) => videoRow(v, i + 1)))
        : el("div", { class: "tr-empty-data" },
            icon("search"),
            el("strong", { text: p && !p.lastScanAt ? "Chưa quét lần nào" : "Không có video phù hợp" }),
            el("p", { text: p && !p.lastScanAt ? "Bấm nút ▶ ở trên để quét lần đầu." : "Thử thay đổi bộ lọc hoặc quét lại." }))));
    return el("div", { class: "tr-dash" }, kids);
  }

  // ------------------------------------------------------------------ RULE bắt trend sớm
  const RULE_INPUTS = [
    ["maxSubs", "Kênh tối đa (sub)", "VD 50000", "Kênh nhỏ hơn mức này mới tính"],
    ["minOutlier", "Đột biến tối thiểu (x)", "VD 10", "Video cao gấp X lần mức view thường ngày của chính kênh"],
    ["minBaseline", "Mức thường ngày tối thiểu", "VD 500", "Tránh kênh gần như chưa có view làm tỉ lệ ảo"],
    ["minSeen", "Được đề xuất tối thiểu (lần)", "VD 2", "Số lần YouTube đề xuất cho kênh trắng"],
    ["maxAgeDays", "Video đăng trong (ngày)", "VD 14", "Chỉ video còn mới"],
    ["minVelocity", "Tăng tối thiểu (view/giờ)", "VD 300", "Cần đã làm mới số liệu ít nhất 2 lần"],
    ["minViews", "View tối thiểu", "VD 10000", ""],
  ];

  function rulesBox() {
    const dash = st.dash || {};
    const rules = dash.rules || [];
    const counts = dash.ruleCounts || {};
    const box = el("div", { class: "tr-sec tr-rules" },
      el("h4", {}, icon("target"), "Rule bắt trend sớm",
        st.filters.ruleId ? el("button", { type: "button", class: "tr-link", onclick: () => setFilter("ruleId", null), text: "Bỏ lọc" }) : null,
        btn("Thêm rule", "plus", { class: "btn btn-secondary tr-mini", onclick: () => { st.ruleDraft = { isNew: true, rule: { name: "", enabled: true, onlyRecommended: true } }; render(); } })),
      el("p", { class: "tr-help", text: "Video khớp rule sẽ được gắn huy hiệu hot. Ví dụ: kênh dưới 50K sub mà cao gấp 10 lần mức thường ngày = YouTube đang đề xuất dạng video đó." }));

    // Rule mẫu còn thiếu (so theo tên): luôn cho thêm, và thêm là NỐI VÀO danh sách chứ không thay thế các rule đang có
    const missing = dash.presets || [];
    if (missing.length && !st.ruleDraft) {
      box.append(el("div", { class: "tr-rule-empty" },
        el("span", { text: rules.length ? "Rule mẫu chưa thêm (bấm để thêm, các rule hiện có được giữ nguyên):" : "Chưa có rule nào (huy hiệu hot đang tính theo điểm tiềm năng). Thêm bộ mặc định hoặc từng rule mẫu:" }),
        el("div", { class: "tr-niches" },
          btn(rules.length ? "Thêm tất cả rule còn thiếu" : "Dùng bộ rule mặc định", "plus", { class: "btn btn-secondary tr-mini", onclick: () => saveRulesList([...rules, ...missing]) }),
          missing.map((pr) => el("button", { type: "button", class: "tr-niche", title: "Thêm rule mẫu này", onclick: () => saveRulesList([...rules, pr]) }, el("span", { text: pr.name }))))));
    }

    if (rules.length) {
      box.append(el("div", { class: "tr-niches" }, rules.map((r) => el("div", { class: "tr-rule" + (st.filters.ruleId === r.id ? " on" : "") + (r.enabled === false ? " off" : "") },
        el("button", { type: "button", class: "tr-rule-main", title: "Bấm để lọc video khớp rule này", onclick: () => setFilter("ruleId", st.filters.ruleId === r.id ? null : r.id) },
          el("span", { text: r.name }), el("b", { text: String(counts[r.id] || 0) })),
        el("button", { type: "button", class: "btn-icon", title: "Sửa rule", "aria-label": "Sửa rule " + r.name, onclick: () => { st.ruleDraft = { isNew: false, rule: { ...r } }; render(); } }, icon("edit"))))));
    }

    if (st.ruleDraft) box.append(ruleForm());
    return box;
  }

  function ruleForm() {
    const D = st.ruleDraft, r = D.rule;
    const name = el("input", { type: "text", id: "tr-rule-name", maxlength: "40", placeholder: "Tên rule, VD: Kênh nhỏ đột biến", autocomplete: "off" });
    name.value = r.name || ""; name.addEventListener("input", () => { r.name = name.value; });
    const grid = el("div", { class: "tr-rule-grid" });
    for (const [key, label, ph, help] of RULE_INPUTS) {
      const inp = el("input", { type: "number", min: "0", step: "any", placeholder: ph, inputmode: "decimal" });
      inp.value = r[key] == null ? "" : String(r[key]);
      inp.addEventListener("input", () => { r[key] = inp.value === "" ? null : Number(inp.value); });
      grid.append(el("label", { class: "tr-field" }, el("span", { text: label }), inp, help ? el("small", { text: help }) : null));
    }
    const en = el("input", { type: "checkbox" }); en.checked = r.enabled !== false;
    en.addEventListener("change", () => { r.enabled = en.checked; });
    const onlyRec = el("input", { type: "checkbox" }); onlyRec.checked = r.onlyRecommended === true;
    onlyRec.addEventListener("change", () => { r.onlyRecommended = onlyRec.checked; });
    const msg = el("div", { class: "ccu-msg", role: "alert" });
    const save = btn(D.isNew ? "Thêm rule" : "Lưu rule", null, { class: "btn btn-primary", onclick: async () => {
      if (!String(r.name || "").trim()) { msg.className = "ccu-msg err"; msg.textContent = "Nhập tên rule."; return; }
      if (!RULE_INPUTS.some(([k]) => r[k] != null)) { msg.className = "ccu-msg err"; msg.textContent = "Chọn ít nhất một điều kiện (rule trống sẽ không bắt được gì)."; return; }
      const list = ((st.dash && st.dash.rules) || []).slice();
      if (D.isNew) list.push(r); else { const i = list.findIndex((x) => x.id === r.id); if (i >= 0) list[i] = r; else list.push(r); }
      await saveRulesList(list);
    } });
    return el("div", { class: "tr-rule-form" },
      el("label", { class: "tr-field" }, el("span", { text: "Tên rule" }), name),
      grid,
      el("label", { class: "tr-check" }, en, el("span", { text: "Đang bật (tự gắn huy hiệu hot cho video khớp)" })),
      el("label", { class: "tr-check", title: "Bỏ video lấy từ bảng Trending chung hoặc tìm từ khóa: chúng không cho biết YouTube đang đề xuất gì cho kênh trắng này" }, onlyRec, el("span", { text: "Chỉ tính video do YouTube đề xuất cho kênh trắng (trang chủ, cột gợi ý)" })),
      el("div", { class: "tr-cfg-foot" }, msg,
        D.isNew ? null : btn("Xóa rule", "trash", { class: "btn btn-secondary danger", onclick: () => deleteRule(r) }),
        btn("Hủy", null, { class: "btn btn-secondary", onclick: () => { st.ruleDraft = null; render(); } }), save));
  }

  async function saveRulesList(list) {
    const p = cur(); if (!p) return;
    try {
      await api().setRules(p.id, list);
      st.ruleDraft = null;
      await loadProfiles(); await loadDash(); render();
      toast("Đã lưu rule");
    } catch (e) { toast(H.cleanIpcError(e), "error"); }
  }

  async function deleteRule(r) {
    const ok = await window.appConfirm({ title: "Xóa rule?", message: "Xóa rule \"" + r.name + "\"?", detail: "Video đã lưu không bị ảnh hưởng. Huy hiệu hot sẽ không còn tính theo rule này.", confirmText: "Xóa rule" });
    if (!ok) return;
    if (st.filters.ruleId === r.id) st.filters.ruleId = null;
    await saveRulesList(((st.dash && st.dash.rules) || []).filter((x) => x.id !== r.id));
  }

  // Làm mới view/sub của video đã lưu để có tốc độ tăng view
  async function refreshStored() {
    const p = cur(); if (!p || st.refreshing) return;
    st.refreshing = true; render();
    try {
      const r = await api().refresh(p.id, 30);
      toast("Đã làm mới " + r.refreshed + " video" + (r.hotNew ? ", " + r.hotNew + " video hot mới" : "") + ".");
      await loadProfiles(); await loadDash();
      if (window._trendBadge && window._trendBadge.refresh) window._trendBadge.refresh();
    } catch (e) { toast(H.cleanIpcError(e), "error"); }
    finally { st.refreshing = false; render(); }
  }

  // ------------------------------------------------------------------ HẠN MỨC YouTube API
  async function loadQuota(quiet) {
    const pid = st.curId; if (!pid || pid === "new" || !api().quota) return;
    try {
      const q = await api().quota(pid);
      if (st.curId !== pid) return;
      st.quota = q;
      // Thanh có sẵn thì thay tại chỗ (không giật form đang nhập); chưa có (lần tải đầu) thì vẽ lại để nó hiện ra.
      const bar = document.getElementById("tr-quota");
      if (bar) { const nb = quotaBar(); if (nb) bar.replaceWith(nb); else bar.remove(); }
      else if (st.tab === "dash" || st.tab === "watch") render();
    } catch { /* không đọc được hạn mức thì ẩn thanh */ }
  }

  // Thanh hạn mức: số đã dùng / 10.000, đổi màu khi gần hết. Là số ƯỚC TÍNH theo lệnh app đã gửi.
  function quotaBar() {
    const q = st.quota;
    if (!q || !q.hasKey) return null;
    const pct = Math.min(100, Math.round((q.used / (q.limit || 10000)) * 100));
    const reset = (() => { try { return new Date(q.resetAt).toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit" }); } catch { return ""; } })();
    const label = q.exhausted ? "Đã hết hạn mức hôm nay" : "Hạn mức YouTube API: " + H.formatNumber(q.used) + " / " + H.formatNumber(q.limit) + " (" + pct + "%)";
    return el("div", { class: "tr-quota " + (q.level || "ok"), id: "tr-quota", role: "group", "aria-label": label,
      title: "Ước tính theo các lệnh app này đã gửi (nếu cùng key được dùng nơi khác thì số thật cao hơn). Reset lúc " + reset + " hôm nay theo giờ máy bạn." },
      icon("gauge"),
      el("div", { class: "tr-quota-main" },
        el("div", { class: "tr-quota-text" }, el("span", { text: label }), el("span", { class: "tr-muted", text: q.exhausted ? "Reset lúc " + reset : "Reset lúc " + reset })),
        el("div", { class: "tr-quota-track" }, el("div", { class: "tr-quota-fill", style: "width:" + (q.exhausted ? 100 : pct) + "%" }))));
  }

  // ------------------------------------------------------------------ CHỦ ĐỀ ĐANG TĂNG
  function momentumBox() {
    const m = st.dash && st.dash.momentum;
    const box = el("div", { class: "tr-sec tr-momentum" }, el("h4", {}, icon("trending"), "Chủ đề đang tăng"));
    if (!m) {
      box.append(el("p", { class: "tr-help", text: "Chưa đủ dữ liệu để so sánh. Cần video được YouTube đề xuất trải ít nhất 4 ngày (so 3 ngày gần nhất với 3 ngày trước đó). Cứ để lịch tự quét chạy, mục này sẽ tự hiện." }));
      return box;
    }
    box.append(el("p", { class: "tr-help", text: "So " + m.windowDays + " ngày gần nhất với " + m.windowDays + " ngày trước đó, đếm số video khác nhau được YouTube đề xuất." + (m.partialPrev ? " Lưu ý: kỳ trước chưa đủ " + m.windowDays + " ngày dữ liệu nên mức tăng có thể bị phóng đại." : "") }));
    if (!m.topics.length) { box.append(el("div", { class: "tr-empty-data small" }, icon("info"), el("span", { text: "Chưa có chủ đề nào đủ lớn để so sánh." }))); return box; }
    box.append(el("div", { class: "tr-niches" }, m.topics.map((t) => {
      const cls = t.isNew ? "new" : t.delta > 0 ? "up" : t.delta < 0 ? "down" : "flat";
      return el("button", { type: "button", class: "tr-mom " + cls + (st.filters.topic === t.topic ? " on" : ""), title: "Kỳ này " + t.now + " video, kỳ trước " + t.prev + " video. Bấm để lọc.",
        onclick: () => setFilter("topic", st.filters.topic === t.topic ? null : t.topic) },
        el("span", { class: "tr-mom-name", text: t.topic }), el("span", { class: "tr-mom-tag", text: momentumText(t) }), el("b", { text: String(t.now) }));
    })));
    return box;
  }
  function momentumText(t) {
    if (t.isNew) return "mới";
    if (t.delta > 0) return "tăng " + (t.ratio != null ? t.ratio + "x" : "") + " (+" + t.delta + ")";
    if (t.delta < 0) return "giảm (" + t.delta + ")";
    return "ổn định";
  }

  // ------------------------------------------------------------------ ĐỐI THỦ (theo dõi kênh)
  function watchPanel() {
    const p = cur();
    const W = st.watch;
    const list = (st.dash && st.dash.watch) || [];
    const kids = [];
    const qb = quotaBar(); if (qb) kids.push(qb);
    if (p && !p.hasApiKey) kids.push(el("div", { class: "tr-alert warn" }, icon("info"), el("div", {}, el("strong", { text: "Chưa có YouTube API key" }), el("p", { text: "Vào tab Cấu hình để thêm API key rồi mới theo dõi được kênh." }))));

    const input = el("input", { type: "text", id: "tr-watch-in", placeholder: "Dán link kênh (youtube.com/@tênkênh), mã kênh UC..., hoặc link một video của kênh", autocomplete: "off", spellcheck: "false", disabled: W.busy });
    input.value = W.input || "";
    input.addEventListener("input", () => { W.input = input.value; });
    input.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); addWatch(); } });
    kids.push(el("div", { class: "tr-sec tr-watch-add" },
      el("h4", {}, icon("users"), "Theo dõi kênh đối thủ"),
      el("p", { class: "tr-help", text: "Dán kênh đối thủ. App kiểm tra video mới của kênh và báo khi một video cao hơn hẳn mức view thường ngày của chính kênh đó. Mỗi lần kiểm tra tốn khoảng 2 đơn vị hạn mức mỗi kênh, tối đa 30 kênh." }),
      el("div", { class: "tr-search-row" }, input, btn(W.busy ? "Đang thêm…" : "Thêm kênh", W.busy ? null : "plus", { class: "btn btn-primary", disabled: W.busy || !(p && p.hasApiKey), onclick: addWatch }, W.busy ? el("span", { class: "spinner" }) : null)),
      W.error ? el("div", { class: "tr-alert warn", role: "alert" }, icon("info"), el("span", { text: W.error })) : null));

    if (!list.length) {
      kids.push(el("div", { class: "tr-empty-data" }, icon("users"), el("strong", { text: "Chưa theo dõi kênh nào" }), el("p", { text: "Thêm vài kênh đối thủ trong ngách của bạn ở trên." })));
    } else {
      const anyChecking = !!W.checkingId;
      kids.push(el("div", { class: "tr-sec" },
        el("h4", {}, icon("eye"), "Đang theo dõi (" + list.length + ")",
          btn(W.checkingId === "all" ? "Đang kiểm tra…" : "Kiểm tra tất cả", W.checkingId === "all" ? null : "refresh", { class: "btn btn-secondary tr-mini", disabled: anyChecking || !(p && p.hasApiKey), title: "Kiểm tra video mới của tất cả kênh (tốn khoảng " + (list.length * 2 + Math.ceil(list.length / 50)) + " đơn vị hạn mức)", onclick: () => checkWatch(null) }, W.checkingId === "all" ? el("span", { class: "spinner" }) : null)),
        el("div", { class: "tr-watch-list" }, list.map((c) => watchRow(c, anyChecking)))));
    }
    return el("div", { class: "tr-dash" }, kids);
  }

  function watchRow(c, anyChecking) {
    const W = st.watch;
    const checking = W.checkingId === c.channelId;
    const alerts = c.alerts || [];
    const head = el("div", { class: "tr-watch-head" },
      el("div", { class: "tr-watch-title" },
        el("a", { href: "https://www.youtube.com/channel/" + encodeURIComponent(c.channelId), target: "_blank", rel: "noopener noreferrer", class: "tr-vtitle", title: c.title || c.channelId }, c.title || c.channelId),
        el("span", { class: "tr-muted", text: [c.handle ? "@" + c.handle : "", H.formatNumber(c.subscriberCount) + " sub", c.baselineViews != null ? "mức thường ngày " + H.formatNumber(c.baselineViews) + " view" : "chưa đủ video để tính mức thường ngày", c.lastCheckedAt ? "kiểm tra " + H.formatAgo(c.lastCheckedAt) : "chưa kiểm tra"].filter(Boolean).join(" · ") })),
      el("div", { class: "tr-watch-actions" },
        btn("", checking ? null : "refresh", { class: "btn-icon", title: "Kiểm tra kênh này", "aria-label": "Kiểm tra kênh này", disabled: anyChecking, onclick: () => checkWatch(c.channelId) }, checking ? el("span", { class: "spinner" }) : null),
        btn("", "trash", { class: "btn-icon danger", title: "Bỏ theo dõi", "aria-label": "Bỏ theo dõi", disabled: anyChecking, onclick: () => removeWatch(c) })));
    const body = alerts.length
      ? el("div", { class: "tr-videos" }, alerts.map((a) => el("div", { class: "tr-video" },
          el("div", { class: "tr-thumb" }, a.thumbnail ? el("img", { alt: "", loading: "lazy", src: a.thumbnail }) : null),
          el("div", { class: "tr-vinfo" },
            el("a", { class: "tr-vtitle", href: "https://www.youtube.com/watch?v=" + encodeURIComponent(a.videoId), target: "_blank", rel: "noopener noreferrer", title: a.title }, a.title || "—"),
            el("div", { class: "tr-vmeta" }, el("span", { text: H.formatNumber(a.views) + " view" }), el("span", { class: "tr-sep", text: "·" }), el("span", { text: "đăng " + (a.ageDays != null ? a.ageDays + " ngày trước" : "") }),
              el("span", { class: "tr-badge hot", title: "Cao gấp " + a.outlier + " lần mức view thường ngày của kênh này", text: a.outlier + "x kênh" }))),
          el("div", { class: "tr-vactions" }, btn("", "copy", { class: "btn-icon", title: "Copy link video", "aria-label": "Copy link video", onclick: () => copyVideoLink(a.videoId) })))))
      : el("div", { class: "tr-muted tr-watch-none", text: c.lastCheckedAt ? "Chưa có video nào cao hơn hẳn mức thường ngày." : "Bấm nút làm mới để kiểm tra lần đầu." });
    return el("div", { class: "tr-watch-item" + (alerts.length ? " has" : "") }, head, body);
  }

  async function addWatch() {
    const W = st.watch, p = cur(); if (!p || W.busy) return;
    const v = String(W.input || "").trim();
    if (!v) { W.error = "Dán link kênh hoặc mã kênh vào ô trên."; render(); return; }
    W.busy = true; W.error = null; render();
    try {
      const r = await api().watchAdd(p.id, v);
      if (r.added) { W.input = ""; toast("Đã thêm kênh: " + (r.channel && r.channel.title ? r.channel.title : "")); await loadDash(); }
      else W.error = r.reason || "Không thêm được kênh.";
    } catch (e) { W.error = H.cleanIpcError(e); }
    finally { W.busy = false; render(); loadQuota(); }
  }

  async function checkWatch(channelId) {
    const W = st.watch, p = cur(); if (!p || W.checkingId) return;
    W.checkingId = channelId || "all"; W.error = null; render();
    try {
      const r = await api().watchCheck(p.id, channelId || null);
      const bits = ["Đã kiểm tra " + r.checked + " kênh"];
      if (r.newAlerts) bits.push(r.newAlerts + " video mới đột biến");
      if (r.failed) bits.push(r.failed + " kênh lỗi");
      toast(bits.join(", ") + (r.stoppedByQuota ? ". Dừng sớm vì hết hạn mức." : "."), r.stoppedByQuota || r.failed ? "warning" : "success");
      await loadDash();
    } catch (e) { W.error = H.cleanIpcError(e); }
    finally { W.checkingId = null; render(); loadQuota(); }
  }

  async function removeWatch(c) {
    const p = cur(); if (!p) return;
    const ok = await window.appConfirm({ title: "Bỏ theo dõi kênh?", message: "Bỏ theo dõi kênh \"" + (c.title || c.channelId) + "\"?", detail: "Danh sách video đã báo của kênh này cũng bị xóa.", confirmText: "Bỏ theo dõi" });
    if (!ok) return;
    try { await api().watchRemove(p.id, c.channelId); await loadDash(); render(); }
    catch (e) { toast(H.cleanIpcError(e), "error"); }
  }

  function statCard(value, label, iconName, color) {
    return el("div", { class: "tr-stat-card " + color },
      el("div", { class: "tr-stat-icon" }, icon(iconName)),
      el("div", { class: "tr-stat-info" }, el("strong", { text: value }), el("span", { text: label })));
  }

  function sel(label, id, options, value, onChange) {
    const s = el("select", { id, "aria-label": label });
    for (const [v, t] of options) s.append(el("option", { value: v, text: t }));
    s.value = value;
    s.addEventListener("change", () => onChange(s.value));
    return el("label", { class: "tr-field" }, el("span", { text: label }), s);
  }

  // Tìm video liên quan từ link video đối thủ
  function relatedBox() {
    const R = st.related;
    const input = el("input", { type: "text", id: "tr-rel-url", placeholder: "Dán link YouTube đối thủ (youtube.com/watch?v=... hoặc youtu.be/...)", value: R.url, autocomplete: "off", onkeydown: (e) => { if (e.key === "Enter") doRelated(); } });
    input.addEventListener("input", () => { R.url = input.value; });

    const box = el("div", { class: "tr-sec tr-related" },
      el("h4", {}, icon("zap"), "Tìm từ video đối thủ"),
      el("p", { class: "tr-help", text: "Dán link video của đối thủ → app tìm các video tương tự có tiềm năng (ít sub, nhiều view)." }),
      el("div", { class: "tr-search-row" },
        input,
        btn(R.busy ? "" : "Tìm video liên quan", R.busy ? null : "search", { class: "btn btn-primary", id: "tr-rel-btn", disabled: R.busy, onclick: doRelated }, R.busy ? el("span", { class: "spinner" }) : null)));

    if (R.error) box.append(el("div", { class: "tr-alert warn", role: "alert" }, icon("info"), el("span", { text: R.error })));

    // Hiển thị video gốc (seed)
    if (R.seed) {
      const s = R.seed;
      box.append(el("div", { class: "tr-seed" },
        el("div", { class: "tr-seed-label" }, icon("external"), "Video gốc:"),
        el("div", { class: "tr-seed-info" },
          el("a", { href: "https://www.youtube.com/watch?v=" + s.videoId, target: "_blank", rel: "noopener", class: "tr-seed-title" }, s.title || "—"),
          el("span", { class: "tr-muted" }, (s.channelTitle || "—") + " · " + H.formatNumber(s.subscriberCount) + " sub · " + H.formatNumber(s.viewCount) + " view"),
          (s.tags || []).length ? el("div", { class: "tr-vtags" }, (s.tags || []).slice(0, 8).map((t) => el("span", { class: "tr-vtag", text: t }))) : null),
        el("button", { type: "button", class: "btn-icon", title: "Xóa kết quả", onclick: () => { R.seed = null; R.results = null; R.error = null; render(); } }, icon("x"))));
    }

    // Hiển thị kết quả
    if (R.results) {
      box.append(R.results.length
        ? el("div", {}, el("div", { class: "tr-muted tr-res-head" }, "Video liên quan: " + R.results.length + " (sắp theo điểm tiềm năng)"),
          el("div", { class: "tr-videos" }, R.results.map((v, i) => videoRow(v, i + 1))))
        : el("div", { class: "tr-empty-data small" }, icon("search"), el("span", { text: "Không tìm thấy video liên quan nào." })));
    }
    return box;
  }

  async function doRelated() {
    const R = st.related;
    const input = $("tr-rel-url"); if (input) R.url = input.value;
    const url = R.url.trim();
    if (!url) { const i = $("tr-rel-url"); if (i) i.focus(); return; }
    if (!st.curId || st.curId === "new") { R.error = "Chọn một profile trước."; render(); return; }
    R.busy = true; R.error = null; render();
    try {
      const r = await api().related(st.curId, url, { maxSubs: st.filters.maxSubs || null });
      R.seed = r.seed;
      R.results = r.related || [];
      if (!R.results.length) toast("Không tìm thấy video liên quan. Thử video khác?", "warning");
    } catch (e) {
      R.error = H.cleanIpcError(e);
      R.seed = null; R.results = null;
    } finally { R.busy = false; render(); }
  }

  // Train kênh trắng: nhập từ khóa → mở GPM → xem video như thật
  function trainBox() {
    const T = st.train;
    const p = cur();
    if (!p || !p.gpmProfileId) return null;

    const textarea = el("textarea", { id: "tr-train-kw", rows: "3", placeholder: "Nhập từ khóa, mỗi dòng một từ khóa.\nVD:\nStorytime animation\nReddit stories\nScary stories animated" });
    textarea.value = T.keywords || ""; // set value sau khi tạo element
    textarea.addEventListener("input", () => { T.keywords = textarea.value; });

    const box = el("div", { class: "tr-sec tr-train" },
      el("h4", {}, icon("eye"), "Train kênh trắng"),
      el("p", { class: "tr-help", text: "Nhập từ khóa → app mở GPM và xem video như người thật → YouTube sẽ gợi ý video tương tự trên trang chủ." }),
      el("div", { class: "tr-train-form" },
        textarea,
        el("div", { class: "tr-train-actions" },
          btn(T.busy ? "" : "Train kênh", T.busy ? null : "play", { class: "btn btn-primary", disabled: T.busy, onclick: doTrain }, T.busy ? el("span", { class: "spinner" }) : null),
          sel("Số vòng quét", "tr-rounds", [["2", "2 vòng"], ["4", "4 vòng"], ["6", "6 vòng"], ["8", "8 vòng"]], String(T.rounds || 4), (v) => { T.rounds = parseInt(v, 10); }),
          btn("Quét sâu trang chủ", "refresh", { class: "btn btn-secondary", disabled: T.busy, onclick: doHomepage, title: "Tải lại trang chủ nhiều vòng, lướt dài, bấm các chip chủ đề, xem thử video giữa các vòng rồi lưu video kèm view/sub" }))));

    if (T.progress) {
      box.append(el("div", { class: "tr-train-progress" }, el("span", { class: "spinner" }), el("span", { text: T.progress })));
    }
    if (T.error) box.append(el("div", { class: "tr-alert warn", role: "alert" }, icon("info"), el("span", { text: T.error })));
    if (T.result) {
      box.append(el("div", { class: "tr-train-result" },
        el("span", { class: "tr-train-ok" }, icon("check"), "Đã xem " + T.result.watched + " video"),
        T.result.errors?.length ? el("span", { class: "tr-muted", text: " · " + T.result.errors.length + " lỗi" }) : null,
        el("button", { type: "button", class: "tr-link", onclick: () => { T.result = null; render(); }, text: "Ẩn" })));
    }
    return box;
  }

  async function doTrain() {
    const T = st.train;
    const p = cur();
    if (!p || !p.gpmProfileId) return toast("Profile chưa có GPM. Vào Cấu hình để chọn GPM profile.", "error");
    const kws = T.keywords.split("\n").map((s) => s.trim()).filter(Boolean);
    if (!kws.length) return toast("Nhập ít nhất 1 từ khóa.", "warning");

    T.busy = true; T.error = null; T.result = null; T.progress = "Đang chuẩn bị..."; render();

    // Lắng nghe tiến độ
    const unsub = api().onTrainProgress((data) => {
      T.progress = data.message || "Đang xử lý...";
      render();
    });

    try {
      const r = await api().train(p.id, p.gpmProfileId, kws, 2);
      T.result = r;
      if (r.ok) { toast("Train xong! Đã xem " + r.watched + " video" + (r.suggestedSaved ? ", lưu thêm " + r.suggestedSaved + " video từ cột gợi ý." : "."), "success"); if (r.suggestedSaved) { await loadProfiles(); await loadDash(); } }
      else toast("Train gặp lỗi: " + (r.errors?.join(", ") || "Không rõ"), "error");
    } catch (e) {
      T.error = H.cleanIpcError(e);
    } finally {
      T.busy = false; T.progress = null;
      unsub();
      render();
    }
  }

  async function doHomepage() {
    const T = st.train;
    const p = cur();
    if (!p || !p.gpmProfileId) return toast("Profile chưa có GPM.", "error");

    T.busy = true; T.error = null; T.result = null; T.progress = "Đang chuẩn bị quét sâu trang chủ..."; render();
    const unsub = api().onTrainProgress((data) => { T.progress = data.message || "Đang xử lý..."; render(); });

    try {
      const r = await api().homepage(p.id, T.rounds || 4);
      if (r.ok) {
        toast("Quét trang chủ xong: thấy " + r.found + " video, lưu " + r.saved + " video" + (r.suggestedSaved ? " (+" + r.suggestedSaved + " từ cột gợi ý)" : "") + ", " + (r.withBaseline || 0) + " video đã tính độ đột biến.", "success");
        await loadProfiles(); await loadDash();
      } else {
        T.error = r.error || "Không lấy được video từ trang chủ.";
      }
    } catch (e) {
      T.error = H.cleanIpcError(e);
    } finally {
      T.busy = false; T.progress = null;
      unsub();
      render();
    }
  }

  function searchBox() {
    const S = st.search;
    const input = el("input", { type: "text", id: "tr-q", placeholder: "Nhập từ khóa để tìm video theo ngách…", value: S.keyword, autocomplete: "off", onkeydown: (e) => { if (e.key === "Enter") doSearch(); } });
    input.addEventListener("input", () => { S.keyword = input.value; });
    const order = sel("Sắp xếp", "tr-s-order", [["viewCount", "Nhiều view"], ["date", "Mới nhất"], ["relevance", "Liên quan"]], S.order, (v) => { S.order = v; });
    const win = sel("Đăng trong", "tr-s-win", [["24h", "24h"], ["48h", "48h"], ["7d", "7 ngày"], ["30d", "30 ngày"], ["all", "Tất cả"]], S.window, (v) => { S.window = v; });
    const box = el("div", { class: "tr-sec tr-search" }, el("h4", {}, icon("search"), "Tìm video theo từ khóa"),
      el("div", { class: "tr-search-row" }, input, order, win, btn(S.busy ? "" : "Tìm", S.busy ? null : "search", { class: "btn btn-primary", id: "tr-search-btn", disabled: S.busy, onclick: doSearch }, S.busy ? el("span", { class: "spinner" }) : null)));
    if (S.error) box.append(el("div", { class: "tr-alert warn", role: "alert" }, icon("info"), el("span", { text: S.error })));
    if (S.results) {
      box.append(S.results.length
        ? el("div", {}, el("div", { class: "tr-muted tr-res-head" }, "Kết quả: " + S.results.length + " video", el("button", { type: "button", class: "tr-link", onclick: () => { S.results = null; render(); }, text: "Xóa kết quả" })),
          el("div", { class: "tr-videos" }, S.results.map((v, i) => videoRow(v, i + 1))))
        : el("div", { class: "tr-empty-data small" }, icon("search"), el("span", { text: "Không tìm thấy video nào." })));
    }
    return box;
  }

  // Copy link video vào clipboard (có dự phòng khi API clipboard của trình duyệt bị chặn)
  async function copyVideoLink(videoId) {
    try { await api().copyLink(videoId); toast("Đã copy link video"); }
    catch (e) { toast(H.cleanIpcError(e), "error"); }
  }

  // Mở video bằng đúng GPM profile của kênh trắng đang chọn (đã đăng nhập, đúng proxy), thay vì trình duyệt mặc định
  async function openInGpm(videoId) {
    const p = cur();
    if (!p || !p.gpmProfileId) return toast("Profile này chưa chọn GPM profile (vào tab Cấu hình để chọn).", "warning");
    try { toast("Đang mở video bằng GPM profile..."); await api().openVideo(p.id, videoId); }
    catch (e) { toast(H.cleanIpcError(e), "error"); }
  }

  function videoRow(v, rank) {
    const thumb = el("img", { alt: "", loading: "lazy", src: v.thumbnail || "" });
    thumb.addEventListener("error", () => { thumb.style.visibility = "hidden"; });
    const vid = v.videoId || "";
    const hasGpm = !!(cur() && cur().gpmProfileId);
    // Bấm tiêu đề: có GPM profile thì mở bằng GPM (xem như thật trên kênh trắng), không thì mở trình duyệt ngoài
    const link = el("a", { class: "tr-vtitle", href: "https://www.youtube.com/watch?v=" + encodeURIComponent(vid), target: "_blank", rel: "noopener noreferrer", title: (hasGpm ? "Mở bằng GPM profile: " : "") + (v.title || "") },
      v.title || "—");
    if (hasGpm) link.addEventListener("click", (e) => { e.preventDefault(); openInGpm(vid); });
    const tags = (v.tags || []).slice(0, 5);
    const badges = [];
    if (v.outlierRatio != null && v.outlierRatio >= 2) badges.push(el("span", { class: "tr-badge hot", title: "Cao gấp " + v.outlierRatio + " lần mức view thường ngày của kênh này", text: v.outlierRatio + "x kênh" }));
    if ((v.seenCount || 0) >= 2) badges.push(el("span", { class: "tr-badge seen", title: "YouTube đã đề xuất video này " + v.seenCount + " lần", text: "đề xuất " + v.seenCount + " lần" }));
    return el("div", { class: "tr-video" },
      el("div", { class: "tr-rank", text: "#" + rank }),
      el("div", { class: "tr-thumb" }, thumb),
      el("div", { class: "tr-vinfo" },
        link,
        el("div", { class: "tr-vmeta" },
          el("span", { text: v.channelTitle || "—" }),
          el("span", { class: "tr-sep", text: "·" }),
          el("span", { text: H.formatNumber(v.subscriberCount) + " sub" }),
          v.categoryName ? el("span", { class: "tr-vcategory", text: v.categoryName }) : null,
          badges),
        tags.length ? el("div", { class: "tr-vtags" }, tags.map((t) => el("span", { class: "tr-vtag", text: t }))) : null),
      el("div", { class: "tr-vstats" },
        vstat(H.formatNumber(v.viewCount), "view"),
        vstat((v.viewSubRatio || 0).toFixed(1) + "x", "v/s"),
        v.velocity != null ? vstat(H.formatNumber(v.velocity), "view/giờ") : vstat(H.formatNumber(v.viewsPerDay), "/ngày"),
        vstat((v.ageInDays != null ? Math.round(v.ageInDays) : "?") + "d", "tuổi")),
      el("div", { class: "tr-score " + H.scoreClass(v.potentialScore) }, el("b", { text: (v.potentialScore || 0).toFixed(1) }), el("span", { text: "điểm" })),
      el("div", { class: "tr-vactions" },
        vid ? btn("", "copy", { class: "btn-icon", title: "Copy link video", "aria-label": "Copy link video", onclick: () => copyVideoLink(vid) }) : null,
        vid && hasGpm ? btn("", "eye", { class: "btn-icon", title: "Mở bằng GPM profile của kênh này", "aria-label": "Mở bằng GPM profile", onclick: () => openInGpm(vid) }) : null,
        vid ? btn("", "external", { class: "btn-icon", title: "Mở bằng trình duyệt", "aria-label": "Mở bằng trình duyệt", onclick: () => window.open("https://www.youtube.com/watch?v=" + encodeURIComponent(vid), "_blank", "noopener,noreferrer") }) : null),
    );
  }
  const vstat = (v, l) => el("div", { class: "tr-vstat" }, el("b", { text: v }), el("span", { text: l }));

  // ------------------------------------------------------------------ CẤU HÌNH (thêm / sửa profile, không popup)
  function cfgForm(p) {
    const creating = !p;
    const d = st.cfgDraft || (st.cfgDraft = {
      name: p ? p.name : "", country: p ? p.country : "US", apiKey: "", gpmProfileId: p ? (p.gpmProfileId || "") : "",
      proxy: p ? (p.proxy || "") : "", scansPerDay: p ? (p.scansPerDay || 4) : 4,
      scanHours: p && Array.isArray(p.scanHours) ? p.scanHours.slice() : [], scanTz: p && p.scanTz === "market" ? "market" : "local",
      autoScan: p ? p.autoScan !== false : true, autoDeepRounds: p && p.autoDeepRounds != null ? p.autoDeepRounds : 2,
      categories: p ? (p.categories || []) : [],
    });

    const field = (label, control, help) => el("div", { class: "ccu-group" }, el("label", { text: label }), control, help ? el("div", { class: "ccu-help" }, typeof help === "string" ? document.createTextNode(help) : help) : null);

    const name = el("input", { type: "text", id: "tr-name", value: d.name, placeholder: "VD: Research_US, Trend_VN_Gaming", maxlength: "60", autocomplete: "off" });
    name.addEventListener("input", () => { d.name = name.value; });

    const country = el("select", { id: "tr-country" }, COUNTRIES.map((c) => el("option", { value: c.code, text: c.flag + " " + c.name + " (" + c.code + ")" })));
    country.value = d.country; country.addEventListener("change", () => { d.country = country.value; });

    const key = el("input", { type: "password", id: "tr-key", placeholder: creating ? "AIza…" : (p.hasApiKey ? "Đã có key — để trống giữ nguyên" : "AIza…"), autocomplete: "off", spellcheck: "false" });
    key.addEventListener("input", () => { d.apiKey = key.value; });

    const scans = el("select", { id: "tr-scans" }, SCANS.map((n) => el("option", { value: String(n), text: n + " lần / ngày" })));
    scans.value = String(d.scansPerDay); scans.addEventListener("change", () => { d.scansPerDay = parseInt(scans.value, 10); });

    // Chọn chủ đề/categories
    const catBox = el("div", { class: "tr-cat-picker" });
    for (const [id, name] of Object.entries(CATEGORIES)) {
      const checked = d.categories.includes(id);
      const cb = el("label", { class: "tr-cat-cb" + (checked ? " on" : "") },
        el("input", { type: "checkbox", checked: checked, onchange: (e) => {
          if (e.target.checked) { if (!d.categories.includes(id)) d.categories.push(id); }
          else { d.categories = d.categories.filter((c) => c !== id); }
          cb.classList.toggle("on", e.target.checked);
        } }),
        el("span", { text: name }));
      catBox.append(cb);
    }

    const msg = el("div", { class: "ccu-msg", id: "tr-cfg-msg", role: "alert" });
    const save = btn(creating ? "Tạo profile" : "Lưu thay đổi", null, { class: "btn btn-primary", id: "tr-save", onclick: () => saveCfg(p, msg, save) });
    const foot = el("div", { class: "tr-cfg-foot" }, msg,
      p ? btn("Xóa", "trash", { class: "btn btn-secondary danger", onclick: () => deleteProfile(p.id) }) : null,
      btn(creating ? "Hủy" : "Đóng", null, { class: "btn btn-secondary", onclick: closeSide }), save);

    return el("form", { class: "ccu-inline tr-cfg", autocomplete: "off", novalidate: true, onsubmit: (e) => { e.preventDefault(); saveCfg(p, msg, save); } },
      field("Tên profile *", name, "Đặt tên dễ nhớ để phân biệt các profile."),
      el("div", { class: "ccu-row" },
        field("Quốc gia *", country, "Lấy xu hướng của nước nào."),
        field("Số lần quét / ngày", scans, "Mặc định: quét cách đều nhau (4 lần = mỗi 6 giờ). Chỉ dùng khi KHÔNG chọn giờ cố định bên dưới.")),
      hoursPicker(d),
      autoSection(d),
      field("YouTube API Key v3" + (creating ? " *" : ""), key,
        el("span", {}, "Lấy miễn phí ở ", el("a", { href: "https://console.cloud.google.com/apis/library/youtube.googleapis.com", target: "_blank", rel: "noopener" }, "Google Cloud Console"), ". Key lưu mã hóa trên máy.")),
      field("Chủ đề quan tâm", catBox, "Chọn các chủ đề để lọc video. Bỏ trống = tất cả chủ đề."),
      field("GPM Profile (tùy chọn)", gpmCombo(d), "Chọn profile GPM đã đăng nhập YouTube để quét thêm trang chủ (video YouTube đề xuất)."),
      aiKeySection(),
      foot);
  }

  // Mô tả lịch quét của profile để hiện trên thẻ/tiêu đề
  function scheduleText(p) {
    if (p.autoScan === false) return "Tắt tự quét";
    const hs = (Array.isArray(p.scanHours) ? p.scanHours : []).filter((h) => Number.isInteger(h) && h >= 0 && h <= 23).sort((a, b) => a - b);
    return hs.length ? hs.map((h) => h + "h").join(", ") + (p.scanTz === "market" ? " (giờ thị trường)" : "") : (p.scansPerDay || 1) + " lần/ngày";
  }

  // Cấu hình quét TỰ ĐỘNG: bật/tắt, và mỗi lần tự quét thì quét sâu trang chủ mấy vòng (cần GPM profile)
  function autoSection(d) {
    const on = el("input", { type: "checkbox", id: "tr-auto-on" }); on.checked = d.autoScan !== false;
    const rounds = el("select", { id: "tr-auto-rounds", "aria-label": "Số vòng quét sâu mỗi lần tự quét" },
      [0, 1, 2, 3, 4, 5, 6].map((n) => el("option", { value: String(n), text: n === 0 ? "Không quét sâu (chỉ quét nhanh)" : n + " vòng" + (n === 2 ? " (mặc định)" : "") })));
    rounds.value = String(Number.isFinite(Number(d.autoDeepRounds)) ? d.autoDeepRounds : 2);
    const hint = el("div", { class: "ccu-help" });
    const paint = () => {
      rounds.disabled = !d.autoScan;
      hint.textContent = !d.autoScan ? "Đã tắt: app không tự quét profile này (vẫn bấm quét tay được)."
        : "Mỗi lần đến lịch, app mở GPM profile, quét sâu trang chủ (có xem thử video, thu cột gợi ý), rồi quét nhanh và làm mới số liệu video cũ để tính tốc độ tăng view. Cần chọn GPM profile ở trên; không có thì chỉ quét nhanh bằng API. Mỗi lần có thể mất vài phút và chỉ chạy khi app đang mở.";
    };
    on.addEventListener("change", () => { d.autoScan = on.checked; paint(); });
    rounds.addEventListener("change", () => { d.autoDeepRounds = parseInt(rounds.value, 10); });
    paint();
    return el("div", { class: "ccu-group tr-auto" }, el("label", { text: "Quét tự động" }),
      el("label", { class: "tr-check" }, on, el("span", { text: "Tự động quét theo lịch" })),
      el("label", { class: "tr-field" }, el("span", { text: "Quét sâu trang chủ mỗi lần tự quét" }), rounds), hint);
  }

  // Chọn giờ quét cố định: một ô gọn một dòng, bấm vào mới xổ bảng chọn giờ (tiết kiệm chỗ).
  // Không chọn giờ nào = quét cách đều theo số lần/ngày.
  const HOUR_PRESETS = [["Sáng, chiều, tối", [8, 14, 20]], ["2 lần mỗi ngày", [9, 21]], ["Mỗi 6 giờ", [0, 6, 12, 18]]];
  const HOUR_PARTS = [["Đêm", 0], ["Sáng", 6], ["Chiều", 12], ["Tối", 18]];
  function hoursPicker(d) {
    const wrap = el("div", { class: "ccu-group tr-hours" });
    const hint = el("div", { class: "ccu-help" });
    const text = el("span", { class: "tr-hours-text" });
    const trigger = el("button", { type: "button", class: "tr-hours-trigger", "aria-haspopup": "dialog", "aria-expanded": "false", "aria-label": "Chọn giờ quét cố định" }, icon("clock"), text, icon("chevron"));
    const tzSel = el("select", { id: "tr-scan-tz", "aria-label": "Múi giờ của giờ quét" },
      el("option", { value: "local", text: "Giờ máy này" }), el("option", { value: "market", text: "Giờ thị trường" }));
    tzSel.value = d.scanTz === "market" ? "market" : "local";
    tzSel.addEventListener("change", () => { d.scanTz = tzSel.value; });

    const pop = el("div", { class: "tr-hours-pop", role: "dialog", "aria-label": "Chọn giờ quét" });
    pop.hidden = true;
    const buttons = new Map();
    const same = (x, y) => JSON.stringify(x) === JSON.stringify(y);
    const presetBtns = HOUR_PRESETS.map(([label, hours]) => {
      const b = el("button", { type: "button", class: "tr-chip", title: hours.map((h) => h + "h").join(", "), text: label });
      b.addEventListener("click", () => setHours(same(d.scanHours, hours) ? [] : hours));
      return { el: b, hours };
    });
    const clear = el("button", { type: "button", class: "tr-link", text: "Bỏ chọn tất cả" });
    clear.addEventListener("click", () => setHours([]));
    const done = el("button", { type: "button", class: "btn btn-primary tr-mini", text: "Xong" });
    const grid = el("div", { class: "tr-hours-grid", role: "group", "aria-label": "Giờ trong ngày" });
    for (const [name, start] of HOUR_PARTS) {
      const cells = el("div", { class: "tr-hours-cells" });
      for (let h = start; h < start + 6; h++) {
        const b = el("button", { type: "button", class: "tr-hour", "aria-pressed": "false", title: h + "h", text: String(h).padStart(2, "0") });
        b.addEventListener("click", () => setHours(d.scanHours.includes(h) ? d.scanHours.filter((x) => x !== h) : [...d.scanHours, h]));
        buttons.set(h, b); cells.append(b);
      }
      grid.append(el("div", { class: "tr-hours-part" }, el("span", { class: "tr-hours-name", text: name }), cells));
    }
    pop.append(el("div", { class: "tr-hours-presets" }, presetBtns.map((p) => p.el)), grid, el("div", { class: "tr-hours-foot" }, clear, done));

    const paint = () => {
      for (const [h, b] of buttons) { const on = d.scanHours.includes(h); b.classList.toggle("on", on); b.setAttribute("aria-pressed", String(on)); }
      for (const pb of presetBtns) pb.el.classList.toggle("on", same(d.scanHours, pb.hours));
      text.textContent = d.scanHours.length ? d.scanHours.map((h) => h + "h").join(", ") : "Chưa chọn (quét cách đều)";
      trigger.classList.toggle("set", d.scanHours.length > 0);
      hint.textContent = d.scanHours.length
        ? "Quét đúng lúc các giờ trên mỗi ngày (bỏ qua ô 'Số lần quét / ngày'). Chỉ chạy khi app đang mở; tắt app qua giờ quét thì mở lại sẽ quét bù một lần."
        : "Chưa chọn giờ nào: app quét cách đều nhau theo 'Số lần quét / ngày' ở trên.";
      tzSel.disabled = !d.scanHours.length;
      clear.disabled = !d.scanHours.length;
    };
    const setHours = (list) => { d.scanHours = [...new Set(list)].sort((x, y) => x - y); paint(); };

    // Mở/đóng bảng chọn: bấm ra ngoài hoặc Esc để đóng. Gỡ listener khi đóng hoặc khi form đã bị vẽ lại.
    const onDoc = (e) => { if (!wrap.isConnected) return close(); if (!wrap.contains(e.target)) close(); };
    const onKey = (e) => { if (e.key === "Escape") { e.stopPropagation(); close(); trigger.focus(); } };
    function close() {
      pop.hidden = true; trigger.setAttribute("aria-expanded", "false");
      document.removeEventListener("mousedown", onDoc, true); document.removeEventListener("keydown", onKey, true);
    }
    function open() {
      pop.hidden = false; trigger.setAttribute("aria-expanded", "true");
      document.addEventListener("mousedown", onDoc, true); document.addEventListener("keydown", onKey, true);
    }
    trigger.addEventListener("click", () => (pop.hidden ? open() : close()));
    done.addEventListener("click", () => { close(); trigger.focus(); });

    wrap.append(el("label", { text: "Giờ quét cố định (tùy chọn)" }),
      el("div", { class: "tr-hours-anchor" }, el("div", { class: "tr-hours-bar" }, trigger, tzSel), pop), hint);
    paint();
    return wrap;
  }

  // Ô chọn GPM Profile có tìm kiếm + gợi ý
  function gpmCombo(d) {
    const wrap = el("div", { class: "ccu-gpm-wrap" });
    const input = el("input", { type: "text", id: "tr-gpm", class: "ccu-gpm-input", autocomplete: "off", spellcheck: "false", placeholder: "Gõ để tìm profile GPM…", "aria-autocomplete": "list", "aria-expanded": "false", role: "combobox" });
    const clear = el("button", { type: "button", class: "ccu-gpm-clear", title: "Bỏ chọn", text: "×" });
    const dd = el("div", { class: "ccu-gpm-dropdown", id: "tr-gpm-dd", role: "listbox" });
    const refresh = btn("", "refresh", { class: "tr-gpm-refresh btn-icon", title: "Tải lại danh sách GPM", onclick: async () => { await loadGpm(true); renderList(input.value === shown() ? "" : input.value); setHelp(); } });
    const help = el("div", { class: "ccu-help tr-gpm-help", id: "tr-gpm-help" });
    const shown = () => H.gpmLabel(st.gpm.profiles, st.gpm.groups, d.gpmProfileId);
    const setHelp = () => {
      help.textContent = st.gpm.loading ? "Đang đọc danh sách GPM…" : st.gpm.ok === false ? "Không đọc được GPM. Bật GPM rồi bấm tải lại." : st.gpm.ok ? st.gpm.profiles.length + " profile GPM. Click vào ô để tìm và chọn." : "";
      help.className = "ccu-help tr-gpm-help" + (st.gpm.ok === false ? " err" : "");
    };
    const sync = () => { input.value = shown(); clear.style.display = d.gpmProfileId ? "flex" : "none"; };
    const open = (v) => { dd.classList.add("open"); input.setAttribute("aria-expanded", "true"); renderList(v); };
    const close = () => { dd.classList.remove("open"); input.setAttribute("aria-expanded", "false"); sync(); };
    function pick(id) { d.gpmProfileId = id; close(); input.blur(); }
    function renderList(q) {
      dd.replaceChildren();
      const none = el("div", { class: "ccu-gpm-item" + (!d.gpmProfileId ? " active" : ""), role: "option", onmousedown: (e) => { e.preventDefault(); pick(""); } }, el("span", { class: "ccu-gpm-name", text: "Không dùng GPM (chỉ API)" }));
      dd.append(none);
      if (st.gpm.ok === false) { dd.append(el("div", { class: "ccu-gpm-empty", text: "Không đọc được GPM. Bật GPM rồi bấm nút tải lại." })); return; }
      if (!st.gpm.ok) { dd.append(el("div", { class: "ccu-gpm-empty", text: "Đang đọc danh sách GPM…" })); return; }
      const groups = H.groupGpmProfiles(st.gpm.profiles, st.gpm.groups, q);
      if (!groups.length) { dd.append(el("div", { class: "ccu-gpm-empty", text: q ? "Không tìm thấy profile phù hợp" : "GPM chưa có profile nào" })); return; }
      for (const g of groups) {
        dd.append(el("div", { class: "ccu-gpm-grp", text: g.name }));
        for (const pr of g.items) {
          dd.append(el("div", { class: "ccu-gpm-item" + (String(pr.id) === String(d.gpmProfileId) ? " active" : ""), role: "option", "data-id": pr.id, onmousedown: (e) => { e.preventDefault(); pick(String(pr.id)); } },
            el("span", { class: "ccu-gpm-name", text: pr.name || pr.id }),
            pr.hasProxy ? null : el("span", { class: "tr-gpm-warn", title: "Profile chưa có proxy" }, "chưa proxy")));
        }
      }
    }
    input.addEventListener("focus", () => { input.select(); open(""); });
    input.addEventListener("input", () => open(input.value));
    input.addEventListener("blur", () => setTimeout(close, 120));
    input.addEventListener("keydown", (e) => {
      if (e.key === "Escape") { close(); input.blur(); }
      if (e.key === "Enter") { e.preventDefault(); const first = dd.querySelector(".ccu-gpm-item[data-id]"); if (first && input.value && input.value !== shown()) pick(first.dataset.id); }
    });
    clear.addEventListener("click", (e) => { e.preventDefault(); d.gpmProfileId = ""; sync(); input.focus(); });
    wrap.append(input, clear, dd);
    sync(); setHelp();
    wrap._update = () => { sync(); setHelp(); if (dd.classList.contains("open")) renderList(input.value === shown() ? "" : input.value); };
    gpmComboRef = wrap;
    return el("div", { class: "tr-gpm" }, el("div", { class: "tr-gpm-row" }, wrap, refresh), help);
  }
  let gpmComboRef = null;
  function refreshGpmList() { if (gpmComboRef && gpmComboRef._update) gpmComboRef._update(); }

  async function saveCfg(p, msg, saveBtn) {
    const d = st.cfgDraft; if (!d) return;
    const say = (t, kind) => { msg.className = "ccu-msg" + (kind ? " " + kind : ""); msg.textContent = t; };
    const name = d.name.trim(), key = d.apiKey.trim();
    if (!name) return say("Nhập tên profile.", "err");
    if (!p && !key) return say("Nhập YouTube API key.", "err");
    saveBtn.disabled = true; say("Đang lưu…");
    try {
      if (key) {
        const t = await api().testApiKey(key);
        if (!t || !t.ok) { say("API key không hợp lệ: " + ((t && t.error) || "lỗi"), "err"); saveBtn.disabled = false; return; }
      }
      const body = { name, country: d.country, gpmProfileId: d.gpmProfileId || null, proxy: d.proxy.trim() || null, scansPerDay: d.scansPerDay, scanHours: d.scanHours, scanTz: d.scanTz, autoScan: d.autoScan, autoDeepRounds: d.autoDeepRounds, categories: d.categories.length ? d.categories : null };
      if (key) body.apiKey = key;
      let id = p && p.id;
      if (p) await api().updateProfile(p.id, body);
      else { const c = await api().addProfile(body); id = c && c.id; }
      st.cfgDraft = null;
      await loadProfiles();
      st.curId = id || st.curId; st.tab = p ? "cfg" : "dash";
      await loadDash(); render();
      toast(p ? "Đã lưu profile" : "Đã tạo profile. Bấm ▶ để quét lần đầu.");
    } catch (e) { say(H.cleanIpcError(e), "err"); saveBtn.disabled = false; }
  }

  // ------------------------------------------------------------------ hành động
  async function select(id) {
    if (st.curId === id) return;
    st.curId = id; st.tab = "dash"; st.cfgDraft = null; st.dash = null; st.search.results = null; st.search.error = null; st.ai.list = []; st.ai.viewId = null; st.ai.error = null; st.quota = null; st.watch.error = null; st.watch.input = "";
    render();
    await loadDash(); render();
    // Xem dashboard thì xóa số "mới" của profile này (chỉ khi tab Trend đang mở thật sự)
    const tabBtnEl = document.querySelector('.tab-button[data-tab="trend-research"]');
    if (tabBtnEl && tabBtnEl.classList.contains("active") && api().clearHot && (cur() || {}).hotCount) {
      try { await api().clearHot(id); await loadProfiles(); render(); if (window._trendBadge && window._trendBadge.refresh) window._trendBadge.refresh(); } catch { /* không quan trọng */ }
    }
  }
  function startNew() { st.curId = "new"; st.tab = "cfg"; st.cfgDraft = null; render(); loadGpm().then(refreshGpmList); setTimeout(() => { const n = $("tr-name"); if (n) n.focus(); }, 30); }
  function closeSide() { st.curId = null; st.cfgDraft = null; st.dash = null; render(); }

  async function setFilter(key, value) {
    st.filters[key] = value;
    await loadDash(); render();
  }

  async function runScan(id) {
    const p = st.profiles.find((x) => x.id === id);
    if (!p || st.scanning.has(id)) return;
    if (!p.hasApiKey) return toast("Profile chưa có YouTube API key.", "error");
    st.scanning.add(id); render();
    try {
      const r = await api().runScan(id);
      toast("Quét xong: " + (r.totalVideos || 0) + " video" + (r.hotNew ? " (" + r.hotNew + " video hot mới)" : ""));
      await loadProfiles();
      if (st.curId === id) await loadDash();
      if (window._trendBadge && window._trendBadge.refresh) window._trendBadge.refresh();
    } catch (e) { toast(H.cleanIpcError(e), "error"); }
    finally { st.scanning.delete(id); render(); }
  }
  async function scanAll() {
    for (const p of st.profiles) if (p.hasApiKey && !st.scanning.has(p.id)) await runScan(p.id);
  }

  async function deleteProfile(id) {
    const p = st.profiles.find((x) => x.id === id);
    if (!p) return;
    const ok = await window.appConfirm({
      title: "Xóa profile nghiên cứu?",
      message: "Xóa profile \"" + p.name + "\"?",
      detail: "Toàn bộ video đã thu thập của profile này cũng bị xóa. Không hoàn tác được.",
      confirmText: "Xóa profile",
    });
    if (!ok) return;
    try {
      await api().deleteProfile(id);
      if (st.curId === id) { st.curId = null; st.dash = null; st.cfgDraft = null; }
      await loadProfiles(); render();
      toast("Đã xóa profile \"" + p.name + "\"");
      if (window._trendBadge && window._trendBadge.refresh) window._trendBadge.refresh();
    } catch (e) { toast(H.cleanIpcError(e), "error"); }
  }

  async function doSearch() {
    const S = st.search;
    const q = $("tr-q"); if (q) S.keyword = q.value;
    const kw = S.keyword.trim();
    if (!kw) { const i = $("tr-q"); if (i) i.focus(); return; }
    if (!st.curId || st.curId === "new") { S.error = "Chọn một profile trước khi tìm kiếm."; render(); return; }
    S.busy = true; S.error = null; render();
    try {
      const options = { order: S.order };
      const after = H.publishWindowToISO(S.window);
      if (after) options.publishedAfter = after;
      S.results = await api().search(st.curId, kw, options);
      await loadDash();
    } catch (e) {
      const m = H.cleanIpcError(e);
      S.error = /quotaExceeded/.test(m) ? "Đã hết hạn mức YouTube API hôm nay, thử lại sau."
        : /keyInvalid|API key/i.test(m) ? "API key không hợp lệ. Vào tab Cấu hình để kiểm tra lại." : "Lỗi tìm kiếm: " + m;
      S.results = null;
    } finally { S.busy = false; render(); }
  }

  async function exportExcel() {
    if (!st.curId || !st.dash || !(st.dash.videos || []).length) return toast("Không có video để xuất. Hãy quét dữ liệu hoặc đổi bộ lọc.", "warning");
    try {
      const r = await api().export(st.curId, st.filters);
      if (r.canceled) return;
      if (r.ok) toast("Đã xuất: " + r.path); else toast(r.error || "Không xuất được file", "error");
    } catch (e) { toast(H.cleanIpcError(e), "error"); }
  }

  // ------------------------------------------------------------------ PHÂN TÍCH AI (tab riêng, kết quả được lưu lại)
  const fmtWhen = (iso) => { try { return new Date(iso).toLocaleString("vi-VN", { hour12: false }); } catch { return String(iso || ""); } };
  const basisText = (b) => !b ? "" : "Dựa trên " + b.winners + " video nổi bật trong " + b.pool + " video YouTube đề xuất. Nhóm nổi bật = " + b.definition
    + (b.usedFallback ? " (dữ liệu còn ít, kết luận cần thận trọng)." : ".") + " " + (b.images ? "Đã gửi " + b.images + " thumbnail." : "Không gửi thumbnail.")
    + (b.timezone ? " Giờ đăng tính theo múi giờ " + b.timezone + "." : "");

  async function loadAiTab() {
    const pid = st.curId; if (!pid || pid === "new") return;
    try { const r = await api().aiKeyGet(); st.ai.keyStatus = r && r.ok ? { hasKey: !!r.hasKey, keyHint: r.keyHint } : null; } catch { st.ai.keyStatus = null; }
    try { const list = await api().analysesList(pid); if (st.curId === pid) st.ai.list = Array.isArray(list) ? list : []; } catch { /* không có lịch sử thì thôi */ }
    if (st.tab === "ai" && st.curId === pid) render();
  }

  function aiPanel() {
    const p = cur();
    const busy = st.ai.busyId === (p && p.id);
    const kids = [];
    const hasKey = !!(st.ai.keyStatus && st.ai.keyStatus.hasKey);
    if (st.ai.keyStatus && !hasKey) {
      kids.push(el("div", { class: "tr-alert warn" }, icon("key"),
        el("div", {}, el("strong", { text: "Chưa có Gemini API key" }), el("p", { text: "Nhập key ở tab Cấu hình để chạy phân tích." }),
          btn("Mở Cấu hình", "settings", { class: "btn btn-secondary tr-mini", onclick: () => { st.tab = "cfg"; st.cfgDraft = null; render(); loadGpm().then(() => { if (st.tab === "cfg") refreshGpmList(); }); } }))));
    }

    const rules = ((st.dash && st.dash.rules) || []).filter((r) => r.enabled !== false);
    const counts = (st.dash && st.dash.ruleCounts) || {};
    const scope = el("select", { id: "tr-ai-scope", disabled: busy });
    scope.append(el("option", { value: "all", text: rules.length ? "Gộp tất cả rule đang bật (" + rules.length + ")" : "Mức mặc định (chưa có rule nào)" }));
    for (const r of rules) scope.append(el("option", { value: r.id, text: r.name + " (" + (counts[r.id] || 0) + " video)" }));
    scope.value = rules.some((r) => r.id === st.ai.scope) ? st.ai.scope : "all";
    scope.addEventListener("change", () => { st.ai.scope = scope.value; });
    const thumbs = el("input", { type: "checkbox", id: "tr-ai-thumbs", disabled: busy }); thumbs.checked = st.ai.thumbs !== false;
    thumbs.addEventListener("change", () => { st.ai.thumbs = thumbs.checked; });

    kids.push(el("div", { class: "tr-sec tr-ai-run" },
      el("h4", {}, icon("sparkles"), "Chạy phân tích"),
      el("p", { class: "tr-help", text: "AI so sánh nhóm video NỔI BẬT (khớp rule: kênh nhỏ mà view cao) với phần còn lại do YouTube đề xuất, rồi rút ra: từ khóa tiêu đề đang trend, thumbnail, giờ đăng." }),
      el("label", { class: "tr-field" }, el("span", { text: "Nhóm nổi bật lấy theo" }), scope),
      el("label", { class: "tr-check" }, thumbs, el("span", { text: "Gửi thumbnail cho AI nhìn (khoảng 16 ảnh, chậm hơn và tốn thêm hạn mức Gemini)" })),
      el("p", { class: "tr-help", text: "Lưu ý: app không có số CTR thật (chỉ chủ kênh mới xem được). Kết luận về thumbnail dựa trên độ đột biến của video, là thước đo gián tiếp." }),
      el("div", { class: "tr-train-actions" },
        btn(busy ? "Đang phân tích…" : "Phân tích", busy ? null : "sparkles", { class: "btn btn-primary", id: "tr-ai-run", disabled: busy || !hasKey || !(st.dash && (st.dash.videos || []).length), onclick: runAnalysis }, busy ? el("span", { class: "spinner" }) : null)),
      busy ? el("div", { class: "tr-train-progress" }, el("span", { class: "spinner" }), el("span", { text: "Đang tải thumbnail và gửi cho AI, mất khoảng 20 đến 60 giây. Có thể chuyển tab hoặc profile khác, kết quả vẫn được lưu lại." })) : null,
      st.ai.error ? el("div", { class: "tr-alert warn", role: "alert" }, icon("info"), el("span", { text: st.ai.error })) : null));

    const list = st.ai.list || [];
    if (!list.length) {
      kids.push(el("div", { class: "tr-empty-data" }, icon("sparkles"), el("strong", { text: "Chưa có phân tích nào" }), el("p", { text: "Kết quả mỗi lần phân tích được lưu ở đây để xem lại." })));
    } else {
      const shown = list.find((a) => a.id === st.ai.viewId) || list[0];
      const out = el("div", { class: "tr-ai-out", id: "tr-ai-result" }); out.textContent = shown.insights;
      kids.push(el("div", { class: "tr-sec tr-ai-result" },
        el("h4", {}, icon("chart"), "Kết quả · " + fmtWhen(shown.createdAt) + (shown.scopeLabel ? " · " + shown.scopeLabel : "")),
        shown.basis ? el("div", { class: "tr-ai-basis", text: basisText(shown.basis) }) : null,
        out,
        el("div", { class: "tr-train-actions" },
          btn("Copy", "copy", { class: "btn btn-secondary tr-mini", onclick: () => { try { navigator.clipboard.writeText(shown.insights); toast("Đã copy kết quả"); } catch { toast("Không copy được", "error"); } } }),
          btn("Xóa kết quả này", "trash", { class: "btn btn-secondary tr-mini danger", onclick: () => deleteAnalysis(shown) }))));
      if (list.length > 1) {
        kids.push(el("div", { class: "tr-sec" }, el("h4", {}, icon("clock"), "Lịch sử (" + list.length + ")"),
          el("div", { class: "tr-niches" }, list.map((a) => el("button", { type: "button", class: "tr-niche" + (a.id === shown.id ? " on" : ""), title: a.scopeLabel || "", onclick: () => { st.ai.viewId = a.id; render(); } },
            el("span", { text: fmtWhen(a.createdAt) }))))));
      }
    }
    return el("div", { class: "tr-dash" }, kids);
  }

  async function runAnalysis() {
    const pid = st.curId; if (!pid || pid === "new" || st.ai.busyId) return;
    st.ai.busyId = pid; st.ai.error = null; render();
    try {
      const r = await api().analyze(pid, undefined, { ruleId: st.ai.scope && st.ai.scope !== "all" ? st.ai.scope : undefined, thumbnails: st.ai.thumbs !== false });
      if (r && r.ok) {
        toast("Phân tích AI xong. Kết quả đã được lưu.");
        if (st.curId === pid) { try { st.ai.list = await api().analysesList(pid); } catch { /* giữ danh sách cũ */ } st.ai.viewId = r.saved ? r.saved.id : null; }
      } else if (st.curId === pid) {
        const bad = r && (r.code === "bad-key" || r.code === "no-key");
        st.ai.error = ((r && r.error) || "Không phân tích được") + (bad ? " Vào tab Cấu hình để nhập lại key." : "");
      }
    } catch (e) { if (st.curId === pid) st.ai.error = H.cleanIpcError(e); }
    finally { st.ai.busyId = null; render(); }
  }

  async function deleteAnalysis(a) {
    const ok = await window.appConfirm({ title: "Xóa kết quả phân tích?", message: "Xóa kết quả phân tích lúc " + fmtWhen(a.createdAt) + "?", detail: "Không hoàn tác được.", confirmText: "Xóa" });
    if (!ok) return;
    try { await api().analysesDelete(st.curId, a.id); st.ai.list = (st.ai.list || []).filter((x) => x.id !== a.id); st.ai.viewId = null; render(); }
    catch (e) { toast(H.cleanIpcError(e), "error"); }
  }

  // Khối key Gemini trong tab Cấu hình. Key dùng chung cho mọi profile (lưu mã hóa tại máy), nên lưu/xóa độc lập với nút Lưu của profile.
  function aiKeySection() {
    const status = el("div", { class: "ccu-help", text: "Đang kiểm tra key…" });
    const input = el("input", { type: "password", id: "tr-ai-key", placeholder: "AIza…", autocomplete: "off", spellcheck: "false" });
    const msg = el("div", { class: "ccu-msg", role: "alert" });
    const say = (t, kind) => { msg.className = "ccu-msg" + (kind ? " " + kind : ""); msg.textContent = t; };
    const clearBtn = btn("Xóa key", "trash", { class: "btn btn-secondary tr-mini danger", disabled: true });
    const refresh = async () => {
      try { const r = await api().aiKeyGet(); st.ai.keyStatus = r && r.ok ? { hasKey: !!r.hasKey, keyHint: r.keyHint } : null; } catch { st.ai.keyStatus = null; }
      const k = st.ai.keyStatus;
      status.textContent = !k ? "Không đọc được trạng thái key." : k.hasKey ? "Đã có key" + (k.keyHint ? " (" + k.keyHint + ")" : "") + ". Nhập key mới để thay." : "Chưa có key.";
      clearBtn.disabled = !(k && k.hasKey);
    };
    const save = async () => {
      const key = input.value.trim();
      if (key.length < 8) return say("API key không hợp lệ (quá ngắn).", "err");
      try { const r = await api().aiKeySet(key); if (!r || !r.ok) return say((r && r.error) || "Không lưu được key", "err"); input.value = ""; say("Đã lưu key.", "ok"); await refresh(); }
      catch (e) { say(H.cleanIpcError(e), "err"); }
    };
    const saveBtn = btn("Lưu key", null, { class: "btn btn-secondary tr-mini", onclick: save });
    clearBtn.addEventListener("click", async () => {
      const ok = await window.appConfirm({ title: "Xóa key Gemini?", message: "Xóa key Gemini đang lưu trên máy này?", detail: "Phân tích AI sẽ không chạy được cho tới khi nhập key mới.", confirmText: "Xóa key" });
      if (!ok) return;
      try { await api().aiKeyClear(); say("Đã xóa key.", "ok"); await refresh(); } catch (e) { say(H.cleanIpcError(e), "err"); }
    });
    input.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); save(); } });
    refresh();
    return el("div", { class: "tr-ai-key" },
      el("h4", {}, icon("sparkles"), "Gemini AI (dùng cho tab Phân tích AI)"),
      el("p", { class: "tr-help", text: "Lấy key miễn phí ở Google AI Studio. Key dùng chung cho mọi profile, lưu mã hóa trên máy này, không lên web." }),
      status,
      el("div", { class: "tr-search-row" }, input, saveBtn, clearBtn),
      msg);
  }

  // ------------------------------------------------------------------ gắn vào app
  async function mount(root) {
    st.root = root;
    root.classList.add("tr-root");
    await loadProfiles(); render();
    return {
      reload: async () => {
        await loadProfiles();
        if (st.curId && st.curId !== "new") await loadDash();
        // Đang gõ vào form cấu hình thì không vẽ lại (mất con trỏ/giá trị); danh sách bên trái vẫn cập nhật
        if (st.tab === "cfg" && st.curId) { const t = st.root.querySelector(".tr-profiles, .tr-welcome"); if (t) t.replaceWith(profileList()); } else render();
      },
    };
  }

  window.TrendUI = { mount, render, _state: st };
})();
