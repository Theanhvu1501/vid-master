/**
 * Trang "Kho proxy" (menu Proxy) — MỘT chỗ quản lý proxy:
 *   1. Cảnh báo: proxy sắp hết hạn / hết hạn / chết (kèm công tắc báo trên menu và lúc mở app)
 *   2. Thêm proxy vào kho, kiểm tra kết nối, sửa hạn, xóa
 *   3. Lời dẫn sang trang Quản lý profile (nơi thay proxy cho từng profile)
 *   4. Proxy đang dùng ở các kênh mà kho chưa có
 * Pattern giống shared-settings-ui.js: window.ProxyPoolUI.mount(root) -> { reload() }. Không innerHTML với dữ liệu ngoài.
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
    root: null, loading: true, error: "",
    proxies: [], others: [], channels: [], summary: null, alerts: null, alertOn: true, canEncrypt: true,
    draft: "", expDraft: "", filter: "all", busy: "", actError: "",
    sel: new Set(), query: "", use: "", adding: false,
};

  /** Câu tóm tắt cảnh báo: "1 hết hạn, 2 sắp hết hạn". Rỗng nếu không có gì. */
  function alertText(a) {
    if (!a || !a.total) return "";
    return [a.expired && a.expired + " hết hạn", a.dead && a.dead + " không kết nối được", a.soon && a.soon + " sắp hết hạn (trong 7 ngày)"].filter(Boolean).join(", ");
  }
  /** Số đỏ cạnh mục Kho proxy trên menu. */
  function paintBadge(a, on) {
    const b = document.getElementById("proxy-badge");
    if (!b) return;
    const n = on !== false && a ? a.total : 0;
    b.textContent = String(n); b.style.display = n ? "" : "none";
    b.title = n ? "Proxy cần để ý: " + alertText(a) : "";
  }

  function take(r) {
    st.proxies = r.proxies || []; st.others = r.others || []; st.channels = r.channels || st.channels; st.summary = r.summary || null;
    st.alerts = r.alerts || null; st.alertOn = r.proxyAlert !== false; if (r.canEncrypt != null) st.canEncrypt = r.canEncrypt !== false;
    paintBadge(st.alerts, st.alertOn);
  }

  async function load() {
    st.loading = true; render();
    const r = await API().shared.get().catch((e) => ({ ok: false, error: cleanError(e) }));
    if (r && r.ok) { take(r); st.error = ""; } else st.error = (r && r.error) || "Không đọc được kho proxy";
    st.loading = false; render();
  }
  /** Chạy một việc đổi kho; xong thì nạp lại bảng profile nếu việc đó đụng tới profile. */
  async function act(kind, fn, okMsg, touchesProfiles) {
    if (st.busy) return;
    st.busy = kind; st.actError = ""; render();
    const r = await fn().catch((e) => ({ ok: false, error: cleanError(e) }));
    st.busy = "";
    if (r && r.ok) { take(r); const m = okMsg && okMsg(r); if (m) toast(m); }
    else st.actError = (r && r.error) || "Không làm được";
    render();
return r;
  }

  const STATUS = { live: ["Live", "ok"], soon: ["Sắp hết hạn", "warn"], expired: ["Hết hạn", "bad"], dead: ["Chết", "bad"], unknown: ["Chưa rõ", ""], none: ["Không có proxy", ""] };
  const fmtDate = (v) => { const d = new Date(/^\d{4}-\d{2}-\d{2}$/.test(v) ? v + "T00:00:00" : v); return Number.isFinite(d.getTime()) ? d.toLocaleDateString("vi-VN") : ""; };
  const toYmd = (v) => { if (/^\d{4}-\d{2}-\d{2}$/.test(v || "")) return v; const d = new Date(v); return Number.isFinite(d.getTime()) ? d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0") : ""; };
  const leftText = (n) => (n < 0 ? "quá hạn " + (-n) + " ngày" : n === 0 ? "hết hạn hôm nay" : "còn " + n + " ngày");
  const expiryText = (p) => (p.expiresAt ? fmtDate(p.expiresAt) + " · " + leftText(p.daysLeft) : "");
  const badge = (status, label) => { const s = STATUS[status] || STATUS.unknown; return el("span", { class: "pxm-badge " + s[1], text: label || s[0] }); };
  const freeList = () => (st.proxies || []).filter((p) => !p.assignedTo && !(p.channels || []).length && p.status !== "expired" && p.status !== "dead");

  // Biểu tượng nét mảnh (SVG), không dùng ký tự hay emoji làm biểu tượng.
  const ICONS = {
    plus: "M12 5v14M5 12h14", search: "M21 21l-4.3-4.3M10.8 18a7.2 7.2 0 1 1 0-14.4 7.2 7.2 0 0 1 0 14.4z",
    refresh: "M20 11a8 8 0 0 0-14.9-3M4 5v3.5h3.5M4 13a8 8 0 0 0 14.9 3M20 19v-3.5h-3.5", pulse: "M3 12h4l2.5-7 4 14 2.5-7H21",
    trash: "M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6", cal: "M5 5h14v15H5zM5 9.5h14M9 3v4M15 3v4", users: "M16 20v-1.5a4 4 0 0 0-4-4H7a4 4 0 0 0-4 4V20M9.5 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM21 20v-1.5a4 4 0 0 0-3-3.8M15.5 4.2a3.5 3.5 0 0 1 0 6.6",
  };
  function icon(name, size) {
    const NS = "http://www.w3.org/2000/svg", svg = document.createElementNS(NS, "svg"), path = document.createElementNS(NS, "path");
    for (const [k, v] of Object.entries({ viewBox: "0 0 24 24", width: size || 16, height: size || 16, fill: "none", stroke: "currentColor", "stroke-width": "1.8", "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true" })) svg.setAttribute(k, v);
    path.setAttribute("d", ICONS[name]); svg.append(path); return svg;
  }
  const tool = (ic, label, props) => el("button", Object.assign({ type: "button", class: "pfd-tool" }, props || {}), icon(ic), el("span", { text: label }));
  const state = (status, label) => { const s = STATUS[status] || STATUS.unknown; return el("span", { class: "pfd-st " + s[1] }, el("i", { class: "pfx-dot", "aria-hidden": "true" }), label || s[0]); };
  const dim = (text) => el("span", { class: "pfd-dim", text });

  async function addProxies() {
    if (!st.draft.trim()) { st.actError = "Chưa dán proxy nào."; render(); return; }
    const r = await act("add", () => API().shared.proxyAdd(st.draft, st.expDraft),
      (x) => "Đã thêm " + x.added + " proxy" + (x.duplicates ? ", bỏ " + x.duplicates + " cái trùng" : "") + (x.errors && x.errors.length ? ", " + x.errors.length + " dòng không đọc được" : "") + ".", true);
    if (r && r.ok) { st.draft = ""; st.adding = false; render(); }
  }
  async function applyToChannel(channelId, proxyId, label) {
    const ch = (st.channels || []).find((c) => String(c.id) === String(channelId));
    if (!ch) return;
    const q = "Nạp " + (label || "một proxy còn trống trong kho") + " vào kênh " + ch.name + "?\n\n"
      + (ch.hasGpm ? "App sẽ đổi proxy trong GPM profile của kênh (trình duyệt đăng video), " : "Kênh này chưa gắn GPM profile nên app chỉ ")
      + "đặt làm proxy tải của kênh và cập nhật địa chỉ trên web. Proxy cũ của kênh bị thay.";
    if (!(await ask(q))) return;
    act("apply", () => API().shared.proxyApplyChannel(ch.id, proxyId || ""), (r) => {
      const a = r.applied || {};
      return "Đã nạp " + a.addr + " vào kênh " + a.channel + (a.gpm ? " (đã đổi cả GPM profile)" : "") + (a.webError ? ". Chưa cập nhật được địa chỉ lên web: " + a.webError : ".");
    }, true);
  }
  const usedByOf = (p) => [...new Map([p.assignedTo, ...(p.channels || []).map((c) => "kênh " + c)].filter(Boolean).map((u) => [u.toLowerCase(), u])).values()];
  async function removePicked(picked) {
    const used = picked.filter((p) => usedByOf(p).length).length;
    if (!(await ask("Xóa " + (picked.length === 1 ? "proxy " + picked[0].addr : picked.length + " proxy đã chọn") + " khỏi kho?" + (used ? " Có " + used + " proxy đang được dùng; nơi đang dùng vẫn giữ proxy, chỉ là kho không còn theo dõi." : "")))) return;
    if (st.busy) return;
    st.busy = "remove"; st.actError = ""; render();
    let done = 0;
    for (const p of picked) {
      const r = await API().shared.proxyRemove(p.id).catch((e) => ({ ok: false, error: cleanError(e) }));
      if (r && r.ok) { take(r); st.sel.delete(p.id); done++; } else { st.actError = "Không xóa được " + p.addr + ": " + ((r && r.error) || "lỗi không rõ"); break; }
    }
    st.busy = ""; if (done) toast("Đã xóa " + done + " proxy khỏi kho."); render();
  }

  function render() {
    const root = st.root; if (!root) return;
    const wrap = el("div", { class: "pfd" });
    if (st.loading) { wrap.append(el("div", { class: "pfd-state" }, el("span", { class: "pfx-spin", "aria-hidden": "true" }), "Đang tải kho proxy…")); root.replaceChildren(wrap); return; }
    const all = st.proxies || [], busy = !!st.busy, sum = st.summary || { live: 0, soon: 0, expired: 0, dead: 0, unknown: 0 };
    for (const id of [...st.sel]) if (!all.some((p) => p.id === id)) st.sel.delete(id);
    const q = st.query.trim().toLowerCase();
    const shown = all.filter((p) => (st.filter === "all" || p.status === st.filter) && (!st.use || (st.use === "free" ? !usedByOf(p).length : usedByOf(p).length > 0))
      && (!q || [p.addr, p.scheme, p.check && p.check.ip, ...usedByOf(p)].join(" ").toLowerCase().includes(q)));
    const picked = shown.filter((p) => st.sel.has(p.id)), one = picked.length === 1 ? picked[0] : null;
    const idsToCheck = picked.map((p) => p.id);

    // 1. Thanh thao tác
    const canApply = one && one.status !== "expired" && one.status !== "dead" && (st.channels || []).length;
    wrap.append(el("div", { class: "pfd-bar" },
      el("button", { type: "button", class: "btn btn-primary pfd-btn", disabled: busy || !st.canEncrypt, "aria-expanded": String(!!st.adding), onclick: () => { st.adding = !st.adding; st.actError = ""; render(); const ta = st.root.querySelector(".pfd-add textarea"); if (ta) ta.focus(); } }, icon("plus"), el("span", { text: "Thêm proxy" })),
      tool("pulse", st.busy === "check" ? "Đang kiểm tra…" : "Kiểm tra kết nối" + (picked.length ? " (" + picked.length + ")" : " tất cả"), { disabled: busy || !all.length, title: "Gọi thử một trang báo IP qua từng proxy. Không chọn dòng nào thì kiểm tra cả kho.",
        onclick: () => act("check", () => API().shared.proxyCheck(idsToCheck), (r) => { const bad = (r.proxies || []).filter((p) => (!idsToCheck.length || idsToCheck.includes(p.id)) && p.check && p.check.ok === false).length; return bad ? bad + " proxy không kết nối được." : "Proxy vừa kiểm tra đều kết nối được."; }, true) }),
      el("label", { class: "pfd-field pfd-inbar", title: picked.length ? "Đặt hạn cho các proxy đã chọn. Xóa trắng để bỏ hạn nhập tay." : "Chọn proxy trước rồi đặt hạn" }, icon("cal"), el("span", { text: "Đặt hạn" }),
        el("input", { type: "date", disabled: busy || !picked.length, "aria-label": "Đặt hạn cho proxy đã chọn", onchange: (e) => act("expiry", () => API().shared.proxySetExpiry(picked.map((p) => p.id), e.target.value), () => "Đã đặt hạn cho " + picked.length + " proxy.", true) })),
      (st.channels || []).length ? el("select", { class: "pfd-sel", disabled: busy || !canApply, "aria-label": "Nạp proxy đã chọn vào kênh", title: one ? "Nạp proxy này vào một kênh" : "Chọn một proxy còn dùng được",
        onchange: (e) => { const id = e.target.value; e.target.value = ""; if (id && one) applyToChannel(id, one.id, "proxy " + one.addr); } },
        el("option", { value: "", text: "Nạp vào kênh…" }), st.channels.map((c) => el("option", { value: c.id, text: c.name }))) : null,
      tool("trash", "Xóa", { class: "pfd-tool danger", disabled: busy || !picked.length, title: picked.length ? "Xóa các proxy đã chọn khỏi kho" : "Chọn proxy để xóa", onclick: () => removePicked(picked) }),
      el("span", { class: "pfd-grow" }),
      el("label", { class: "pfx-switch", title: "Hiện số đỏ cạnh mục Proxy trên menu và nhắc một lần mỗi khi mở app" },
        el("input", { type: "checkbox", role: "switch", checked: st.alertOn, disabled: busy, onchange: (e) => act("alert", () => API().shared.proxyAlertSet(e.target.checked)) }), el("i", { "aria-hidden": "true" }), el("span", { text: "Báo khi proxy có vấn đề" })),
      tool("users", "Thay proxy cho profile", { title: "Mở trang Quản lý profile: ở đó chọn proxy cho từng profile GPM", onclick: () => { if (typeof window.openProfiles === "function") window.openProfiles(); } }),
      tool("refresh", "Tải lại", { disabled: busy, onclick: load })));

    // 2. Khung thêm proxy (chỉ hiện khi bấm Thêm proxy)
    if (st.adding) wrap.append(el("div", { class: "pfd-add" },
      el("textarea", { rows: "4", spellcheck: "false", disabled: busy, "aria-label": "Danh sách proxy cần thêm", placeholder: "Mỗi dòng một proxy:\nip:port:user:pass\nhttp://user:pass@ip:port\nsocks5://ip:port", oninput: (e) => { st.draft = e.target.value; } }, st.draft),
      el("div", { class: "pfd-form" },
        el("label", { class: "pfd-field" }, el("span", { text: "Hạn của lô này (không bắt buộc)" }), el("input", { type: "date", value: st.expDraft, disabled: busy, onchange: (e) => { st.expDraft = e.target.value; } })),
        btn(st.busy === "add" ? "Đang thêm…" : "Thêm vào kho", "btn btn-primary", { disabled: busy, onclick: addProxies }),
        btn("Hủy", "btn btn-secondary", { disabled: busy, onclick: () => { st.adding = false; render(); } }),
        dim("Kho được mã hóa trên máy, lưu xong chỉ còn hiện địa chỉ."))));
    if (!st.canEncrypt) wrap.append(el("div", { class: "pfd-alert", text: "Máy này không mã hóa được dữ liệu nên app không lưu proxy." }));
    if (st.error || st.actError) wrap.append(el("div", { class: "pfd-alert", text: st.error || st.actError }));
    const warn = alertText(st.alerts);
    if (warn) wrap.append(el("div", { class: "pfd-alert warn", text: st.alerts.total + " proxy cần để ý: " + warn + "." }));

    // 3. Hàng lọc
    const opt = (list, cur) => list.map(([v, text]) => el("option", { value: v, text, selected: cur === v }));
    wrap.append(el("div", { class: "pfd-filters" },
      el("label", { class: "pfd-search" }, icon("search", 15),
        el("input", { type: "search", class: "pfd-q", placeholder: "Tìm địa chỉ, IP ra, profile hoặc kênh đang dùng", "aria-label": "Tìm proxy", value: st.query,
          oninput: (e) => { st.query = e.target.value; const pos = e.target.selectionStart; render(); const n = st.root.querySelector(".pfd-q"); if (n) { n.focus(); n.setSelectionRange(pos, pos); } } })),
      el("select", { class: "pfd-sel", "aria-label": "Lọc theo tình trạng", onchange: (e) => { st.filter = e.target.value; render(); } },
        opt([["all", "Mọi tình trạng"], ["live", "Live"], ["soon", "Sắp hết hạn (≤ 7 ngày)"], ["expired", "Hết hạn"], ["dead", "Chết"], ["unknown", "Chưa rõ"]], st.filter)),
      el("select", { class: "pfd-sel", "aria-label": "Lọc theo nơi dùng", onchange: (e) => { st.use = e.target.value; render(); } },
        opt([["", "Đang dùng và còn trống"], ["free", "Còn trống"], ["used", "Đang dùng"]], st.use))));

    // 4. Dòng tóm tắt
    const sumBtn = (label, n, tone, key) => el("button", { type: "button", class: "pfd-sum" + (st.filter === key ? " on" : ""), onclick: () => { st.filter = st.filter === key ? "all" : key; render(); } }, label + ": ", el("b", { class: n ? tone || "" : "", text: String(n) }));
    wrap.append(el("div", { class: "pfd-summary" },
      sumBtn("Số proxy", all.length, "", "all"), sumBtn("Live", sum.live, "ok", "live"), sumBtn("Sắp hết hạn", sum.soon, "warn", "soon"),
      sumBtn("Hết hạn", sum.expired, "bad", "expired"), sumBtn("Chết", sum.dead, "bad", "dead"), sumBtn("Chưa rõ", sum.unknown, "", "unknown"),
      el("button", { type: "button", class: "pfd-sum" + (st.use === "free" ? " on" : ""), onclick: () => { st.use = st.use === "free" ? "" : "free"; render(); } }, "Còn trống dùng được: ", el("b", { class: "info", text: String(freeList().length) }))));

    // 5. Bảng kho
    const toggle = (id, on) => { if (on === undefined ? !st.sel.has(id) : on) st.sel.add(id); else st.sel.delete(id); render(); };
    const allOn = shown.length > 0 && shown.every((p) => st.sel.has(p.id));
    const rows = shown.map((p, i) => {
      const c = p.check, used = usedByOf(p), on = st.sel.has(p.id);
      return el("tr", { class: on ? "on" : "", onclick: (e) => { if (!e.target.closest("button, input, select, a")) toggle(p.id); } },
        el("td", { class: "pfd-chk" }, el("input", { type: "checkbox", checked: on, "aria-label": "Chọn proxy " + p.addr, onchange: (e) => toggle(p.id, e.target.checked) })),
        el("td", { class: "pfd-num", text: String(i + 1) }),
        el("td", { class: "pfd-mono pfd-strong", text: p.addr }),
        el("td", { text: p.scheme + (p.hasAuth ? " · có tài khoản" : "") }),
        el("td", {}, state(p.status)),
        el("td", { class: "pfd-mono" }, c && c.ok ? c.ip : c && c.ok === false ? el("span", { class: "pfd-err pfd-clip", title: c.error, text: c.error }) : dim("chưa kiểm tra")),
        el("td", { class: "pfd-r", text: c && c.ok ? c.ms + " ms" : "—" }),
        el("td", {}, el("input", { type: "date", value: toYmd(p.expiresAt), disabled: busy, "aria-label": "Hạn của " + p.addr, title: "Sửa hạn (nhập tay). Xóa trắng để bỏ hạn nhập tay." + (p.expirySource ? " Nguồn: " + p.expirySource : ""),
          onchange: (e) => act("expiry", () => API().shared.proxySetExpiry([p.id], e.target.value), null, true) })),
        el("td", {}, p.expiresAt ? el("span", { class: p.daysLeft < 0 ? "pfd-err" : p.daysLeft <= 7 ? "pfd-warn" : "", text: leftText(p.daysLeft) }) : dim("chưa có hạn")),
        el("td", { class: "pfd-clip", title: used.join(", ") }, used.length ? used.join(", ") : dim("trống")));
    });
    const th = (text, cls) => el("th", cls ? { class: cls, text } : { text });
    wrap.append(el("div", { class: "pfd-tablewrap" }, el("table", { class: "pfd-table" },
      el("thead", {}, el("tr", {},
        el("th", { class: "pfd-chk" }, el("input", { type: "checkbox", checked: allOn, "aria-label": "Chọn tất cả proxy đang hiện", onchange: (e) => { for (const p of shown) { if (e.target.checked) st.sel.add(p.id); else st.sel.delete(p.id); } render(); } })),
        th("STT", "pfd-num"), th("Proxy"), th("Loại"), th("Tình trạng"), th("IP ra"), th("Tốc độ", "pfd-r"), th("Hạn"), th("Còn lại"), th("Đang dùng cho"))),
      el("tbody", {}, rows.length ? rows : el("tr", { class: "pfd-none" }, el("td", { colspan: "10" },
        all.length ? "Không có proxy nào khớp bộ lọc. " : "Kho chưa có proxy nào. Bấm Thêm proxy để dán danh sách vào.",
        all.length ? el("button", { type: "button", class: "pfd-link", onclick: () => { st.filter = "all"; st.use = ""; st.query = ""; render(); } }, "Bỏ lọc") : null)))),
      othersTable(busy)));

    // 6. Dòng trạng thái
    wrap.append(el("div", { class: "pfd-status" },
      el("span", { text: shown.length + " dòng" + (shown.length !== all.length ? " / " + all.length + " proxy" : "") }),
      picked.length ? el("span", { text: "Đã chọn " + picked.length }) : null,
      picked.length ? el("button", { type: "button", class: "pfd-link", onclick: () => { st.sel.clear(); render(); } }, "Bỏ chọn")
        : dim("Bấm vào dòng để chọn · Live/Chết là kết quả lần kiểm tra gần nhất, app không tự kiểm tra định kỳ")));
    root.replaceChildren(wrap);
  }

  /** Proxy đang dùng ở các kênh mà kho chưa có: bảng thứ hai, chỉ hiện khi có. */
  function othersTable(busy) {
    const freeCount = freeList().length;
    const others = (st.others || []).slice().sort((a, b) => (a.daysLeft == null ? 9999 : a.daysLeft) - (b.daysLeft == null ? 9999 : b.daysLeft));
    if (!others.length) return null;
    return [el("div", { class: "pfd-subhead" }, el("b", { text: "Proxy đang dùng ở các kênh, chưa có trong kho (" + others.length + ")" }),
      dim("App chỉ biết địa chỉ nên không kiểm tra kết nối được từ đây. Hạn nhập tay sửa trong form kênh.")),
    el("table", { class: "pfd-table" },
      el("thead", {}, el("tr", {}, el("th", { text: "Proxy" }), el("th", { text: "Tình trạng" }), el("th", { text: "Hạn" }), el("th", { text: "Nguồn hạn" }), el("th", { text: "Kênh" }), el("th", { text: "Thay bằng proxy trong kho" }))),
      el("tbody", {}, others.map((p) => el("tr", {},
        el("td", { class: "pfd-mono pfd-strong", text: p.addr }),
        el("td", {}, state(p.status, p.status === "unknown" ? (p.expiresAt ? "Còn hạn" : "Chưa rõ hạn") : "")),
        el("td", {}, p.expiresAt ? expiryText(p) : dim("chưa tra được")),
        el("td", {}, p.expirySource || dim("—")),
        el("td", { text: p.channels.join(", ") }),
        el("td", {}, el("div", { class: "pfd-row" }, p.channels.map((name) => {
          const ch = (st.channels || []).find((c) => c.name === name);
          return ch ? btn(p.channels.length > 1 ? "Thay cho " + name : "Thay", "btn btn-secondary", { disabled: busy || !freeCount, title: freeCount ? "Lấy một proxy còn trống trong kho nạp vào kênh này" : "Kho không còn proxy trống", onclick: () => applyToChannel(ch.id, "", "") }) : null;
        })))))))];
  }

  function mount(root) { st.root = root; load(); return { reload: load }; }
  window.ProxyPoolUI = { mount };
  /** Mở trang Kho proxy từ bất kỳ tab nào. */
  window.openProxyPool = () => { const b = document.querySelector('.tab-button[data-tab="proxy-pool"]'); if (b) b.click(); };

  // Lúc mở app: đợi app lên xong rồi hỏi một lần xem có proxy nào cần để ý, để hiện số đỏ trên menu và nhắc.
  setTimeout(async () => {
    try {
      const a = API(); if (!a || !a.shared || !a.shared.proxyAlerts) return;
      const r = await a.shared.proxyAlerts();
      if (!r || !r.ok) return;
      paintBadge(r.alerts, r.on);
      if (r.on && r.alerts && r.alerts.total) toast("Kho proxy: " + alertText(r.alerts) + ". Mở menu Proxy để xem.", "warning");
    } catch { /* không báo được thì thôi, không chặn app */ }
  }, 8000);
})();
