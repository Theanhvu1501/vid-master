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

  // ------------------------------------------------------------------ 1. Cảnh báo
  function renderAlerts() {
    const a = st.alerts, txt = alertText(a);
    const box = el("div", { class: "card-section aic-card pxm-alert " + (txt ? "has" : "none") });
    box.append(el("div", { class: "pxm-alert-line" },
      el("span", { class: "pxm-badge " + (txt ? (a.expired || a.dead ? "bad" : "warn") : "ok"), text: txt ? a.total + " proxy cần để ý" : "Ổn" }),
      el("span", { text: txt ? txt + "." : "Không có proxy nào hết hạn, sắp hết hạn hay kiểm tra thấy chết." })));
    box.append(el("label", { class: "pxm-toggle" },
      el("input", { type: "checkbox", checked: st.alertOn, disabled: !!st.busy, onchange: (e) => act("alert", () => API().shared.proxyAlertSet(e.target.checked)) }),
      el("span", { text: "Báo cho tôi: hiện số đỏ cạnh mục Proxy trên menu và nhắc một lần mỗi khi mở app" })));
    return box;
  }

  // ------------------------------------------------------------------ 2. Kho
  async function addProxies() {
    if (!st.draft.trim()) return;
    const r = await act("add", () => API().shared.proxyAdd(st.draft, st.expDraft),
      (x) => "Đã thêm " + x.added + " proxy" + (x.duplicates ? ", bỏ " + x.duplicates + " cái trùng" : "") + (x.errors && x.errors.length ? ", " + x.errors.length + " dòng không đọc được" : "") + ".", true);
    if (r && r.ok) { st.draft = ""; render(); }
  }
  function statusCell(p) {
    const kids = [badge(p.status)];
    const c = p.check;
    if (c && c.ok) kids.push(el("div", { class: "cv-muted", text: "IP " + c.ip + " · " + c.ms + " ms" }));
    else if (c && c.ok === false) kids.push(el("div", { class: "cv-muted onb-err", text: c.error }));
    else kids.push(el("div", { class: "cv-muted", text: "chưa kiểm tra kết nối" }));
    return kids;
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
  function renderPool() {
    const list = st.proxies || [], busy = !!st.busy, sum = st.summary || { live: 0, soon: 0, expired: 0, dead: 0, unknown: 0 };
    const box = el("div", { class: "card-section aic-card" }, el("h3", { class: "cv-sec-title", text: "1. Proxy trong kho (" + list.length + ")" }));
    box.append(el("p", { class: "hint", text: "Nhập proxy một lần ở đây, các chỗ khác lấy ra dùng: tab Twitch xoay vòng cả kho khi tải video; Tạo kênh từ tài khoản Gmail giao riêng mỗi tài khoản một proxy còn trống. Proxy hết hạn hoặc kiểm tra thấy chết sẽ không được đem ra dùng. Kho được mã hóa trên máy, lưu xong chỉ còn hiện địa chỉ." }));
    if (!st.canEncrypt) box.append(el("p", { class: "cv-error", text: "Máy này không mã hóa được dữ liệu nên app không lưu proxy." }));
    box.append(el("textarea", { class: "twi-proxies", rows: "4", spellcheck: "false", disabled: busy, "aria-label": "Danh sách proxy cần thêm", placeholder: "Mỗi dòng một proxy:\nip:port:user:pass\nhttp://user:pass@ip:port\nsocks5://ip:port",
      oninput: (e) => { st.draft = e.target.value; } }, st.draft));
    box.append(el("div", { class: "aic-inline pxm-addrow" },
      el("label", { class: "pxm-exp" }, el("span", { text: "Hạn của lô này (không bắt buộc)" }), el("input", { type: "date", value: st.expDraft, disabled: busy, onchange: (e) => { st.expDraft = e.target.value; } })),
      btn(st.busy === "add" ? "Đang thêm…" : "Thêm vào kho", "btn btn-primary", { disabled: busy, onclick: addProxies }),
      list.length ? btn(st.busy === "check" ? "Đang kiểm tra…" : "Kiểm tra tất cả", "btn btn-secondary", { disabled: busy, title: "Gọi thử một trang báo IP qua từng proxy",
        onclick: () => act("check", () => API().shared.proxyCheck([]), (r) => { const bad = (r.proxies || []).filter((p) => p.check && p.check.ok === false).length; return bad ? bad + " proxy không kết nối được." : "Mọi proxy đều kết nối được."; }, true) }) : null));
    if (st.actError) box.append(el("p", { class: "cv-error", text: st.actError }));
    if (!list.length) return box;

    const chip = (key, label, n, cls) => el("button", { type: "button", class: "pxm-chip " + (cls || "") + (st.filter === key ? " on" : ""), "aria-pressed": String(st.filter === key),
      onclick: () => { st.filter = st.filter === key ? "all" : key; render(); } }, el("b", { text: String(n) }), " " + label);
    box.append(el("div", { class: "pxm-chips" },
      chip("all", "Tất cả", list.length), chip("live", "Live", sum.live, "ok"), chip("soon", "Sắp hết hạn (≤ 7 ngày)", sum.soon, "warn"),
      chip("expired", "Hết hạn", sum.expired, "bad"), chip("dead", "Chết", sum.dead, "bad"), chip("unknown", "Chưa rõ", sum.unknown)));
    const rows = list.filter((p) => st.filter === "all" || p.status === st.filter).map((p) => {
      const usedBy = [...new Map([p.assignedTo, ...(p.channels || []).map((c) => "kênh " + c)].filter(Boolean).map((u) => [u.toLowerCase(), u])).values()];
      const canApply = p.status !== "expired" && p.status !== "dead" && (st.channels || []).length;
      const pickCh = canApply ? el("select", { class: "pxm-pick", disabled: busy, "aria-label": "Nạp " + p.addr + " vào kênh",
        onchange: (e) => { const id = e.target.value; e.target.value = ""; if (id) applyToChannel(id, p.id, "proxy " + p.addr); } },
        el("option", { value: "", text: "Nạp vào kênh…" }), st.channels.map((c) => el("option", { value: c.id, text: c.name }))) : null;
      return el("tr", { class: "pxm-" + p.status },
        el("td", {}, el("div", { class: "onb-main", text: p.addr }), el("div", { class: "cv-muted", text: p.scheme + (p.hasAuth ? " · có tài khoản" : "") })),
        el("td", {}, statusCell(p)),
        el("td", {},
          el("input", { type: "date", class: "pxm-date", value: toYmd(p.expiresAt), disabled: busy, "aria-label": "Hạn của " + p.addr, title: "Sửa hạn (nhập tay). Xóa trắng để bỏ hạn nhập tay.",
            onchange: (e) => act("expiry", () => API().shared.proxySetExpiry([p.id], e.target.value), null, true) }),
          el("div", { class: "cv-muted", text: p.expiresAt ? leftText(p.daysLeft) + (p.expirySource ? " · " + p.expirySource : "") : "chưa có hạn" })),
        el("td", {}, usedBy.length ? usedBy.map((u) => el("div", { text: u })) : el("span", { class: "cv-muted", text: "trống" })),
        el("td", {}, el("div", { class: "onb-acts" },
          pickCh,
          btn("Kiểm tra", "btn btn-secondary aic-mini", { disabled: busy, onclick: () => act("check", () => API().shared.proxyCheck([p.id]), null, true) }),
          btn("Xóa", "btn btn-secondary aic-mini", { disabled: busy, onclick: async () => {
            if (!(await ask("Xóa proxy " + p.addr + " khỏi kho?" + (usedBy.length ? " Proxy này đang dùng cho " + usedBy.join(", ") + "; nơi đang dùng vẫn giữ proxy, chỉ là kho không còn theo dõi nó." : "")))) return;
            act("remove", () => API().shared.proxyRemove(p.id), null, true);
          } }))));
    });
    box.append(el("div", { class: "cv-table-wrap" }, el("table", { class: "cv-table onb-table" },
      el("thead", {}, el("tr", {}, el("th", { text: "Proxy" }), el("th", { text: "Tình trạng" }), el("th", { text: "Hạn" }), el("th", { text: "Đang dùng cho" }), el("th", {}))),
      el("tbody", {}, rows.length ? rows : el("tr", {}, el("td", { colspan: "5", class: "cv-muted", text: "Không có proxy nào ở nhóm này." }))))));
    box.append(el("p", { class: "hint", text: "Live/Chết là kết quả lần bấm Kiểm tra gần nhất (app không tự kiểm tra định kỳ). Hạn lấy từ ngày bạn nhập; proxy trùng địa chỉ với proxy của một kênh thì mượn hạn web đã tra được cho kênh đó." }));
    return box;
  }

  // ------------------------------------------------------------------ 3. Profile: bảng nằm ở trang Quản lý profile (profiles-ui.js)
  function renderProfiles() {
    const free = freeList().length;
    const box = el("div", { class: "card-section aic-card" }, el("h3", { class: "cv-sec-title", text: "2. Thay proxy cho profile" }));
    box.append(el("p", { class: "hint", text: "Kho còn " + free + " proxy trống dùng được. Việc chọn proxy cho từng profile GPM làm ở trang Quản lý profile: ở đó thấy profile nào đang dùng proxy nào, cái nào hết hạn." }));
    box.append(el("div", { class: "aic-inline" }, btn("Mở Quản lý profile", "btn btn-secondary", { onclick: () => { if (typeof window.openProfiles === "function") window.openProfiles(); } })));
    return box;
  }

  // ------------------------------------------------------------------ 4. Proxy của kênh chưa có trong kho
  function renderOthers() {
    const busy = !!st.busy, freeCount = freeList().length;
    const others = (st.others || []).slice().sort((a, b) => (a.daysLeft == null ? 9999 : a.daysLeft) - (b.daysLeft == null ? 9999 : b.daysLeft));
    if (!others.length) return null;
    const box = el("div", { class: "card-section aic-card" }, el("h3", { class: "cv-sec-title", text: "3. Proxy đang dùng ở các kênh, chưa có trong kho (" + others.length + ")" }));
    box.append(el("div", { class: "cv-table-wrap" }, el("table", { class: "cv-table onb-table" },
      el("thead", {}, el("tr", {}, el("th", { text: "Proxy" }), el("th", { text: "Tình trạng" }), el("th", { text: "Hạn" }), el("th", { text: "Kênh" }), el("th", {}))),
      el("tbody", {}, others.map((p) => el("tr", { class: "pxm-" + p.status },
        el("td", {}, el("div", { class: "onb-main", text: p.addr })),
        el("td", {}, badge(p.status, p.status === "unknown" ? (p.expiresAt ? "Còn hạn" : "Chưa rõ hạn") : "")),
        el("td", {}, p.expiresAt ? [el("div", { text: expiryText(p) }), el("div", { class: "cv-muted", text: p.expirySource })] : el("span", { class: "cv-muted", text: "chưa tra được" })),
        el("td", { text: p.channels.join(", ") }),
        el("td", {}, el("div", { class: "onb-acts" }, p.channels.map((name) => {
          const ch = (st.channels || []).find((c) => c.name === name);
          return ch ? btn(p.channels.length > 1 ? "Thay cho " + name : "Thay bằng proxy trong kho", "btn btn-secondary aic-mini", { disabled: busy || !freeCount, title: freeCount ? "Lấy một proxy còn trống trong kho nạp vào kênh này" : "Kho không còn proxy trống", onclick: () => applyToChannel(ch.id, "", "") }) : null;
        })))))))));
    box.append(el("p", { class: "hint", text: "App chỉ biết địa chỉ của các proxy này nên không kiểm tra kết nối được từ đây. Sửa hạn nhập tay của chúng trong form kênh, mục Theo dõi nhập tay." }));
    return box;
  }

  function render() {
    const root = st.root; if (!root) return;
    const wrap = el("div", { class: "cv-wrap aic-wrap" });
    wrap.append(el("div", { class: "tab-header cv-toolbar" },
      el("div", { class: "cv-title" }, el("div", null, el("h2", { text: "Kho proxy" }), el("p", { class: "cv-sub", text: "Nhập proxy một lần, theo dõi hạn và thay proxy cho profile ở cùng một chỗ." }))),
      el("div", { class: "cv-toolbar-actions" }, btn("Tải lại", "btn btn-secondary", { disabled: st.loading, onclick: load }))));
    if (st.loading) wrap.append(el("div", { class: "cv-empty" }, el("span", { class: "spinner large" }), el("p", { text: "Đang tải…" })));
    else {
      if (st.error) wrap.append(el("p", { class: "cv-error", text: st.error }));
      wrap.append(renderAlerts(), renderPool(), renderProfiles());
      const o = renderOthers(); if (o) wrap.append(o);
    }
    root.replaceChildren(wrap);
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
