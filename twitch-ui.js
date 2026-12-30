/**
 * Tab "Twitch" — quét kênh đang live, đọc phần About tìm link YouTube, rồi tải các buổi live cũ về:
 * mp4, bỏ tiếng, cắt thành từng phần. Mọi việc chạy ở tiến trình chính (ipc/twitch.js); tab này chỉ đặt điều kiện và theo dõi.
 * Pattern: window.TwitchUI.mount(root) -> { reload() }. Không innerHTML với dữ liệu ngoài.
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
  const pad = (n) => String(n).padStart(2, "0");
  const fmtTime = (ms) => { const d = new Date(ms); return pad(d.getHours()) + ":" + pad(d.getMinutes()) + ":" + pad(d.getSeconds()); };
  const fmtLen = (sec) => { const m = Math.round(sec / 60); return m >= 60 ? Math.floor(m / 60) + " giờ " + pad(m % 60) : m + " phút"; };
  const logLine = (l) => fmtTime(l.at) + "  " + l.message;

  const st = { root: null, loading: true, error: "", state: null, logs: [], picked: new Set(), boxes: null, proxyDraft: "", proxyOpen: false };

  async function load() {
    st.loading = true; st.error = ""; render();
    const r = await API().twitch.getState().catch((e) => ({ ok: false, error: cleanError(e) }));
    st.loading = false;
    if (r && r.ok) { st.state = r.state; st.logs = r.logs || []; pickAll(); } else st.error = (r && r.error) || "Không đọc được trạng thái";
    render();
  }
  const pickAll = () => { st.picked = new Set(((st.state && st.state.channels) || []).map((c) => c.login)); };

  async function saveSettings(patch) {
    const r = await API().twitch.saveSettings(patch).catch((e) => ({ ok: false, error: cleanError(e) }));
    if (r && r.ok) st.state = r.state; else toast((r && r.error) || "Không lưu được", "error");
    renderSettings(); renderResults();
  }
  async function act(fn) {
    const r = await fn().catch((e) => ({ ok: false, error: cleanError(e) }));
    if (r && r.ok) { if (r.state) st.state = r.state; } else toast((r && r.error) || "Không làm được", "error");
    renderSettings(); renderResults();
  }
  async function chooseFolder() {
    const dir = await API().selectFolder().catch(() => null);
    if (dir) saveSettings({ outputDir: dir });
  }

  // ------------------------------------------------------------------ 1. Điều kiện + cài đặt tải
  function renderSettings() {
    const box = st.boxes.settings; box.replaceChildren();
    const s = st.state && st.state.settings; if (!s) return;
    const busy = !!st.state.busy;
    const field = (label, input, hint) => el("label", { class: "form-group", title: hint || "" }, el("span", { text: label }), input);
    const num = (label, key, hint) => field(label, el("input", { type: "number", min: "0", value: s[key], disabled: busy, onchange: (e) => saveSettings({ [key]: e.target.value }) }), hint);
    const text = (label, key, ph, hint) => field(label, el("input", { type: "text", value: s[key], placeholder: ph, disabled: busy, onchange: (e) => saveSettings({ [key]: e.target.value }) }), hint);
    const select = (label, key, opts, hint, conv) => field(label, el("select", { disabled: busy, onchange: (e) => saveSettings({ [key]: conv ? conv(e.target.value) : e.target.value }) },
      opts.map(([v, t]) => el("option", { value: v, text: t, selected: String(s[key]) === String(v) }))), hint);

    const scan = el("div", { class: "card-section aic-card" }, el("h3", { class: "cv-sec-title", text: "1. Quét kênh" }));
    // Ô danh mục: gõ vài chữ là hiện danh mục gần giống của Twitch kèm số người đang xem, chọn một cái trong danh sách.
    const catList = el("datalist", { id: "twi-cat-list" });
    let catTimer = null, catSeq = 0;
    const suggest = (q) => {
      clearTimeout(catTimer);
      if (q.trim().length < 2) { catList.replaceChildren(); return; }
      catTimer = setTimeout(async () => {
        const seq = ++catSeq;
        const r = await API().twitch.searchCategories(q).catch(() => null);
        if (seq !== catSeq || !r || !r.ok) return;
        catList.replaceChildren(...r.categories.map((c) => el("option", { value: c.name, label: c.viewers ? c.viewers.toLocaleString("vi-VN") + " người đang xem" : "không ai đang live" })));
      }, 300);
    };
    const catInput = el("input", { type: "text", list: "twi-cat-list", value: s.category, placeholder: "vd: Just Chatting (trống = tất cả)", disabled: busy,
      oninput: (e) => suggest(e.target.value), onchange: (e) => saveSettings({ category: e.target.value }) });
    scan.append(el("div", { class: "onb-grid" },
      field("Danh mục / game", [catInput, catList], "Gõ vài chữ rồi chọn trong danh sách gợi ý. Danh mục trên Twitch là tên game hoặc chủ đề bằng tiếng Anh. Để trống thì quét mọi kênh đang live."),
      text("Ngôn ngữ", "language", "vd: en, ja (trống = tất cả)", "Mã ngôn ngữ của buổi live: en, ja, ko, vi…"),
      select("Lấy kênh", "scanSource", [["both", "đang live + không live"], ["live", "chỉ kênh đang live"], ["offline", "chỉ kênh không live"]], "Kênh không live: lấy từ các buổi live cũ được xem nhiều nhất trong danh mục, nên phải điền ô Danh mục. Hai ô số người xem chỉ áp cho kênh đang live."),
      num("Người xem ít nhất", "minViewers", "Chỉ áp cho kênh đang live."),
      num("Người xem nhiều nhất", "maxViewers", "0 = không giới hạn. Chỉ áp cho kênh đang live."),
      num("Xem About tối đa (kênh)", "scanLimit", "Mỗi lần quét đọc phần About của tối đa bấy nhiêu kênh, đông người xem trước."),
      select("Link YouTube trong About", "youtubeFilter", [["none", "chỉ lấy kênh KHÔNG có YouTube"], ["has", "chỉ lấy kênh CÓ YouTube"], ["any", "lấy hết"]])));

    const dl = el("div", { class: "card-section aic-card" }, el("h3", { class: "cv-sec-title", text: "2. Tải video" }));
    dl.append(el("div", { class: "onb-grid" },
      num("Mỗi kênh tải (video)", "vodsPerChannel", "Lấy các buổi live cũ mới nhất của kênh, bỏ qua video đã tải."),
      num("Tổng tối đa mỗi lượt (video)", "maxVideos", "0 = không giới hạn"),
      num("Bỏ video ngắn hơn (phút)", "minVodMinutes", "0 = không bỏ"),
      select("Độ phân giải", "height", [[720, "720p"], [1080, "1080p"], [480, "480p"], [360, "360p"]], "Kênh không có mức này thì lấy mức thấp hơn gần nhất."),
      num("Cắt mỗi phần (phút)", "segmentMinutes", "0 = không cắt, giữ một file"),
      select("Âm thanh", "noAudio", [[true, "bỏ tiếng"], [false, "giữ tiếng"]], "", (v) => v === "true")));
    dl.append(el("div", { class: "onb-addrow" },
      el("label", { class: "form-group twi-dir" }, el("span", { text: "Thư mục lưu (mỗi kênh một thư mục con)" }),
        el("div", { class: "aic-inline" }, el("input", { type: "text", readonly: true, value: s.outputDir, placeholder: "Chưa chọn" }),
          btn("Chọn…", "btn btn-secondary", { disabled: busy, onclick: chooseFolder }),
          s.outputDir ? btn("Mở", "btn btn-secondary", { onclick: () => act(() => API().twitch.openFolder()) }) : null))));
    dl.append(el("p", { class: "hint", text: "Video là các buổi live cũ còn lưu trên Twitch, mới nhất trước; buổi đang live chưa ghi xong thì bỏ qua. Một buổi 6 tiếng ở 720p nặng khoảng 6 đến 9 GB: xem ổ đĩa còn đủ chỗ trước khi tải nhiều. Điểm cắt lệch vài giây so với số phút đã đặt." }));
    box.append(scan, dl, renderProxies(busy));
  }

  async function saveProxies(text) {
    const r = await API().twitch.setProxies(text).catch((e) => ({ ok: false, error: cleanError(e) }));
    if (r && r.ok) { st.state = r.state; st.proxyDraft = ""; st.proxyOpen = false; toast(text.trim() ? "Đã lưu " + r.state.proxies.length + " proxy." : "Đã xóa hết proxy."); }
    else toast((r && r.error) || "Không lưu được proxy", "error");
    renderSettings();
  }
  function renderProxies(busy) {
    const list = (st.state && st.state.proxies) || [];
    const src = st.state.settings.proxySource, poolCount = st.state.poolCount || 0;
    const card = el("div", { class: "card-section aic-card" }, el("h3", { class: "cv-sec-title", text: "Proxy để tải (không bắt buộc)" }));
    card.append(el("label", { class: "form-group twi-src" }, el("span", { text: "Lấy proxy từ" }),
      el("select", { disabled: busy, onchange: (e) => saveSettings({ proxySource: e.target.value }) },
        [["pool", "kho proxy chung (" + poolCount + " cái)"], ["own", "danh sách riêng của tab này (" + list.length + " cái)"], ["none", "không dùng proxy"]]
          .map(([v, t]) => el("option", { value: v, text: t, selected: src === v })))));
    if (src === "pool") {
      card.append(el("p", { class: "aic-status " + (poolCount ? "ok" : "warn"), text: poolCount ? "Xoay vòng " + poolCount + " proxy trong kho chung, mỗi video một proxy." : "Kho proxy chung đang trống: app tải thẳng bằng mạng của máy." }),
        el("div", { class: "aic-inline" }, btn("Mở Kho proxy", "btn btn-secondary", { onclick: () => { if (typeof window.openProxyPool === "function") window.openProxyPool(); else if (typeof window.openSharedSettings === "function") window.openSharedSettings(); } })));
      card.append(el("p", { class: "hint", text: "Một video tải hỏng thì app thử lại với proxy kế tiếp, tối đa 3 lần. Tải nền ở Tạo kênh tự động cũng dùng nguồn này. Bước quét danh sách live vẫn đi thẳng, không qua proxy." }));
      return card;
    }
    if (src === "none") { card.append(el("p", { class: "aic-status", text: "App tải thẳng bằng mạng của máy." })); return card; }
    card.append(el("p", { class: "aic-status " + (list.length ? "ok" : ""), text: list.length
      ? "Đang dùng " + list.length + " proxy, xoay vòng mỗi video: " + list.slice(0, 6).join(", ") + (list.length > 6 ? ", …" : "")
      : "Chưa có proxy: app tải thẳng bằng mạng của máy." }));
    if (st.state && st.state.canEncrypt === false) card.append(el("p", { class: "cv-error", text: "Máy này không mã hóa được dữ liệu nên app không lưu proxy." }));
    if (!st.proxyOpen) card.append(el("div", { class: "aic-inline" },
      btn(list.length ? "Thay danh sách proxy" : "Nhập proxy", "btn btn-secondary", { disabled: busy, onclick: () => { st.proxyOpen = true; renderSettings(); } }),
      list.length ? btn("Xóa hết proxy", "btn btn-secondary", { disabled: busy, onclick: async () => { if (typeof window.appConfirm !== "function" || await window.appConfirm("Xóa hết proxy tải Twitch đã lưu?")) saveProxies(""); } }) : null));
    else card.append(
      el("textarea", { class: "twi-proxies", rows: "5", spellcheck: "false", placeholder: "Mỗi dòng một proxy:\nip:port:user:pass\nhttp://user:pass@ip:port\nsocks5://ip:port",
        oninput: (e) => { st.proxyDraft = e.target.value; } }, st.proxyDraft),
      el("div", { class: "aic-inline" },
        btn("Lưu danh sách này", "btn btn-primary", { onclick: () => { if (st.proxyDraft.trim()) saveProxies(st.proxyDraft); else toast("Chưa dán proxy nào.", "error"); } }),
        btn("Hủy", "btn btn-secondary", { onclick: () => { st.proxyOpen = false; st.proxyDraft = ""; renderSettings(); } })));
    card.append(el("p", { class: "hint", text: "Proxy dùng cho bước tải video (kể cả tải nền ở Tạo kênh tự động). Một video tải hỏng thì app thử lại với proxy kế tiếp, tối đa 3 lần. Danh sách được mã hóa trên máy; lưu xong chỉ còn hiện địa chỉ, không hiện mật khẩu. Bước quét danh sách live vẫn đi thẳng, không qua proxy." }));
    return card;
  }

  // ------------------------------------------------------------------ 3. Kết quả
  function statusLine(s) {
    const p = s.progress;
    if (s.busy === "scan") return ["Đang quét" + (p && p.total ? ": kênh " + p.index + "/" + p.total + " (" + p.login + ")" : "…"), "ok"];
    if (s.busy === "download") return [p ? "Đang tải video " + p.index + "/" + p.total + " của " + p.login + ": " + (p.phase === "cut" ? "đang cắt" : (p.percent || 0) + "%") : "Đang tải…", "ok"];
    if (!s.scannedAt) return ["Chưa quét lần nào. Đặt điều kiện ở trên rồi bấm Quét.", "warn"];
    return ["Lần quét gần nhất: " + new Date(s.scannedAt).toLocaleString("vi-VN") + " · đã tải tổng cộng " + s.downloadedCount + " video.", ""];
  }
  function renderResults() {
    const box = st.boxes.results; box.replaceChildren();
    const s = st.state; if (!s) return;
    const rows = s.channels || [], busy = !!s.busy;
    const chosen = rows.filter((c) => st.picked.has(c.login)).map((c) => c.login);
    const card = el("div", { class: "card-section aic-card" });
    const head = el("div", { class: "cv-results-head" }, el("h3", { class: "cv-sec-title", text: "3. Kết quả (" + rows.length + " kênh)" }));
    const acts = el("div", { class: "cv-results-actions" });
    if (busy) acts.append(btn("Dừng", "btn btn-danger", { onclick: () => act(() => API().twitch.stop()) }));
    else acts.append(
      btn("Quét", "btn btn-secondary", { onclick: () => act(() => API().twitch.scan()) }),
      btn("Tải " + chosen.length + " kênh đã chọn", "btn btn-secondary", { disabled: !chosen.length, onclick: () => act(() => API().twitch.download(chosen)) }),
      btn("Quét rồi tải luôn", "btn btn-primary", { title: "Quét theo điều kiện ở trên rồi tải ngay mọi kênh qua bộ lọc", onclick: () => act(() => API().twitch.runAll()) }));
    head.append(acts); card.append(head);
    const [line, cls] = statusLine(s);
    card.append(el("p", { class: "aic-status " + cls, id: "twi-status", text: line }));

    if (rows.length) {
      const all = el("input", { type: "checkbox", checked: chosen.length === rows.length, disabled: busy, "aria-label": "Chọn tất cả",
        onchange: (e) => { if (e.target.checked) pickAll(); else st.picked = new Set(); renderResults(); } });
      const table = el("table", { class: "cv-table onb-table" }, el("thead", {}, el("tr", {},
        el("th", {}, all), el("th", { text: "Kênh Twitch" }), el("th", { text: "Người xem" }), el("th", { text: "YouTube" }), el("th", { text: "Video cũ" }))));
      const body = el("tbody");
      for (const c of rows) {
        const vods = c.vods || [];
        body.append(el("tr", {},
          el("td", {}, el("input", { type: "checkbox", checked: st.picked.has(c.login), disabled: busy, "aria-label": "Chọn " + c.login,
            onchange: (e) => { if (e.target.checked) st.picked.add(c.login); else st.picked.delete(c.login); renderResults(); } })),
          el("td", {}, el("div", { class: "onb-main", text: c.displayName || c.login }), el("div", { class: "cv-muted", text: "twitch.tv/" + c.login + (c.game ? " · " + c.game : "") + (c.language ? " · " + c.language : "") })),
          el("td", {}, c.offline ? el("span", { class: "cv-muted", text: "không live" }) : Number(c.viewers || 0).toLocaleString("vi-VN")),
          el("td", {}, (c.youtube || []).length ? c.youtube.map((u) => el("div", { class: "twi-yt", text: u.replace(/^https:\/\/www\./, "") })) : el("span", { class: "cv-muted", text: "không có" })),
          el("td", {}, vods.length ? [el("div", { text: vods.length + " video" }), el("div", { class: "cv-muted", text: "mới nhất dài " + fmtLen(vods[0].lengthSeconds) })] : el("span", { class: "cv-muted", text: "không còn video nào" }))));
      }
      table.append(body); card.append(el("div", { class: "cv-table-wrap" }, table));
    }
    card.append(el("pre", { class: "aic-log", id: "twi-log", text: st.logs.map(logLine).join("\n") }));
    box.append(card);
    const logEl = document.getElementById("twi-log"); if (logEl) logEl.scrollTop = logEl.scrollHeight;
  }

  function render() {
    const root = st.root; if (!root) return;
    const wrap = el("div", { class: "aic-wrap" });
    wrap.append(el("div", { class: "cv-head" }, el("h2", { text: "Twitch: tìm kênh và tải video" }),
      el("p", { class: "hint", text: "Thay cho việc mở từng kênh đang live, xem About có YouTube không rồi dán link vào phần mềm tải: app quét, lọc và tải về, bỏ tiếng, cắt từng phần." })));
    if (st.loading) wrap.append(el("p", { class: "cv-muted", text: "Đang tải…" }));
    else {
      st.boxes = { settings: el("div", { class: "aic-wrap" }), results: el("div") };
      if (st.error) wrap.append(el("p", { class: "cv-error", text: st.error }));
      wrap.append(st.boxes.settings, st.boxes.results);
    }
    root.replaceChildren(wrap);
    if (!st.loading && st.state) { renderSettings(); renderResults(); }
  }

  let off = null;
  function hook() {
    const a = API();
    if (off || !a || !a.twitch || !a.twitch.onEvent) return;
    off = a.twitch.onEvent((ev) => {
      if (!ev || !st.state || st.loading || !st.boxes) return;
      if (ev.type === "state") {
        const before = st.state, wasBusy = before.busy, sameRows = before.scannedAt === ev.state.scannedAt;
        st.state = ev.state;
        if (!sameRows) pickAll();
        // Đang chạy mà chỉ đổi tiến độ: sửa dòng trạng thái, không dựng lại cả bảng (khỏi giật).
        const line = document.getElementById("twi-status");
        if (line && wasBusy === ev.state.busy && sameRows && ev.state.busy) { const [t, c] = statusLine(ev.state); line.textContent = t; line.className = "aic-status " + c; }
        else { renderSettings(); renderResults(); }
      } else if (ev.type === "log") {
        st.logs = st.logs.concat(ev.line).slice(-400);
        const box = document.getElementById("twi-log");
        if (box) { box.textContent = st.logs.map(logLine).join("\n"); box.scrollTop = box.scrollHeight; }
      }
    });
  }

  function mount(root) { st.root = root; hook(); load(); return { reload: () => { if (!(st.state && st.state.busy)) load(); } }; }
  window.TwitchUI = { mount };
})();
