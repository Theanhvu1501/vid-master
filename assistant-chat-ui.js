/**
 * Trợ lý AI dạng nổi: nút tròn ở góc phải dưới cửa sổ, bấm vào mở khung chat ngay trên tab đang xem.
 * Khung chat với trợ lý trong app. Trợ lý chạy ở tiến trình chính (assistant/chat.js): đọc tình trạng
 * app bằng công cụ, làm hộ một số thao tác (mỗi thao tác thay đổi dữ liệu hiện hộp xác nhận ở đây), và tư vấn nội dung.
 * Pattern: window.AssistantChatUI.mountFloat() -> { open(), close(), toggle() } (mount(root) vẫn dùng được để nhúng vào một vùng). Chữ do mô hình trả về được dựng bằng DOM, không innerHTML.
 */
(function () {
  "use strict";
  const API = () => window.electronAPI.assistant;

  function el(tag, props, ...kids) {
    const n = document.createElement(tag);
    if (props && typeof props === "object" && !Array.isArray(props)) {
      for (const [k, v] of Object.entries(props)) {
        if (k === "class") n.className = v;
        else if (k === "text") n.textContent = v;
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
  const cleanError = (e) => String((e && (e.message || e.error)) || e || "").replace(/^Error invoking remote method '[^']+': /, "").replace(/^Error: /, "") || "Lỗi không rõ";

  /* ---------- markdown tối giản -> DOM (đậm, mã, tiêu đề, danh sách, bảng, khối mã) ---------- */
  function inline(parent, text) {
    const re = /(\*\*([^*]+)\*\*|`([^`]+)`)/g; let last = 0, m;
    while ((m = re.exec(text))) {
      if (m.index > last) parent.append(text.slice(last, m.index));
      parent.append(el(m[2] !== undefined ? "strong" : "code", { text: m[2] !== undefined ? m[2] : m[3] }));
      last = re.lastIndex;
    }
    if (last < text.length) parent.append(text.slice(last));
  }
  const cells = (line) => line.replace(/^\s*\|/, "").replace(/\|\s*$/, "").split("|").map((c) => c.trim());
  const isRow = (l) => /^\s*\|.*\|\s*$/.test(l);
  function renderMd(box, md) {
    box.textContent = "";
    const lines = String(md).replace(/\r/g, "").split("\n"); let i = 0, list = null, para = [];
    const flush = () => { if (!para.length) return; const p = el("p"); inline(p, para.join(" ")); box.append(p); para = []; };
    while (i < lines.length) {
      const ln = lines[i];
      if (/^```/.test(ln)) {
        flush(); list = null; const code = []; i++;
        while (i < lines.length && !/^```/.test(lines[i])) code.push(lines[i++]);
        i++; box.append(el("pre", null, el("code", { text: code.join("\n") }))); continue;
      }
      if (isRow(ln) && i + 1 < lines.length && /^\s*\|?[\s:|-]+\|?\s*$/.test(lines[i + 1]) && lines[i + 1].includes("-")) {
        flush(); list = null;
        const head = el("tr"); cells(ln).forEach((h) => { const th = el("th"); inline(th, h); head.append(th); });
        const body = el("tbody"); i += 2;
        while (i < lines.length && isRow(lines[i])) { const r = el("tr"); cells(lines[i]).forEach((v) => { const td = el("td"); inline(td, v); r.append(td); }); body.append(r); i++; }
        box.append(el("div", { class: "asc-tablewrap" }, el("table", null, el("thead", null, head), body))); continue;
      }
      const h = /^(#{1,4})\s+(.*)$/.exec(ln);
      if (h) { flush(); list = null; const he = el(h[1].length <= 2 ? "h3" : "h4"); inline(he, h[2]); box.append(he); i++; continue; }
      const li = /^\s*([-*•]|\d+[.)])\s+(.*)$/.exec(ln);
      if (li) {
        flush(); const tag = /\d/.test(li[1]) ? "OL" : "UL";
        if (!list || list.tagName !== tag) { list = el(tag.toLowerCase()); box.append(list); }
        const item = el("li"); inline(item, li[2]); list.append(item); i++; continue;
      }
      if (!ln.trim()) { flush(); list = null; i++; continue; }
      list = null; para.push(ln.trim()); i++;
    }
    flush();
  }

  const SUGGEST = [
    "Hàng đợi tạo kênh đang tới đâu rồi, có tài khoản nào lỗi không?",
    "Proxy nào sắp hết hạn hoặc đã chết?",
    "Tình hình các kênh 7 ngày qua thế nào?",
    "Gợi ý 10 tiêu đề video theo ngách của các kênh đối thủ tôi đang theo dõi",
  ];

  const st = { root: null, thread: null, scroller: null, input: null, sendBtn: null, source: null, welcome: null, busy: false, seq: 0, cur: null, mounted: false, float: null, images: [], attach: null, hint: null };
  const OPEN_KEY = "vm.assistant.open";
  const ICON = "M7.9 20A9 9 0 1 0 4 16.1L2 22Z";
  function svg(paths, size) {
    const NS = "http://www.w3.org/2000/svg", s = document.createElementNS(NS, "svg");
    for (const [k, v] of Object.entries({ viewBox: "0 0 24 24", width: size, height: size, fill: "none", stroke: "currentColor", "stroke-width": "2", "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true" })) s.setAttribute(k, v);
    for (const d of paths) { const p = document.createElementNS(NS, "path"); p.setAttribute("d", d); s.append(p); }
    return s;
  }
  const isOpen = () => !!(st.float && !st.float.panel.hidden);
  /** Mở/đóng khung nổi. Khi đóng mà trợ lý có tin mới thì nút tròn hiện chấm báo. */
  function setOpen(open) {
    const f = st.float; if (!f) return;
    f.panel.hidden = !open; f.fab.hidden = !!open;
    f.fab.setAttribute("aria-expanded", open ? "true" : "false");
    try { localStorage.setItem(OPEN_KEY, open ? "1" : "0"); } catch (_) {}
    if (open) { f.fab.classList.remove("asc-fab-new"); loadSource(); scrollDown(true); setTimeout(() => st.input && st.input.focus(), 40); }
    else f.fab.focus();
  }

  const nearBottom = () => st.scroller.scrollHeight - st.scroller.scrollTop - st.scroller.clientHeight < 140;
  const scrollDown = (force) => { if (force || nearBottom()) st.scroller.scrollTop = st.scroller.scrollHeight; };

  /* ---------- ảnh đính kèm: dán (Ctrl+V), kéo thả, hoặc bấm nút chọn file ---------- */
  const MAX_IMAGES = 4, MAX_SIDE = 1568, KEEP_BYTES = 1200000, IMG_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"];
  const canSend = () => !!st.input.value.trim() || st.images.length > 0;
  let hintTimer = 0;
  function hint(msg) { st.hint.textContent = msg; st.hint.hidden = !msg; clearTimeout(hintTimer); if (msg) hintTimer = setTimeout(() => { st.hint.hidden = true; }, 6000); }
  const readDataUrl = (file) => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result)); r.onerror = () => rej(r.error); r.readAsDataURL(file); });
  /** Ảnh nhỏ giữ nguyên; ảnh lớn (ảnh chụp màn hình 2K/4K) thu về cạnh dài 1568px, nén JPG cho nhẹ và đỡ tốn token. */
  async function prepImage(file) {
    const bmp = await createImageBitmap(file);
    const side = Math.max(bmp.width, bmp.height);
    if (side <= MAX_SIDE && file.size <= KEEP_BYTES && IMG_TYPES.includes(file.type)) { bmp.close(); return readDataUrl(file); }
    const k = Math.min(1, MAX_SIDE / side), c = document.createElement("canvas");
    c.width = Math.max(1, Math.round(bmp.width * k)); c.height = Math.max(1, Math.round(bmp.height * k));
    const g = c.getContext("2d"); g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height); g.drawImage(bmp, 0, 0, c.width, c.height); bmp.close();
    return c.toDataURL("image/jpeg", 0.88);
  }
  async function addFiles(files) {
    const pics = [...files].filter((f) => f && /^image\//.test(f.type));
    if (!pics.length) return false;
    for (const f of pics) {
      if (st.images.length >= MAX_IMAGES) { hint("Mỗi lần gửi tối đa " + MAX_IMAGES + " ảnh."); break; }
      try {
        const url = await prepImage(f), m = /^data:(image\/[a-z+]+);base64,(.+)$/.exec(url);
        if (!m) throw new Error("bad");
        st.images.push({ mediaType: m[1], data: m[2], url });
      } catch (_) { hint("Không đọc được ảnh này (" + (f.name || f.type) + ")."); }
    }
    drawAttach(); return true;
  }
  function drawAttach() {
    st.attach.textContent = ""; st.attach.hidden = !st.images.length;
    st.images.forEach((im, i) => st.attach.append(el("div", { class: "asc-thumb" },
      el("img", { src: im.url, alt: "Ảnh đính kèm " + (i + 1) }),
      el("button", { type: "button", class: "asc-thumb-x", title: "Bỏ ảnh này", "aria-label": "Bỏ ảnh " + (i + 1), text: "×", onclick: () => { st.images.splice(i, 1); drawAttach(); st.input.focus(); } }))));
    if (!st.busy) st.sendBtn.disabled = !canSend();
  }

  function setBusy(b) {
    st.busy = b;
    st.sendBtn.replaceChildren(b ? svg(["M7 7h10v10H7z"], 16) : svg(["M12 19V5", "M5 12l7-7 7 7"], 18));
    st.sendBtn.className = b ? "asc-send asc-send-stop" : "asc-send";
    st.sendBtn.title = b ? "Dừng" : "Gửi (Enter)"; st.sendBtn.setAttribute("aria-label", b ? "Dừng trợ lý" : "Gửi tin nhắn");
    st.sendBtn.disabled = !b && !canSend();
  }

  /** Khối trả lời của trợ lý: gồm nhiều phần nối tiếp (chữ, dòng công cụ, hộp xác nhận, lỗi). */
  function newAnswer(id) {
    const box = el("div", { class: "asc-msg asc-bot" });
    const wait = el("div", { class: "asc-wait" }, el("span", { class: "spinner" }), " Đang nghĩ…");
    box.append(wait);
    st.thread.append(box);
    return { id, box, wait, text: null, md: "", tool: null, confirms: new Map(), raf: 0 };
  }
  function dropWait(a) { if (a.wait) { a.wait.remove(); a.wait = null; } }
  function addText(a, chunk) {
    dropWait(a);
    if (!a.text) { a.text = el("div", { class: "asc-text" }); a.md = ""; a.box.append(a.text); }
    a.md += chunk;
    if (!a.raf) a.raf = requestAnimationFrame(() => { a.raf = 0; const keep = nearBottom(); if (a.text) renderMd(a.text, a.md); if (keep) scrollDown(true); });
  }
  function endText(a) { if (a.raf) { cancelAnimationFrame(a.raf); a.raf = 0; } if (a.text) renderMd(a.text, a.md); a.text = null; a.md = ""; }

  function onEvent(ev) {
    const a = st.cur;
    if (!a || !ev || ev.id !== a.id) return;
    // Khung đang thu gọn: việc cần bạn bấm đồng ý thì tự mở ra (hộp xác nhận có hạn chờ), còn lại chỉ hiện chấm báo.
    if (st.float && !isOpen()) {
      if (ev.type === "confirm") setOpen(true);
      else if (ev.type === "done" || ev.type === "error") st.float.fab.classList.add("asc-fab-new");
    }
    if (ev.type === "text") addText(a, String(ev.text || ""));
    else if (ev.type === "tool") {
      endText(a); dropWait(a);
      a.tool = el("div", { class: "asc-tool" }, el("span", { class: "spinner" }), el("span", { text: String(ev.label || "Đang dùng công cụ") }));
      a.box.append(a.tool);
    } else if (ev.type === "tool_done") {
      if (a.tool) { a.tool.classList.add(ev.ok === false ? "asc-tool-err" : "asc-tool-ok"); a.tool.firstChild.replaceWith(el("span", { class: "asc-mark", text: ev.ok === false ? "✕" : "✓" })); a.tool = null; }
    } else if (ev.type === "confirm") {
      endText(a); dropWait(a);
      const yes = el("button", { type: "button", class: "btn btn-primary", text: "Đồng ý" });
      const no = el("button", { type: "button", class: "btn btn-secondary", text: "Từ chối" });
      const state = el("span", { class: "asc-confirm-state" });
      const card = el("div", { class: "asc-confirm", role: "group", "aria-label": "Trợ lý xin phép thực hiện" },
        el("div", { class: "asc-confirm-title", text: String(ev.title || "") }),
        ev.detail ? el("div", { class: "asc-confirm-detail", text: String(ev.detail) }) : null,
        el("div", { class: "asc-confirm-actions" }, yes, no, state));
      const answer = (ok) => { yes.disabled = no.disabled = true; API().chatConfirm({ cid: ev.cid, ok }).catch(() => {}); };
      yes.addEventListener("click", () => answer(true));
      no.addEventListener("click", () => answer(false));
      a.confirms.set(ev.cid, { card, yes, no, state });
      a.box.append(card);
      scrollDown(true); yes.focus();
    } else if (ev.type === "confirm_done") {
      const c = a.confirms.get(ev.cid);
      if (c) {
        c.yes.remove(); c.no.remove();
        c.state.textContent = ev.ok ? "Đã đồng ý" : ev.why === "timeout" ? "Hết thời gian chờ, coi như từ chối" : ev.why === "stopped" ? "Đã dừng, không thực hiện" : "Đã từ chối";
        c.card.classList.add(ev.ok ? "asc-confirm-yes" : "asc-confirm-no");
      }
    } else if (ev.type === "notice") {
      endText(a); dropWait(a); a.box.append(el("div", { class: "asc-notice", text: String(ev.text || "") }));
    } else if (ev.type === "error") {
      endText(a); dropWait(a); a.box.append(el("div", { class: "asc-error", role: "alert", text: String(ev.text || "Có lỗi.") }));
    } else if (ev.type === "done") {
      endText(a); dropWait(a);
      if (!a.box.childNodes.length) a.box.append(el("div", { class: "asc-notice", text: "Trợ lý kết thúc mà không trả lời gì. Thử hỏi lại, hoặc đổi mô hình ở Cài đặt chung." }));
      st.cur = null; setBusy(false); if (!st.float || isOpen()) st.input.focus();
    }
    scrollDown(false);
  }

  async function send(text) {
    const t = String(text == null ? st.input.value : text).trim();
    const pics = text == null ? st.images : [];
    if ((!t && !pics.length) || st.busy) return;
    if (st.welcome) { st.welcome.remove(); st.welcome = null; }
    st.thread.append(el("div", { class: "asc-msg asc-user" },
      pics.length ? el("div", { class: "asc-user-pics" }, pics.map((im, i) => el("img", { src: im.url, alt: "Ảnh đã gửi " + (i + 1) }))) : null,
      t ? el("div", { text: t }) : null));
    const images = pics.map((im) => ({ mediaType: im.mediaType, data: im.data }));
    if (text == null) { st.images = []; drawAttach(); }
    st.input.value = ""; autoGrow();
    const id = "m" + (++st.seq) + "-" + Date.now();
    st.cur = newAnswer(id); setBusy(true); scrollDown(true);
    st.input.focus(); // bấm nút Gửi bằng chuột làm mất tiêu điểm (nút bị khoá một nhịp); trả về ô nhập để gõ tiếp và Esc còn dùng được
    const r = await API().chatSend({ id, text: t, images }).catch((e) => ({ ok: false, error: cleanError(e) }));
    if (!r || !r.ok) {
      const a = st.cur; st.cur = null;
      if (a) { dropWait(a); a.box.append(el("div", { class: "asc-error", role: "alert", text: (r && r.error) || "Không gửi được." })); }
      setBusy(false);
    }
  }
  const stop = () => API().stop().catch(() => {});

  async function reset() {
    await API().chatReset().catch(() => {});
    st.cur = null; st.thread.textContent = ""; st.images = []; drawAttach(); setBusy(false);
    st.welcome = welcome(); st.thread.append(st.welcome); st.input.focus();
  }

  function welcome() {
    return el("div", { class: "asc-welcome" },
      el("div", { class: "asc-welcome-title", text: "Hỏi về các kênh của bạn, hoặc nhờ làm hộ" }),
      el("p", { class: "asc-welcome-sub", text: "Trợ lý đọc được kênh, hàng đợi tạo kênh, proxy, đối thủ và trend. Việc gì đổi dữ liệu sẽ hỏi bạn trước." }),
      el("div", { class: "asc-suggest-label", text: "Thử hỏi" }),
      el("div", { class: "asc-suggest" }, SUGGEST.map((s) => el("button", { type: "button", class: "asc-chip", onclick: () => send(s) }, el("span", { text: s }), svg(["M5 12h14", "M13 6l6 6-6 6"], 15)))));
  }

  function autoGrow() { const i = st.input; i.style.height = "auto"; i.style.height = Math.min(180, i.scrollHeight) + "px"; if (!st.busy) st.sendBtn.disabled = !canSend(); }

  async function loadSource() {
    const r = await API().getConfig().catch(() => null);
    const c = r && r.ok && r.config;
    if (!c) { st.source.textContent = ""; return; }
    st.source.textContent = c.ready ? "Nguồn AI: " + (c.name || c.provider) + (c.model && c.model !== "default" ? " · " + c.model : "") : "Nguồn AI chưa cấu hình xong. Mở tab Cài đặt chung để chọn.";
    st.source.classList.toggle("asc-source-bad", !c.ready);
  }

  function build() {
    st.thread = el("div", { class: "asc-thread", "aria-live": "polite" });
    st.scroller = el("div", { class: "asc-scroll" }, st.thread);
    st.input = el("textarea", { class: "asc-input", rows: "1", placeholder: "Hỏi trợ lý…", "aria-label": "Tin nhắn gửi trợ lý" });
    st.sendBtn = el("button", { type: "button", class: "asc-send", title: "Gửi (Enter)", "aria-label": "Gửi tin nhắn", disabled: true }, svg(["M12 19V5", "M5 12l7-7 7 7"], 18));
    st.source = el("span", { class: "asc-source" });
    st.attach = el("div", { class: "asc-attach", hidden: true });
    st.hint = el("div", { class: "asc-hint", role: "status", hidden: true });
    const picker = el("input", { type: "file", accept: IMG_TYPES.join(","), multiple: true, hidden: true });
    picker.addEventListener("change", () => { addFiles(picker.files).then(() => { picker.value = ""; st.input.focus(); }); });
    const attachBtn = el("button", { type: "button", class: "asc-iconbtn asc-attach-btn", title: "Đính kèm ảnh (hoặc dán bằng Ctrl+V, kéo thả vào đây)", "aria-label": "Đính kèm ảnh", onclick: () => picker.click() },
      svg(["M21 15V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2z", "M3 16l5-5 4 4 3-3 6 6", "M15.5 8.5h.01"], 20));
    st.input.addEventListener("paste", (e) => {
      const files = [...((e.clipboardData && e.clipboardData.items) || [])].filter((it) => it.kind === "file" && /^image\//.test(it.type)).map((it) => it.getAsFile()).filter(Boolean);
      if (files.length) { e.preventDefault(); addFiles(files); }
    });
    st.input.addEventListener("input", autoGrow);
    st.input.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); } });
    st.sendBtn.addEventListener("click", () => (st.busy ? stop() : send()));
    st.welcome = welcome(); st.thread.append(st.welcome);
    st.root.textContent = "";
    const acts = st.float
      ? el("div", { class: "asc-head-acts" },
        el("button", { type: "button", class: "asc-iconbtn", title: "Cuộc trò chuyện mới", "aria-label": "Cuộc trò chuyện mới", onclick: reset }, svg(["M12 5v14", "M5 12h14"], 18)),
        el("button", { type: "button", class: "asc-iconbtn", title: "Thu gọn (Esc)", "aria-label": "Thu gọn trợ lý", onclick: () => setOpen(false) }, svg(["M5 12h14"], 18)))
      : el("button", { type: "button", class: "btn btn-secondary", text: "Cuộc trò chuyện mới", onclick: reset });
    const wrap = el("div", { class: "asc-wrap" });
    const hasFiles = (e) => e.dataTransfer && [...(e.dataTransfer.types || [])].includes("Files");
    wrap.addEventListener("dragover", (e) => { if (hasFiles(e)) { e.preventDefault(); wrap.classList.add("asc-drop"); } });
    wrap.addEventListener("dragleave", (e) => { if (!wrap.contains(e.relatedTarget)) wrap.classList.remove("asc-drop"); });
    wrap.addEventListener("drop", (e) => { wrap.classList.remove("asc-drop"); if (!hasFiles(e)) return; e.preventDefault(); addFiles(e.dataTransfer.files).then((ok) => { if (!ok) hint("Chỉ nhận file ảnh (PNG, JPG, WEBP, GIF)."); st.input.focus(); }); });
    st.root.append(wrap);
    wrap.append(
      el("div", { class: "asc-head" },
        el("div", { class: "asc-avatar" }, svg([ICON], 18)),
        el("div", { class: "asc-head-text" }, el("h2", { class: "asc-title", text: "Trợ lý AI" }), st.source),
        acts),
      st.scroller,
      st.attach, st.hint,
      el("div", { class: "asc-composer" }, picker, st.input,
        el("div", { class: "asc-composer-bar" }, attachBtn, el("span", { class: "asc-keys", text: "Enter gửi · Shift+Enter xuống dòng · Ctrl+V dán ảnh" }), st.sendBtn)),
      el("div", { class: "asc-foot", title: "Câu hỏi, ảnh bạn gửi và dữ liệu trợ lý đọc (tên kênh, tình trạng, tiêu đề video) được gửi tới nguồn AI bạn đã chọn.", text: "Chat được gửi tới nguồn AI bạn chọn. Đừng dán mật khẩu, mã 2FA." }));
    API().onChatEvent(onEvent);
  }

  function mount(root) {
    st.root = root;
    if (!st.mounted) { build(); st.mounted = true; }
    loadSource();
    setTimeout(() => st.input && st.input.focus(), 0);
    return { reload: () => { loadSource(); st.input.focus(); } };
  }

  /** Dạng nổi: gắn nút tròn + khung chat vào góc phải dưới của cửa sổ. Gọi một lần lúc app mở. */
  function mountFloat() {
    if (st.float) return st.float.api;
    if (st.mounted) return null;
    const fab = el("button", { type: "button", class: "asc-fab", title: "Hỏi trợ lý AI", "aria-label": "Mở trợ lý AI", "aria-expanded": "false", onclick: () => setOpen(true) }, svg([ICON, "M8 12h.01", "M12 12h.01", "M16 12h.01"], 26), el("span", { class: "asc-fab-dot", "aria-hidden": "true" }));
    const panel = el("div", { class: "asc-panel", role: "dialog", "aria-label": "Trợ lý AI", hidden: true });
    st.float = { fab, panel, api: { open: () => setOpen(true), close: () => setOpen(false), toggle: () => setOpen(!isOpen()), isOpen } };
    st.root = panel; build(); st.mounted = true;
    document.body.append(fab, panel);
    // Bắt ở pha capture của document: phím Esc trong khung chat thu gọn khung, không để trình nghe khác nuốt mất.
    document.addEventListener("keydown", (e) => { if (e.key === "Escape" && isOpen() && panel.contains(document.activeElement)) { e.stopPropagation(); setOpen(false); } }, true);
    let was = false; try { was = localStorage.getItem(OPEN_KEY) === "1"; } catch (_) {}
    if (was) setOpen(true);
    return st.float.api;
  }

  window.AssistantChatUI = { mount, mountFloat, _renderMd: renderMd };
})();
