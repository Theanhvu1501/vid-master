/* Tạo / sửa / xóa cấu hình kênh Auto ngay trong app. Server giữ dữ liệu, web chỉ xem (app > server > web).
 *
 * - Form được dựng từ ĐỊNH NGHĨA TRƯỜNG do máy chủ gửi kèm, nên app không giữ bản sao danh sách trường (không bao giờ lệch với web).
 * - Chỉ làm việc với kênh của máy này. Tên kênh sửa được; đổi tên thì app đổi luôn thư mục/khoá cục bộ của kênh.
 * - Mất mạng: xem được bản đã lưu nhưng khóa nút Lưu. Hai nơi sửa cùng lúc: máy chủ trả 409, app nạp lại bản mới.
 * - Giao diện chỉ dùng textContent / value (không nội suy HTML) vì mọi chuỗi đều đến từ máy chủ.
 *
 * Dùng như script thường (nạp trước renderer.js): window.ChannelConfigUI.open(name) / .onChange(cb).
 */
(function () {
  "use strict";
  const api = () => window.electronAPI && window.electronAPI.sheet;
  const $ = (id) => document.getElementById(id);
  let st = { data: null, offline: false, byName: new Map(), loading: false };
  const listeners = new Set();
  // Thông báo nổi + ghi vào "Log chi tiết" của tab Kênh (thông báo nổi tự tắt sau vài giây, log thì còn đó)
  const note = (m, o) => { if (window.appToast) window.appToast(m, o); const k = o && o.kind; if ((k === "success" || k === "error") && window.swLogNote) window.swLogNote(m, k); };

  // ---------------------------------------------------------------- dựng phần tử an toàn
  function el(tag, props = {}, ...kids) {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (k === "class") n.className = v;
      else if (k === "text") n.textContent = v;
      else if (k.startsWith("on") && typeof v === "function") n.addEventListener(k.slice(2), v);
      else if (v === true) n.setAttribute(k, "");
      else if (v !== false && v != null) n.setAttribute(k, String(v));
    }
    for (const kid of kids.flat()) if (kid != null) n.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
    return n;
  }

  // ---------------------------------------------------------------- tải dữ liệu
  async function load() {
    if (!api() || !api().channelsList) return { ok: false, error: "Phiên bản app không hỗ trợ" };
    st.loading = true;
    const r = await api().channelsList().catch((e) => ({ ok: false, error: e.message }));
    st.loading = false;
    if (r && r.ok) {
      st.data = r; st.offline = !!r.offline;
      st.byName = new Map(r.channels.map((c) => [c.name, c]));
    }
    return r;
  }

  // ---------------------------------------------------------------- giá trị <-> ô nhập
  function rawOf(c, schema) {
    const raw = {};
    for (const f of schema.fields) {
      let v = f.section === "core" ? c[f.key] : (c.params || {})[f.key];
      if (v === undefined || v === null) v = "";
      raw[f.key] = typeof v === "boolean" ? (v ? "1" : "0") : Array.isArray(v) ? v.join(", ") : String(v);
    }
    // Concat fields (không nằm trong schema web)
    raw.concatCount = String(c.concatCount || 0);
    raw.concatUseThumbs = c.concatUseThumbs ? "1" : "";
    raw.concatThumbDuration = String(c.concatThumbDuration || 3);
    return raw;
  }
  // Lời giải thích dự phòng cho các ô mà máy chủ để trống phần "help". Máy chủ có gửi thì dùng của máy chủ.
  const HELP_FALLBACK = Object.freeze({
    videosPerDay: "Số video app làm và đăng cho kênh này mỗi ngày. Nên khớp với số khung giờ ở ô Giờ đăng.",
    sourceHandle: "@handle của kênh YouTube mà app lấy video về cho kênh này, ví dụ @tenkenh. Chỉ dùng khi Nguồn video là “Tải về từ kênh nguồn”.",
  });

  function control(f, value, withDefault) {
    const id = `ccu-${f.key}`;
    const common = { id, "data-k": f.key };
    if (f.type === "bool") {
      const s = el("select", common);
      if (withDefault) s.append(el("option", { value: "", text: "(mặc định)" }));
      s.append(el("option", { value: "1", text: "Bật" }), el("option", { value: "0", text: "Tắt" }));
      s.value = value; return s;
    }
    if (f.type === "enum") {
      const s = el("select", common);
      if (withDefault) s.append(el("option", { value: "", text: "(mặc định)" }));
      for (const o of f.options) { const m = (st.data.schema.modes || []).find((x) => x.id === o); s.append(el("option", { value: o, text: m ? m.label : o })); }
      s.value = value; return s;
    }
    if (f.type === "source") {
      const s = el("select", common, el("option", { value: "download", text: "Tải về từ kênh nguồn" }), el("option", { value: "local", text: "Có sẵn trên máy" }));
      s.value = value === "local" ? "local" : "download"; return s;
    }
    const i = el("input", { ...common, type: "text", autocomplete: "off", spellcheck: "false", placeholder: f.placeholder || (f.min !== undefined ? `${f.min} – ${f.max}` : "") });
    i.value = value; return i;
  }
  const readAll = (root) => { const o = {}; root.querySelectorAll("[data-k]").forEach((e) => { o[e.dataset.k] = e.value; }); return o; };
  const typed = (schema, raw) => {
    const out = {};
    for (const [k, v] of Object.entries(raw)) { const f = schema.fields.find((x) => x.key === k); out[k] = f && f.type === "bool" ? (v === "1" ? true : v === "0" ? false : "") : v; }
    // Concat fields: convert về đúng kiểu
    if (raw.concatCount !== undefined) out.concatCount = parseInt(raw.concatCount, 10) || 0;
    if (raw.concatUseThumbs !== undefined) out.concatUseThumbs = raw.concatUseThumbs === "1";
    if (raw.concatThumbDuration !== undefined) out.concatThumbDuration = parseInt(raw.concatThumbDuration, 10) || 3;
    return out;
  };

  // ---------------------------------------------------------------- hộp thoại
  function ensureModal() {
    let m = $("ccu-modal");
    if (m) return m;
    m = el("div", { id: "ccu-modal", class: "modal ccu-host" });
    document.body.append(m);
    // Không đóng modal khi click ra ngoài: tránh mất dữ liệu đang nhập
    return m;
  }
  function close() { const m = $("ccu-modal"); if (m) m.classList.remove("active"); }
  // Không đóng modal khi bấm Escape: tránh mất dữ liệu đang nhập

  function badge(text, cls) { return el("span", { class: `ccu-badge ${cls || ""}`, text }); }

  async function open(name) {
    const m = ensureModal();
    const spinner = el("div", { class: "ccu-card" }, el("div", { class: "ccu-head" }, el("h3", { text: name || "Kênh" }), el("button", { class: "modal-close", type: "button", onclick: close, "aria-label": "Đóng", text: "×" })), el("div", { class: "ccu-body", text: "Đang tải…" }));
    m.replaceChildren(spinner); m.classList.add("active");
    const r = await load();
    if (!r || !r.ok) {
      m.replaceChildren(el("div", { class: "ccu-card" }, head(name || "Kênh"), el("div", { class: "ccu-body" }, el("p", { class: "ccu-err", text: (r && r.error) || "Không tải được cấu hình kênh" }), el("p", { class: "ccu-muted", text: "Cần có mạng và đăng nhập lần đầu để xem cấu hình kênh." })), el("div", { class: "ccu-foot" }, el("button", { class: "btn btn-secondary", type: "button", onclick: close, text: "Đóng" }))));
      return;
    }
    const c = st.byName.get(name);
    if (!c) {
      m.replaceChildren(el("div", { class: "ccu-card" }, head(name), el("div", { class: "ccu-body" }, el("p", { class: "ccu-err", text: `Không thấy kênh “${name}” trên web cho máy này.` }), el("p", { class: "ccu-muted", text: "Kênh có thể đã bị xóa hoặc chuyển sang máy khác. Hãy kiểm tra ở trang web." })), el("div", { class: "ccu-foot" }, el("button", { class: "btn btn-secondary", type: "button", onclick: close, text: "Đóng" }))));
      return;
    }
    render(c);
  }
  function head(title, sub) {
    return el("div", { class: "ccu-head" }, el("div", {}, el("h3", { text: title }), sub ? el("div", { class: "ccu-sub", text: sub }) : null), el("button", { class: "modal-close", type: "button", onclick: close, "aria-label": "Đóng", text: "×" }));
  }

  // opts.host: vẽ thẳng vào phần tử này (khung chi tiết bên phải); không có thì dùng hộp thoại
  function render(c, opts = {}) {
    const inline = !!opts.host;
    const m = opts.host || ensureModal(), schema = st.data.schema;
    let raw = rawOf(c, schema);
    const mode = () => raw.renderMode || "topTransparent";
    const fieldByKey = (k) => schema.fields.find((f) => f.key === k);
    // Giải thích của từng ô nằm trong dấu (?) cạnh tên ô (rê chuột để xem), không chiếm một dòng dưới ô nữa.
    const tip = (text) => text ? el("span", { class: "ccu-tip", tabindex: "0", title: text, "aria-label": text, text: "?" }) : null;
    // Ô nào máy chủ chưa gửi lời giải thích thì dùng lời giải thích có sẵn trong app (HELP_FALLBACK).
    const helpOf = (f) => f.help || HELP_FALLBACK[f.key] || "";
    // Ngoài dấu (?), lời giải thích còn tự hiện ngay dưới ô KHI ĐANG NHẬP ô đó (ccu-fhelp, hiện bằng :focus-within):
    // người mới không biết rê chuột vào (?) vẫn đọc được, còn form lúc không nhập vẫn gọn như cũ.
    const group = (f, withDefault) => {
      const help = helpOf(f);
      const g = el("div", { class: "ccu-group" }, el("label", { for: `ccu-${f.key}` }, f.label, tip(help)));
      const ctl = control(f, raw[f.key], withDefault);
      g.append(ctl);
      if (help) {
        const hid = `ccu-${f.key}-fhelp`;
        g.append(el("div", { class: "ccu-fhelp", id: hid, text: help }));
        const target = ctl.matches && ctl.matches("input,select,textarea") ? ctl : ctl.querySelector && ctl.querySelector("input,select,textarea");
        if (target && !target.getAttribute("aria-describedby")) target.setAttribute("aria-describedby", hid);
      }
      return g;
    };

    const creating = !!opts.create;
    const body = el("div", { class: "ccu-body" });
    const form = el("form", { autocomplete: "off", novalidate: true });
    const foot = el("div", { class: "ccu-foot" });

    // đầu: tên + thống kê + cảnh báo
    const vs = c.videoStats || {};
    const sub = [c.proxy ? proxyLine(c) : "", `hôm nay ${vs.today || 0}/${vs.perDay || 0}`, vs.errors ? `${vs.errors} lỗi` : "", `đã đăng ${vs.posted || 0}/${vs.total || 0} video`].filter(Boolean).join(" · ");
    if (inline) m.replaceChildren(el("div", { class: "ccu-inline" }, body));
    else m.replaceChildren(el("div", { class: "ccu-card" }, head(c.name, sub), body));
    if (st.offline) body.append(el("div", { class: "ccu-note warn", text: "Đang mất kết nối tới máy chủ: chỉ xem được bản đã lưu, chưa sửa được. Có mạng lại hãy mở lại hộp này." }));
    if (c.warnings && c.warnings.length) {
      const ul = el("ul", {}, c.warnings.map((w) => el("li", {}, w.field && fieldByKey(w.field) ? el("b", { text: fieldByKey(w.field).label + ": " }) : null, w.message)));
      body.append(el("div", { class: "ccu-note warn" }, el("strong", { text: `Cần xử lý (${c.warnings.length})` }), ul));
    }
    body.append(form);

    const core = (k) => fieldByKey(k);
    const row = (...fs) => el("div", { class: "ccu-row" }, fs.map((f) => group(core(f), false)));
    // Các nhóm trường được gom vào thẻ (cùng kiểu với thẻ "Theo dõi nhập tay") để dễ nhìn.
    // Thẻ chỉ là khung: mọi ô vẫn nằm trong <form> nên readAll/[data-k] đọc như cũ.
    const card = (icon, title, sub) => {
      const b = el("div", { class: "ccc-body" });
      const n = el("section", { class: "ccc" }, el("div", { class: "ccc-head" }, el("span", { class: "ccc-title", text: `${icon} ${title}` }), sub ? el("span", { class: "ccm-chip", text: sub }) : null), b);
      n.body = b; form.append(n); return n;
    };
    // Phần "Tùy chỉnh thêm": mỗi nhóm là một mục gập (mặc định gập). Bên phải tiêu đề ghi "mặc định" / "đã chỉnh N mục"
    // để nhìn là biết kênh có cài riêng hay không. Ô bên trong vẫn nằm trong <form> nên đọc/lưu như cũ.
    const advanced = el("div", { class: "ccu-adv" }, el("div", { class: "ccu-adv-title", text: "Tùy chỉnh thêm" }),
      el("div", { class: "ccu-adv-sub", text: "Để trống là app dùng mặc định. Chỉ mở khi cần chỉnh." }));
    const fold = (icon, title, count) => {
      const b = el("div", { class: "ccc-body" });
      const state = el("span", { class: "ccu-fold-state" });
      const n = el("details", { class: "ccc ccu-fold" }, el("summary", { class: "ccc-head" }, el("span", { class: "ccc-title", text: `${icon} ${title}` }), state), b);
      n.body = b; n.paint = () => { const k = count ? count() : 0; state.textContent = k ? `đã chỉnh ${k} mục` : "mặc định"; state.classList.toggle("on", !!k); };
      advanced.append(n); return n;
    };
    const filled = (keys) => keys.filter((k) => String(raw[k] ?? "").trim() !== "").length;

    const cInfo = card("📌", "Cần điền", "5 mục chính");
    let nameInput = el("input", { id: "ccu-name", type: "text", autocomplete: "off", maxlength: "60", placeholder: "vd: LOFI_01 (cũng là tên thư mục trên máy)", value: c.name || "" });
    cInfo.body.append(el("div", { class: "ccu-group" }, el("label", { for: "ccu-name" }, "Tên kênh *", tip(creating ? "Không chứa \\ / : * ? \" < > |" : "Cũng là tên thư mục kênh trên máy. Đổi tên sẽ đổi thư mục và giữ nguyên video, proxy, khóa AI của kênh.")), nameInput));
    cInfo.body.append(row("enabled", "uploadEnabled"), group(core("sourceHandle"), false), row("postTimes", "videosPerDay"));
    // Số video dựng cùng lúc của RIÊNG kênh này. Lưu trên máy này (không lên web, không có data-k) vì nó phụ thuộc máy
    // mạnh hay yếu. Trống = theo số chung trong cài đặt sheet-watch.
    const renderLimitInput = el("input", { id: "ccu-renderLimit", type: "number", min: "1", max: "8", step: "1", placeholder: "theo cài đặt chung" });
    let renderLimitLoaded = ""; // giá trị ô lúc mở form: không đổi thì không ghi gì
    cInfo.body.append(el("div", { class: "ccu-group" },
      el("label", { for: "ccu-renderLimit" }, "Số video dựng cùng lúc", tip("Kênh này render tối đa bao nhiêu video cùng lúc. Để trống = dùng số chung trong cài đặt. Giảm xuống 1 nếu máy bị 100% CPU lúc dựng. Lưu riêng trên máy này.")),
      renderLimitInput));
    if (api().renderLimitGet) {
      (creating ? Promise.resolve(null) : api().renderLimitGet(c.name)).then((r) => {
        if (r && r.ok && r.value && renderLimitInput.value === "") { renderLimitLoaded = String(r.value); renderLimitInput.value = renderLimitLoaded; }
      }).catch(() => {});
      api().renderLimitGet("").then((r) => { if (r && r.ok && r.globalValue) renderLimitInput.placeholder = `theo cài đặt chung (${r.globalValue})`; if (r && r.max) renderLimitInput.max = String(r.max); }).catch(() => {});
    }
    // Gọi sau khi máy chủ đã lưu kênh xong (name = tên cuối cùng, kể cả sau khi đổi tên). Trả chuỗi lỗi hoặc "".
    const saveRenderLimit = async (name) => {
      const v = String(renderLimitInput.value || "").trim();
      if (v === renderLimitLoaded || !api().renderLimitSet) return "";
      const w = await api().renderLimitSet(name, v).catch((er) => ({ ok: false, error: er.message }));
      if (!w || !w.ok) return (w && w.error) || "lỗi";
      renderLimitLoaded = w.value ? String(w.value) : ""; renderLimitInput.value = renderLimitLoaded;
      return "";
    };
    const cSrc = fold("📥", "Nguồn video & link kênh", () => (raw.videoSource === "local" ? 1 : 0) + filled(["channelUrl"]) + (raw.monetized === "1" ? 1 : 0));
    cSrc.body.append(row("videoSource", "monetized"), group(core("channelUrl"), false));
    const cGpm = cInfo; // GPM Profile nằm trong "Cần điền"; proxy tải tách sang mục gập riêng bên dưới

    // GPM Profile: custom dropdown với tìm kiếm, hiện "Tên (Group)"
    const gpmGroup = el("div", { class: "ccu-group" });
    const gpmLabel = el("label", { for: "ccu-gpmProfileId-input" }, "GPM Profile", tip("Trình duyệt GPM dùng để upload cho kênh này. Gõ để tìm, bấm để chọn."));
    const gpmHidden = el("input", { type: "hidden", id: "ccu-gpmProfileId", "data-k": "gpmProfileId", value: raw.gpmProfileId || "" });
    const gpmWrap = el("div", { class: "ccu-gpm-wrap" });
    const gpmInput = el("input", { type: "text", id: "ccu-gpmProfileId-input", class: "ccu-gpm-input", autocomplete: "off", placeholder: "Tìm hoặc chọn profile..." });
    const gpmClear = el("button", { type: "button", class: "ccu-gpm-clear", title: "Xóa", text: "×" });
    const gpmDropdown = el("div", { class: "ccu-gpm-dropdown" });
    gpmWrap.append(gpmInput, gpmClear, gpmDropdown);
    const gpmHelp = el("div", { class: "ccu-help", text: "Profile GPM để chạy kênh này. Gõ để tìm, click để chọn." });
    gpmGroup.append(gpmLabel, gpmHidden, gpmWrap, gpmHelp);
    cInfo.body.append(gpmGroup);

    // GPM Profile dropdown logic
    let gpmProfiles = [], gpmGroups = {}, gpmSelected = null;
    let proxyAutoFilled = null; // giá trị ô Proxy do app tự điền từ profile (khác giá trị người dùng tự gõ)
    let proxyAutoSelected = false; // người dùng vừa chọn GPM profile trong form (để gửi kèm địa chỉ proxy lên web)
    let proxyAutoAddr = ""; // địa chỉ scheme://host:port của profile vừa chọn (không có user/mật khẩu)
    const setGpmDisplay = (p) => {
      gpmSelected = p;
      if (p) {
        gpmHidden.value = p.id;
        gpmInput.value = `${p.name} (${gpmGroups[p.groupId] || "Chung"})`;
        gpmClear.style.display = "block";
      } else {
        gpmHidden.value = "";
        gpmInput.value = "";
        gpmClear.style.display = "none";
      }
    };
    const renderGpmDropdown = (filter = "") => {
      const q = filter.toLowerCase().trim();
      const filtered = gpmProfiles.filter(p => {
        const grp = gpmGroups[p.groupId] || "Chung";
        return p.name.toLowerCase().includes(q) || p.id.toLowerCase().includes(q) || grp.toLowerCase().includes(q);
      });
      gpmDropdown.innerHTML = "";
      if (!filtered.length) {
        gpmDropdown.append(el("div", { class: "ccu-gpm-empty", text: q ? "Không tìm thấy profile" : "Không có profile GPM" }));
        return;
      }
      // Group by group_id, sort groups alphabetically
      const byGroup = new Map();
      for (const p of filtered) {
        const gid = p.groupId || "__none";
        if (!byGroup.has(gid)) byGroup.set(gid, []);
        byGroup.get(gid).push(p);
      }
      const sortedGroups = [...byGroup.entries()].sort((a, b) => {
        const na = gpmGroups[a[0]] || "Chung", nb = gpmGroups[b[0]] || "Chung";
        return na.localeCompare(nb);
      });
      for (const [gid, ps] of sortedGroups) {
        const grpName = gpmGroups[gid] || "Chung";
        gpmDropdown.append(el("div", { class: "ccu-gpm-grp", text: grpName }));
        for (const p of ps) {
          const item = el("div", { class: "ccu-gpm-item" + (p.id === gpmHidden.value ? " active" : ""), "data-id": p.id });
          item.append(el("span", { class: "ccu-gpm-name", text: p.name }), el("span", { class: "ccu-gpm-id", text: p.id }));
          item.addEventListener("click", async () => {
            setGpmDisplay(p);
            gpmDropdown.classList.remove("open");
            // Chỉ GỢI Ý khi ô Proxy tải đang TRỐNG: không bao giờ ghi đè proxy người dùng đã nhập/đã lưu cho kênh.
            if (String(proxyInput.value || "").trim()) {
              proxyHelpEl.textContent = "Giữ nguyên proxy tải đã nhập; không lấy từ GPM profile.";
              return;
            }
            // Lấy proxy ĐẦY ĐỦ (có user/mật khẩu) của profile vừa chọn để hiện đúng cái app sẽ dùng khi tải.
            // Chỉ đi giữa tiến trình chính và giao diện trên máy này; không lên web.
            let full = "";
            if (api() && api().gpmGetProfileProxy) {
              proxyHelpEl.textContent = `Đang lấy proxy của profile "${p.name}"…`;
              const r = await api().gpmGetProfileProxy(p.id).catch((er) => ({ ok: false, error: er.message }));
              if (r && r.ok) full = String(r.proxy || "");
              // Người dùng chọn profile khác hoặc đã gõ proxy trong lúc chờ: không ghi đè.
              if (gpmHidden.value !== p.id || String(proxyInput.value || "").trim()) return;
            }
            proxyAutoSelected = true;
            proxyAutoFilled = full || (p.hasProxy ? (p.proxyMasked || "") : "");
            proxyAutoAddr = p.hasProxy && p.proxyMasked && !String(p.proxyMasked).startsWith("(") ? p.proxyMasked : "";
            proxyInput.value = proxyAutoFilled;
            // Đây là giá trị app tự điền từ GPM, không phải người dùng sửa: không tự lưu thành proxy tải riêng.
            ownProxyLoaded = proxyAutoFilled;
            proxyInput.dispatchEvent(new Event("input", { bubbles: true }));
            proxyHelpEl.textContent = full
              ? `Đã điền proxy đầy đủ (có user/mật khẩu) từ GPM profile "${p.name}". App dùng proxy này để tải; sửa ô nếu muốn đặt proxy tải riêng.`
              : p.hasProxy
                ? `Chưa lấy được user/mật khẩu từ GPM (GPM tắt hoặc lỗi); chỉ có địa chỉ của profile "${p.name}". Nhập đủ ip:port:user:pass nếu cần.`
                : `Profile "${p.name}" không dùng proxy trong GPM. Nhập proxy tải riêng ở ô này nếu cần.`;
          });
          gpmDropdown.append(item);
        }
      }
    };
    // Focus: mở dropdown, nếu đã có giá trị thì xóa để tìm
    gpmInput.addEventListener("focus", () => {
      gpmDropdown.classList.add("open");
      if (gpmSelected) {
        gpmInput.value = "";  // Clear để tìm kiếm
        gpmInput.placeholder = `Đang chọn: ${gpmSelected.name}. Gõ để tìm...`;
      }
      renderGpmDropdown("");
    });
    gpmInput.addEventListener("input", () => renderGpmDropdown(gpmInput.value));
    gpmInput.addEventListener("blur", () => {
      setTimeout(() => {
        gpmDropdown.classList.remove("open");
        // Restore display nếu không chọn gì mới
        if (gpmSelected) {
          gpmInput.value = `${gpmSelected.name} (${gpmGroups[gpmSelected.groupId] || "Chung"})`;
          gpmInput.placeholder = "Tìm hoặc chọn profile...";
        }
      }, 180);
    });
    gpmInput.addEventListener("keydown", (e) => { if (e.key === "Escape") { gpmDropdown.classList.remove("open"); gpmInput.blur(); } });
    gpmClear.addEventListener("click", (e) => { e.preventDefault(); setGpmDisplay(null); gpmInput.focus(); });
    gpmClear.style.display = raw.gpmProfileId ? "block" : "none";

    // Async load GPM profiles
    (async () => {
      try {
        const gpmApi = window.electronAPI?.sheet?.gpmListProfilesFull;
        if (!gpmApi) { gpmHelp.textContent = "Phiên bản app không hỗ trợ lấy danh sách GPM Profile."; return; }
        const r = await gpmApi();
        if (!r || !r.ok) { gpmHelp.textContent = "Không lấy được danh sách GPM Profile: " + (r?.error || "lỗi"); return; }
        gpmProfiles = r.profiles || [];
        gpmGroups = Object.fromEntries((r.groups || []).map(g => [g.id, g.name]));
        // Set display value
        const cur = gpmProfiles.find(p => p.id === raw.gpmProfileId);
        if (cur) {
          setGpmDisplay(cur);
        } else if (raw.gpmProfileId) {
          gpmInput.value = `${raw.gpmProfileId} (không tìm thấy)`;
          gpmClear.style.display = "block";
        }
        gpmHelp.textContent = `${gpmProfiles.length} profile GPM. Click vào ô để tìm và chọn.`;
        renderGpmDropdown();
      } catch (e) { gpmHelp.textContent = "Lỗi khi lấy danh sách GPM: " + e.message; }
    })();

    // Proxy: web chỉ giữ địa chỉ (để tra hạn). Chọn GPM Profile thì điền proxy ĐẦY ĐỦ (có user/mật khẩu)
    // của profile đó để xem đúng cái app sẽ dùng khi tải; user/mật khẩu không bao giờ lên web.
    // Muốn đổi proxy: nhập đủ ip:port:user:pass, app lưu riêng trên máy (user/mật khẩu không lên web).
    const pxHelp = "Proxy dùng để TẢI video của kênh này (có thể có user/mật khẩu: ip:port:user:pass). Lưu riêng, mã hóa trên máy này; web chỉ nhận địa chỉ ip:port để tra hạn. Để trống thì lấy từ GPM Profile (nếu có).";
    const proxyInput = el("input", { id: "ccu-proxy", "data-k": "proxy", type: "text", autocomplete: "off", spellcheck: "false", class: "ccu-mono", value: raw.proxy || "", placeholder: "ip:port:user:pass  hoặc  socks5://user:pass@ip:port" });
    const proxyHelpEl = el("div", { class: "ccu-help", text: pxHelp });
    const cProxy = fold("🌐", "Proxy tải & hạn proxy", () => filled(["proxy"]));
    cProxy.body.append(el("div", { class: "ccu-group" }, el("label", { for: "ccu-proxy", text: "Proxy tải" }), proxyInput, proxyHelpEl));
    // ownProxyLoaded = giá trị ô lúc mở form. Không đổi so với lúc mở thì KHÔNG lưu gì (kênh đang dùng proxy của GPM vẫn dùng GPM);
    // người dùng sửa/xóa/nhập mới thì mới lưu thành proxy tải riêng của kênh.
    let ownProxyLoaded = String(raw.proxy || "");
    const proxyAtOpen = ownProxyLoaded; // raw.proxy đổi theo từng phím gõ, nên giữ riêng giá trị lúc mở để so
    if (!creating && api().dlProxyGet) {
      api().dlProxyGet(c.name, { gpmProfileId: c.gpmProfileId, webProxy: c.proxy, videoSource: c.videoSource }).then((r) => {
        if (!r || !r.ok || !r.value) return;
        // Chỉ điền nếu người dùng chưa kịp gõ gì vào ô
        if (String(proxyInput.value || "") !== proxyAtOpen) return;
        ownProxyLoaded = r.value; proxyInput.value = r.value; raw.proxy = r.value;
        const NOTE = {
          own: "Đang dùng proxy tải RIÊNG của kênh (lưu mã hóa trên máy này). Xóa trắng rồi Lưu để bỏ.",
          gpm: "Đang lấy proxy từ GPM Profile (hiện đủ user/mật khẩu). Sửa ô này rồi Lưu để đặt proxy tải riêng cho kênh.",
          web: r.gpmError ? "⚠️ GPM không trả lời nên chỉ có địa chỉ trên web (không có user/mật khẩu). Nhập đủ ip:port:user:pass rồi Lưu để dùng proxy riêng." : "Chỉ có địa chỉ trên web (không có user/mật khẩu). Nhập đủ ip:port:user:pass rồi Lưu nếu proxy cần đăng nhập.",
        };
        if (NOTE[r.source]) proxyHelpEl.textContent = NOTE[r.source];
      }).catch(() => {});
    }
    if (c.proxy || c.proxyManual) {
      const st2 = c.proxyExpiryState || "unknown";
      if (c.proxyExpiresAt) cProxy.body.append(el("div", { class: "ccu-auto" }, `Hết hạn ${new Date(c.proxyExpiresAt).toLocaleDateString("vi-VN")} · còn ${c.proxyDaysLeft} ngày${c.proxyExpiryProvider ? " · theo " + c.proxyExpiryProvider : ""}`));
      else cProxy.body.append(el("div", { class: "ccu-expwait" }, st2 === "searching" ? "Đang hỏi lần lượt các nhà cung cấp proxy…" : st2 === "notfound" ? "Không nhà cung cấp nào đã kết nối có IP này — nhập tay hạn proxy ở dưới." : "Chưa tra được hạn proxy — nhập tay ở dưới."));
    }
    if (!creating && c.id) cProxy.body.append(manualBox(c));

    // cách render: đổi kiểu thì dựng lại phần thông số
    const AI_KEYS = new Set(["aiTitle", "aiTitleRule", "aiThumbRule", "aiThumbSamples"]);
    const modeFieldKeys = () => schema.fields.filter((f) => f.section === "mode" && f.modes.includes(mode()) && !AI_KEYS.has(f.key)).map((f) => f.key);
    const cRender = fold("🎬", "Thông số render", () => filled(modeFieldKeys()));
    const modeBox = el("div", { class: "ccu-modebox" });
    const drawMode = () => {
      const md = (schema.modes || []).find((x) => x.id === mode());
      const fs = schema.fields.filter((f) => f.section === "mode" && f.modes.includes(mode()) && !AI_KEYS.has(f.key));
      // replaceChildren() in chữ "null" cho phần tử rỗng, nên lọc bỏ trước
      modeBox.replaceChildren(...[
        md && md.help ? el("div", { class: "ccu-help", text: `${md.label}: ${md.help}` }) : null,
        mode() === "composer" ? group(core("presetName"), false) : null,
        fs.length ? el("div", { class: "ccu-grid" }, fs.map((f) => group(f, true))) : el("div", { class: "ccu-help", text: "Kiểu này không có thông số riêng." }),
      ].filter(Boolean));
    };
    // "Chép thông số render từ kênh khác": kênh cùng kiểu render thường dùng chung thông số → chọn một kênh là chép hết.
    const copyFrom = el("select", { class: "ccu-copyfrom", "aria-label": "Chép thông số render từ kênh khác" });
    const fillCopyFrom = () => {
      const others = [...st.byName.values()].filter((x) => x.name !== c.name);
      copyFrom.replaceChildren(el("option", { value: "", text: others.length ? "Chép thông số từ kênh…" : "Chưa có kênh khác để chép" }),
        ...others.sort((a, b) => (a.renderMode === mode() ? 0 : 1) - (b.renderMode === mode() ? 0 : 1) || a.name.localeCompare(b.name)).map((x) => {
          const md = (schema.modes || []).find((m2) => m2.id === x.renderMode);
          return el("option", { value: x.name, text: `${x.name} · ${md ? md.label : x.renderMode}` });
        }));
    };
    copyFrom.addEventListener("change", () => {
      const src = st.byName.get(copyFrom.value);
      copyFrom.value = "";
      if (!src) return;
      raw = { ...raw, ...readAll(form) };
      const sr = rawOf(src, schema);
      raw.renderMode = sr.renderMode;
      for (const f of schema.fields) if (f.section === "mode" && !AI_KEYS.has(f.key) && f.modes.includes(sr.renderMode)) raw[f.key] = sr[f.key];
      if (sr.renderMode === "composer") raw.presetName = sr.presetName;
      const rm = form.querySelector('[data-k="renderMode"]'); if (rm) rm.value = sr.renderMode;
      drawMode(); cRender.open = true; cRender.paint();
      note(`Đã chép thông số render của “${src.name}”. Bấm Lưu để áp dụng.`, { kind: "success" });
    });
    fillCopyFrom();
    cInfo.body.append(group(core("renderMode"), false));
    cRender.body.append(el("div", { class: "ccu-copyrow" }, copyFrom), modeBox);
    drawMode();

    // ─── Nối video ──────────────────────────────────────────────────────────────
    // Ghép nhiều video đã render thành 1 video dài hơn trước khi upload
    const cConcat = fold("🔗", "Nối video", () => ((parseInt(raw.concatCount, 10) || 0) > 1 ? 1 : 0) + (raw.concatUseThumbs === "1" ? 1 : 0));
    const concatCountInput = el("input", { id: "ccu-concatCount", "data-k": "concatCount", type: "number", min: "0", max: "10", step: "1", value: raw.concatCount || "0", placeholder: "0 = không nối" });
    const concatThumbsInput = el("select", { id: "ccu-concatUseThumbs", "data-k": "concatUseThumbs" });
    concatThumbsInput.append(el("option", { value: "", text: "Không" }), el("option", { value: "1", text: "Có" }));
    concatThumbsInput.value = raw.concatUseThumbs === "1" || raw.concatUseThumbs === true ? "1" : "";
    const concatThumbDurInput = el("input", { id: "ccu-concatThumbDuration", "data-k": "concatThumbDuration", type: "number", min: "1", max: "10", step: "1", value: raw.concatThumbDuration || "3", placeholder: "3" });
    cConcat.body.append(
      el("div", { class: "ccu-row" },
        el("div", { class: "ccu-group" }, el("label", { for: "ccu-concatCount" }, "Số video nối", tip("0 hoặc 1 = không nối. VD: 3 = ghép 3 video liên tiếp thành 1.")), concatCountInput),
        el("div", { class: "ccu-group" }, el("label", { for: "ccu-concatUseThumbs" }, "Chèn thumbnail", tip("Chèn ảnh thumbnail giữa các video.")), concatThumbsInput),
      ),
      el("div", { class: "ccu-row" },
        el("div", { class: "ccu-group" }, el("label", { for: "ccu-concatThumbDuration" }, "Thời lượng thumb (s)", tip("Số giây hiện thumbnail (nếu bật chèn).")), concatThumbDurInput),
      ),
    );

    // ─── AI tối ưu title + thumbnail ────────────────────────────────────────────────────────────
    let saveAiKey = null; // gán khi form có ô khóa AI
    let getSamplesFn = null; // gán khi form có phần hình mẫu
    const aiField = schema.fields.find((f) => f.key === "aiTitle");
    if (aiField) {
      const aiSection = el("div", { class: "ccu-ai-section" });

      // Khóa AI của kênh: LUÔN hi��n (không phụ thuộc toggle bật/tắt AI)
      const aiApi = window.electronAPI && window.electronAPI.ai;
      if (aiApi && !creating) {
        const keyBox = el("div", { class: "ccu-group" }), keyMsg = el("div", { class: "ccu-help" });
        const keyIn = el("input", { type: "text", id: "ccu-aikey", autocomplete: "off", spellcheck: "false", placeholder: "Dán khóa Gemini API (lấy miễn phí ở Google AI Studio)" });
        let masked = "";
        const showMask = () => { keyIn.value = masked; keyIn.classList.toggle("ccu-masked", !!masked); };
        keyIn.addEventListener("focus", () => { if (masked && keyIn.value === masked) { keyIn.value = ""; keyIn.classList.remove("ccu-masked"); } });
        const paintKey = (v) => {
          masked = v && v.hasKey ? "••••••••" + String(v.keyHint || "").replace(/^…/, "") : "";
          showMask();
          keyMsg.textContent = masked ? "Đã lưu khóa trên máy này. Bấm vào ô để thay khóa mới, xóa trắng rồi lưu để gỡ khóa." : "Chưa có khóa: AI sẽ tự bỏ qua, video vẫn dùng title và thumbnail gốc.";
        };
        aiApi.keyGet(c.name).then(paintKey).catch(() => {});
        saveAiKey = async () => {
          const typedKey = keyIn.value.trim();
          if (typedKey === masked) return { ok: true };
          if (!typedKey) { await aiApi.keyClear(c.name); paintKey(await aiApi.keyGet(c.name)); return { ok: true }; }
          const r = await aiApi.keySet(c.name, typedKey).catch((er) => ({ ok: false, error: er.message }));
          if (r && r.ok) { paintKey(await aiApi.keyGet(c.name)); return { ok: true }; }
          return { ok: false, error: (r && r.error) || "Không lưu được khóa AI" };
        };
        keyBox.append(el("label", { for: "ccu-aikey", text: "🔑 Khóa Gemini API" }), keyIn, keyMsg);
        aiSection.append(keyBox);
      }

      // Toggle bật/tắt AI
      const aiToggleRow = el("div", { class: "ccu-ai-toggle-row" });
      aiToggleRow.append(group(aiField, true));
      aiSection.append(aiToggleRow);

      // Panel cấu hình AI (ẩn khi tắt) - chỉ có rule và hình mẫu
      const aiConfigPanel = el("div", { class: "ccu-ai-config", id: "ccu-ai-config" });

      // Rule viết title
      const titleRuleIn = el("textarea", { id: "ccu-aiTitleRule", "data-k": "aiTitleRule", rows: "3", spellcheck: "false", placeholder: "VD: Ngắn gọn, gây tò mò, dùng số nếu có (5 bí mật...), không dùng emoji" });
      titleRuleIn.value = raw.aiTitleRule || "";

      // Rule vẽ thumbnail
      const thumbRuleIn = el("textarea", { id: "ccu-aiThumbRule", "data-k": "aiThumbRule", rows: "3", spellcheck: "false", placeholder: "VD: Màu nổi bật, tương phản cao, có khuôn mặt thể hiện cảm xúc, text lớn dễ đọc trên mobile" });
      thumbRuleIn.value = raw.aiThumbRule || "";

      // Hình mẫu thumbnail
      const thumbSamples = el("div", { class: "ccu-thumb-samples" });
      // Lấy từ dữ liệu gốc của kênh (raw đã bị rawOf nối thành chuỗi nên không dùng được)
      let samples = Array.isArray((c.params || {}).aiThumbSamples) ? [...c.params.aiThumbSamples] : [];
      const MAX_SAMPLES = 3;

      const renderSamples = () => {
        thumbSamples.replaceChildren();
        for (let i = 0; i < samples.length; i++) {
          const wrap = el("div", { class: "ccu-thumb-item" });
          const img = el("img", { src: samples[i], alt: "Hình mẫu " + (i + 1) });
          const del = el("button", { type: "button", class: "ccu-thumb-del", text: "×", title: "Xóa hình này" });
          del.addEventListener("click", () => { samples.splice(i, 1); renderSamples(); });
          wrap.append(img, del);
          thumbSamples.append(wrap);
        }
        if (samples.length < MAX_SAMPLES) {
          const addBtn = el("label", { class: "ccu-thumb-add", title: "Thêm hình mẫu" });
          addBtn.append(el("span", { text: "+" }), el("input", { type: "file", accept: "image/*", hidden: true }));
          addBtn.querySelector("input").addEventListener("change", async (ev) => {
            const file = ev.target.files[0];
            if (!file) return;
            ev.target.value = "";
            if (!/^image\//.test(file.type)) { note("Chọn file ảnh (jpg, png, webp)", { kind: "error" }); return; }
            // Thu nhỏ về tối đa 480px rộng + JPEG 70%: mẫu chỉ để AI học phong cách, không cần ảnh gốc nặng.
            const reader = new FileReader();
            reader.onload = () => {
              const im = new Image();
              im.onload = () => {
                const k = Math.min(1, 480 / im.width), cv = document.createElement("canvas");
                cv.width = Math.max(1, Math.round(im.width * k)); cv.height = Math.max(1, Math.round(im.height * k));
                cv.getContext("2d").drawImage(im, 0, 0, cv.width, cv.height);
                const url = cv.toDataURL("image/jpeg", 0.7);
                if (samples.length < MAX_SAMPLES) { samples.push(url); renderSamples(); }
              };
              im.onerror = () => { note("Không đọc được ảnh này", { kind: "error" }); };
              im.src = reader.result;
            };
            reader.readAsDataURL(file);
          });
          thumbSamples.append(addBtn);
        }
      };
      renderSamples();

      // Getter để đọc samples khi submit
      const getSamples = () => samples;

      aiConfigPanel.append(
        el("div", { class: "ccu-group" }, el("label", { for: "ccu-aiTitleRule" }, "Rule viết title", tip("Để trống = AI tự quyết định cách viết.")), titleRuleIn),
        el("div", { class: "ccu-group" }, el("label", { for: "ccu-aiThumbRule" }, "Rule vẽ thumbnail", tip("Để trống = AI tự quyết định phong cách.")), thumbRuleIn),
        el("div", { class: "ccu-group" }, el("label", {}, "Hình mẫu thumbnail (CTR tốt)", tip("Tải lên tối đa 3 hình. AI sẽ vẽ thumbnail mới theo phong cách tương tự.")), thumbSamples),
        el("div", { class: "ccu-help", text: "Thumbnail mới được vẽ bằng Google Flow. Cần đăng nhập Google Flow trong profile GPM của kênh một lần; chưa đăng nhập thì chỉ đổi title, thumbnail giữ nguyên." }),
      );

      // Hiện/ẩn panel theo toggle
      const updateAiPanel = () => {
        const chk = form.querySelector('[data-k="aiTitle"]');
        aiConfigPanel.style.display = chk && chk.value === "1" ? "block" : "none";
      };
      aiToggleRow.addEventListener("change", updateAiPanel);

      aiSection.append(aiConfigPanel);
      fold("✨", "AI tối ưu title + thumbnail", () => (raw.aiTitle === "1" ? 1 : 0) + filled(["aiTitleRule", "aiThumbRule"])).body.append(aiSection);
      setTimeout(updateAiPanel, 0);

      getSamplesFn = getSamples; // submit sẽ lấy hình mẫu từ đây (readAll chỉ đọc các ô có data-k)
    }
    form.append(advanced);
    const repaintFolds = () => advanced.querySelectorAll("details.ccu-fold").forEach((d) => d.paint && d.paint());
    repaintFolds();
    form.addEventListener("input", () => { raw = { ...raw, ...readAll(form) }; repaintFolds(); });
    form.append(el("div", { class: "ccu-note", text: creating ? "Kênh được tạo cho máy này. Một GPM Profile chỉ dùng cho một kênh hoặc một mẻ." : "Cấu hình kênh chỉ sửa trong app; web chỉ để theo dõi." }));

    const msg = el("div", { class: "ccu-msg", role: "alert", "aria-live": "polite" });
    const save = el("button", { class: "btn btn-primary", type: "button", id: "ccu-save", text: creating ? "Tạo kênh" : "Lưu thay đổi", onclick: () => form.requestSubmit() });
    const delBtn = !creating && !st.offline ? el("button", { class: "btn btn-secondary", type: "button", id: "ccu-delete", text: "Xóa kênh", onclick: async () => { const r = await removeChannel(c); if (r && !r.ok && !r.canceled) { msg.className = "ccu-msg err"; msg.textContent = r.error || "Không xóa được"; } } }) : null;
    const cloneBtn = !creating && !st.offline ? el("button", { class: "btn btn-secondary", type: "button", id: "ccu-clone", text: "Nhân bản", title: "Tạo ngay bản sao y hệt (tên <tên>_clone), rồi mở ra để sửa", onclick: () => openClone(c, cloneBtn, msg) }) : null;
    if (st.offline) { save.disabled = true; save.title = "Mất kết nối tới máy chủ"; }
    foot.append(msg, ...(delBtn ? [delBtn] : []), ...(cloneBtn ? [cloneBtn] : []), el("button", { class: "btn btn-secondary", type: "button", onclick: close, text: "Đóng" }), save);
    m.firstChild.append(foot);
    const rerender = (nc) => render(nc, opts);

    form.addEventListener("change", (e) => {
      if (e.target.dataset && e.target.dataset.k === "renderMode") { raw = { ...raw, ...readAll(form) }; drawMode(); repaintFolds(); const f = $("ccu-renderMode"); if (f) f.focus(); }
      else { raw = { ...raw, ...readAll(form) }; repaintFolds(); }
    });
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (st.offline) return;
      raw = { ...raw, ...readAll(form) };
      const out = typed(schema, raw);
      if (getSamplesFn) out.aiThumbSamples = getSamplesFn(); // mảng ảnh (không đi qua ô chữ)
      // chỉ gửi tham số của kiểu đang chọn (tham số kiểu khác giữ nguyên trên máy chủ); các khóa không sửa được thì bỏ
      const CONCAT_KEYS = ["concatCount", "concatUseThumbs", "concatThumbDuration"];
      const keep = new Set([...schema.coreKeys, ...AI_KEYS, ...CONCAT_KEYS, ...schema.fields.filter((f) => f.section === "mode" && f.modes.includes(mode())).map((f) => f.key)]);
      for (const k of Object.keys(out)) if (!keep.has(k)) delete out[k];
      delete out.name; if (mode() !== "composer") delete out.presetName;
      const newName = (nameInput.value || "").trim().replace(/\s+/g, " ");
      if (!newName) { msg.className = "ccu-msg err"; msg.textContent = "Tên kênh không được để trống."; nameInput.focus(); return; }
      {
        const lim = String(renderLimitInput.value || "").trim();
        if (lim !== "" && !(/^\d+$/.test(lim) && Number(lim) >= 1)) { msg.className = "ccu-msg err"; msg.textContent = "Số video dựng cùng lúc phải là số từ 1 trở lên (hoặc để trống)."; renderLimitInput.focus(); return; }
      }
      if (!creating && newName !== c.name) {
        const ok = await window.appConfirm({
          title: "Đổi tên kênh?",
          message: `Đổi “${c.name}” thành “${newName}”?`,
          detail: "Tên kênh cũng là tên thư mục kênh trên máy. App sẽ đổi tên thư mục và giữ nguyên video, proxy, khóa AI của kênh. Nếu thư mục tên mới đã có sẵn, app không tự gộp dữ liệu.",
          confirmText: "Đổi tên",
        });
        if (!ok) return;
      }
      out.name = newName;
      // Proxy tải: lưu ĐẦY ĐỦ (user/mật khẩu) mã hóa riêng trên máy này; web chỉ nhận địa chỉ scheme://host:port.
      // Không còn ghi vào GPM profile (đó là proxy của trình duyệt upload, khác proxy tải).
      const typedProxy = String(out.proxy || "").trim();
      let ownProxyToSave = null; // null = không đổi; "" = xóa; chuỗi = lưu
      // Đổi so với lúc mở form thì lưu (rỗng = xóa). Mọi dạng đều lưu riêng để TẢI dùng đúng proxy này thay vì proxy của GPM;
      // proxy sai định dạng bị kho từ chối ngay lúc lưu và báo lỗi ở dưới.
      if (typedProxy !== ownProxyLoaded) ownProxyToSave = typedProxy;
      delete out.proxy; // địa chỉ gửi lên web được tính lại bên dưới từ kết quả lưu
      if (!creating) out.version = c.version;
      save.disabled = true; save.textContent = creating ? "Đang tạo…" : "Đang lưu…"; msg.textContent = ""; msg.className = "ccu-msg";
      if (ownProxyToSave !== null) {
        const nm = creating ? out.name : c.name;
        const w = await api().dlProxySet(nm, ownProxyToSave).catch((er) => ({ ok: false, error: er.message }));
        if (!w || !w.ok) { save.disabled = false; save.textContent = creating ? "Tạo kênh" : "Lưu thay đổi"; msg.className = "ccu-msg err"; msg.textContent = "Không lưu được proxy tải: " + ((w && w.error) || "lỗi"); return; }
        out.proxy = w.addr || ""; // chỉ scheme://host:port (rỗng = bỏ proxy, kênh không còn hạn proxy)
        ownProxyLoaded = ownProxyToSave;
      } else if (proxyAutoSelected && typedProxy === proxyAutoFilled) {
        // Vừa chọn GPM profile và chưa sửa proxy: gửi địa chỉ của profile để web tra hạn ngay (user/mật khẩu vẫn ở máy).
        out.proxy = proxyAutoAddr;
      }
      // Lưu khóa AI (nếu có đổi) trước; khóa sai/không lưu được thì dừng và báo ngay, không lưu kênh nửa vời.
      if (saveAiKey) {
        const kr = await saveAiKey();
        if (!kr.ok) { save.disabled = false; save.textContent = creating ? "Tạo kênh" : "Lưu thay đổi"; msg.className = "ccu-msg err"; msg.textContent = kr.error; return; }
      }
      const r = creating
        ? await api().channelsCreate(out).catch((er) => ({ ok: false, error: er.message }))
        : await api().channelsUpdate(c.id, out, c.name).catch((er) => ({ ok: false, error: er.message }));
      if (creating && !(r && r.ok) && ownProxyToSave && api().dlProxyClear) {
        // Chỉ xóa khi tên này CHƯA có kênh nào (trùng tên = kênh khác đang dùng proxy này, không được đụng vào).
        const fresh = await load().catch(() => null);
        if (!(fresh && fresh.ok && st.byName.has(out.name))) await api().dlProxyClear(out.name).catch(() => {});
      }
      // Kênh đã lưu trên máy chủ: giờ mới ghi số dựng cùng lúc theo TÊN CUỐI CÙNG của kênh.
      if (r && r.ok) {
        const renderLimitErr = await saveRenderLimit(r.channel?.name || (creating ? out.name : c.name));
        if (renderLimitErr) note("Kênh đã lưu, nhưng chưa lưu được số video dựng cùng lúc: " + renderLimitErr, { kind: "error" });
      }
      if (r && r.ok && creating) { close(); await load(); listeners.forEach((cb) => { try { cb(r.channel); } catch { /* ignore */ } }); return; }
      if (r && r.ok) {
        const renamedFrom = c.name, renamedTo = r.channel?.name || c.name;
        const wantedRename = !creating && newName !== renamedFrom;
        const didRename = renamedFrom !== renamedTo;
        if (wantedRename && !didRename) {
          // Máy chủ trả 200 nhưng vẫn giữ tên cũ (bản server chưa hỗ trợ đổi tên). Không được báo "đã lưu"
          // như thể đổi tên thành công: nạp lại bản thật và nói rõ lý do.
          save.disabled = false; save.textContent = "Lưu thay đổi";
          msg.className = "ccu-msg err";
          msg.textContent = `Máy chủ chưa đổi tên (vẫn là “${renamedFrom}”). Có thể server chưa chạy bản mới; các thay đổi khác đã lưu.`;
          note("Máy chủ chưa đổi tên kênh — kiểm tra server đã cập nhật chưa.", { kind: "error" });
          const again = await load(); const nc = again.ok && st.byName.get(renamedFrom);
          if (nc) {
            c = nc; rerender(nc);
            const s2 = m.querySelector(".ccu-msg");
            if (s2) { s2.textContent = `Máy chủ chưa đổi tên (vẫn là “${renamedFrom}”). Có thể server chưa chạy bản mới; các thay đổi khác đã lưu.`; s2.className = "ccu-msg err"; }
          }
          return;
        }
        if (didRename) {
          c = r.channel;
          if (st.data && Array.isArray(st.data.channels)) {
            const i = st.data.channels.findIndex((x) => x.id === c.id);
            if (i >= 0) st.data.channels[i] = c; else st.data.channels.push(c);
          }
          st.byName.delete(renamedFrom); st.byName.set(renamedTo, c);
        } else if (r.channel) c = r.channel;
        const warnText = r.local && Array.isArray(r.local.warnings) && r.local.warnings.length ? " · cảnh báo: " + r.local.warnings.join(" ") : "";
        const okText = (didRename ? "Đã đổi tên kênh" : "Đã lưu") + warnText;
        msg.textContent = okText; msg.className = "ccu-msg ok";
        note(didRename ? "Đã đổi tên kênh" : "Đã lưu cấu hình kênh", { kind: "success" });
        listeners.forEach((cb) => { try { cb(r.channel, didRename ? { renamedFrom, renamedTo } : null); } catch { /* ignore */ } });
        // nạp lại để hiện cảnh báo/hạn proxy mới nhất, giữ hộp thoại mở
        const again = await load(); const nc = again.ok && st.byName.get(c.name);
        if (nc) { rerender(nc); const s2 = m.querySelector(".ccu-msg"); if (s2) { s2.textContent = okText; s2.className = "ccu-msg ok"; } }
        return;
      }
      save.disabled = false; save.textContent = creating ? "Tạo kênh" : "Lưu thay đổi";
      msg.className = "ccu-msg err";
      if (r && r.status === 409 && (creating || r.code)) { msg.textContent = r.error || "Trùng tên hoặc GPM Profile"; }
      else if (r && r.status === 409) {
        msg.textContent = "Kênh vừa được sửa ở nơi khác (web hoặc máy khác). Đã nạp lại bản mới, hãy kiểm tra rồi sửa tiếp.";
        const again = await load(); const nc = again.ok && st.byName.get(c.name);
        if (nc) { rerender(nc); const s2 = m.querySelector(".ccu-msg"); if (s2) { s2.textContent = "Kênh vừa được sửa ở nơi khác. Đã nạp lại bản mới."; s2.className = "ccu-msg err"; } }
      } else if (r && r.offline) {
        st.offline = true; msg.textContent = "Mất kết nối tới máy chủ, chưa lưu được. Kiểm tra mạng rồi thử lại."; save.disabled = true;
      } else msg.textContent = (r && r.error) || "Không lưu được";
    });
    // Chỉ tự focus khi mở dạng HỘP THOẠI (tạo kênh -> ô Tên kênh). Ở khung chi tiết bên phải thì không:
    // trước đây bấm vào kênh nào cũng bị nhảy con trỏ + cuộn tới ô "Video mỗi ngày".
    if (!inline) setTimeout(() => { const f = creating ? nameInput : ($("ccu-videosPerDay") || form.querySelector("input,select")); if (f) f.focus({ preventScroll: true }); }, 50);
  }

  // ---------------------------------------------------------------- tạo kênh mới
  // Dùng lại đúng form sửa với một bản ghi rỗng: có thêm ô Tên kênh; Lưu = tạo mới.
  async function openCreate(defaults = {}) {
    const m = ensureModal();
    m.replaceChildren(el("div", { class: "ccu-card" }, head("Thêm kênh"), el("div", { class: "ccu-body", text: "Đang tải…" }))); m.classList.add("active");
    const r = await load();
    if (!r || !r.ok) { m.replaceChildren(el("div", { class: "ccu-card" }, head("Thêm kênh"), el("div", { class: "ccu-body" }, el("p", { class: "ccu-err", text: (r && r.error) || "Không tải được" })), el("div", { class: "ccu-foot" }, el("button", { class: "btn btn-secondary", type: "button", onclick: close, text: "Đóng" })))); return; }
    const blank = { id: 0, name: "", enabled: true, uploadEnabled: true, videosPerDay: 1, renderMode: "topTransparent", videoSource: "download", sourceHandle: "", channelUrl: "", postTimes: "", gpmProfileId: "", proxy: "", monetized: false, presetName: "", params: {}, version: 0, warnings: [], concatCount: 0, concatUseThumbs: false, concatThumbDuration: 3, ...defaults };
    render(blank, { create: true });
  }
  async function removeChannel(c) {
    if (!(await window.appConfirm({ title: "Xóa kênh?", message: "Xóa kênh “" + c.name + "” khỏi hệ thống?", detail: "Danh sách video của kênh cũng bị xóa. Không hoàn tác được.", confirmText: "Xóa kênh" }))) return { ok: false, canceled: true };
    const r = await api().channelsDelete(c.id).catch((e) => ({ ok: false, error: e.message }));
    if (r && r.ok && api().dlProxyClear) await api().dlProxyClear(c.name).catch(() => {}); // dọn proxy tải riêng đã lưu trên máy
    if (r && r.ok && api().renderLimitClear) await api().renderLimitClear(c.name).catch(() => {}); // và số video dựng cùng lúc riêng
    if (r && r.ok) { close(); listeners.forEach((cb) => { try { cb(null); } catch { /* ignore */ } }); }
    return r;
  }

  // ---------------------------------------------------------------- clone kênh
  // Bấm Clone = tạo NGAY bản sao y hệt tên "<tên>_clone" (trùng thì _clone2, _clone3...), rồi mở bản sao để sửa.
  // Bản sao KHÔNG mang GPM Profile, proxy, link kênh (là của riêng từng kênh): chọn lại khi sửa. Logic tạo tên/nội dung ở sheet/channel-clone.cjs.
  async function openClone(c, btn, msg) {
    const CC = window.ChannelClone;
    const say = (text, kind) => { if (msg) { msg.className = "ccu-msg" + (kind ? " " + kind : ""); msg.textContent = text; } };
    if (!CC) { say("Thiếu module clone, hãy khởi động lại app.", "err"); return; }
    const label = btn ? btn.textContent : "";
    if (btn) { btn.disabled = true; btn.textContent = "Đang clone…"; }
    say("");
    try {
      let r = null, name = "";
      for (let attempt = 0; attempt < 2; attempt++) {
        name = CC.cloneName(c.name, Array.from(st.byName.keys()));
        r = await api().channelsCreate(CC.buildCloneBody(c, name)).catch((e) => ({ ok: false, error: e.message }));
        if (r && r.ok) break;
        if (!(r && r.status === 409)) break;
        await load(); // danh sách trong app đã cũ (tên vừa bị người khác dùng): nạp lại rồi thử tên kế tiếp
      }
      if (!r || !r.ok) {
        say((r && r.offline) ? "Mất kết nối tới máy chủ, chưa clone được." : ((r && r.error) || "Không clone được"), "err");
        return;
      }
      await load();
      listeners.forEach((cb) => { try { cb(r.channel); } catch { /* ignore */ } });
      note("Đã clone thành “" + name + "”. Hãy chọn GPM Profile rồi sửa các phần cần đổi.", { kind: "success" });
      await open(name); // mở bản sao để sửa
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = label; }
    }
  }

  // ---------------------------------------------------------------- template mau
  var TEMPLATES = [
    { id: "lofi", name: "Lofi / Nhac nen", desc: "Kenh nhac lofi, nhac khong loi, nhac thu gian", defaults: { renderMode: "topTransparent", videosPerDay: 2, videoSource: "download" } },
    { id: "compilation", name: "Compilation / Tong hop", desc: "Kenh video tong hop, ghep clip", defaults: { renderMode: "topTransparent", videosPerDay: 1, videoSource: "download" } },
    { id: "shorts", name: "Shorts / Video ngan", desc: "Kenh YouTube Shorts doc 9:16", defaults: { renderMode: "topTransparent", videosPerDay: 3, videoSource: "download" } },
    { id: "podcast", name: "Podcast / Giong noi", desc: "Kenh podcast, audio + hinh nen", defaults: { renderMode: "staticImage", videosPerDay: 1, videoSource: "download" } },
    { id: "slideshow", name: "Slideshow / Trinh chieu", desc: "Kenh video tu anh + nhac nen", defaults: { renderMode: "topTransparent", videosPerDay: 1, videoSource: "local" } }
  ];

  async function openTemplates() {
    var m = ensureModal();
    m.classList.add("active");
    var r = await load();
    if (!r || !r.ok) {
      m.replaceChildren(el("div", { class: "ccu-card" }, head("Chon template"), el("div", { class: "ccu-body" }, el("p", { class: "ccu-err", text: (r && r.error) || "Khong tai duoc" })), el("div", { class: "ccu-foot" }, el("button", { class: "btn btn-secondary", type: "button", onclick: close, text: "Dong" }))));
      return;
    }
    var body = el("div", { class: "ccu-body" });
    body.append(el("p", { class: "ccu-help", text: "Chon mot template de tao kenh moi voi cau hinh phu hop. Sau do ban van co the chinh sua cac thong so." }));
    var list = el("div", { class: "ccu-templates" });
    TEMPLATES.forEach(function(t) {
      var item = el("div", { class: "ccu-template-item", "data-id": t.id },
        el("div", { class: "ccu-template-name", text: t.name }),
        el("div", { class: "ccu-template-desc", text: t.desc })
      );
      item.addEventListener("click", function() {
        close();
        setTimeout(function() { openCreate(t.defaults); }, 100);
        note("Da chon template: " + t.name, { kind: "success" });
      });
      list.append(item);
    });
    body.append(list);
    m.replaceChildren(el("div", { class: "ccu-card" }, head("Chon template kenh", "Moi template co cau hinh mac dinh phu hop"), body, el("div", { class: "ccu-foot" }, el("button", { class: "btn btn-secondary", type: "button", onclick: close, text: "Dong" }))));
  }

  // ---------------------------------------------------------------- nhập Excel (xem trước rồi mới ghi)
  async function openImport() {
    const pick = await api().channelsImportPick().catch((e) => ({ ok: false, error: e.message }));
    if (!pick || pick.canceled) return;
    const m = ensureModal(); m.classList.add("active");
    const done = () => { close(); load().then(() => listeners.forEach((cb) => { try { cb(null); } catch { /* ignore */ } })); };
    const fail = (msg) => m.replaceChildren(el("div", { class: "ccu-card" }, head("Nhập từ Excel"), el("div", { class: "ccu-body" }, el("p", { class: "ccu-err", text: msg })), el("div", { class: "ccu-foot" }, el("button", { class: "btn btn-secondary", type: "button", onclick: close, text: "Đóng" }))));
    if (!pick.ok) return fail(pick.error || "Không đọc được file");
    m.replaceChildren(el("div", { class: "ccu-card" }, head("Nhập từ Excel"), el("div", { class: "ccu-body", text: "Đang kiểm tra file…" })));
    const pv = await api().channelsImport(pick.rows, { apply: false }).catch((e) => ({ ok: false, error: e.message }));
    if (!pv || !pv.ok) return fail((pv && pv.error) || "Không kiểm tra được file");
    const plan = pv.plan, sm = plan.summary;
    const body = el("div", { class: "ccu-body" });
    body.append(el("div", { class: "ccu-note", text: pick.file.split(/[\/]/).pop() + ": " + sm.create + " kênh mới, " + sm.update + " cập nhật, " + sm.unchanged + " không đổi, " + sm.skip + " bỏ qua, " + sm.error + " lỗi." }));
    if (plan.sanitized && plan.sanitized.droppedColumns && plan.sanitized.droppedColumns.length) body.append(el("div", { class: "ccu-note warn", text: "Đã bỏ cột chứa tài khoản/mật khẩu: " + plan.sanitized.droppedColumns.join(", ") + " (không bao giờ lưu lên server)." }));
    if (plan.sanitized && plan.sanitized.proxyCredentialsFound) body.append(el("div", { class: "ccu-note warn", text: "Đã cắt user/mật khẩu proxy ở " + plan.sanitized.proxyCredentialsFound + " dòng, chỉ giữ ip:port." }));
    const bad = (plan.items || []).filter((i) => i.action === "error");
    if (bad.length) body.append(el("ul", { class: "ccu-err" }, bad.slice(0, 12).map((i) => el("li", { text: "Dòng " + i.rowNo + " (" + (i.name || "?") + "): " + (i.errors || []).join("; ") }))));
    const msg = el("div", { class: "ccu-msg", role: "alert" });
    const can = sm.create + sm.update > 0;
    const go = el("button", { class: "btn btn-primary", type: "button", text: can ? "Nhập " + (sm.create + sm.update) + " kênh" : "Không có gì để nhập", disabled: !can });
    go.addEventListener("click", async () => {
      go.disabled = true; go.textContent = "Đang nhập…";
      const r = await api().channelsImport(pick.rows, { apply: true }).catch((e) => ({ ok: false, error: e.message }));
      if (r && r.ok) { done(); return; }
      go.disabled = false; go.textContent = "Thử lại"; msg.className = "ccu-msg err"; msg.textContent = (r && r.error) || "Không nhập được";
    });
    m.replaceChildren(el("div", { class: "ccu-card" }, head("Nhập từ Excel", "Xem trước, chưa ghi gì"), body, el("div", { class: "ccu-foot" }, msg, el("button", { class: "btn btn-secondary", type: "button", onclick: close, text: "Hủy" }), go)));
  }

  // Hạn proxy + "lịch tới ngày" NHẬP TAY: lưu riêng trên máy này (không lên web, chạy cả khi mất mạng), nút Lưu riêng.
  // Ô ngày không có data-k nên không lẫn vào dữ liệu gửi lên web khi bấm "Lưu thay đổi".
  function manualBox(c) {
    const m = c.manual || {};
    const DAY = 86400000;
    // "còn N ngày" / "hết hạn N ngày trước" cho ngày đang chọn, để nhìn là biết ngay
    const left = (ymd) => {
      if (!ymd) return { text: "Chưa nhập", cls: "" };
      const [y, mo, d] = ymd.split("-").map(Number), now = new Date();
      const n = Math.round((new Date(y, mo - 1, d) - new Date(now.getFullYear(), now.getMonth(), now.getDate())) / DAY);
      const date = `${String(d).padStart(2, "0")}/${String(mo).padStart(2, "0")}/${y}`;
      if (n < 0) return { text: `${date} · đã qua ${-n} ngày`, cls: "bad" };
      if (n === 0) return { text: `${date} · hôm nay`, cls: "bad" };
      return { text: `${date} · còn ${n} ngày`, cls: n <= 3 ? "bad" : n <= 7 ? "warn" : "ok" };
    };
    const field = (id, label, value) => {
      const input = el("input", { type: "date", id, value: value || "" });
      const hint = el("div", { class: "ccm-hint" });
      const paint = () => { const l = left(input.value); hint.textContent = l.text; hint.className = "ccm-hint " + l.cls; };
      const clear = el("button", { type: "button", class: "ccm-clear", title: "Xóa ngày này", text: "×" });
      clear.addEventListener("click", () => { input.value = ""; paint(); });
      input.addEventListener("input", paint); paint();
      return { input, node: el("div", { class: "ccm-field" }, el("label", { for: id, text: label }), el("div", { class: "ccm-inwrap" }, input, clear), hint) };
    };
    const px = field("ccu-man-proxy", "Hạn proxy", m.proxyExpiresAt);
    const sc = field("ccu-man-sched", c.monetized ? "Lịch tới ngày (BKT)" : "Lịch tới ngày", m.scheduledUntil);
    const noteInp = el("textarea", { id: "ccu-man-note", rows: "2", maxlength: "300", placeholder: "vd: truyện audio Nhật, làm theo kênh @abc" });
    noteInp.value = m.note || "";
    const noteNode = el("div", { class: "ccm-field ccm-note" }, el("label", { for: "ccu-man-note", text: "Ghi chú (chủ đề, làm theo kênh nào…)" }), noteInp);
    const msg = el("div", { class: "ccm-msg", text: "Hạn proxy nhập tay thay số tra tự động · “Lịch tới” lấy ngày xa hơn giữa số nhập tay và số app tự ghi." });
    const btn = el("button", { type: "button", class: "btn btn-primary ccm-save", text: "Lưu" });
    btn.addEventListener("click", async () => {
      if (!api() || !api().channelsManualSet) { msg.textContent = "Phiên bản app không hỗ trợ."; return; }
      btn.disabled = true; btn.textContent = "Đang lưu…";
      const r = await api().channelsManualSet(c.id, { proxyExpiresAt: px.input.value, scheduledUntil: sc.input.value, note: noteInp.value }).catch((e) => ({ ok: false, error: e.message }));
      btn.disabled = false; btn.textContent = "Lưu";
      if (r && r.ok) { msg.className = "ccm-msg ok"; msg.textContent = "✓ Đã lưu"; note("Đã lưu ghi chú và ngày nhập tay", { kind: "success" }); }
      else { msg.className = "ccm-msg err"; msg.textContent = "Không lưu được: " + ((r && r.error) || "lỗi"); }
    });
    return el("div", { class: "ccm" + (c.monetized ? " bkt" : "") },
      el("div", { class: "ccm-head" }, el("span", { class: "ccm-title", text: "📌 Theo dõi nhập tay" }), el("span", { class: "ccm-chip", text: "lưu trên máy này" })),
      el("div", { class: "ccm-grid" }, px.node, sc.node),
      noteNode,
      el("div", { class: "ccm-foot" }, msg, btn));
  }

  function proxyLine(c) {
    const d = c.proxyDaysLeft;
    if (d === null || d === undefined) return "Proxy: chưa rõ hạn";
    return d <= 0 ? "Proxy đã hết hạn" : `Proxy còn ${d} ngày`;
  }

  // ---------------------------------------------------------------- tiện ích cho thẻ kênh
  /** Thông tin đã lưu của một kênh (để thẻ hiện ngày hết hạn proxy, số video đã đăng) sau lần tải gần nhất. */
  async function mount(host, name, { refresh = false } = {}) {
    if (refresh || !st.data) { host.replaceChildren(el("div", { class: "cv-empty", text: "Đang tải…" })); const r = await load(); if (!r || !r.ok) { host.replaceChildren(el("div", { class: "cv-empty", text: (r && r.error) || "Không tải được cấu hình kênh" })); return false; } }
    const c = st.byName.get(name);
    if (!c) { host.replaceChildren(el("div", { class: "cv-empty", text: "Không thấy kênh này trên web cho máy này. Có thể đã bị xóa hoặc chuyển máy." })); return false; }
    render(c, { host }); return true;
  }
  window.ChannelConfigUI = {
    open, load, close, mount, openCreate, openImport, openTemplates,
    get: (name) => st.byName.get(name) || null,
    // Tên dễ đọc của một kiểu render (theo danh sách máy chủ gửi); chưa nạp được thì trả chuỗi rỗng.
    modeLabel: (id) => { const m = ((st.data && st.data.schema && st.data.schema.modes) || []).find((x) => x.id === id); return m ? m.label : ""; },
    isOffline: () => st.offline,
    onChange(cb) { listeners.add(cb); return () => listeners.delete(cb); },
    // Nơi khác (Bảng kênh) vừa lưu cấu hình: báo cho các màn hình đang nghe để nạp lại, giống khi lưu ở hộp thoại.
    notify(channel, meta) { listeners.forEach((cb) => { try { cb(channel, meta || null); } catch { /* ignore */ } }); },
    proxyLine,
  };
})();
