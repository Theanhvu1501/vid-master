/* Tab "Tạo kênh bằng AI": gán profile GPM cho kênh đối thủ, để AI soạn tên/handle/mô tả/tag, người dùng xem và sửa bảng,
 * rồi app điền vào YouTube Studio và (tùy chọn) thêm kênh vào danh sách Kênh.
 *
 * AI chỉ SOẠN. Chỉ nút "Tạo N kênh" ở cuối tab mới ghi lên YouTube, sau một hộp xác nhận.
 *
 * IIFE, dựng UI bằng DOM + textContent (không innerHTML với dữ liệu ngoài).
 * Pattern giống competitor-ui.js: window.AiChannelUI.mount(root) -> { reload() }.
 * Luật kiểm tra bản soạn dùng chung với tiến trình chính: window.ChannelPlan (assistant/channel-plan.cjs).
 */
(function () {
  "use strict";

  const API = () => window.electronAPI || {};
  const CP = () => window.ChannelPlan;
  const TASK = "automation:create-channel-plan";

  // ------------------------------------------------------------------ DOM helper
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
  const cleanError = (e) => String((e && (e.message || e.error)) || e || "").replace(/^IPC call failed: /, "").replace(/^Error invoking remote method '[^']+': /, "").replace(/^Error: /, "") || "Lỗi không xác định";
  const fmtSubs = (n) => {
    const x = Number(n);
    if (!Number.isFinite(x) || x <= 0) return "";
    if (x >= 1e6) return (x / 1e6).toFixed(1).replace(/\.0$/, "") + "M sub";
    if (x >= 1e3) return (x / 1e3).toFixed(1).replace(/\.0$/, "") + "K sub";
    return x + " sub";
  };
  const gpmHost = () => (document.getElementById("automation-gpm-host")?.value || "").trim() || undefined;

  // ------------------------------------------------------------------ state
  const st = {
    root: null, loading: true,
    cfg: null, cfgError: "", cfgBusy: false,
    profiles: [], gpmGroups: [], gpmError: "", groupFilter: "",
    channels: [], channelsError: "",      // kênh đang quản lý trong app
    competitors: [], scanned: new Set(), competitorError: "",
    addInput: "", adding: false, addNote: "", addError: "",
    compSettings: null,
    pickedCompetitors: [],                // channelId, theo thứ tự tick
    rows: [],                             // mỗi profile đã tick là một dòng
    template: {},                         // competitorId -> id kênh mẫu
    addToChannels: true, enableNow: false,
    generating: false, genNote: "", running: false, runNote: "",
    log: [],
  };
  let offEvent = null, offResult = null, logHooked = false;

  const emptyPlan = () => ({ title: "", handles: ["", "", ""], description: "", videoDescription: "", tags: "" });
  const hasPlan = (r) => !!(r.plan.title || r.plan.handles.some(Boolean) || r.plan.description || r.plan.tags);
  const competitorOf = (id) => st.competitors.find((c) => String(c.channelId) === String(id));
  const competitorLabel = (c) => (c ? (c.title || c.handle || c.channelId) : "(chưa chọn)");
  const channelOfProfile = (pid) => st.channels.find((c) => String(c.gpmProfileId || "") === String(pid));
  const busy = () => st.generating || st.running;

  /** Lỗi của từng dòng theo bộ luật chung; tên/handle không được trùng dòng khác và tên kênh đang có trong app. */
  function rowErrors(row) {
    if (!hasPlan(row)) return [];
    const others = st.rows.filter((r) => r !== row && hasPlan(r));
    const comp = competitorOf(row.competitorId);
    const taken = {
      titles: others.map((r) => r.plan.title).concat(comp ? [comp.title] : []),
      handles: others.flatMap((r) => r.plan.handles).concat(comp ? [comp.handle] : []),
    };
    return CP().validatePlan(row.plan, { taken });
  }
  const readyRows = () => st.rows.filter((r) => hasPlan(r) && r.status !== "ok" && rowErrors(r).length === 0);

  /** Chia lại profile cho các kênh đối thủ đã chọn, theo thứ tự. Dòng người dùng tự đổi đối thủ thì giữ nguyên. */
  function autoAssign() {
    // Dòng chỉnh tay mà kênh đối thủ của nó vừa bị bỏ chọn thì quay về chia tự động.
    for (const r of st.rows) if (r.manual && !st.pickedCompetitors.includes(r.competitorId)) r.manual = false;
    const auto = st.rows.filter((r) => !r.manual);
    const split = CP().splitEvenly(auto.map((r) => r.profileId), st.pickedCompetitors);
    const map = new Map();
    for (const [cid, ids] of Object.entries(split)) for (const id of ids) map.set(id, cid);
    for (const r of auto) r.competitorId = map.get(r.profileId) || "";
  }

  // ------------------------------------------------------------------ tải dữ liệu
  async function load() {
    st.loading = true; render();
    const a = API();
    const [cfg, gpm, chans, comp] = await Promise.all([
      a.assistant.getConfig().catch((e) => ({ ok: false, error: cleanError(e) })),
      a.sheet.gpmListProfilesFull(gpmHost()).catch((e) => ({ ok: false, error: cleanError(e) })),
      a.sheet.channelsList().catch((e) => ({ ok: false, error: cleanError(e) })),
      a.competitor.getState().catch((e) => ({ ok: false, error: cleanError(e) })),
    ]);
    if (cfg && cfg.ok) { st.cfg = cfg.config; st.cfgError = ""; } else st.cfgError = (cfg && cfg.error) || "Không đọc được cấu hình AI";
    if (gpm && gpm.ok) { st.profiles = gpm.profiles || []; st.gpmGroups = gpm.groups || []; st.gpmError = ""; }
    else { st.profiles = []; st.gpmError = (gpm && gpm.error) || "Không kết nối được GPM"; }
    if (chans && Array.isArray(chans.channels)) { st.channels = chans.channels; st.channelsError = ""; }
    else { st.channels = []; st.channelsError = (chans && chans.error) || "Không đọc được danh sách Kênh"; }
    if (comp && comp.ok) {
      st.competitors = comp.channels || [];
      st.compSettings = comp.settings || null;
      st.scanned = new Set((comp.videos || []).map((v) => String(v.channelId)));
      st.competitorError = "";
    } else { st.competitors = []; st.competitorError = (comp && comp.error) || "Không đọc được kênh đối thủ"; }
    // Bỏ những lựa chọn không còn tồn tại (profile bị xóa trong GPM, kênh đối thủ bị gỡ).
    st.rows = st.rows.filter((r) => st.profiles.some((p) => String(p.id) === r.profileId));
    st.pickedCompetitors = st.pickedCompetitors.filter((id) => competitorOf(id));
    autoAssign();
    st.loading = false; render();
  }

  // ------------------------------------------------------------------ nguồn AI
  /** Nguồn AI chỉ nhập ở tab Cài đặt chung; ở đây chỉ báo trạng thái và dẫn sang đó. */
  function renderSource() {
    const box = el("div", { class: "card-section aic-card" }, el("h3", { class: "cv-sec-title", text: "1. Nguồn AI" }));
    const open = btn("Đổi ở Cài đặt chung", "btn btn-secondary aic-mini", { onclick: () => { if (typeof window.openSharedSettings === "function") window.openSharedSettings(); } });
    if (st.cfgError && !st.cfg) { box.append(el("p", { class: "cv-error", text: st.cfgError }), open); return box; }
    const c = st.cfg; if (!c) return box;
    let note, cls = "aic-status";
    if (c.ready) { note = "Sẵn sàng: " + c.name + (c.model && c.model !== "default" ? " · " + c.model : ""); cls += " ok"; }
    else if (c.cli) { note = "Không tìm thấy " + c.cliName + " CLI trên máy này."; cls += " warn"; }
    else { note = "Nguồn AI chưa cấu hình xong (" + c.name + ")."; cls += " warn"; }
    box.append(el("div", { class: "aic-srcline" }, el("p", { class: cls, text: note }), open));
    return box;
  }

  // ------------------------------------------------------------------ chọn profile + kênh đối thủ
  function toggleProfile(p, on) {
    const id = String(p.id);
    if (on) { if (!st.rows.some((r) => r.profileId === id)) st.rows.push({ profileId: id, profileName: p.name || id, competitorId: "", manual: false, plan: emptyPlan(), status: "", message: "", channelId: "", handle: "", added: "", addMsg: "" }); }
    else st.rows = st.rows.filter((r) => r.profileId !== id);
    autoAssign(); render();
  }
  /** Thêm kênh đối thủ ngay tại đây (dùng chung kho với tab Video đối thủ), quét video rồi tick sẵn. */
  async function addCompetitors() {
    const inputs = [...new Set(String(st.addInput || "").split(/[\s,;]+/).map((x) => x.trim()).filter(Boolean))];
    if (!inputs.length || st.adding) return;
    st.adding = true; st.addError = ""; render();
    const a = API(), failed = [], errors = [];
    for (let i = 0; i < inputs.length; i++) {
      st.addNote = "Đang thêm " + (i + 1) + "/" + inputs.length + ": " + inputs[i]; render();
      let res;
      try { res = await a.competitor.addChannel(inputs[i]); } catch (e) { res = { ok: false, error: cleanError(e) }; }
      if (!res || !res.ok || !res.channel) { failed.push(inputs[i]); errors.push(inputs[i] + ": " + ((res && res.error) || "không thêm được")); continue; }
      const id = String(res.channel.channelId);
      st.competitors = res.channels || st.competitors;
      if (!st.pickedCompetitors.includes(id)) st.pickedCompetitors.push(id);
      st.addNote = "Đang quét video của " + competitorLabel(res.channel); render();
      let scan;
      try { scan = await a.competitor.scanChannel(id); } catch (e) { scan = { ok: false, error: cleanError(e) }; }
      if (scan && scan.ok) st.scanned.add(id);
      else errors.push(competitorLabel(res.channel) + ": đã thêm nhưng chưa quét được video (" + ((scan && scan.error) || "lỗi") + ")");
    }
    st.adding = false; st.addNote = ""; st.addInput = failed.join(" "); st.addError = errors.join(" · ");
    autoAssign(); render();
  }

  function toggleCompetitor(c, on) {
    const id = String(c.channelId);
    if (on) { if (!st.pickedCompetitors.includes(id)) st.pickedCompetitors.push(id); }
    else st.pickedCompetitors = st.pickedCompetitors.filter((x) => x !== id);
    autoAssign(); render();
  }

  function renderPick() {
    const box = el("div", { class: "card-section aic-card" }, el("h3", { class: "cv-sec-title", text: "2. Chọn profile và kênh đối thủ" }));
    const cols = el("div", { class: "aic-cols" });

    // --- profile GPM
    const left = el("div", { class: "aic-col" });
    const visible = st.profiles.filter((p) => !st.groupFilter || String(p.groupId) === st.groupFilter);
    const free = visible.filter((p) => !channelOfProfile(p.id));
    const head = el("div", { class: "aic-colhead" }, el("strong", { text: "Profile GPM (" + st.rows.length + " đã chọn)" }));
    if (st.gpmGroups.length) {
      head.append(el("select", { disabled: busy(), onchange: (e) => { st.groupFilter = e.target.value; render(); } },
        el("option", { value: "", text: "Mọi nhóm" }), st.gpmGroups.map((g) => el("option", { value: String(g.id), selected: String(g.id) === st.groupFilter, text: g.name }))));
    }
    head.append(btn("Chọn hết", "btn btn-secondary aic-mini", { disabled: busy() || !free.length, onclick: () => { for (const p of free) if (!st.rows.some((r) => r.profileId === String(p.id))) st.rows.push({ profileId: String(p.id), profileName: p.name || String(p.id), competitorId: "", manual: false, plan: emptyPlan(), status: "", message: "", channelId: "", handle: "", added: "", addMsg: "" }); autoAssign(); render(); } }),
      btn("Bỏ hết", "btn btn-secondary aic-mini", { disabled: busy() || !st.rows.length, onclick: () => { st.rows = []; render(); } }));
    left.append(head);
    if (st.gpmError) left.append(el("p", { class: "cv-error", text: st.gpmError + " — mở GPM Login rồi bấm Tải lại." }));
    else if (!visible.length) left.append(el("p", { class: "cv-muted", text: "Không có profile nào." }));
    else {
      const list = el("div", { class: "aic-list" });
      for (const p of visible) {
        const used = channelOfProfile(p.id), id = String(p.id);
        const on = st.rows.some((r) => r.profileId === id);
        list.append(el("label", { class: "aic-item" + (used ? " used" : "") + (on ? " on" : "") },
          el("input", { type: "checkbox", checked: on, disabled: busy(), onchange: (e) => toggleProfile(p, e.target.checked) }),
          el("span", { class: "aic-item-name", text: p.name || id }),
          used ? el("span", { class: "cv-muted", text: "đã gắn kênh " + used.name }) : null));
      }
      left.append(list, el("p", { class: "hint", text: "Profile phải đã đăng nhập Google và đã có kênh YouTube. Profile đang gắn với một kênh trong app vẫn chọn được, nhưng tên và handle của kênh đó sẽ bị đổi." }));
    }

    // --- kênh đối thủ
    const right = el("div", { class: "aic-col" });
    right.append(el("div", { class: "aic-colhead" }, el("strong", { text: "Kênh đối thủ (" + st.pickedCompetitors.length + " đã chọn)" })));
    if (st.competitorError) right.append(el("p", { class: "cv-error", text: st.competitorError }));
    const hasYtKey = !!(st.compSettings && st.compSettings.hasApiKey);
    if (!st.competitorError && !hasYtKey) {
      right.append(
        el("p", { class: "cv-error", text: "Chưa có YouTube API key nên chưa thêm và quét được kênh đối thủ." }),
        btn("Nhập key ở Cài đặt chung", "btn btn-secondary", { onclick: () => { if (typeof window.openSharedSettings === "function") window.openSharedSettings(); } }));
    }
    if (!st.competitorError && hasYtKey) {
      const inp = el("input", { type: "text", class: "aic-add-input", placeholder: "Dán link kênh đối thủ (youtube.com/@tên-kênh), nhiều link cách nhau bằng dấu cách", value: st.addInput, disabled: busy() || st.adding,
        oninput: (e) => { st.addInput = e.target.value; }, onkeydown: (e) => { if (e.key === "Enter") { e.preventDefault(); addCompetitors(); } } });
      right.append(el("div", { class: "aic-add" }, inp, btn(st.adding ? "Đang thêm…" : "Thêm", "btn btn-secondary", { disabled: busy() || st.adding, onclick: () => addCompetitors() })));
      if (st.addNote) right.append(el("p", { class: "cv-muted", text: st.addNote }));
      if (st.addError) right.append(el("p", { class: "cv-error", text: st.addError }));
    }
    if (st.competitorError) { /* đã báo ở trên */ }
    else if (!st.competitors.length) right.append(el("p", { class: "cv-muted", text: "Chưa có kênh đối thủ nào. Dán link kênh vào ô trên rồi bấm Thêm." }));
    else {
      const list = el("div", { class: "aic-list" });
      for (const c of st.competitors) {
        const id = String(c.channelId), on = st.pickedCompetitors.includes(id);
        const n = st.rows.filter((r) => r.competitorId === id).length;
        list.append(el("label", { class: "aic-item" + (on ? " on" : "") },
          el("input", { type: "checkbox", checked: on, disabled: busy(), onchange: (e) => toggleCompetitor(c, e.target.checked) }),
          el("span", { class: "aic-item-name", text: competitorLabel(c) }),
          el("span", { class: "cv-muted", text: [c.handle, fmtSubs(c.subscriberCount), st.scanned.has(id) ? "" : "chưa quét video"].filter(Boolean).join(" · ") }),
          on ? el("span", { class: "aic-count", text: n + " kênh" }) : null));
      }
      right.append(list, el("p", { class: "hint", text: "Profile được chia đều cho các kênh đối thủ theo thứ tự chọn. Muốn đổi thì chỉnh cột Đối thủ ở bảng bên dưới. Kênh chưa quét video vẫn soạn được nhưng AI chỉ có tên kênh để suy đoán; nên quét ở tab Video đối thủ trước." }));
    }
    cols.append(left, right);
    box.append(cols);
    return box;
  }

  // ------------------------------------------------------------------ AI soạn
  /** Soạn cho các dòng `targets` (mặc định: dòng chưa có nội dung). Các dòng khác giữ nguyên và được coi là "đã dùng". */
  async function generate(targets) {
    if (busy()) return;
    const rows = (targets || st.rows.filter((r) => !hasPlan(r))).filter((r) => r.competitorId && r.status !== "ok");
    if (!rows.length) { toast("Không có dòng nào cần soạn.", "info"); return; }
    const byComp = new Map();
    for (const r of rows) { if (!byComp.has(r.competitorId)) byComp.set(r.competitorId, []); byComp.get(r.competitorId).push(r); }
    const keep = st.rows.filter((r) => !rows.includes(r) && hasPlan(r));
    const opts = {
      groups: [...byComp].map(([competitorId, list]) => ({ competitorId, count: list.length })),
      takenTitles: st.channels.map((c) => c.name).concat(keep.map((r) => r.plan.title)).filter(Boolean),
      takenHandles: keep.flatMap((r) => r.plan.handles).filter(Boolean),
    };
    for (const r of rows) { r.plan = emptyPlan(); r.message = ""; r.status = ""; }
    st.generating = true; st.genNote = "Đang gọi AI…"; render();
    let res;
    try { res = await API().assistant.generatePlans(opts); }
    catch (e) { res = { ok: false, error: cleanError(e) }; }
    st.generating = false; st.genNote = "";
    if (!res || !res.ok) { toast((res && res.error) || "AI không soạn được", "error"); for (const r of rows) r.message = (res && res.error) || ""; render(); return; }
    let okCount = 0;
    for (const g of res.groups || []) {
      const list = byComp.get(g.competitorId) || [];
      if (g.ok) list.forEach((r, i) => { const p = g.plans[i]; if (p) { r.plan = { title: p.title, handles: [p.handles[0] || "", p.handles[1] || "", p.handles[2] || ""], description: p.description, videoDescription: p.videoDescription, tags: p.tags }; okCount++; } });
      else for (const r of list) r.message = g.error || "AI không soạn được";
    }
    toast("Đã soạn xong " + okCount + "/" + rows.length + " kênh.", okCount === rows.length ? "success" : "warning");
    render();
  }

  // ------------------------------------------------------------------ bảng
  const refs = new Map(); // profileId -> { tr, err, inputs }

  function updateValidity() {
    for (const r of st.rows) {
      const ref = refs.get(r.profileId); if (!ref) continue;
      const errs = rowErrors(r);
      ref.tr.classList.toggle("bad", errs.length > 0);
      ref.err.textContent = errs.length ? errs.join(" · ") : (r.status === "" && r.message ? r.message : "");
      ref.err.parentElement.style.display = ref.err.textContent ? "" : "none";
    }
    const go = document.getElementById("aic-run");
    if (go) { const n = readyRows().length; go.textContent = "Tạo " + n + " kênh"; go.disabled = busy() || !n; }
  }

  function statusCell(r) {
    const td = el("td", { class: "aic-st" });
    if (r.status === "running") td.append(el("span", { class: "spinner" }), " đang chạy");
    else if (r.status === "ok") {
      td.append(el("span", { class: "aic-ok", text: "✓ đã đặt xong" }));
      if (r.handle) td.append(el("div", { class: "cv-muted", text: "@" + r.handle }));
      if (r.added === "ok") td.append(el("div", { class: "aic-ok", text: "✓ đã thêm vào Kênh" }));
      else if (r.added === "busy") td.append(el("div", { class: "cv-muted", text: "đang thêm vào Kênh…" }));
      else if (r.added === "error") td.append(el("div", { class: "aic-err", text: "Chưa thêm vào Kênh: " + r.addMsg }), btn("Thử thêm lại", "btn btn-secondary aic-mini", { onclick: () => addToApp(r) }));
    } else if (r.status === "error") td.append(el("span", { class: "aic-err", text: "✗ " + (r.message || "lỗi") }));
    else if (r.status === "skip") td.append(el("span", { class: "cv-muted", text: "bỏ qua: " + (r.message || "") }));
    else td.append(el("span", { class: "cv-muted", text: hasPlan(r) ? "chờ chạy" : "chưa soạn" }));
    return td;
  }

  function renderTable() {
    const box = el("div", { class: "card-section aic-card" });
    const empty = st.rows.filter((r) => !hasPlan(r) && r.competitorId && r.status !== "ok").length;
    const head = el("div", { class: "cv-results-head" }, el("h3", { class: "cv-sec-title", text: "3. Nội dung từng kênh" }));
    const acts = el("div", { class: "cv-results-actions" });
    if (st.generating) acts.append(el("span", { class: "cv-progress" }, el("span", { class: "spinner" }), st.genNote), btn("Dừng", "btn btn-danger", { onclick: () => API().assistant.stop() }));
    else {
      const filled = st.rows.filter((r) => hasPlan(r) && r.status !== "ok").length;
      acts.append(...[
        btn(empty ? "AI soạn nội dung cho " + empty + " kênh" : "AI soạn nội dung", "btn btn-primary", { disabled: busy() || !empty || !(st.cfg && st.cfg.ready), onclick: () => generate() }),
        filled ? btn("Soạn lại tất cả", "btn btn-secondary", { disabled: busy() || !(st.cfg && st.cfg.ready), onclick: async () => {
          const ok = typeof window.appConfirm !== "function" || await window.appConfirm("Bỏ nội dung đang có của " + filled + " kênh (kể cả chỗ bạn đã sửa) và để AI soạn lại?", { title: "Soạn lại tất cả", okText: "Soạn lại" });
          if (ok) generate(st.rows.filter((r) => r.competitorId && r.status !== "ok"));
        } }) : null].filter(Boolean));
    }
    head.append(acts); box.append(head);
    refs.clear();
    if (!st.rows.length) { box.append(el("div", { class: "cv-empty small" }, el("strong", { text: "Chưa chọn profile nào" }), el("p", { text: "Tick profile và kênh đối thủ ở bước 2." }))); return box; }
    if (st.cfg && !st.cfg.ready) box.append(el("p", { class: "cv-dl-note warn", text: "Nguồn AI ở bước 1 chưa sẵn sàng. Bạn vẫn có thể tự gõ nội dung vào bảng." }));

    const L = CP().LIMITS, dis = busy();
    const tbl = el("table", { class: "cv-table aic-table" }, el("thead", null, el("tr", null,
      ["Profile / Đối thủ", "Tên kênh và handle", "Mô tả kênh", "Mô tả video mặc định", "Tag", "Trạng thái"].map((t) => el("th", { text: t })))));
    const body = el("tbody");
    for (const r of st.rows) {
      const locked = dis || r.status === "ok";
      const bind = (get, set) => ({ oninput: (e) => { set(e.target.value); updateValidity(); }, value: get() });
      const comp = el("select", { disabled: locked, onchange: (e) => { r.competitorId = e.target.value; r.manual = true; render(); } },
        el("option", { value: "", text: "(chưa chọn)" }),
        st.pickedCompetitors.map((id) => el("option", { value: id, selected: id === r.competitorId, text: competitorLabel(competitorOf(id)) })));
      const tr = el("tr", { class: "aic-row" },
        el("td", null, el("div", { class: "aic-who" }, el("strong", { text: r.profileName }), comp,
          btn("Soạn lại", "btn btn-secondary aic-mini", { disabled: locked || !r.competitorId || !(st.cfg && st.cfg.ready), title: "Để AI soạn lại riêng kênh này", onclick: () => generate([r]) }))),
        el("td", null, el("div", { class: "aic-name" },
          el("input", Object.assign({ type: "text", maxlength: L.titleMax + 20, placeholder: "Tên kênh", disabled: locked }, bind(() => r.plan.title, (v) => { r.plan.title = v; }))),
          [0, 1, 2].map((i) => el("div", { class: "aic-handle" }, el("span", { text: "@" }),
            el("input", Object.assign({ type: "text", placeholder: i ? "handle dự phòng " + i : "handle ưu tiên", disabled: locked }, bind(() => r.plan.handles[i], (v) => { r.plan.handles[i] = v.replace(/^@+/, ""); }))))))),
        el("td", null, el("textarea", Object.assign({ rows: 5, disabled: locked }, bind(() => r.plan.description, (v) => { r.plan.description = v; })))),
        el("td", null, el("textarea", Object.assign({ rows: 5, disabled: locked }, bind(() => r.plan.videoDescription, (v) => { r.plan.videoDescription = v; })))),
        el("td", null, el("textarea", Object.assign({ rows: 5, disabled: locked }, bind(() => r.plan.tags, (v) => { r.plan.tags = v; })))),
        statusCell(r));
      const err = el("span");
      const errRow = el("tr", { class: "aic-errrow" }, el("td", { colspan: 6 }, err));
      refs.set(r.profileId, { tr, err });
      body.append(tr, errRow);
    }
    tbl.append(body);
    box.append(el("div", { class: "cv-table-wrap" }, tbl));
    return box;
  }

  // ------------------------------------------------------------------ chạy
  async function addToApp(r) {
    const comp = competitorOf(r.competitorId);
    const tpl = st.channels.find((c) => String(c.id) === String(st.template[r.competitorId] || ""));
    if (!tpl) { r.added = "error"; r.addMsg = "chưa chọn kênh mẫu cho " + competitorLabel(comp); render(); return; }
    if (!window.ChannelClone) { r.added = "error"; r.addMsg = "thiếu bộ sao chép kênh"; render(); return; }
    r.added = "busy"; render();
    const name = CP().uniqueName(r.plan.title, st.channels.map((c) => c.name));
    const body = CP().buildChannelBody({ cloneBody: window.ChannelClone.buildCloneBody(tpl, name), name, profileId: r.profileId, channelId: r.channelId, sourceHandle: comp && comp.handle, enable: st.enableNow });
    const res = await API().sheet.channelsCreate(body).catch((e) => ({ ok: false, error: cleanError(e) }));
    if (res && res.ok && res.channel && res.channel.id && API().sheet.channelsManualSet) {
      const h = String((comp && comp.handle) || "").replace(/^@/, "");
      const note = [r.plan.topic, comp ? "Theo kênh: " + (comp.title || "@" + h) + (h && comp.title ? " (@" + h + ")" : "") : ""].filter(Boolean).join(" · ");
      if (note) await API().sheet.channelsManualSet(res.channel.id, { note }).catch(() => null); // ghi chú hỏng không làm hỏng việc thêm kênh
    }
    if (res && res.ok) { r.added = "ok"; r.addMsg = ""; st.channels.push(res.channel && res.channel.name ? res.channel : { id: 0, name, gpmProfileId: r.profileId }); }
    else { r.added = "error"; r.addMsg = (res && res.error) || "server từ chối"; }
    render();
  }

  function onResult(d) {
    const r = st.rows.find((x) => x.profileId === String(d && d.profileId));
    if (!r || !st.running) return;
    r.status = d.status === "ok" ? "ok" : d.status === "skip" ? "skip" : "error";
    r.message = d.message || ""; r.channelId = d.channelId || ""; r.handle = d.handle || "";
    render();
    if (r.status === "ok" && st.addToChannels) addToApp(r);
  }

  async function run() {
    if (busy()) return;
    const rows = readyRows();
    if (!rows.length) return;
    if (st.addToChannels) {
      const missing = [...new Set(rows.map((r) => r.competitorId))].filter((id) => !st.template[id]);
      if (missing.length) { toast("Chưa chọn kênh mẫu cho: " + missing.map((id) => competitorLabel(competitorOf(id))).join(", "), "error"); return; }
    }
    const overwrite = rows.filter((r) => channelOfProfile(r.profileId)).length;
    const detail = "Tên, handle, mô tả, tag và mặc định tải lên của " + rows.length + " kênh thật sẽ bị thay bằng nội dung trong bảng rồi Xuất bản. YouTube giới hạn số lần đổi tên và handle trong 14 ngày, nên hãy chắc là bảng đã đúng."
      + (overwrite ? " Trong đó " + overwrite + " profile đang gắn với kênh đã có trong app." : "")
      + " Luồng điền YouTube Studio này chưa được chạy thử trên Studio thật: nên chạy 1 kênh trước rồi mới chạy cả mẻ.";
    if (typeof window.appConfirm === "function") {
      const ok = await window.appConfirm({ title: "Tạo " + rows.length + " kênh?", message: "App sẽ mở từng profile và sửa kênh YouTube thật.", detail, confirmText: "Tạo " + rows.length + " kênh", danger: true, icon: "⚠️" });
      if (!ok) return;
    }
    st.running = true; st.runNote = "Đang chạy…"; st.log = [];
    for (const r of rows) { r.status = "running"; r.message = ""; r.added = ""; }
    render();
    let res;
    try {
      res = await API().automation.createChannelPlan({ gpmHost: gpmHost(), profiles: rows.map((r) => ({ id: r.profileId, name: r.profileName, label: r.profileName, plan: r.plan })) });
    } catch (e) { res = { success: false, error: cleanError(e) }; }
    st.running = false;
    for (const r of rows) if (r.status === "running") { r.status = "error"; r.message = (res && res.error) || "không có kết quả"; }
    if (res && res.success) { st.runNote = res.message || "Xong"; toast(st.runNote, res.fail ? "warning" : "success"); }
    else { st.runNote = (res && res.error) || "Không chạy được"; toast(st.runNote.split("\n")[0], "error"); }
    render();
  }

  function renderRun() {
    const box = el("div", { class: "card-section aic-card" }, el("h3", { class: "cv-sec-title", text: "4. Tạo kênh" }));
    const dis = busy();
    box.append(el("label", { class: "cv-chk" }, el("input", { type: "checkbox", checked: st.addToChannels, disabled: dis, onchange: (e) => { st.addToChannels = e.target.checked; render(); } }), "Tạo xong thì thêm vào danh sách Kênh của app"));
    if (st.addToChannels) {
      const used = [...new Set(st.rows.map((r) => r.competitorId).filter(Boolean))];
      if (st.channelsError) box.append(el("p", { class: "cv-error", text: st.channelsError }));
      else if (!st.channels.length) box.append(el("p", { class: "cv-dl-note warn", text: "App chưa có kênh nào để làm mẫu. Tạo một kênh ở tab Kênh trước, hoặc bỏ tick ô trên." }));
      else if (used.length) {
        const grid = el("div", { class: "aic-tpl" });
        for (const id of used) {
          grid.append(el("label", { class: "form-group" }, el("span", { text: "Kênh mẫu cho nhóm " + competitorLabel(competitorOf(id)) }),
            el("select", { disabled: dis, onchange: (e) => { st.template[id] = e.target.value; } },
              el("option", { value: "", text: "(chọn kênh mẫu)" }),
              st.channels.filter((c) => c.id).map((c) => el("option", { value: String(c.id), selected: String(c.id) === String(st.template[id] || ""), text: c.name })))));
        }
        box.append(grid, el("p", { class: "hint", text: "Kênh mới chép cách render, lịch đăng, số video mỗi ngày từ kênh mẫu; gắn sẵn profile GPM, link kênh và nguồn video là kênh đối thủ của nhóm." }));
      }
      box.append(el("label", { class: "cv-chk" }, el("input", { type: "checkbox", checked: st.enableNow, disabled: dis, onchange: (e) => { st.enableNow = e.target.checked; } }), "Bật kênh và bật upload luôn (không tick thì kênh mới ở trạng thái tắt để bạn xem lại)"));
    }
    const n = readyRows().length;
    const bar = el("div", { class: "aic-runbar" }, btn("Tạo " + n + " kênh", "btn btn-primary", { id: "aic-run", disabled: dis || !n, onclick: run }));
    if (st.running) bar.append(btn("Dừng", "btn btn-danger", { onclick: () => API().automation.stop() }), el("span", { class: "cv-progress" }, el("span", { class: "spinner" }), st.runNote));
    else if (st.runNote) bar.append(el("span", { class: "cv-muted", text: st.runNote.split("\n")[0] }));
    box.append(bar);
    if (st.runNote.includes("\n") && !st.running) box.append(el("pre", { class: "aic-log", text: st.runNote }));
    if (st.log.length) box.append(el("pre", { class: "aic-log", id: "aic-log", text: st.log.join("\n") }));
    return box;
  }

  // ------------------------------------------------------------------ render
  function render() {
    const root = st.root; if (!root) return;
    const old = root.querySelector(".cv-wrap");
    const scroll = old ? old.scrollTop : 0;
    const wrap = el("div", { class: "cv-wrap aic-wrap" });
    wrap.append(el("div", { class: "tab-header cv-toolbar" },
      el("div", { class: "cv-title" }, el("div", null, el("h2", { text: "Tạo kênh bằng AI" }), el("p", { class: "cv-sub", text: "Đưa kênh đối thủ, AI soạn tên, handle, mô tả, tag cho từng kênh; bạn xem lại rồi app tự điền vào YouTube Studio." }))),
      el("div", { class: "cv-toolbar-actions" }, btn("Tải lại", "btn btn-secondary", { disabled: busy() || st.loading, onclick: load }))));
    if (!CP()) wrap.append(el("p", { class: "cv-error", text: "Thiếu bộ luật kiểm tra (assistant/channel-plan.cjs)." }));
    else if (st.loading) wrap.append(el("div", { class: "cv-empty" }, el("span", { class: "spinner large" }), el("p", { text: "Đang tải…" })));
    else wrap.append(renderSource(), renderPick(), renderTable(), renderRun());
    root.replaceChildren(wrap);
    wrap.scrollTop = scroll;
    if (!st.loading && CP()) updateValidity();
    const logEl = document.getElementById("aic-log"); if (logEl) logEl.scrollTop = logEl.scrollHeight;
  }

  function hook() {
    const a = API();
    if (!offEvent && a.assistant && a.assistant.onEvent) {
      offEvent = a.assistant.onEvent((ev) => {
        if (!st.generating || !ev) return;
        if (ev.type === "group-start") st.genNote = "Đang soạn " + ev.count + " kênh theo " + (ev.title || "kênh đối thủ") + "…";
        else if (ev.type === "tool") st.genNote = "AI " + (ev.label || "đang nộp bản soạn") + "…";
        else return;
        const p = st.root && st.root.querySelector(".cv-results-actions .cv-progress");
        if (p) { p.replaceChildren(el("span", { class: "spinner" }), st.genNote); } else render();
      });
    }
    if (!offResult && a.automation && a.automation.onChannelResult) offResult = a.automation.onChannelResult(onResult);
    if (!logHooked && a.automation && a.automation.onLog) {
      logHooked = true;
      a.automation.onLog((d) => {
        if (!d || d.task !== TASK || !st.running) return;
        st.log.push(String(d.msg)); if (st.log.length > 400) st.log.splice(0, st.log.length - 400);
        const box = document.getElementById("aic-log");
        if (box) { box.textContent = st.log.join("\n"); box.scrollTop = box.scrollHeight; } else render();
      });
    }
  }

  function mount(root) {
    st.root = root;
    hook();
    load();
    return { reload: () => { if (!busy()) load(); } };
  }

  window.AiChannelUI = { mount };
})();
