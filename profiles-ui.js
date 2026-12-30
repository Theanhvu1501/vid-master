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
  function ytCell(p) {
    const err = st.ytErrors[p.id], out = [];
    if (st.check.running && st.check.name === p.name) out.push(el("span", { class: "pxm-badge", text: "Đang kiểm…" }));
    else if (!p.yt) out.push(el("span", { class: "cv-muted", text: "chưa kiểm" }));
    else {
      const b = YT[p.yt.status] || YT.unknown;
      out.push(el("span", { class: "pxm-badge " + b[1], text: b[0], title: p.yt.status === "none" ? "Tài khoản đã đăng nhập nhưng chưa tạo kênh YouTube." : p.yt.status === "loggedout" ? "Mở profile trong GPM và đăng nhập Google lại." : p.yt.status === "unknown" ? "Studio không mở được (proxy hỏng hoặc trang lạ). Thử kiểm lại." : "" }));
      const sub = [p.yt.channelName, fmtChecked(p.yt.checkedAt)].filter(Boolean).join(" · ");
      if (sub) out.push(el("div", { class: "cv-muted pfm-id", text: sub, title: p.yt.channelId ? "youtube.com/channel/" + p.yt.channelId : "" }));
    }
    if (err) out.push(el("div", { class: "cv-muted onb-err", text: "Lượt kiểm vừa rồi lỗi: " + err, title: err }));
    return out;
  }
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
    return el("tr", { class: "pfm-editing" }, el("td", { colspan: "7" }, el("div", { class: "aic-inline pfm-addrow" },
      el("b", { text: "Thêm " + ((p.yt && p.yt.channelName) || p.name) + " vào tab Kênh" }),
      el("label", { class: "pfm-addlbl" }, el("span", { text: "Cấu hình" }),
        el("select", { class: "pfm-inp", disabled: saving, "aria-label": "Kênh mẫu", onchange: (e) => { d.templateId = e.target.value; if (d.templateId === "none") d.enable = false; render(); } },
          st.channels.map((c) => el("option", { value: String(c.id), text: "sao từ kênh " + c.name, selected: String(c.id) === d.templateId })),
          el("option", { value: "none", text: "mặc định của app, tự chỉnh sau ở tab Kênh", selected: d.templateId === "none" }))),
      d.templateId === "none"
        ? el("span", { class: "cv-muted", text: st.channels.length ? "Không sao từ kênh mẫu thì kênh được thêm ở trạng thái tắt." : "Tab Kênh chưa có kênh nào để làm mẫu, nên kênh được thêm ở trạng thái tắt với cấu hình mặc định." })
        : el("label", { class: "pxm-toggle" }, el("input", { type: "checkbox", checked: d.enable, disabled: saving, onchange: (e) => { d.enable = e.target.checked; } }), el("span", { text: "Bật chạy và đăng ngay" })),
      btn(saving ? "Đang thêm…" : "Thêm vào Kênh", "btn btn-primary aic-mini", { disabled: saving, onclick: () => saveAdd(p) }),
      btn("Hủy", "btn btn-secondary aic-mini", { disabled: saving, onclick: () => { st.addId = ""; render(); } }),
      st.addError ? el("div", { class: "cv-muted onb-err", text: st.addError }) : null)));
  }

  function proxyCell(p) {
    if (!p.addr) return el("span", { class: "pxm-badge warn", text: "Chưa có proxy" });
    const s = STATUS[p.status] || STATUS.unknown;
    const label = p.status === "unknown" ? (p.expiresAt ? "Còn hạn" : "Chưa rõ hạn") : s[0];
    return [el("div", { class: "pfm-addr", text: p.addr }),
      el("div", { class: "pfm-sub" }, el("span", { class: "pxm-badge " + s[1], text: label }),
        p.expiresAt ? el("span", { class: "cv-muted", text: fmtDate(p.expiresAt) + " · " + leftText(p.daysLeft) }) : null,
        !p.poolId ? el("span", { class: "cv-muted", text: "chưa có trong kho" }) : null)];
  }

  function rowView(p, free, busy) {
    return el("tr", { class: "pxm-" + p.status },
      el("td", {}, el("div", { class: "onb-main", text: p.name }), el("div", { class: "cv-muted pfm-id", text: p.id, title: "Profile ID" })),
      el("td", { text: groupName(p.groupId) }),
      el("td", {}, p.channel ? el("span", { text: p.channel }) : el("span", { class: "cv-muted", text: "chưa gắn kênh" })),
      el("td", {}, ytCell(p)),
      el("td", {}, proxyCell(p)),
      el("td", {}, p.note ? el("span", { class: "pfm-note", text: p.note, title: p.note }) : el("span", { class: "cv-muted", text: "—" })),
      el("td", { class: "pfm-actcell" }, btn("⋯", "btn btn-secondary pfm-more", { disabled: busy, "aria-label": "Thao tác cho profile " + p.name, "aria-haspopup": "menu", title: "Thao tác",
        onclick: (e) => { e.stopPropagation(); openMenu(p, free, e.currentTarget); } })));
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
  function openMenu(p, free, anchor) {
    const same = menuEl && menuEl.dataset.id === p.id;
    closeMenu(); if (same) return;
    const item = (label, fn, opts) => btn(label, "pfm-menu-item" + (opts && opts.primary ? " primary" : ""), { role: "menuitem", disabled: !!(opts && opts.disabled), title: (opts && opts.title) || "", onclick: () => { closeMenu(); fn(); } });
    const m = el("div", { class: "pfm-menu", role: "menu", "aria-label": "Thao tác cho profile " + p.name });
    m.dataset.id = p.id;
    m.append(el("div", { class: "pfm-menu-head", text: p.name }));
    if (p.yt && p.yt.status === "has" && !p.channel) m.append(item("Thêm vào Kênh", () => startAdd(p), { primary: true, title: "Đưa kênh này vào tab Kênh để app tự tải, render và đăng" }));
    m.append(item("Sửa tên, nhóm, ghi chú", () => startEdit(p)));
    m.append(item(p.yt ? "Kiểm lại kênh YouTube" : "Kiểm kênh YouTube", () => runCheck([p], ""), { disabled: st.check.running, title: st.check.running ? "Đang có một lượt kiểm kênh chạy." : "" }));
    m.append(el("div", { class: "pfm-menu-sep" }), el("div", { class: "pfm-menu-label", text: free.length ? "Thay proxy" : "Thay proxy: kho không còn proxy trống" }));
    if (free.length) m.append(el("select", { class: "pfm-menu-select", "aria-label": "Thay proxy cho profile " + p.name,
      onchange: (e) => { const v = e.target.value; if (!v) return; const hit = free.find((x) => x.id === v); closeMenu(); changeProxy(p, v === "auto" ? "" : v, hit ? "proxy " + hit.addr : ""); } },
      el("option", { value: "", text: "Chọn proxy…" }), el("option", { value: "auto", text: "App tự chọn proxy còn trống" }),
      free.map((x) => el("option", { value: x.id, text: x.addr + (x.expiresAt ? " · " + leftText(x.daysLeft) : "") + (x.check && x.check.ok ? " · live" : "") }))));
    document.body.append(m); menuEl = m;
    const r = anchor.getBoundingClientRect(), w = m.offsetWidth, h = m.offsetHeight;
    m.style.left = Math.max(8, Math.min(window.innerWidth - w - 8, r.right - w)) + "px";
    m.style.top = (r.bottom + h + 8 > window.innerHeight ? Math.max(8, r.top - h - 4) : r.bottom + 4) + "px";
    document.addEventListener("click", onDocClick, true); document.addEventListener("keydown", onMenuKey, true);
    window.addEventListener("scroll", closeMenu, true); window.addEventListener("resize", closeMenu);
    const first = m.querySelector("button:not([disabled])"); if (first) first.focus();
  }
  function rowEdit(p) {
    const d = st.draft, saving = st.busy === "save";
    const groups = st.groups.some((g) => g.id === String(d.groupId)) || !d.groupId ? st.groups : [{ id: String(d.groupId), name: String(d.groupId) }, ...st.groups];
    return el("tr", { class: "pfm-editing" },
      el("td", {}, el("input", { type: "text", class: "pfm-inp pfm-edit-name", value: d.name, maxlength: "120", disabled: saving, "aria-label": "Tên profile",
        oninput: (e) => { d.name = e.target.value; }, onkeydown: (e) => { if (e.key === "Enter") saveEdit(p); if (e.key === "Escape") { st.editId = ""; render(); } } }),
        el("div", { class: "cv-muted pfm-id", text: p.id })),
      el("td", {}, groups.length ? el("select", { class: "pfm-inp", disabled: saving, "aria-label": "Nhóm", onchange: (e) => { d.groupId = e.target.value; } },
        groups.map((g) => el("option", { value: g.id, text: g.name, selected: g.id === String(d.groupId) }))) : el("span", { class: "cv-muted", text: groupName(p.groupId) })),
      el("td", {}, p.channel ? el("span", { text: p.channel }) : el("span", { class: "cv-muted", text: "chưa gắn kênh" })),
      el("td", {}, ytCell(p)),
      el("td", {}, proxyCell(p)),
      el("td", {}, el("input", { type: "text", class: "pfm-inp", value: d.note, maxlength: "500", disabled: saving, placeholder: "Ghi chú", "aria-label": "Ghi chú",
        oninput: (e) => { d.note = e.target.value; }, onkeydown: (e) => { if (e.key === "Enter") saveEdit(p); if (e.key === "Escape") { st.editId = ""; render(); } } })),
      el("td", {}, el("div", { class: "onb-acts" },
        btn(saving ? "Đang lưu…" : "Lưu vào GPM", "btn btn-primary aic-mini", { disabled: saving, onclick: () => saveEdit(p) }),
        btn("Hủy", "btn btn-secondary aic-mini", { disabled: saving, onclick: () => { st.editId = ""; render(); } })),
        st.editError ? el("div", { class: "cv-muted onb-err", text: st.editError }) : null));
  }

  function render() {
    const root = st.root; if (!root) return;
    closeMenu();
    const wrap = el("div", { class: "cv-wrap aic-wrap" });
    wrap.append(el("div", { class: "tab-header cv-toolbar" },
      el("div", { class: "cv-title" }, el("div", null, el("h2", { text: "Quản lý profile" }), el("p", { class: "cv-sub", text: "Mọi profile GPM ở một chỗ. Sửa tên, nhóm, ghi chú hay proxy ở đây là đổi luôn trong GPM Login." }))),
      el("div", { class: "cv-toolbar-actions" }, btn("Tải lại", "btn btn-secondary", { disabled: st.loading, onclick: load }))));
    if (st.loading) { wrap.append(el("div", { class: "cv-empty" }, el("span", { class: "spinner large" }), el("p", { text: "Đang đọc profile từ GPM Login…" }))); root.replaceChildren(wrap); return; }
    if (st.error) wrap.append(el("p", { class: "cv-error", text: st.error }));
    if (st.gpmError) {
      wrap.append(el("div", { class: "card-section aic-card" },
        el("p", { class: "cv-error", text: "Chưa đọc được profile từ GPM Login: " + st.gpmError }),
        el("p", { class: "hint", text: "Mở GPM Login trên máy này rồi bấm Thử lại. Địa chỉ GPM đặt ở Cài đặt chung." }),
        el("div", { class: "aic-inline" }, btn("Thử lại", "btn btn-primary", { onclick: load }),
          btn("Mở Cài đặt chung", "btn btn-secondary", { onclick: () => { if (typeof window.openSharedSettings === "function") window.openSharedSettings(); } }))));
      root.replaceChildren(wrap); return;
    }
    const ytMatch = (p, v) => (v === "free" ? ytKey(p) === "has" && !p.channel : ytKey(p) === v);
    const all = st.profiles, busy = !!st.busy, free = freeList(), bad = all.filter(isBad).length;
    const stat = (n, label, cls) => el("div", { class: "pfm-stat " + (cls || "") }, el("b", { text: String(n) }), el("span", { text: label }));
    wrap.append(el("div", { class: "pfm-stats" },
      stat(all.length, "profile"), stat(all.filter((p) => p.channel).length, "đã gắn kênh trong app"),
      stat(all.filter((p) => ytKey(p) === "has").length, "có kênh YouTube"),
      stat(all.filter((p) => ytKey(p) === "none").length, "chưa có kênh YouTube", all.some((p) => ytKey(p) === "none") ? "warn" : ""),
      stat(all.filter((p) => ytKey(p) === "loggedout").length, "đã đăng xuất", all.some((p) => ytKey(p) === "loggedout") ? "bad" : ""),
      stat(all.filter((p) => !p.addr).length, "chưa có proxy", all.some((p) => !p.addr) ? "warn" : ""),
      stat(all.filter((p) => p.status === "expired" || p.status === "dead" || p.status === "soon").length, "proxy hết hạn, sắp hết hoặc chết", all.some((p) => p.status === "expired" || p.status === "dead") ? "bad" : ""),
      el("div", { class: "pfm-stat pfm-stat-link" }, el("b", { text: String(free.length) }), el("span", { text: "proxy trống trong kho" }),
        btn("Mở Kho proxy", "btn btn-secondary aic-mini", { onclick: () => { if (typeof window.openProxyPool === "function") window.openProxyPool(); } }))));

    const box = el("div", { class: "card-section aic-card" });
    const usedGroups = [...new Set(all.map((p) => p.groupId))];
    box.append(el("div", { class: "aic-inline pxm-pfbar" },
      el("input", { type: "search", class: "pxm-search pfm-search", placeholder: "Tìm theo tên, Profile ID, kênh, proxy hoặc ghi chú", "aria-label": "Tìm profile", value: st.query,
        oninput: (e) => { st.query = e.target.value; const pos = e.target.selectionStart; render(); const n = st.root.querySelector(".pfm-search"); if (n) { n.focus(); n.setSelectionRange(pos, pos); } } }),
      el("select", { class: "pfm-inp pfm-group", "aria-label": "Lọc theo nhóm", onchange: (e) => { st.group = e.target.value; render(); } },
        el("option", { value: "", text: "Tất cả nhóm" }), usedGroups.map((g) => el("option", { value: "g:" + g, text: groupName(g), selected: st.group === "g:" + g }))),
      el("select", { class: "pfm-inp pfm-group", "aria-label": "Lọc theo kênh YouTube", onchange: (e) => { st.yt = e.target.value; render(); } },
        [["", "Kênh YouTube: tất cả"], ["has", "Có kênh"], ["free", "Có kênh, chưa gắn vào app"], ["none", "Chưa có kênh"], ["loggedout", "Đã đăng xuất"], ["unknown", "Không rõ"], ["unchecked", "Chưa kiểm"]]
          .map(([v, t]) => el("option", { value: v, text: t + (v ? " (" + all.filter((p) => ytMatch(p, v)).length + ")" : ""), selected: st.yt === v }))),
      el("label", { class: "pxm-toggle" }, el("input", { type: "checkbox", checked: st.onlyBad, onchange: (e) => { st.onlyBad = e.target.checked; render(); } }), el("span", { text: "Chỉ hiện profile cần xem lại proxy (" + bad + ")" }))));
    const q = st.query.trim().toLowerCase();
    const shown = all.filter((p) => (!st.onlyBad || isBad(p)) && (!st.yt || ytMatch(p, st.yt)) && (!st.group || "g:" + p.groupId === st.group)
      && (!q || [p.name, p.id, p.channel, p.addr, p.note].join(" ").toLowerCase().includes(q)));
    // Thanh kiểm kênh YouTube: kiểm các profile chưa kiểm, hoặc kiểm lại những profile đang hiện theo bộ lọc.
    const todo = shown.filter((p) => !p.yt), c = st.check;
    box.append(el("div", { class: "aic-inline pfm-chkbar" }, c.running
      ? [el("span", { class: "aic-status ok", text: "Đang kiểm kênh YouTube: profile " + (c.index || 1) + "/" + c.total + (c.name ? " (" + c.name + ")" : "") }),
         btn("Dừng", "btn btn-danger aic-mini", { onclick: () => API().shared.channelCheckStop() })]
      : [btn("Kiểm kênh YouTube cho " + todo.length + " profile chưa kiểm", todo.length ? "btn btn-primary" : "btn btn-secondary", { disabled: !todo.length || busy, onclick: () => runCheck(todo, "chưa kiểm") }),
         btn("Kiểm lại " + shown.length + " profile đang hiện", "btn btn-secondary", { disabled: !shown.length || busy, onclick: () => runCheck(shown, "đang hiện") }),
         el("span", { class: "pfm-chksep" }),
         el("label", { class: "pxm-toggle" }, el("input", { type: "checkbox", checked: st.auto.on, onchange: (e) => setAuto(e.target.checked, st.auto.hour) }), el("span", { text: "Tự kiểm mỗi ngày lúc" })),
         el("select", { class: "pfm-hour", "aria-label": "Giờ tự kiểm kênh", onchange: (e) => setAuto(st.auto.on, e.target.value) },
           Array.from({ length: 24 }, (_, h) => el("option", { value: String(h), text: h + " giờ", selected: h === st.auto.hour })))]));
    box.append(el("p", { class: "hint pfm-chkhint", text: "Cột Kênh YouTube là kết quả lượt kiểm gần nhất. Tự kiểm chỉ mở profile chưa ghi Có kênh; chọn giờ bạn không dùng GPM vì profile đang mở tay sẽ bị đóng. App phải đang mở vào giờ đó, trễ quá 3 tiếng thì bỏ qua hôm ấy." }));
    const rows = shown.slice(0, 300).flatMap((p) => (st.editId === p.id ? [rowEdit(p)] : st.addId === p.id ? [rowView(p, free, busy), rowAdd(p)] : [rowView(p, free, busy)]));
    box.append(el("div", { class: "cv-table-wrap" }, el("table", { class: "cv-table onb-table pfm-table" },
      el("thead", {}, el("tr", {}, el("th", { text: "Profile" }), el("th", { text: "Nhóm" }), el("th", { text: "Kênh trong app" }), el("th", { text: "Kênh YouTube" }), el("th", { text: "Proxy" }), el("th", { text: "Ghi chú" }), el("th", { text: "Thao tác" }))),
      el("tbody", {}, rows.length ? rows : el("tr", {}, el("td", { colspan: "7", class: "cv-muted", text: all.length ? "Không có profile nào khớp bộ lọc." : "GPM Login chưa có profile nào." }))))));
    box.append(el("p", { class: "hint", text: "Đang hiện " + Math.min(shown.length, 300) + " / " + all.length + " profile. Tình trạng proxy lấy theo kho proxy và hạn tra được của kênh; proxy chưa có trong kho thì app chưa biết hạn. Tạo profile mới ở menu Tạo & nuôi kênh, đăng nhập Gmail ở trang Tự đăng nhập." }));
    wrap.append(box);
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
