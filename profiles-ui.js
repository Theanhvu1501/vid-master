/**
 * Trang "Quản lý profile" (menu Profile) — mọi profile GPM ở một chỗ:
 *   - xem tên, nhóm, ghi chú, kênh đang gắn, proxy đang dùng kèm tình trạng và hạn;
 *   - sửa tên / nhóm / ghi chú: ghi thẳng vào GPM Login;
 *   - kiểm profile nào đã có kênh YouTube (mở Studio xem, chỉ đọc), kết quả lưu lại thành cột "Kênh YouTube";
 *   - thay proxy bằng một proxy trong kho (menu Proxy): đổi luôn trong GPM Login.
 * Pattern giống proxy-pool-ui.js: window.ProfilesUI.mount(root) -> { reload() }. Không innerHTML với dữ liệu ngoài.
 */
(function () {
  "use strict";
  const API = () => window.electronAPI;

  function el(tag, props, ...kids) {
    const n = document.createElement(tag);
    if (props && typeof props === "object" && !Array.isArray(props)) {
      for (const [k, v] of Object.entries(props)) {
        if (k === "class") n.className = v;
        else if (k === "text") n.textContent = v;
        else if (k === "value") n.value = v == null ? "" : v;
        else if (k === "checked") n.checked = !!v;
        else if (k.startsWith("on") && typeof v === "function") n.addEventListener(k.slice(2), v);
        else if (v === true) n.setAttribute(k, "");
        else if (v !== false && v != null) n.setAttribute(k, String(v));
      }
    }
    for (const kid of kids.flat(Infinity)) {
      if (kid == null || kid === false) continue;
      n.append(kid && kid.nodeType ? kid : document.createTextNode(String(kid)));
    }
    return n;
  }
  const btn = (label, cls, props) => el("button", Object.assign({ type: "button", class: cls || "btn btn-secondary", text: label }, props || {}));
  const toast = (m, kind) => { if (typeof window.appToast === "function") window.appToast(m, { kind: kind || "success" }); };
  const cleanError = (e) => String((e && (e.message || e.error)) || e || "").replace(/^Error invoking remote method '[^']+': /, "").replace(/^Error: /, "") || "Lỗi không rõ";
  const ask = async (q) => typeof window.appConfirm !== "function" || !!(await window.appConfirm(q));

  const st = {
    root: null, loading: true, error: "", gpmError: "", busy: "",
    profiles: [], groups: [], pool: [],
    query: "", group: "", onlyBad: false, yt: "",
    sel: new Set(), proxyView: "",
    check: { running: false }, ytErrors: {}, auto: { on: false, hour: 4 }, channels: [],
    addId: "", addDraft: null, addError: "",
    editId: "", draft: null, editError: "",
  };

  const STATUS = { live: ["Live", "ok"], soon: ["Sắp hết hạn", "warn"], expired: ["Hết hạn", "bad"], dead: ["Chết", "bad"], unknown: ["Chưa rõ", ""] };
  const isBad = (p) => p.status === "expired" || p.status === "dead" || p.status === "soon" || p.status === "none";
  const fmtDate = (v) => { const d = new Date(/^\d{4}-\d{2}-\d{2}$/.test(v) ? v + "T00:00:00" : v); return Number.isFinite(d.getTime()) ? d.toLocaleDateString("vi-VN") : ""; };
  const leftText = (n) => (n < 0 ? "quá hạn " + (-n) + " ngày" : n === 0 ? "hết hạn hôm nay" : "còn " + n + " ngày");
  const groupName = (id) => { const g = st.groups.find((x) => x.id === String(id)); return g ? g.name : id ? String(id) : "Chung"; };
  const freeList = () => (st.pool || []).filter((p) => !p.assignedTo && !(p.channels || []).length && p.status !== "expired" && p.status !== "dead");

  async function load() {
    st.loading = true; st.editId = ""; render();
    const r = await API().shared.proxyProfiles().catch((e) => ({ ok: false, error: cleanError(e) }));
    if (r && r.ok) { st.profiles = r.profiles || []; st.groups = r.groups || []; st.pool = r.proxies || []; st.gpmError = r.gpmError || ""; st.error = ""; st.check = r.channelCheck || { running: false }; st.auto = r.channelCheckAuto || st.auto; st.channels = r.channels || []; }
    else st.error = (r && r.error) || "Không đọc được danh sách profile";
    st.loading = false; render();
  }

  function startEdit(p) { st.editId = p.id; st.editError = ""; st.draft = { name: p.name, groupId: p.groupId, note: p.note || "" }; render(); const n = st.root.querySelector(".pfm-edit-name"); if (n) { n.focus(); n.select(); } }
  async function saveEdit(p) {
    const d = st.draft; if (!d || st.busy) return;
    if (!d.name.trim()) { st.editError = "Tên profile không được để trống."; render(); return; }
    st.busy = "save"; st.editError = ""; render();
    const r = await API().shared.profileUpdate(p.id, { name: d.name, groupId: d.groupId, note: d.note }).catch((e) => ({ ok: false, error: cleanError(e) }));
    st.busy = "";
    if (r && r.ok) { toast(r.unchanged ? "Không có gì thay đổi." : "Đã lưu vào GPM Login: " + (r.profile ? r.profile.name : p.name) + "."); await load(); }
    else { st.editError = (r && r.error) || "Không lưu được"; render(); }
  }
  async function changeProxy(p, proxyId, label) {
    const q = "Thay proxy của profile " + p.name + " bằng " + (label || "một proxy còn trống trong kho") + "?\n\n"
      + (p.addr ? "Proxy đang dùng (" + p.addr + ") bị thay ngay trong GPM Login. " : "Proxy được đặt ngay trong GPM Login. ")
      + (p.channel ? "Profile này thuộc kênh " + p.channel + " nên proxy tải của kênh và địa chỉ trên web cũng đổi theo. " : "")
      + "Nếu profile đang mở thì đóng rồi mở lại mới nhận proxy mới.";
    if (!(await ask(q))) return;
    st.busy = "proxy"; render();
    const r = await API().shared.proxyApplyProfile(p.id, proxyId || "").catch((e) => ({ ok: false, error: cleanError(e) }));
    st.busy = "";
    if (r && r.ok) { const a = r.applied || {}; toast("Đã đổi proxy của " + p.name + " sang " + a.addr + (a.webError ? ". Chưa cập nhật được địa chỉ lên web: " + a.webError : ".")); await load(); }
    else { st.error = (r && r.error) || "Không đổi được proxy"; render(); }
  }

  // ---- Kênh YouTube của profile (kết quả lượt kiểm gần nhất)
  const YT = { has: ["Có kênh", "ok"], none: ["Chưa có kênh", "warn"], loggedout: ["Đã đăng xuất", "bad"], unknown: ["Không rõ", ""] };
  const ytKey = (p) => (p.yt ? p.yt.status : "unchecked");
  const fmtChecked = (ms) => { const d = new Date(ms); return Number.isFinite(d.getTime()) && ms ? "kiểm " + d.toLocaleDateString("vi-VN") : ""; };
  async function runCheck(list, what) {
    if (!list.length || st.check.running) return;
    const q = "Kiểm kênh YouTube của " + (list.length === 1 ? "profile " + list[0].name : list.length + " profile " + what) + "?\n\n"
      + "App mở lần lượt từng profile, vào YouTube Studio xem đã có kênh chưa rồi đóng lại. Chỉ xem, không bấm hay tạo gì. Mỗi profile mất khoảng nửa phút. "
      + "Profile nào đang mở sẵn trong GPM sẽ bị đóng rồi mở lại; profile đang chạy việc khác của app thì được bỏ qua.";
    if (!(await ask(q))) return;
    st.ytErrors = {};
    const r = await API().shared.channelCheck(list.map((p) => p.id)).catch((e) => ({ ok: false, error: cleanError(e) }));
    if (r && r.ok) st.check = r.state; else toast((r && r.error) || "Không bắt đầu kiểm được", "error");
    render();
  }
  function onCheckEvent(e) {
    if (!e) return;
    st.check = e.state || { running: false };
    if (e.type === "checked" && e.result) {
      const p = st.profiles.find((x) => x.id === e.profileId);
      if (e.result.status === "error") st.ytErrors[e.profileId] = e.result.error || "không mở được profile";
      else if (p) p.yt = { status: e.result.status, channelId: e.result.channelId, channelName: e.result.channelName, checkedAt: e.result.checkedAt };
    }
    if (e.type === "finished" && st.root && st.root.offsetParent !== null) {
      const d = e.done || {}, bits = [d.has ? d.has + " có kênh" : "", d.none ? d.none + " chưa có kênh" : "", d.loggedout ? d.loggedout + " đã đăng xuất" : "", d.unknown ? d.unknown + " không rõ" : "", d.error ? d.error + " không mở được" : ""].filter(Boolean);
      toast(e.error ? "Kiểm kênh dừng vì lỗi: " + e.error : (e.stopped ? "Đã dừng kiểm kênh. " : "Kiểm kênh xong: ") + (bits.join(", ") || "chưa kiểm được profile nào") + ".", e.error || d.error ? "warning" : "success");
    }
    if (st.root && st.root.isConnected && !st.loading && !st.editId && !st.addId) render();
  }

  async function setAuto(on, hour) {
    const r = await API().shared.channelCheckAutoSet(on, hour).catch((e) => ({ ok: false, error: cleanError(e) }));
    if (r && r.ok) { st.auto = r.auto; toast(r.auto.on ? "Đã bật tự kiểm kênh mỗi ngày, khoảng " + r.auto.hour + " giờ." : "Đã tắt tự kiểm kênh."); } else toast((r && r.error) || "Không lưu được", "error");
    render();
  }

  // ---- Thêm profile đã có kênh YouTube vào tab Kênh (sao cấu hình từ một kênh mẫu)
  function startAdd(p) { st.addId = p.id; st.addError = ""; st.addDraft = { templateId: st.channels.length ? String(st.channels[0].id) : "none", enable: false }; render(); }
  async function saveAdd(p) {
    const d = st.addDraft; if (!d || st.busy) return;
    const tpl = st.channels.find((c) => String(c.id) === d.templateId);
    if (!tpl && d.templateId !== "none") { st.addError = "Chưa chọn kênh mẫu."; render(); return; }
    if (!tpl) d.enable = false;
    const q = "Thêm kênh " + ((p.yt && p.yt.channelName) || p.name) + " vào tab Kênh?\n\n"
      + "App tạo một kênh mới trong danh sách Kênh, " + (tpl ? "sao cấu hình render và lịch đăng từ kênh mẫu " + tpl.name : "dùng cấu hình mặc định (chưa có cấu hình render và lịch đăng riêng)") + ", gắn profile " + p.name + " và link kênh YouTube. "
      + (d.enable ? "Kênh được BẬT chạy và đăng ngay: lượt chạy tự động kế tiếp sẽ tải, render và đăng video lên kênh này." : "Kênh được thêm ở trạng thái TẮT; xem lại cấu hình rồi tự bật ở tab Kênh.");
    if (!(await ask(q))) return;
    st.busy = "add"; st.addError = ""; render();
    const r = await API().shared.profileAddChannel(p.id, d.templateId, d.enable).catch((e) => ({ ok: false, error: cleanError(e) }));
    st.busy = "";
    if (r && r.ok) { st.addId = ""; toast("Đã thêm vào Kênh với tên " + r.name + (r.enabled ? ", đang bật." : ", đang tắt.") + (r.folderError ? " Chưa tạo được thư mục kênh: " + r.folderError : "")); await load(); }
    else { st.addError = (r && r.error) || "Không thêm được"; render(); }
  }
  function rowAdd(p) {
    const d = st.addDraft, saving = st.busy === "add";
    return el("tr", { class: "pfd-sub" }, el("td", { colspan: String(COLS) }, el("div", { class: "pfd-form" },
      el("b", { text: "Thêm " + ((p.yt && p.yt.channelName) || p.name) + " vào tab Kênh" }),
      el("label", { class: "pfd-field" }, el("span", { text: "Cấu hình" }),
        el("select", { disabled: saving, "aria-label": "Kênh mẫu", onchange: (e) => { d.templateId = e.target.value; if (d.templateId === "none") d.enable = false; render(); } },
          st.channels.map((c) => el("option", { value: String(c.id), text: "sao từ kênh " + c.name, selected: String(c.id) === d.templateId })),
          el("option", { value: "none", text: "mặc định của app, tự chỉnh sau ở tab Kênh", selected: d.templateId === "none" }))),
      d.templateId === "none" ? null
        : el("label", { class: "pfd-check" }, el("input", { type: "checkbox", checked: d.enable, disabled: saving, onchange: (e) => { d.enable = e.target.checked; } }), el("span", { text: "Bật chạy và đăng ngay" })),
      btn(saving ? "Đang thêm…" : "Thêm vào Kênh", "btn btn-primary", { disabled: saving, onclick: () => saveAdd(p) }),
      btn("Hủy", "btn btn-secondary", { disabled: saving, onclick: () => { st.addId = ""; render(); } }),
      d.templateId === "none" ? el("span", { class: "pfd-dim pfd-hint", text: "Kênh được thêm ở trạng thái tắt, bật ở tab Kênh sau khi chỉnh cấu hình." }) : null,
      st.addError ? el("span", { class: "pfd-err", text: st.addError }) : null)));
  }

  // Biểu tượng nét mảnh (SVG), không dùng ký tự hay emoji làm biểu tượng.
  const ICONS = {
    more: "M12 5.5h.01M12 12h.01M12 18.5h.01", search: "M21 21l-4.3-4.3M10.8 18a7.2 7.2 0 1 1 0-14.4 7.2 7.2 0 0 1 0 14.4z",
    refresh: "M20 11a8 8 0 0 0-14.9-3M4 5v3.5h3.5M4 13a8 8 0 0 0 14.9 3M20 19v-3.5h-3.5", plus: "M12 5v14M5 12h14",
    edit: "M4 20h4l10.5-10.5a2.1 2.1 0 0 0-3-3L5 17v3zM13.5 7.5l3 3", scan: "M4 8V5a1 1 0 0 1 1-1h3M16 4h3a1 1 0 0 1 1 1v3M20 16v3a1 1 0 0 1-1 1h-3M8 20H5a1 1 0 0 1-1-1v-3M8 12h8",
    swap: "M7 7h12l-3-3M17 17H5l3 3", arrow: "M5 12h14M13 6l6 6-6 6",
  };
  function icon(name, size) {
    const NS = "http://www.w3.org/2000/svg", svg = document.createElementNS(NS, "svg"), path = document.createElementNS(NS, "path");
    svg.setAttribute("viewBox", "0 0 24 24"); svg.setAttribute("width", String(size || 16)); svg.setAttribute("height", String(size || 16));
    svg.setAttribute("fill", "none"); svg.setAttribute("stroke", "currentColor"); svg.setAttribute("stroke-width", name === "more" ? "2.6" : "1.8");
    svg.setAttribute("stroke-linecap", "round"); svg.setAttribute("stroke-linejoin", "round"); svg.setAttribute("aria-hidden", "true"); svg.setAttribute("class", "pfx-ico");
    path.setAttribute("d", ICONS[name]); svg.append(path); return svg;
  }

  const COLS = 13;
  const ytText = (p) => {
    if (st.check.running && st.check.name === p.name) return el("span", { class: "pfd-st run" }, el("span", { class: "pfx-spin", "aria-hidden": "true" }), "Đang kiểm");
    if (!p.yt) return el("span", { class: "pfd-dim", text: "Chưa kiểm" });
    const b = YT[p.yt.status] || YT.unknown;
    return el("span", { class: "pfd-st " + b[1], title: st.ytErrors[p.id] ? "Lượt kiểm vừa rồi không mở được profile: " + st.ytErrors[p.id] : p.yt.status === "none" ? "Tài khoản đã đăng nhập nhưng chưa tạo kênh YouTube." : p.yt.status === "loggedout" ? "Mở profile trong GPM và đăng nhập Google lại." : p.yt.status === "unknown" ? "Studio không mở được. Thử kiểm lại." : "" }, el("i", { class: "pfx-dot", "aria-hidden": "true" }), b[0]);
  };
  const proxyState = (p) => {
    if (!p.addr) return el("span", { class: "pfd-st warn" }, el("i", { class: "pfx-dot", "aria-hidden": "true" }), "Chưa có");
    const s = STATUS[p.status] || STATUS.unknown;
    return el("span", { class: "pfd-st " + s[1], title: !p.poolId ? "Proxy này chưa có trong kho nên app chưa biết hạn." : "" }, el("i", { class: "pfx-dot", "aria-hidden": "true" }), p.status === "unknown" ? (p.expiresAt ? "Còn hạn" : "Chưa rõ") : s[0]);
  };
  const toggleSel = (id, on) => { if (on === undefined ? !st.sel.has(id) : on) st.sel.add(id); else st.sel.delete(id); render(); };
  function rowView(p, free, busy, index) {
    const picked = st.sel.has(p.id);
    return el("tr", { class: (picked ? "on" : "") + (st.addId === p.id ? " open" : ""), onclick: (e) => { if (!e.target.closest("button, input, select, a")) toggleSel(p.id); } },
      el("td", { class: "pfd-chk" }, el("input", { type: "checkbox", checked: picked, "aria-label": "Chọn profile " + p.name, onchange: (e) => toggleSel(p.id, e.target.checked) })),
      el("td", { class: "pfd-num", text: String(index + 1) }),
      el("td", { class: "pfd-strong", text: p.name }),
      el("td", { class: "pfd-mono pfd-dim", text: p.id.slice(0, 8), title: "Profile ID: " + p.id }),
      el("td", { text: groupName(p.groupId) }),
      el("td", {}, p.channel ? p.channel : el("span", { class: "pfd-dim", text: "—" })),
      el("td", {}, ytText(p)),
      el("td", { class: "pfd-clip", title: p.yt && p.yt.channelId ? "youtube.com/channel/" + p.yt.channelId : "" }, p.yt && p.yt.channelName ? p.yt.channelName : el("span", { class: "pfd-dim", text: "—" })),
      el("td", { class: "pfd-dim", text: p.yt && p.yt.checkedAt ? new Date(p.yt.checkedAt).toLocaleDateString("vi-VN") : "—" }),
      el("td", { class: "pfd-mono", title: p.addr || "", text: p.addr ? p.addr.replace(/^https?:\/\//, "") : "—" }),
      el("td", {}, proxyState(p), p.expiresAt ? el("span", { class: "pfd-dim pfd-gap", text: leftText(p.daysLeft) }) : null),
      el("td", { class: "pfd-clip", title: p.note || "" }, p.note ? p.note : el("span", { class: "pfd-dim", text: "—" })),
      el("td", { class: "pfd-act" }, el("button", { type: "button", class: "pfd-more", disabled: busy, "aria-label": "Thao tác cho profile " + p.name, "aria-haspopup": "menu", title: "Thao tác",
        onclick: (e) => { e.stopPropagation(); openMenu(p, free, e.currentTarget); } }, icon("more", 16))));
  }

  // ---- Menu thao tác của một dòng (nút ⋯). Gắn vào body và đặt theo vị trí nút, để không bị khung bảng cắt mất.
  let menuEl = null;
  function closeMenu() {
    if (!menuEl) return;
    menuEl.remove(); menuEl = null;
    document.removeEventListener("click", onDocClick, true); document.removeEventListener("keydown", onMenuKey, true);
    window.removeEventListener("scroll", closeMenu, true); window.removeEventListener("resize", closeMenu);
  }
  function onDocClick(e) { if (menuEl && !menuEl.contains(e.target)) closeMenu(); }
  function onMenuKey(e) { if (e.key === "Escape") closeMenu(); }
  function openMenu(p, free, anchor, only) {
    const same = menuEl && menuEl.dataset.id === p.id + (only || "");
    closeMenu(); if (same) return;
    const item = (label, fn, opts) => el("button", { type: "button", class: "pfm-menu-item" + (opts && opts.primary ? " primary" : ""), role: "menuitem", disabled: !!(opts && opts.disabled), title: (opts && opts.title) || "", onclick: () => { closeMenu(); fn(); } }, icon((opts && opts.icon) || "edit", 16), el("span", { text: label }));
    const m = el("div", { class: "pfm-menu", role: "menu", "aria-label": "Thao tác cho profile " + p.name });
    m.dataset.id = p.id + (only || "");
    m.append(el("div", { class: "pfm-menu-head", text: p.name }));
    if (!only && p.yt && p.yt.status === "has" && !p.channel) m.append(item("Thêm vào Kênh", () => startAdd(p), { primary: true, icon: "plus", title: "Đưa kênh này vào tab Kênh để app tự tải, render và đăng" }));
    if (!only) m.append(item("Sửa tên, nhóm, ghi chú", () => startEdit(p)));
    if (!only) m.append(item(p.yt ? "Kiểm lại kênh YouTube" : "Kiểm kênh YouTube", () => runCheck([p], ""), { icon: "scan", disabled: st.check.running, title: st.check.running ? "Đang có một lượt kiểm kênh chạy." : "" }));
    if (!only) m.append(el("div", { class: "pfm-menu-sep" }));
    m.append(el("div", { class: "pfm-menu-label", text: free.length ? "Thay proxy" : "Thay proxy: kho không còn proxy trống" }));
    if (free.length) m.append(el("select", { class: "pfm-menu-select", "aria-label": "Thay proxy cho profile " + p.name,
      onchange: (e) => { const v = e.target.value; if (!v) return; const hit = free.find((x) => x.id === v); closeMenu(); changeProxy(p, v === "auto" ? "" : v, hit ? "proxy " + hit.addr : ""); } },
      el("option", { value: "", text: "Chọn proxy…" }), el("option", { value: "auto", text: "App tự chọn proxy còn trống" }),
      free.map((x) => el("option", { value: x.id, text: x.addr + (x.expiresAt ? " · " + leftText(x.daysLeft) : "") + (x.check && x.check.ok ? " · live" : "") }))));
    document.body.append(m); menuEl = m;
    const r = anchor.getBoundingClientRect(), w = m.offsetWidth, h = m.offsetHeight;
    m.style.left = Math.max(8, Math.min(window.innerWidth - w - 8, only ? r.left : r.right - w)) + "px";
    m.style.top = (r.bottom + h + 8 > window.innerHeight ? Math.max(8, r.top - h - 4) : r.bottom + 4) + "px";
    document.addEventListener("click", onDocClick, true); document.addEventListener("keydown", onMenuKey, true);
    window.addEventListener("scroll", closeMenu, true); window.addEventListener("resize", closeMenu);
    const first = m.querySelector("button:not([disabled])"); if (first) first.focus();
  }
  function rowEdit(p) {
    const d = st.draft, saving = st.busy === "save";
    const groups = st.groups.some((g) => g.id === String(d.groupId)) || !d.groupId ? st.groups : [{ id: String(d.groupId), name: String(d.groupId) }, ...st.groups];
    const key = (e) => { if (e.key === "Enter") saveEdit(p); if (e.key === "Escape") { st.editId = ""; render(); } };
    return el("tr", { class: "pfd-sub" }, el("td", { colspan: String(COLS) }, el("div", { class: "pfd-form" },
      el("b", { text: "Sửa profile" }),
      el("label", { class: "pfd-field" }, el("span", { text: "Tên" }), el("input", { type: "text", class: "pfm-edit-name", value: d.name, maxlength: "120", disabled: saving, oninput: (e) => { d.name = e.target.value; }, onkeydown: key })),
      groups.length ? el("label", { class: "pfd-field" }, el("span", { text: "Nhóm" }), el("select", { disabled: saving, onchange: (e) => { d.groupId = e.target.value; } },
        groups.map((g) => el("option", { value: g.id, text: g.name, selected: g.id === String(d.groupId) })))) : null,
      el("label", { class: "pfd-field pfd-wide" }, el("span", { text: "Ghi chú" }), el("input", { type: "text", value: d.note, maxlength: "500", disabled: saving, placeholder: "Ghi chú", oninput: (e) => { d.note = e.target.value; }, onkeydown: key })),
      btn(saving ? "Đang lưu…" : "Lưu vào GPM", "btn btn-primary", { disabled: saving, onclick: () => saveEdit(p) }),
      btn("Hủy", "btn btn-secondary", { disabled: saving, onclick: () => { st.editId = ""; render(); } }),
      st.editError ? el("span", { class: "pfd-err", text: st.editError }) : null)));
  }

  function render() {
    const root = st.root; if (!root) return;
    closeMenu();
    const wrap = el("div", { class: "pfd" });
    const tool = (ic, label, props) => el("button", Object.assign({ type: "button", class: "pfd-tool" }, props || {}), icon(ic, 16), el("span", { text: label }));
    if (st.loading) { wrap.append(el("div", { class: "pfd-state" }, el("span", { class: "pfx-spin", "aria-hidden": "true" }), "Đang đọc profile từ GPM Login…")); root.replaceChildren(wrap); return; }
    if (st.gpmError) {
      wrap.append(el("div", { class: "pfd-state col" },
        el("b", { text: "Chưa đọc được profile từ GPM Login" }), el("span", { text: st.gpmError }),
        el("span", { class: "pfd-dim", text: "Mở GPM Login trên máy này rồi bấm Thử lại. Địa chỉ GPM đặt ở Cài đặt chung." }),
        el("div", { class: "pfd-row" }, btn("Thử lại", "btn btn-primary", { onclick: load }),
          btn("Mở Cài đặt chung", "btn btn-secondary", { onclick: () => { if (typeof window.openSharedSettings === "function") window.openSharedSettings(); } }))));
      root.replaceChildren(wrap); return;
    }
    const all = st.profiles, busy = !!st.busy, free = freeList(), c = st.check;
    const YTV = { has: (p) => ytKey(p) === "has", free: (p) => ytKey(p) === "has" && !p.channel, none: (p) => ytKey(p) === "none", loggedout: (p) => ytKey(p) === "loggedout", unchecked: (p) => ytKey(p) === "unchecked" || ytKey(p) === "unknown" };
    const PXV = { bad: isBad, none: (p) => !p.addr };
    const q = st.query.trim().toLowerCase();
    const shown = all.filter((p) => (!st.yt || (YTV[st.yt] || (() => true))(p)) && (!st.proxyView || PXV[st.proxyView](p)) && (!st.group || "g:" + p.groupId === st.group)
      && (!q || [p.name, p.id, p.channel, p.addr, p.note, p.yt && p.yt.channelName].join(" ").toLowerCase().includes(q)));
    for (const id of [...st.sel]) if (!all.some((p) => p.id === id)) st.sel.delete(id);
    const picked = shown.filter((p) => st.sel.has(p.id)), one = picked.length === 1 ? picked[0] : null;
    const target = picked.length ? picked : shown;

    // 1. Thanh thao tác: nút chính bên trái, thao tác trên dòng đang chọn kế bên, cài đặt và Tải lại bên phải.
    const bar = el("div", { class: "pfd-bar" });
    if (c.running) {
      const fill = el("i"); fill.style.width = Math.round(((c.index || 1) - 1) / Math.max(1, c.total) * 100) + "%";
      bar.append(el("span", { class: "pfd-run", role: "status" }, el("span", { class: "pfx-spin", "aria-hidden": "true" }), "Đang kiểm kênh " + (c.index || 1) + "/" + c.total + (c.name ? " · " + c.name : ""), el("span", { class: "pfd-track", "aria-hidden": "true" }, fill)),
        btn("Dừng", "btn btn-danger pfd-btn", { onclick: () => API().shared.channelCheckStop() }));
    } else {
      bar.append(el("button", { type: "button", class: "btn btn-primary pfd-btn", disabled: busy || !target.length, title: "Mở lần lượt từng profile, vào YouTube Studio xem đã có kênh chưa rồi đóng lại. Chỉ xem, không bấm gì.",
        onclick: () => runCheck(target, picked.length ? "đã chọn" : "đang hiện") }, icon("scan", 16), el("span", { text: "Kiểm kênh YouTube" }), el("kbd", { text: picked.length ? picked.length + " đã chọn" : "tất cả " + shown.length })));
    }
    const canAdd = one && one.yt && one.yt.status === "has" && !one.channel;
    bar.append(
      tool("plus", "Thêm vào Kênh", { disabled: busy || !canAdd, title: !one ? "Chọn một profile đã có kênh YouTube" : canAdd ? "Đưa kênh này vào tab Kênh để app tự tải, render và đăng" : one.channel ? "Profile này đã gắn với kênh " + one.channel : "Profile này chưa được kiểm là có kênh YouTube", onclick: () => startAdd(one) }),
      tool("edit", "Sửa", { disabled: busy || !one, title: one ? "Sửa tên, nhóm, ghi chú" : "Chọn một profile để sửa", onclick: () => startEdit(one) }),
      tool("swap", "Thay proxy", { disabled: busy || !one, title: one ? "Thay proxy của profile này bằng một proxy trong kho" : "Chọn một profile để thay proxy", "aria-haspopup": "menu", onclick: (e) => { e.stopPropagation(); openMenu(one, free, e.currentTarget, "proxy"); } }),
      el("span", { class: "pfd-grow" }),
      el("label", { class: "pfx-switch", title: "Mỗi ngày một lượt, chỉ mở profile chưa ghi Có kênh. Profile đang mở tay trong GPM sẽ bị đóng, nên chọn giờ bạn không dùng GPM. App phải đang mở vào giờ đó; trễ quá 3 tiếng thì bỏ qua hôm ấy." },
        el("input", { type: "checkbox", role: "switch", checked: st.auto.on, onchange: (e) => setAuto(e.target.checked, st.auto.hour) }), el("i", { "aria-hidden": "true" }), el("span", { text: "Tự kiểm mỗi ngày" })),
      el("select", { class: "pfd-sel pfd-hour", "aria-label": "Giờ tự kiểm kênh", disabled: !st.auto.on, onchange: (e) => setAuto(st.auto.on, e.target.value) },
        Array.from({ length: 24 }, (_, h) => el("option", { value: String(h), text: String(h).padStart(2, "0") + ":00", selected: h === st.auto.hour }))),
      tool("refresh", "Tải lại", { disabled: st.loading, onclick: load }));
    wrap.append(bar);
    if (st.error) wrap.append(el("div", { class: "pfd-alert", text: st.error }));

    // 2. Hàng lọc
    const usedGroups = [...new Set(all.map((p) => p.groupId))];
    const opt = (list, cur) => list.map(([v, text]) => el("option", { value: v, text, selected: cur === v }));
    wrap.append(el("div", { class: "pfd-filters" },
      el("label", { class: "pfd-search" }, icon("search", 15),
        el("input", { type: "search", class: "pfm-search", placeholder: "Tìm tên, Profile ID, kênh, proxy, ghi chú", "aria-label": "Tìm profile", value: st.query,
          oninput: (e) => { st.query = e.target.value; const pos = e.target.selectionStart; render(); const n = st.root.querySelector(".pfm-search"); if (n) { n.focus(); n.setSelectionRange(pos, pos); } } })),
      el("select", { class: "pfd-sel", "aria-label": "Lọc theo nhóm", onchange: (e) => { st.group = e.target.value; render(); } },
        el("option", { value: "", text: "Mọi nhóm" }), usedGroups.map((g) => el("option", { value: "g:" + g, text: groupName(g), selected: st.group === "g:" + g }))),
      el("select", { class: "pfd-sel", "aria-label": "Lọc theo kênh YouTube", onchange: (e) => { st.yt = e.target.value; render(); } },
        opt([["", "Mọi trạng thái kênh"], ["has", "Có kênh YouTube"], ["free", "Có kênh, chưa vào app"], ["none", "Chưa có kênh"], ["loggedout", "Đã đăng xuất"], ["unchecked", "Chưa kiểm"]], st.yt)),
      el("select", { class: "pfd-sel", "aria-label": "Lọc theo proxy", onchange: (e) => { st.proxyView = e.target.value; render(); } },
        opt([["", "Mọi proxy"], ["bad", "Proxy cần xem lại"], ["none", "Chưa có proxy"]], st.proxyView))));

    // 3. Dòng tóm tắt (bấm vào một số là lọc theo số đó)
    const sum = (label, n, tone, on, fn) => el("button", { type: "button", class: "pfd-sum" + (on ? " on" : ""), onclick: fn }, label + ": ", el("b", { class: n ? tone || "" : "", text: String(n) }));
    const setYt = (v) => () => { st.yt = st.yt === v ? "" : v; render(); };
    wrap.append(el("div", { class: "pfd-summary" },
      sum("Số profile", all.length, "", !st.yt && !st.proxyView, () => { st.yt = ""; st.proxyView = ""; render(); }),
      sum("Có kênh", all.filter(YTV.has).length, "ok", st.yt === "has", setYt("has")),
      sum("Chưa vào app", all.filter(YTV.free).length, "info", st.yt === "free", setYt("free")),
      sum("Chưa có kênh", all.filter(YTV.none).length, "warn", st.yt === "none", setYt("none")),
      sum("Đã đăng xuất", all.filter(YTV.loggedout).length, "bad", st.yt === "loggedout", setYt("loggedout")),
      sum("Chưa kiểm", all.filter(YTV.unchecked).length, "", st.yt === "unchecked", setYt("unchecked")),
      sum("Proxy cần xem", all.filter(isBad).length, "warn", st.proxyView === "bad", () => { st.proxyView = st.proxyView === "bad" ? "" : "bad"; render(); }),
      el("button", { type: "button", class: "pfd-sum", title: "Mở Kho proxy", onclick: () => { if (typeof window.openProxyPool === "function") window.openProxyPool(); } }, "Proxy trống trong kho: ", el("b", { text: String(free.length) }))));

    // 4. Bảng
    const page = shown.slice(0, 300), allOn = page.length > 0 && page.every((p) => st.sel.has(p.id));
    const rows = page.flatMap((p, i) => (st.editId === p.id ? [rowView(p, free, busy, i), rowEdit(p)] : st.addId === p.id ? [rowView(p, free, busy, i), rowAdd(p)] : [rowView(p, free, busy, i)]));
    const th = (text, cls) => el("th", cls ? { class: cls, text } : { text });
    wrap.append(el("div", { class: "pfd-tablewrap" }, el("table", { class: "pfd-table" },
      el("thead", {}, el("tr", {},
        el("th", { class: "pfd-chk" }, el("input", { type: "checkbox", checked: allOn, "aria-label": "Chọn tất cả profile đang hiện", onchange: (e) => { for (const p of page) { if (e.target.checked) st.sel.add(p.id); else st.sel.delete(p.id); } render(); } })),
        th("STT", "pfd-num"), th("Profile"), th("Profile ID"), th("Nhóm"), th("Kênh trong app"), th("Kênh YouTube"), th("Tên kênh YouTube"), th("Kiểm lúc"), th("Proxy"), th("TT proxy"), th("Ghi chú"), el("th", { class: "pfd-act" }, el("span", { class: "pfx-sr", text: "Thao tác" })))),
      el("tbody", {}, rows.length ? rows : el("tr", { class: "pfd-none" }, el("td", { colspan: String(COLS) },
        all.length ? "Không có profile nào khớp bộ lọc. " : "GPM Login chưa có profile nào.",
        all.length ? el("button", { type: "button", class: "pfd-link", onclick: () => { st.yt = ""; st.proxyView = ""; st.group = ""; st.query = ""; render(); } }, "Bỏ lọc") : null))))));

    // 5. Dòng trạng thái
    wrap.append(el("div", { class: "pfd-status" },
      el("span", { text: Math.min(shown.length, 300) + " dòng" + (shown.length !== all.length ? " / " + all.length + " profile" : "") }),
      picked.length ? el("span", { text: "Đã chọn " + picked.length }) : null,
      picked.length ? el("button", { type: "button", class: "pfd-link", onclick: () => { st.sel.clear(); render(); } }, "Bỏ chọn") : el("span", { class: "pfd-dim", text: "Bấm vào dòng để chọn · cột Kênh YouTube là kết quả lượt kiểm gần nhất" })));
    root.replaceChildren(wrap);
  }

  let unsub = null;
  function mount(root) {
    st.root = root;
    if (!unsub && API().shared.onChannelCheck) unsub = API().shared.onChannelCheck(onCheckEvent);
    load(); return { reload: load };
  }
  window.ProfilesUI = { mount };
  window.openProfiles = () => { const b = document.querySelector('.tab-button[data-tab="profiles"]'); if (b) b.click(); };
})();
