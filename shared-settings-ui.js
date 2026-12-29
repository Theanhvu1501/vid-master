/**
 * Tab "Cài đặt chung" — MỘT chỗ nhập cho thứ nhiều tab cùng dùng:
 *   1. YouTube API key   (Nghiên cứu Trend, Video đối thủ, Lấy URL, Tạo kênh)
 *   2. Nguồn AI          (Tạo kênh bằng AI, Tạo kênh tự động)
 *   3. Địa chỉ GPM Login (mọi việc mở profile)
 * Pattern giống ai-channel-ui.js: window.SharedSettingsUI.mount(root) -> { reload() }.
 * Dùng lại khung .cv-* và .aic-*; không innerHTML với dữ liệu ngoài.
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

  const st = {
    root: null, loading: true, error: "",
    youtube: null, ytDraft: "", ytBusy: false, ytError: "",
    cfg: null, cfgError: "", cfgBusy: false,
    gpmHost: "", gpmDraft: "", gpmBusy: false, gpmNote: "", gpmOk: null,
    stock: null, stockDraft: { pexels: "", pixabay: "" }, stockBusy: "", stockError: "",
    proxies: [], others: [], channels: [], summary: null, canEncrypt: true, proxyDraft: "", proxyExpDraft: "", proxyFilter: "all", proxyBusy: "", proxyError: "",
  };

  /** Các ô địa chỉ GPM cũ ở tab khác: chép giá trị chung vào để chúng không lệch nhau. */
  function syncGpmInputs(host) {
    for (const id of ["sw-gpm-host", "automation-gpm-host"]) {
      const inp = document.getElementById(id);
      if (inp && host) inp.value = host;
    }
  }

  async function load() {
    st.loading = true; render();
    const a = API();
    const [sh, cfg] = await Promise.all([
      a.shared.get().catch((e) => ({ ok: false, error: cleanError(e) })),
      a.assistant.getConfig().catch((e) => ({ ok: false, error: cleanError(e) })),
    ]);
    if (sh && sh.ok) { st.proxies = sh.proxies || []; st.others = sh.others || []; st.channels = sh.channels || []; st.summary = sh.summary || null; st.canEncrypt = sh.canEncrypt !== false; st.stock = sh.stock || null; st.youtube = sh.youtube; st.gpmHost = sh.gpmHost; st.gpmDraft = sh.gpmHost; st.error = ""; syncGpmInputs(sh.gpmHost); }
    else st.error = (sh && sh.error) || "Không đọc được cài đặt chung";
    if (cfg && cfg.ok) { st.cfg = cfg.config; st.cfgError = ""; } else st.cfgError = (cfg && cfg.error) || "Không đọc được cấu hình AI";
    st.loading = false; render();
  }

  // ------------------------------------------------------------------ 1. YouTube API key
  async function saveYt() {
    const key = String(st.ytDraft || "").trim();
    if (!key || st.ytBusy) return;
    st.ytBusy = true; st.ytError = ""; render();
    const r = await API().shared.setYoutubeKey(key).catch((e) => ({ ok: false, error: cleanError(e) }));
    st.ytBusy = false;
    if (r && r.ok) { st.youtube = r.youtube; st.ytDraft = ""; toast("Đã lưu YouTube API key dùng chung."); }
    else st.ytError = (r && r.error) || "Không lưu được key";
    render();
  }
  async function adoptYt() {
    st.ytBusy = true; st.ytError = ""; render();
    const r = await API().shared.adoptYoutubeKey().catch((e) => ({ ok: false, error: cleanError(e) }));
    st.ytBusy = false;
    if (r && r.ok) { st.youtube = r.youtube; toast("Đã lấy key đó làm key chung."); } else st.ytError = (r && r.error) || "Không lưu được";
    render();
  }
  function renderYoutube() {
    const box = el("div", { class: "card-section aic-card" }, el("h3", { class: "cv-sec-title", text: "1. YouTube API key" }));
    const y = st.youtube || { hasKey: false };
    let note, cls = "aic-status";
    if (y.hasKey && y.source === "shared") { note = "Đã có key chung (" + y.hint + ")."; cls += " ok"; }
    else if (y.hasKey) { note = "Chưa có key chung. App đang tạm dùng key nhập ở " + y.label + " (" + y.hint + ")."; cls += " warn"; }
    else { note = "Chưa có key. Các tab cần YouTube API sẽ không chạy được."; cls += " warn"; }
    const inp = el("input", { type: "password", autocomplete: "off", placeholder: y.hasKey ? "Dán key mới để thay" : "Dán key (AIza...)", value: st.ytDraft, disabled: st.ytBusy,
      oninput: (e) => { st.ytDraft = e.target.value; }, onkeydown: (e) => { if (e.key === "Enter") { e.preventDefault(); saveYt(); } } });
    box.append(
      el("div", { class: "aic-inline" }, inp, btn(st.ytBusy ? "Đang thử key…" : "Thử và lưu", "btn btn-primary", { disabled: st.ytBusy, onclick: saveYt }),
        y.hasKey && y.source !== "shared" ? btn("Dùng luôn key đang có làm key chung", "btn btn-secondary", { disabled: st.ytBusy, onclick: adoptYt }) : null),
      el("p", { class: cls, text: note }));
    if (st.ytError) box.append(el("p", { class: "cv-error", text: st.ytError }));
    box.append(el("p", { class: "hint", text: "Dùng cho: Nghiên cứu Trend, Video đối thủ, Lấy URL, Tạo kênh bằng AI, Tạo kênh tự động. Profile Trend nào có key riêng thì vẫn dùng key riêng của nó (để chia hạn mức theo ngày). Lấy key miễn phí ở Google Cloud Console → bật YouTube Data API v3 → tạo API key." }));
    return box;
  }

  // ------------------------------------------------------------------ 2. Nguồn AI
  async function saveCfg(patch) {
    st.cfgBusy = true; render();
    const r = await API().assistant.setConfig(patch).catch((e) => ({ ok: false, error: cleanError(e) }));
    st.cfgBusy = false;
    if (r && r.ok) { st.cfg = r.config; st.cfgError = ""; } else st.cfgError = (r && r.error) || "Không lưu được";
    render();
  }
  function renderAi() {
    const box = el("div", { class: "card-section aic-card" }, el("h3", { class: "cv-sec-title", text: "2. Nguồn AI" }));
    if (st.cfgError) box.append(el("p", { class: "cv-error", text: st.cfgError }));
    const c = st.cfg; if (!c) return box;
    const dis = st.cfgBusy;
    const provider = el("select", { disabled: dis, onchange: (e) => saveCfg({ provider: e.target.value }) },
      c.providers.map((p) => el("option", { value: p.id, selected: p.id === c.provider, text: p.label })));
    const grid = el("div", { class: "aic-src" }, el("label", { class: "form-group" }, el("span", { text: "Nhà cung cấp" }), provider));
    if (c.compat) {
      const listId = "shs-models";
      grid.append(el("label", { class: "form-group" }, el("span", { text: "Mô hình" }),
        el("input", { type: "text", list: listId, value: c.model, placeholder: "tên mô hình", disabled: dis, onchange: (e) => saveCfg({ modelCustom: e.target.value }) }),
        el("datalist", { id: listId }, c.models.map((m) => el("option", { value: m.id })))));
    } else {
      grid.append(el("label", { class: "form-group" }, el("span", { text: "Mô hình" }),
        el("select", { disabled: dis, onchange: (e) => saveCfg({ model: e.target.value }) }, c.models.map((m) => el("option", { value: m.id, selected: m.id === c.model, text: m.label })))));
    }
    if (c.customUrl) {
      grid.append(el("label", { class: "form-group" }, el("span", { text: "Địa chỉ dịch vụ" }),
        el("input", { type: "text", value: c.baseUrl, placeholder: "https://.../v1", disabled: dis, onchange: (e) => saveCfg({ baseUrl: e.target.value }) })));
    }
    if (c.needsKey) {
      const key = el("input", { type: "password", autocomplete: "off", placeholder: c.hasKey ? "Đã lưu " + c.keyHint + " — nhập để thay" : "Dán khóa API", disabled: dis });
      grid.append(el("label", { class: "form-group aic-key" }, el("span", { text: "Khóa API" + (c.keyUrl ? " (lấy ở " + c.keyUrl + ")" : "") }),
        el("div", { class: "aic-inline" }, key, btn("Lưu khóa", "btn btn-secondary", { disabled: dis, onclick: () => { if (key.value.trim()) saveCfg({ apiKey: key.value }); } }))));
    }
    box.append(grid);
    let note, cls = "aic-status";
    if (c.ready) { note = "Sẵn sàng: " + c.name + (c.model && c.model !== "default" ? " · " + c.model : ""); cls += " ok"; }
    else if (c.cli) { note = "Không tìm thấy " + c.cliName + " CLI trên máy này. Cài và đăng nhập xong thì bấm Tải lại."; cls += " warn"; }
    else if (!c.hasKey) { note = "Chưa có khóa API."; cls += " warn"; }
    else if (!c.baseUrl) { note = "Chưa nhập địa chỉ dịch vụ."; cls += " warn"; }
    else { note = "Chưa chọn mô hình."; cls += " warn"; }
    box.append(el("p", { class: cls, text: note }));
    box.append(el("p", { class: "hint", text: c.cli
      ? "App gọi " + c.cliName + " CLI đã đăng nhập sẵn trên máy, dùng gói của bạn. CLI chỉ được nộp bản soạn cho app; không đọc ghi file hay chạy lệnh nào."
      : "Dùng cho: Tạo kênh bằng AI, Tạo kênh tự động. Khóa được mã hóa trên máy này và không hiện lại." }));
    return box;
  }

  // ------------------------------------------------------------------ 3. GPM
  async function saveGpm() {
    const host = String(st.gpmDraft || "").trim();
    if (!host || st.gpmBusy) return;
    st.gpmBusy = true; st.gpmNote = ""; st.gpmOk = null; render();
    const r = await API().shared.setGpmHost(host).catch((e) => ({ ok: false, error: cleanError(e) }));
    if (!r || !r.ok) { st.gpmBusy = false; st.gpmOk = false; st.gpmNote = (r && r.error) || "Không lưu được"; render(); return; }
    st.gpmHost = r.gpmHost; st.gpmDraft = r.gpmHost; syncGpmInputs(r.gpmHost);
    const t = await API().shared.testGpm(r.gpmHost).catch((e) => ({ ok: false, error: cleanError(e) }));
    st.gpmBusy = false;
    if (t && t.ok) { st.gpmOk = true; st.gpmNote = "Đã lưu. Kết nối được GPM, thấy " + t.count + " profile."; }
    else { st.gpmOk = false; st.gpmNote = "Đã lưu, nhưng chưa kết nối được GPM: " + ((t && t.error) || "lỗi") + ". Mở GPM Login rồi bấm lại."; }
    render();
  }
  function renderGpm() {
    const box = el("div", { class: "card-section aic-card" }, el("h3", { class: "cv-sec-title", text: "3. Địa chỉ GPM Login" }));
    const inp = el("input", { type: "text", placeholder: "127.0.0.1:19995", value: st.gpmDraft, disabled: st.gpmBusy,
      oninput: (e) => { st.gpmDraft = e.target.value; }, onkeydown: (e) => { if (e.key === "Enter") { e.preventDefault(); saveGpm(); } } });
    box.append(el("div", { class: "aic-inline" }, inp, btn(st.gpmBusy ? "Đang thử…" : "Lưu và thử kết nối", "btn btn-primary", { disabled: st.gpmBusy, onclick: saveGpm })));
    if (st.gpmNote) box.append(el("p", { class: "aic-status " + (st.gpmOk ? "ok" : "warn"), text: st.gpmNote }));
    box.append(el("p", { class: "hint", text: "Dùng cho: Kênh (đăng hàng ngày), Nghiên cứu Trend, các tab Tự động hóa, Tạo kênh tự động. Riêng tab Nuôi kênh còn ô địa chỉ GPM của nó trong phần cài đặt của tab đó." }));
    return box;
  }

  // ------------------------------------------------------------------ 4. Kho ảnh miễn phí
  async function saveStock(provider) {
    const key = String(st.stockDraft[provider] || "").trim();
    if (!key || st.stockBusy) return;
    st.stockBusy = provider; st.stockError = ""; render();
    const r = await API().shared.setStockKey(provider, key).catch((e) => ({ ok: false, error: cleanError(e) }));
    st.stockBusy = "";
    if (r && r.ok) { st.stock = r.stock; st.stockDraft[provider] = ""; toast("Đã lưu khóa " + (provider === "pexels" ? "Pexels" : "Pixabay") + "."); }
    else st.stockError = (r && r.error) || "Không lưu được khóa";
    render();
  }
  function renderStock() {
    const box = el("div", { class: "card-section aic-card" }, el("h3", { class: "cv-sec-title", text: "4. Kho ảnh miễn phí (ảnh đại diện và banner cho kênh mới)" }));
    const s = st.stock || { pexels: { hasKey: false }, pixabay: { hasKey: false } };
    const row = (provider, label, url) => {
      const k = s[provider] || { hasKey: false };
      const where = k.source === "stock" ? "đang dùng khóa nhập ở tab Pexels & Pixabay " : k.source === "shared" ? "đã lưu " : "";
      const inp = el("input", { type: "password", autocomplete: "off", value: st.stockDraft[provider], disabled: !!st.stockBusy,
        placeholder: k.hasKey ? where + k.hint + " — dán khóa mới để thay" : "Dán khóa " + label,
        oninput: (e) => { st.stockDraft[provider] = e.target.value; }, onkeydown: (e) => { if (e.key === "Enter") { e.preventDefault(); saveStock(provider); } } });
      return el("label", { class: "form-group" }, el("span", { text: label + " (lấy ở " + url + ")" + (k.hasKey ? " ✓" : "") }),
        el("div", { class: "aic-inline" }, inp, btn(st.stockBusy === provider ? "Đang thử…" : "Thử và lưu", "btn btn-secondary", { disabled: !!st.stockBusy, onclick: () => saveStock(provider) })));
    };
    box.append(el("div", { class: "aic-src" }, row("pexels", "Pexels", "pexels.com/api"), row("pixabay", "Pixabay", "pixabay.com/api/docs")));
    const any = s.pexels.hasKey || s.pixabay.hasKey;
    box.append(el("p", { class: "aic-status " + (any ? "ok" : "warn"), text: any ? "Đã có khóa kho ảnh." : "Chưa có khóa nào: kênh mới sẽ không được thay ảnh đại diện và banner." }));
    if (st.stockError) box.append(el("p", { class: "cv-error", text: st.stockError }));
    box.append(el("p", { class: "hint", text: "Chỉ cần một trong hai. Nên dùng Pexels: ảnh đủ lớn cho banner. Ảnh ở hai kho này được phép dùng lại tự do, nên gắn lên kênh không dính bản quyền." }));
    return box;
  }

  // ------------------------------------------------------------------ 5. Kho proxy
  async function proxyAct(kind, fn, okMsg) {
    if (st.proxyBusy) return;
    st.proxyBusy = kind; st.proxyError = ""; render();
    const r = await fn().catch((e) => ({ ok: false, error: cleanError(e) }));
    st.proxyBusy = "";
    if (r && r.ok) { st.proxies = r.proxies || []; st.others = r.others || []; st.channels = r.channels || st.channels; st.summary = r.summary || null; const m = okMsg && okMsg(r); if (m) toast(m); }
    else st.proxyError = (r && r.error) || "Không làm được";
    render();
    return r;
  }
  async function addProxies() {
    if (!st.proxyDraft.trim()) return;
    const r = await proxyAct("add", () => API().shared.proxyAdd(st.proxyDraft, st.proxyExpDraft),
      (x) => "Đã thêm " + x.added + " proxy" + (x.duplicates ? ", bỏ " + x.duplicates + " cái trùng" : "") + (x.errors && x.errors.length ? ", " + x.errors.length + " dòng không đọc được" : "") + ".");
    if (r && r.ok) { st.proxyDraft = ""; render(); }
  }
  const STATUS = {
    live: ["Live", "ok"], soon: ["Sắp hết hạn", "warn"], expired: ["Hết hạn", "bad"], dead: ["Chết", "bad"], unknown: ["Chưa rõ", ""],
  };
  const fmtDate = (v) => { const d = new Date(/^\d{4}-\d{2}-\d{2}$/.test(v) ? v + "T00:00:00" : v); return Number.isFinite(d.getTime()) ? d.toLocaleDateString("vi-VN") : ""; };
  const toYmd = (v) => { if (/^\d{4}-\d{2}-\d{2}$/.test(v || "")) return v; const d = new Date(v); return Number.isFinite(d.getTime()) ? d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0") : ""; };
  /** Chữ ở cột Hạn: "31/1/2027 · còn 12 ngày". */
  function expiryText(p) {
    if (!p.expiresAt) return "";
    const n = p.daysLeft;
    return fmtDate(p.expiresAt) + " · " + (n < 0 ? "quá hạn " + (-n) + " ngày" : n === 0 ? "hết hạn hôm nay" : "còn " + n + " ngày");
  }
  function statusCell(p) {
    const [label, cls] = STATUS[p.status] || STATUS.unknown;
    const kids = [el("span", { class: "pxm-badge " + cls, text: label })];
    const c = p.check;
    if (c && c.ok) kids.push(el("div", { class: "cv-muted", text: "IP " + c.ip + " · " + c.ms + " ms" }));
    else if (c && c.ok === false) kids.push(el("div", { class: "cv-muted onb-err", text: c.error }));
    else if (p.id) kids.push(el("div", { class: "cv-muted", text: "chưa kiểm tra kết nối" }));
    return kids;
  }
  /** Nạp một proxy trong kho vào kênh (proxyId rỗng = app tự chọn cái còn trống). Hỏi lại trước vì nó đổi proxy của GPM profile. */
  async function applyToChannel(channelId, proxyId, label) {
    const ch = (st.channels || []).find((c) => String(c.id) === String(channelId));
    if (!ch) return;
    const q = "Nạp " + (label || "một proxy còn trống trong kho") + " vào kênh " + ch.name + "?\n\n"
      + (ch.hasGpm ? "App sẽ đổi proxy trong GPM profile của kênh (trình duyệt đăng video), " : "Kênh này chưa gắn GPM profile nên app chỉ ")
      + "đặt làm proxy tải của kênh và cập nhật địa chỉ trên web. Proxy cũ của kênh bị thay.";
    if (typeof window.appConfirm === "function" && !(await window.appConfirm(q))) return;
    proxyAct("apply", () => API().shared.proxyApplyChannel(ch.id, proxyId || ""), (r) => {
      const a = r.applied || {};
      return "Đã nạp " + a.addr + " vào kênh " + a.channel + (a.gpm ? " (đã đổi cả GPM profile)" : "") + (a.webError ? ". Chưa cập nhật được địa chỉ lên web: " + a.webError : ".");
    });
  }

  function renderProxies() {
    const list = st.proxies || [], busy = !!st.proxyBusy, sum = st.summary || { live: 0, soon: 0, expired: 0, dead: 0, unknown: 0 };
    const box = el("div", { class: "card-section aic-card" }, el("h3", { class: "cv-sec-title", text: "5. Quản lý proxy (" + list.length + " cái trong kho)" }));
    box.append(el("p", { class: "hint", text: "Nhập proxy một lần ở đây, các tab khác lấy ra dùng: tab Twitch xoay vòng cả kho khi tải video; Tạo kênh tự động giao riêng mỗi tài khoản một proxy còn trống. Proxy hết hạn hoặc kiểm tra thấy chết sẽ không được đem ra dùng. Kho được mã hóa trên máy, lưu xong chỉ còn hiện địa chỉ." }));
    if (!st.canEncrypt) box.append(el("p", { class: "cv-error", text: "Máy này không mã hóa được dữ liệu nên app không lưu proxy." }));

    // Thêm proxy
    box.append(el("textarea", { class: "twi-proxies", rows: "4", spellcheck: "false", disabled: busy, placeholder: "Mỗi dòng một proxy:\nip:port:user:pass\nhttp://user:pass@ip:port\nsocks5://ip:port",
      oninput: (e) => { st.proxyDraft = e.target.value; } }, st.proxyDraft));
    box.append(el("div", { class: "aic-inline pxm-addrow" },
      el("label", { class: "pxm-exp" }, el("span", { text: "Hạn của lô này (không bắt buộc)" }), el("input", { type: "date", value: st.proxyExpDraft, disabled: busy, onchange: (e) => { st.proxyExpDraft = e.target.value; } })),
      btn(st.proxyBusy === "add" ? "Đang thêm…" : "Thêm vào kho", "btn btn-primary", { disabled: busy, onclick: addProxies }),
      list.length ? btn(st.proxyBusy === "check" ? "Đang kiểm tra…" : "Kiểm tra tất cả", "btn btn-secondary", { disabled: busy, title: "Gọi thử một trang báo IP qua từng proxy", onclick: () => proxyAct("check", () => API().shared.proxyCheck([]), (r) => { const bad = (r.proxies || []).filter((p) => p.check && p.check.ok === false).length; return bad ? bad + " proxy không kết nối được." : "Mọi proxy đều kết nối được."; }) }) : null));
    if (st.proxyError) box.append(el("p", { class: "cv-error", text: st.proxyError }));

    if (list.length) {
      // Tổng quan + lọc: bấm vào một ô để chỉ xem nhóm đó
      const chip = (key, label, n, cls) => el("button", { type: "button", class: "pxm-chip " + (cls || "") + (st.proxyFilter === key ? " on" : ""), "aria-pressed": String(st.proxyFilter === key),
        onclick: () => { st.proxyFilter = st.proxyFilter === key ? "all" : key; render(); } }, el("b", { text: String(n) }), " " + label);
      box.append(el("div", { class: "pxm-chips" },
        chip("all", "Tất cả", list.length), chip("live", "Live", sum.live, "ok"), chip("soon", "Sắp hết hạn (≤ 7 ngày)", sum.soon, "warn"),
        chip("expired", "Hết hạn", sum.expired, "bad"), chip("dead", "Chết", sum.dead, "bad"), chip("unknown", "Chưa rõ", sum.unknown)));
      const shown = list.filter((p) => st.proxyFilter === "all" || p.status === st.proxyFilter);
      const rows = shown.map((p) => {
        const usedBy = [...new Map([p.assignedTo, ...(p.channels || []).map((c) => "kênh " + c)].filter(Boolean).map((u) => [u.toLowerCase(), u])).values()];
        const canApply = (p.status === "live" || p.status === "soon" || p.status === "unknown") && (st.channels || []).length;
        const pickCh = canApply ? el("select", { class: "pxm-pick", disabled: busy, "aria-label": "Nạp " + p.addr + " vào kênh",
          onchange: (e) => { const id = e.target.value; e.target.value = ""; if (id) applyToChannel(id, p.id, "proxy " + p.addr); } },
          el("option", { value: "", text: "Nạp vào kênh…" }), st.channels.map((c) => el("option", { value: c.id, text: c.name }))) : null;
        return el("tr", { class: "pxm-" + p.status },
          el("td", {}, el("div", { class: "onb-main", text: p.addr }), el("div", { class: "cv-muted", text: p.scheme + (p.hasAuth ? " · có tài khoản" : "") })),
          el("td", {}, statusCell(p)),
          el("td", {},
            el("input", { type: "date", class: "pxm-date", value: toYmd(p.expiresAt), disabled: busy, "aria-label": "Hạn của " + p.addr, title: "Sửa hạn (nhập tay). Xóa trắng để bỏ hạn nhập tay.",
              onchange: (e) => proxyAct("expiry", () => API().shared.proxySetExpiry([p.id], e.target.value)) }),
            p.expiresAt ? el("div", { class: "cv-muted", text: expiryText(p).split(" · ")[1] + (p.expirySource ? " · " + p.expirySource : "") }) : el("div", { class: "cv-muted", text: "chưa có hạn" })),
          el("td", {}, usedBy.length ? usedBy.map((u) => el("div", { text: u })) : el("span", { class: "cv-muted", text: "trống" })),
          el("td", {}, el("div", { class: "onb-acts" },
            pickCh,
            btn("Kiểm tra", "btn btn-secondary aic-mini", { disabled: busy, onclick: () => proxyAct("check", () => API().shared.proxyCheck([p.id])) }),
            btn("Xóa", "btn btn-secondary aic-mini", { disabled: busy, onclick: async () => {
              const q = "Xóa proxy " + p.addr + " khỏi kho?" + (p.assignedTo ? " Proxy này đang gắn cho " + p.assignedTo + "; profile đã tạo vẫn giữ proxy, chỉ là kho không còn theo dõi nó." : "");
              if (typeof window.appConfirm === "function" && !(await window.appConfirm(q))) return;
              proxyAct("remove", () => API().shared.proxyRemove(p.id));
            } }))));
      });
      box.append(el("div", { class: "cv-table-wrap" }, el("table", { class: "cv-table onb-table" },
        el("thead", {}, el("tr", {}, el("th", { text: "Proxy" }), el("th", { text: "Tình trạng" }), el("th", { text: "Hạn" }), el("th", { text: "Đang dùng cho" }), el("th", {}))),
        el("tbody", {}, rows.length ? rows : el("tr", {}, el("td", { colspan: "5", class: "cv-muted", text: "Không có proxy nào ở nhóm này." }))))));
      box.append(el("p", { class: "hint", text: "Live/Chết là kết quả lần bấm Kiểm tra gần nhất (app không tự kiểm tra định kỳ). Hạn lấy từ ngày bạn nhập; proxy trùng địa chỉ với proxy của một kênh thì mượn hạn web đã tra được cho kênh đó." }));
    }

    // Proxy của các kênh mà kho chưa có: chỉ xem, để một chỗ thấy hết hạn của mọi proxy
    const freeCount = list.filter((p) => !p.assignedTo && p.status !== "expired" && p.status !== "dead").length;
    const others = (st.others || []).slice().sort((a, b) => (a.daysLeft == null ? 9999 : a.daysLeft) - (b.daysLeft == null ? 9999 : b.daysLeft));
    if (others.length) {
      box.append(el("h4", { class: "pxm-sub", text: "Proxy đang dùng ở các kênh, chưa có trong kho (" + others.length + ")" }));
      box.append(el("div", { class: "cv-table-wrap" }, el("table", { class: "cv-table onb-table" },
        el("thead", {}, el("tr", {}, el("th", { text: "Proxy" }), el("th", { text: "Tình trạng" }), el("th", { text: "Hạn" }), el("th", { text: "Kênh" }), el("th", {}))),
        el("tbody", {}, others.map((p) => el("tr", { class: "pxm-" + p.status },
          el("td", {}, el("div", { class: "onb-main", text: p.addr })),
          el("td", {}, el("span", { class: "pxm-badge " + (STATUS[p.status] || STATUS.unknown)[1], text: p.status === "unknown" ? (p.expiresAt ? "Còn hạn" : "Chưa rõ hạn") : (STATUS[p.status] || STATUS.unknown)[0] })),
          el("td", {}, p.expiresAt ? [el("div", { text: expiryText(p) }), el("div", { class: "cv-muted", text: p.expirySource })] : el("span", { class: "cv-muted", text: "chưa tra được" })),
          el("td", { text: p.channels.join(", ") }),
          el("td", {}, el("div", { class: "onb-acts" }, p.channels.map((name) => {
            const ch = (st.channels || []).find((c) => c.name === name);
            return ch ? btn(p.channels.length > 1 ? "Thay cho " + name : "Thay bằng proxy trong kho", "btn btn-secondary aic-mini", { disabled: busy || !freeCount, title: freeCount ? "Lấy một proxy còn trống trong kho nạp vào kênh này" : "Kho không còn proxy trống", onclick: () => applyToChannel(ch.id, "", "") }) : null;
          })))))))));
      box.append(el("p", { class: "hint", text: "Các proxy này nằm trong GPM profile hoặc cấu hình của kênh; app chỉ biết địa chỉ nên không kiểm tra kết nối được từ đây. Sửa hạn nhập tay của chúng trong form kênh, mục Theo dõi nhập tay. Bấm “Thay bằng proxy trong kho” để app lấy một proxy còn trống nạp vào kênh." }));
    }
    return box;
  }

  function render() {
    const root = st.root; if (!root) return;
    const wrap = el("div", { class: "cv-wrap aic-wrap" });
    wrap.append(el("div", { class: "tab-header cv-toolbar" },
      el("div", { class: "cv-title" }, el("div", null, el("h2", { text: "Cài đặt chung" }), el("p", { class: "cv-sub", text: "Nhập một lần ở đây, mọi tab dùng chung." }))),
      el("div", { class: "cv-toolbar-actions" }, btn("Tải lại", "btn btn-secondary", { disabled: st.loading, onclick: load }))));
    if (st.loading) wrap.append(el("div", { class: "cv-empty" }, el("span", { class: "spinner large" }), el("p", { text: "Đang tải…" })));
    else {
      if (st.error) wrap.append(el("p", { class: "cv-error", text: st.error }));
      wrap.append(renderYoutube(), renderAi(), renderGpm(), renderStock(), renderProxies());
    }
    root.replaceChildren(wrap);
  }

  function mount(root) { st.root = root; load(); return { reload: load }; }
  window.SharedSettingsUI = { mount };
  /** Mở tab Cài đặt chung từ bất kỳ tab nào. */
  window.openSharedSettings = () => { const b = document.querySelector('.tab-button[data-tab="shared-settings"]'); if (b) b.click(); };
})();
