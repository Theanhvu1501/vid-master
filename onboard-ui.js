/**
 * Tab "Tạo kênh tự động" — dán danh sách tài khoản, bấm Chạy, app làm hết:
 *   tạo profile GPM -> đăng nhập -> tạo kênh -> AI soạn tên/mô tả/tag -> cài đặt kênh -> treo nuôi -> thêm vào Kênh.
 * Mọi việc chạy ở tiến trình chính (ipc/onboard.js), giãn giờ giữa các tài khoản; tab này chỉ nhập và theo dõi.
 *
 * Mật khẩu chỉ đi MỘT chiều: từ ô nhập lên tiến trình chính. Ô nhập bị xóa ngay sau khi thêm; trạng thái gửi
 * xuống không bao giờ có mật khẩu, 2FA hay proxy gốc.
 * Pattern: window.OnboardUI.mount(root) -> { reload() }. Không innerHTML với dữ liệu ngoài.
 */
(function () {
  "use strict";
  const API = () => window.electronAPI;
  const P = () => window.OnboardPlan;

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
  const openShared = () => { if (typeof window.openSharedSettings === "function") window.openSharedSettings(); };
  const pad = (n) => String(n).padStart(2, "0");
  /** Giờ hẹn: hôm nay thì chỉ ghi giờ, khác ngày thì kèm ngày. */
  function fmtWhen(ms) {
    if (!ms) return "";
    const d = new Date(ms), now = new Date();
    const hm = pad(d.getHours()) + ":" + pad(d.getMinutes());
    return d.toDateString() === now.toDateString() ? hm : hm + " ngày " + pad(d.getDate()) + "/" + pad(d.getMonth() + 1);
  }

  const st = {
    root: null, boxes: null, loading: true, error: "",
    state: null, checks: null, channels: [], channelsError: "",
    draft: "", adding: false, addRows: null, busy: false,
  };

  // ------------------------------------------------------------------ tải
  async function load() {
    st.loading = true; renderAll();
    const a = API();
    const [s, c, ch] = await Promise.all([
      a.onboard.getState().catch((e) => ({ ok: false, error: cleanError(e) })),
      a.onboard.check().catch((e) => ({ ok: false, error: cleanError(e) })),
      a.sheet.channelsList().catch((e) => ({ ok: false, error: cleanError(e) })),
    ]);
    if (s && s.ok) { st.state = s.state; st.error = ""; } else st.error = (s && s.error) || "Không đọc được hàng đợi";
    st.checks = c && c.ok ? c.checks : null;
    if (ch && Array.isArray(ch.channels)) { st.channels = ch.channels; st.channelsError = ""; } else { st.channels = []; st.channelsError = (ch && ch.error) || ""; }
    st.loading = false; renderAll();
  }
  /** Gọi một lệnh rồi nhận trạng thái mới. Lỗi thì báo toast. */
  async function act(fn, okMsg) {
    if (st.busy) return null;
    st.busy = true; renderQueue();
    const r = await fn().catch((e) => ({ ok: false, error: cleanError(e) }));
    st.busy = false;
    if (r && r.state) st.state = r.state;
    if (r && r.ok) { if (okMsg) toast(okMsg); } else toast((r && r.error) || "Không làm được", "error");
    renderQueue();
    return r;
  }

  // ------------------------------------------------------------------ kiểm tra trước khi chạy
  function renderChecks() {
    const box = st.boxes.checks; box.replaceChildren();
    const c = st.checks; if (!c) return;
    const item = (ok, text) => el("span", { class: "cv-status " + (ok ? "ok" : "warn"), text: (ok ? "✓ " : "✗ ") + text });
    const items = [
      item(c.gpm.ok, c.gpm.ok ? "GPM Login (" + c.gpm.count + " profile)" : "GPM Login chưa mở hoặc sai địa chỉ " + c.gpm.host),
      item(c.ai.ok, c.ai.ok ? "Nguồn AI: " + c.ai.name : "Nguồn AI: " + (c.ai.error || "chưa cấu hình")),
      item(c.youtube.ok, c.youtube.ok ? "YouTube API key" : "Chưa có YouTube API key"),
    ];
    if (c.art && c.art.wanted) items.push(item(c.art.ok, c.art.ok ? "Kho ảnh (Pexels/Pixabay)" : "Chưa có khóa kho ảnh: kênh mới sẽ không được thay ảnh"));
    if (!c.crypto.ok) items.push(item(false, "Máy này không mã hóa được dữ liệu nên không lưu được mật khẩu"));
    box.append(el("div", { class: "onb-checks" }, items, (!c.gpm.ok || !c.ai.ok || !c.youtube.ok || (c.art && c.art.wanted && !c.art.ok)) ? btn("Mở Cài đặt chung", "btn btn-secondary aic-mini", { onclick: openShared }) : null));
  }
  const ready = () => !!(st.checks && st.checks.gpm.ok && st.checks.ai.ok && st.checks.youtube.ok && st.checks.crypto.ok);

  // ------------------------------------------------------------------ 1. nhập tài khoản
  async function add() {
    const text = st.draft;
    if (!text.trim() || st.adding) return;
    st.adding = true; renderInput();
    const r = await API().onboard.add(text).catch((e) => ({ ok: false, error: cleanError(e) }));
    st.adding = false;
    if (r && r.ok) {
      const bad = (r.rows || []).filter((x) => !x.ok);
      // Giữ lại đúng những dòng lỗi để sửa; dòng đã nhận thì xóa khỏi ô (mật khẩu không nằm lại trên màn hình).
      const badNos = new Set(bad.map((x) => x.lineNo));
      st.draft = text.split(/\r?\n/).filter((_, i) => badNos.has(i + 1)).join("\n");
      st.addRows = bad.length ? bad : null;
      st.state = r.state;
      toast("Đã thêm " + r.added + " tài khoản vào hàng đợi." + (bad.length ? " Còn " + bad.length + " dòng lỗi." : ""));
    } else {
      st.addRows = (r && r.rows) || null;
      toast((r && r.error) || "Không thêm được", "error");
    }
    renderInput(); renderQueue();
  }
  function previewNote() {
    const plan = P(); if (!plan || !st.draft.trim()) return null;
    const existing = ((st.state && st.state.jobs) || []).map((j) => j.email);
    const r = plan.parseInput(st.draft, existing);
    const bad = r.rows.filter((x) => !x.ok), warn = r.rows.filter((x) => x.ok && x.warn);
    const kids = [el("p", { class: "aic-status " + (bad.length ? "warn" : "ok"), text: r.okCount + " dòng hợp lệ" + (bad.length ? ", " + bad.length + " dòng lỗi" : "") })];
    for (const x of bad.slice(0, 8)) kids.push(el("p", { class: "cv-error", text: "Dòng " + x.lineNo + (x.data && x.data.email ? " (" + x.data.email + ")" : "") + ": " + x.error }));
    for (const x of warn.slice(0, 8)) kids.push(el("p", { class: "cv-muted", text: "Dòng " + x.lineNo + " (" + x.data.email + "): " + x.warn }));
    return kids;
  }
  function renderInput() {
    const box = st.boxes.input; box.replaceChildren();
    const card = el("div", { class: "card-section aic-card" }, el("h3", { class: "cv-sec-title", text: "1. Dán danh sách tài khoản" }));
    const note = el("div", { class: "onb-preview" }, previewNote());
    const ta = el("textarea", { class: "onb-input", rows: "6", spellcheck: "false", disabled: st.adding,
      placeholder: "Mỗi dòng một tài khoản:\nemail | mật khẩu | mail khôi phục | 2fa | kênh đối thủ | proxy\n\nVí dụ:\nabc@gmail.com | MatKhau123 | khoiphuc@gmail.com | JBSWY3DPEHPK3PXP | https://www.youtube.com/@kenhdoithu | 1.2.3.4:8080:user:pass",
      oninput: (e) => { st.draft = e.target.value; st.addRows = null; note.replaceChildren(...(previewNote() || [])); } });
    ta.value = st.draft;
    card.append(ta, note,
      el("div", { class: "aic-runbar" }, btn(st.adding ? "Đang thêm…" : "Thêm vào hàng đợi", "btn btn-primary", { disabled: st.adding, onclick: add })),
      el("p", { class: "hint", text: "Mail khôi phục và 2fa có thể để trống (vẫn giữ dấu |). Kênh đối thủ là link dạng youtube.com/@tên-kênh; nhiều tài khoản dùng chung một kênh đối thủ được. Mật khẩu được mã hóa trên máy này và không hiện lại sau khi thêm." }));
    box.append(card);
  }

  // ------------------------------------------------------------------ 2. nhịp chạy
  async function saveSettings(patch) {
    const r = await API().onboard.saveSettings(patch).catch((e) => ({ ok: false, error: cleanError(e) }));
    if (r && r.ok) st.state = r.state; else toast((r && r.error) || "Không lưu được", "error");
    renderSettings(); renderQueue();
  }
  function renderSettings() {
    const box = st.boxes.settings; box.replaceChildren();
    const s = st.state && st.state.settings; if (!s) return;
    const num = (label, key, hint) => el("label", { class: "form-group" }, el("span", { text: label }),
      el("input", { type: "number", min: "0", value: s[key], title: hint || "", onchange: (e) => saveSettings({ [key]: e.target.value }) }));
    const card = el("div", { class: "card-section aic-card" }, el("h3", { class: "cv-sec-title", text: "2. Nhịp chạy" }));
    card.append(el("div", { class: "onb-grid" },
      num("Cách nhau ít nhất (phút)", "gapMinMin"),
      num("Cách nhau nhiều nhất (phút)", "gapMaxMin"),
      num("Tối đa mỗi ngày (tài khoản)", "maxPerDay"),
      num("Treo nuôi sau khi tạo (ngày)", "nurtureDays", "Mỗi ngày một phiên xem video của kênh đối thủ. 0 = không nuôi.")));
    card.append(el("p", { class: "hint", text: "App không tạo đồng loạt: mỗi tài khoản bắt đầu cách tài khoản trước một khoảng ngẫu nhiên trong khoảng trên, và mỗi ngày không quá số đã đặt. Phiên nuôi dùng cài đặt của tab Nuôi kênh (số video, thời gian xem, like)." }));

    card.append(el("div", { class: "onb-addrow" }, ...[
      el("label", { class: "onb-check" },
        el("input", { type: "checkbox", checked: s.channelArt, onchange: async (e) => { await saveSettings({ channelArt: e.target.checked }); const c = await API().onboard.check().catch(() => null); if (c && c.ok) { st.checks = c.checks; renderChecks(); } } }),
        el("span", { text: "Tự tải ảnh đại diện và banner (Pexels / Pixabay) rồi gắn lên kênh. Tìm ảnh theo:" })),
      el("select", { disabled: !s.channelArt, "aria-label": "Tìm ảnh theo", onchange: (e) => saveSettings({ artSource: e.target.value }) },
        ...[["ai", "từ khóa AI đề xuất theo chủ đề"], ["title", "tên kênh mới"], ["custom", "từ khóa tôi tự nhập"]].map(([v, t]) => el("option", { value: v, text: t, selected: s.artSource === v }))),
      s.artSource === "custom" ? el("input", { type: "text", class: "onb-artkw", disabled: !s.channelArt, value: s.artKeyword, maxlength: "200",
        placeholder: "vd: cute cat, puppy, kitten", onchange: (e) => saveSettings({ artKeyword: e.target.value }) }) : null].filter(Boolean)));
    if (s.channelArt && s.artSource === "custom") card.append(el("p", { class: s.artKeyword ? "hint" : "aic-status warn",
      text: s.artKeyword ? "Nhiều từ khóa thì cách nhau bằng dấu phẩy, mỗi kênh lấy ngẫu nhiên một cái. Nên viết tiếng Anh để ra nhiều ảnh." : "Chưa nhập từ khóa: app sẽ tạm dùng từ khóa AI đề xuất." }));
    if (s.channelArt && s.artSource === "title") card.append(el("p", { class: "hint", text: "Tên kênh không ra ảnh (hay gặp với tên tiếng Nhật, tên riêng) thì app tự chuyển sang từ khóa AI đề xuất." }));
    const pool = (st.checks && st.checks.pool) || { total: 0, free: 0 };
    card.append(el("div", { class: "onb-addrow" },
      el("label", { class: "onb-check" },
        el("input", { type: "checkbox", checked: s.poolProxy, onchange: (e) => saveSettings({ poolProxy: e.target.checked }) }),
        el("span", { text: "Dòng không ghi proxy thì lấy một proxy còn trống trong kho proxy chung (còn " + pool.free + "/" + pool.total + ")" })),
      btn("Mở kho proxy", "btn btn-secondary aic-mini", { onclick: () => { if (typeof window.openProxyPool === "function") window.openProxyPool(); else openShared(); } })));
    if (s.poolProxy && !pool.free) card.append(el("p", { class: "aic-status warn", text: "Kho proxy chung không còn proxy trống: tài khoản không ghi proxy sẽ dùng mạng của máy này." }));
    const bgNum = (label, key, hint) => el("label", { class: "form-group onb-bgnum", title: hint || "" }, el("span", { text: label }),
      el("input", { type: "number", min: "1", value: s[key], disabled: !s.autoBackgrounds, onchange: (e) => saveSettings({ [key]: e.target.value }) }));
    card.append(el("div", { class: "onb-addrow" },
      el("label", { class: "onb-check" },
        el("input", { type: "checkbox", checked: s.autoBackgrounds, onchange: (e) => saveSettings({ autoBackgrounds: e.target.checked }) }),
        el("span", { text: "Thêm vào Kênh xong thì tự tải video Twitch làm nền (backgrounds)" })),
      bgNum("Đủ dùng trong (ngày)", "bgDays"),
      bgNum("Một nền dùng cho (video)", "bgVideosPer", "App bốc ngẫu nhiên một file nền cho mỗi video. Số càng nhỏ thì cần càng nhiều file nền, video càng ít trùng nền."),
      bgNum("Tối đa mỗi kênh (file)", "bgMaxFiles", "Mỗi file là một đoạn 1 tiếng, khoảng 1 đến 1,5 GB ở 720p.")));
    if (s.autoBackgrounds) card.append(el("p", { class: "hint", text: "Số file nền = (video mỗi ngày của kênh mẫu × " + s.bgDays + " ngày) ÷ " + s.bgVideosPer + ", không quá " + s.bgMaxFiles + ". Ví dụ kênh 3 video/ngày cần " + Math.min(s.bgMaxFiles, Math.max(1, Math.ceil(3 * s.bgDays / s.bgVideosPer))) + " file. Điều kiện chọn kênh Twitch (danh mục, ngôn ngữ, có YouTube hay không), độ phân giải và proxy lấy ở tab Twitch. Mỗi kênh lấy streamer khác nhau; tải nền chạy riêng, không làm chậm việc tạo kênh." }));
    const tplSel = el("select", { disabled: !s.addToChannels, onchange: (e) => saveSettings({ templateChannelId: e.target.value }) },
      el("option", { value: "", text: "— chọn kênh mẫu —" }),
      st.channels.map((c) => el("option", { value: String(c.id), selected: String(c.id) === String(s.templateChannelId), text: c.name })));
    card.append(el("div", { class: "onb-addrow" },
      el("label", { class: "onb-check" },
        el("input", { type: "checkbox", checked: s.addToChannels, onchange: (e) => saveSettings({ addToChannels: e.target.checked }) }),
        el("span", { text: "Nuôi xong thì thêm vào Kênh và bật đăng hàng ngày" })),
      el("label", { class: "form-group onb-tpl" }, el("span", { text: "Sao cấu hình từ kênh mẫu" }), tplSel)));
    if (s.addToChannels && !s.templateChannelId) card.append(el("p", { class: "aic-status warn", text: "Chưa chọn kênh mẫu: kênh mới cần sao cấu hình render và lịch đăng từ một kênh đang chạy." }));
    if (s.addToChannels && st.channelsError) card.append(el("p", { class: "cv-error", text: "Không đọc được danh sách Kênh: " + st.channelsError }));
    card.append(el("p", { class: "hint", text: "Kênh mới lấy toàn bộ cấu hình của kênh mẫu, chỉ thay profile GPM, link kênh và kênh nguồn (chính là kênh đối thủ của tài khoản đó). Không tick thì mỗi dòng xong sẽ có nút Thêm vào Kênh." }));
    box.append(card);
  }

  // ------------------------------------------------------------------ 3. hàng đợi
  const STATUS_TEXT = { queued: "Chờ tới lượt", running: "Đang chạy", nurturing: "Đang nuôi", done: "Xong", error: "Lỗi" };
  function statusCell(j) {
    const plan = P();
    const kids = [];
    let cls = "onb-badge " + j.status, text = STATUS_TEXT[j.status] || j.status;
    if (j.status === "running" && j.step && plan) text = "Đang " + (plan.STEP_LABEL[j.step] || j.step);
    if (j.status === "queued" && j.startedAt) text = "Chờ làm tiếp";
    kids.push(el("span", { class: cls, text }));
    if (j.status === "nurturing") kids.push(el("div", { class: "cv-muted", text: "đã nuôi " + j.nurtureDone + "/" + j.nurtureTotal + (j.nextNurtureAt ? " · phiên kế " + fmtWhen(j.nextNurtureAt) : "") }));
    if (j.error) kids.push(el("div", { class: "cv-error onb-err", text: j.error }));
    if (j.bgNote) kids.push(el("div", { class: "cv-muted" + (j.bgBusy ? "" : " onb-err"), text: "nền: " + j.bgNote }));
    if (j.artNote) kids.push(el("div", { class: "cv-muted onb-err", text: "ảnh kênh: " + j.artNote }));
    else if (j.artDone) kids.push(el("div", { class: "cv-muted", text: "đã thay ảnh đại diện và banner" }));
    if (j.note && !j.error) kids.push(el("div", { class: "cv-muted", text: j.note }));
    if (j.status === "done") {
      if (j.appChannelName) kids.push(el("div", { class: "cv-muted", text: "đã vào Kênh: " + j.appChannelName }));
      else if (j.addError) kids.push(el("div", { class: "cv-error onb-err", text: "chưa thêm được vào Kênh: " + j.addError }));
    }
    return kids;
  }
  async function confirmStart() {
    const jobs = (st.state && st.state.jobs) || [];
    const fresh = jobs.filter((j) => j.status === "queued" && !j.startedAt).length;
    if (fresh && typeof window.appConfirm === "function") {
      const s = st.state.settings;
      const ok = await window.appConfirm(
        "App sẽ lần lượt tạo profile GPM, đăng nhập Google và cài đặt kênh cho " + fresh + " tài khoản, mỗi tài khoản cách nhau " + s.gapMinMin + "–" + s.gapMaxMin + " phút, tối đa " + s.maxPerDay + " tài khoản mỗi ngày.\n\n" +
        "Bước tạo kênh YouTube trên tài khoản mới và bước điền YouTube Studio chưa được chạy thử trên tài khoản thật. Lần đầu nên chỉ để 1 tài khoản bỏ đi được trong hàng đợi và ngồi xem.",
        { title: "Chạy hàng đợi", okText: "Chạy" });
      if (!ok) return;
    }
    act(() => API().onboard.start());
  }
  async function removeJob(j) {
    if (typeof window.appConfirm === "function") {
      const made = j.gpmProfileId ? " Profile GPM và kênh YouTube đã tạo vẫn còn nguyên, app chỉ thôi theo dõi." : "";
      const ok = await window.appConfirm("Xóa " + j.email + " khỏi hàng đợi?" + made, { title: "Xóa khỏi hàng đợi", okText: "Xóa" });
      if (!ok) return;
    }
    act(() => API().onboard.remove(j.id));
  }
  function renderQueue() {
    const box = st.boxes.queue; box.replaceChildren();
    const s = st.state; if (!s) return;
    const jobs = s.jobs || [];
    const card = el("div", { class: "card-section aic-card" });
    const head = el("div", { class: "cv-results-head" }, el("h3", { class: "cv-sec-title", text: "3. Hàng đợi (" + jobs.length + " tài khoản)" }));
    const acts = el("div", { class: "cv-results-actions" });
    const pending = jobs.some((j) => j.status === "queued" || j.status === "nurturing");
    if (s.active) acts.append(btn("Tạm dừng", "btn btn-danger", { disabled: st.busy, onclick: () => act(() => API().onboard.pause()) }));
    else acts.append(btn("Chạy", "btn btn-primary", { disabled: st.busy || !pending || !ready(), title: !ready() ? "Còn thiếu cài đặt, xem dòng kiểm tra ở đầu tab" : "", onclick: confirmStart }));
    if (s.active && s.wait && s.wait.reason === "giãn cách giữa hai tài khoản") acts.append(btn("Làm ngay tài khoản kế tiếp", "btn btn-secondary", { disabled: st.busy, onclick: () => act(() => API().onboard.skipWait()) }));
    head.append(acts); card.append(head);

    let line, cls = "aic-status";
    const cur = s.current && jobs.find((j) => j.id === s.current.jobId);
    if (cur) { line = (s.current.kind === "nurture" ? "Đang treo nuôi: " : "Đang làm: ") + cur.email + (s.active ? "" : " (sẽ dừng sau bước này)"); cls += " ok"; }
    else if (!s.active) { line = pending ? "Đang tạm dừng. Bấm Chạy để bắt đầu." : (jobs.length ? "Không còn việc nào cần chạy." : "Hàng đợi trống. Dán tài khoản ở bước 1."); cls += pending ? " warn" : ""; }
    else if (s.wait) { line = "Đang chờ tới " + fmtWhen(s.wait.until) + " (" + s.wait.reason + ")."; cls += " ok"; }
    else { line = "Đang chạy."; cls += " ok"; }
    card.append(el("p", { class: cls, text: line }));

    if (jobs.length) {
      const tbody = el("tbody");
      for (const j of jobs) {
        const a = [];
        const isCur = !!(s.current && s.current.jobId === j.id);
        if (j.status === "error") a.push(btn("Thử lại", "btn btn-secondary aic-mini", { disabled: st.busy, title: "Làm tiếp từ bước bị lỗi", onclick: () => act(() => API().onboard.retry(j.id)) }));
        if (j.status === "nurturing" && !isCur) a.push(btn("Bỏ qua nuôi", "btn btn-secondary aic-mini", { disabled: st.busy, title: "Coi như xong ngay, không nuôi nữa", onclick: () => act(() => API().onboard.finishNow(j.id)) }));
        if (j.appChannelName && !j.bgBusy) a.push(btn("Tải nền", "btn btn-secondary aic-mini", { disabled: st.busy, title: "Tải video Twitch vào thư mục backgrounds của kênh này cho đủ số file đã đặt ở bước 2", onclick: () => act(() => API().onboard.fillBackgrounds(j.id)) }));
        if (j.bgBusy) a.push(btn("Dừng tải nền", "btn btn-secondary aic-mini", { onclick: () => act(() => API().onboard.stopBackgrounds()) }));
        if (j.status === "done" && !j.appChannelName) a.push(btn("Thêm vào Kênh", "btn btn-primary aic-mini", { disabled: st.busy, title: "Sao cấu hình từ kênh mẫu ở bước 2 và bật đăng hàng ngày", onclick: () => act(() => API().onboard.addToChannels(j.id), "Đã thêm vào Kênh.") }));
        if (!isCur) a.push(btn("Xóa", "btn btn-secondary aic-mini", { disabled: st.busy, onclick: () => removeJob(j) }));
        tbody.append(el("tr", null,
          el("td", null, el("div", { class: "onb-main", text: j.email }), j.proxyMasked ? el("div", { class: "cv-muted", text: "proxy " + j.proxyMasked }) : el("div", { class: "cv-muted", text: "không proxy" })),
          el("td", null, el("div", { text: j.competitorTitle || j.competitor })),
          el("td", null, j.title ? el("div", { class: "onb-main", text: j.title }) : el("span", { class: "cv-muted", text: "—" }), j.handle ? el("div", { class: "cv-muted", text: "@" + String(j.handle).replace(/^@/, "") }) : null),
          el("td", null, statusCell(j)),
          el("td", null, el("div", { class: "onb-acts" }, a))));
      }
      card.append(el("div", { class: "cv-table-wrap" }, el("table", { class: "cv-table onb-table" },
        el("thead", null, el("tr", null, ["Tài khoản", "Kênh đối thủ", "Kênh mới", "Trạng thái", ""].map((t) => el("th", { text: t })))), tbody)));
    }
    card.append(el("pre", { class: "aic-log", id: "onb-log", text: (s.logs || []).join("\n") }));
    box.append(card);
    const logEl = document.getElementById("onb-log"); if (logEl) logEl.scrollTop = logEl.scrollHeight;
  }

  // ------------------------------------------------------------------ khung
  function renderAll() {
    const root = st.root; if (!root) return;
    const wrap = el("div", { class: "cv-wrap aic-wrap onb-wrap" });
    wrap.append(el("div", { class: "tab-header cv-toolbar" },
      el("div", { class: "cv-title" }, el("div", null, el("h2", { text: "Tạo kênh tự động" }), el("p", { class: "cv-sub", text: "Dán tài khoản và kênh đối thủ, bấm Chạy: app đăng nhập, tạo kênh, để AI đặt tên, mô tả, tag, rồi treo nuôi. Từng tài khoản chạy cách nhau, không tạo đồng loạt." }))),
      el("div", { class: "cv-toolbar-actions" }, btn("Tải lại", "btn btn-secondary", { disabled: st.loading, onclick: load }))));
    st.boxes = { checks: el("div"), input: el("div"), settings: el("div"), queue: el("div") };
    if (!P()) wrap.append(el("p", { class: "cv-error", text: "Thiếu sheet/onboard-plan.cjs." }));
    else if (st.loading) wrap.append(el("div", { class: "cv-empty" }, el("span", { class: "spinner large" }), el("p", { text: "Đang tải…" })));
    else {
      if (st.error) wrap.append(el("p", { class: "cv-error", text: st.error }));
      wrap.append(st.boxes.checks, st.boxes.input, st.boxes.settings, st.boxes.queue);
    }
    root.replaceChildren(wrap);
    if (!st.loading && P() && st.state) { renderChecks(); renderInput(); renderSettings(); renderQueue(); }
  }

  let off = null;
  function hook() {
    const a = API();
    if (off || !a || !a.onboard || !a.onboard.onEvent) return;
    off = a.onboard.onEvent((ev) => {
      if (!ev || !st.state || st.loading) return;
      if (ev.type === "state") { st.state = ev.state; if (st.boxes) renderQueue(); }
      else if (ev.type === "log") {
        st.state.logs = (st.state.logs || []).concat(ev.line).slice(-400);
        const box = document.getElementById("onb-log");
        if (box) { box.textContent = st.state.logs.join("\n"); box.scrollTop = box.scrollHeight; }
      }
    });
  }

  function mount(root) { st.root = root; hook(); load(); return { reload: () => { if (!st.adding) load(); } }; }
  window.OnboardUI = { mount };
})();
