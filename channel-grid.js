/* Bảng kênh — sửa cấu hình mọi kênh trên MỘT bảng, như Google Sheet ngày trước.
 *
 * - Mỗi dòng một kênh, mỗi cột một thông số. Tên kênh ghim bên trái; bấm "Chi tiết" để mở hộp thoại đầy đủ (proxy, AI, đổi tên…).
 * - Sửa: bấm đúp / Enter / gõ thẳng. Enter lưu ô và xuống dòng, Tab sang phải, Esc bỏ. Ô bật/tắt: bấm hoặc phím cách.
 * - Dán từ Excel/Google Sheet (Ctrl+V) bắt đầu từ ô đang chọn. Chọn nhiều dòng rồi sửa 1 ô + Ctrl+Enter = áp cho cả nhóm.
 * - Thay đổi chưa lên server cho tới khi bấm "Lưu" (Ctrl+S). Ô lỗi báo ngay tại chỗ, còn ô lỗi thì không cho lưu.
 * - Thông số render chỉ sửa được ở kênh đúng kiểu render (ô khác hiện "—").
 *
 * Phần thuần (cột, kiểm tra, gom thay đổi) nằm ở sheet/channel-grid-core.cjs. Mọi chuỗi đi vào DOM qua textContent.
 */
(function () {
  "use strict";
  const G = window.ChannelGridCore;
  const $ = (id) => document.getElementById(id);
  const api = () => window.electronAPI && window.electronAPI.sheet;
  // Kết quả thao tác (lưu / nhân bản / đổi tên / xóa): ngoài thông báo nổi vài giây ở góc phải, còn ghi vào "Log chi tiết"
  // của tab Kênh và giữ ở dòng trạng thái của bảng tới lần sửa sau, để không bị lỡ.
  function swLogNote(m, kind) {
    const log = document.getElementById("sw-log");
    if (!log || !m) return;
    const mark = kind === "error" ? "❌" : kind === "success" ? "✅" : "•";
    log.textContent += `${new Date().toLocaleTimeString()}  ${mark} ${m}\n`;
    log.scrollTop = log.scrollHeight;
  }
  window.swLogNote = swLogNote;
  const toast = (m, kind) => {
    window.appToast && window.appToast(m, { kind });
    if (kind === "success" || kind === "error") { st.lastMsg = { text: m, kind, at: new Date() }; swLogNote(m, kind); paintStatus(); }
  };
  function paintStatus() {
    const s = st.host && st.host.querySelector(".cg-status");
    if (!s || !st.lastMsg || dirtyCount() || errorCount() || st.busy || st.saving) return;
    s.className = "cg-status " + (st.lastMsg.kind === "error" ? "err" : "ok");
    s.textContent = `${st.lastMsg.kind === "error" ? "✕" : "✓"} ${st.lastMsg.text} · ${st.lastMsg.at.toLocaleTimeString()}`;
    s.title = s.textContent;
  }
  const SVG_NS = "http://www.w3.org/2000/svg";

  function el(tag, props = {}, ...kids) {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (k === "class") n.className = v;
      else if (k === "text") n.textContent = v;
      else if (k === "dataset") Object.assign(n.dataset, v);
      else if (k.startsWith("on") && typeof v === "function") n.addEventListener(k.slice(2), v);
      else if (v === true) n.setAttribute(k, "");
      else if (v !== false && v != null) n.setAttribute(k, String(v));
    }
    for (const kid of kids.flat()) if (kid != null && kid !== false) n.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
    return n;
  }
  // Icon nét (cùng bộ Lucide với menu bên trái). paths: mảng thuộc tính d.
  function icon(paths, size = 16) {
    const s = document.createElementNS(SVG_NS, "svg");
    for (const [k, v] of Object.entries({ viewBox: "0 0 24 24", width: size, height: size, fill: "none", stroke: "currentColor", "stroke-width": "2", "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true" })) s.setAttribute(k, v);
    for (const d of paths) { const p = document.createElementNS(SVG_NS, "path"); p.setAttribute("d", d); s.append(p); }
    return s;
  }
  const I = {
    link: ["M10 13a5 5 0 0 0 7.07 0l3-3a5 5 0 0 0-7.07-7.07l-1.5 1.5", "M14 11a5 5 0 0 0-7.07 0l-3 3a5 5 0 0 0 7.07 7.07l1.5-1.5"],
    open: ["M15 3h6v6", "M10 14 21 3", "M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"],
    warn: ["m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3", "M12 9v4", "M12 17h.01"],
    search: ["m21 21-4.34-4.34", "M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16z"],
    undo: ["M3 7v6h6", "M21 17a9 9 0 0 0-9-9 9 9 0 0 0-6 2.3L3 13"],
    save: ["M15.2 3a2 2 0 0 1 1.4.6l3.8 3.8a2 2 0 0 1 .6 1.4V19a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z", "M17 21v-7a1 1 0 0 0-1-1H8a1 1 0 0 0-1 1v7", "M7 3v4a1 1 0 0 0 1 1h7"],
    refresh: ["M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8", "M21 3v5h-5", "M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16", "M8 16H3v5"],
    x: ["M18 6 6 18", "m6 6 12 12"],
    pencil: ["M21.17 6.81a1 1 0 0 0-3.99-3.98L3.84 16.17a2 2 0 0 0-.5.83l-1.32 4.35a.5.5 0 0 0 .62.62l4.35-1.32a2 2 0 0 0 .83-.5z", "m15 5 4 4"],
    trash: ["M3 6h18", "M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6", "M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2", "M10 11v6", "M14 11v6"],
    copy: ["M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2", "M10 8h10a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H10a2 2 0 0 1-2-2V10a2 2 0 0 1 2-2z"],
    help: ["M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z", "M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3", "M12 17h.01"],
  };

  // ---------------------------------------------------------------- trạng thái
  const st = {
    host: null, data: null, offline: false,
    channels: [], schema: null, fm: new Map(),
    edits: new Map(),   // id -> { key: giá trị đã chuẩn hoá }
    errors: new Map(),  // id -> { key: { raw, msg } }
    undo: [],           // [{ id, key, had, value, err }]
    selected: new Set(),
    gpm: null,          // Map id -> { name, group } của GPM (null = chưa lấy được / GPM chưa mở)
    filter: { q: "", mode: "", state: "" },
    groups: loadGroups(),
    view: [], cols: [],
    focus: { r: 0, c: 0 },
    editing: null,      // { r, c, input }
    saving: false,
  };
  function loadGroups() {
    try { const g = JSON.parse(localStorage.getItem("cg_groups") || "null"); if (Array.isArray(g) && g.length) return g; } catch { /* mặc định */ }
    return ["basic", "render"];
  }

  const modeLabel = (id) => { const m = ((st.schema && st.schema.modes) || []).find((x) => x.id === id); return m ? m.label : id || ""; };
  const dirtyCount = () => { let n = 0; for (const e of st.edits.values()) n += Object.keys(e).length; return n; };
  const errorCount = () => { let n = 0; for (const e of st.errors.values()) n += Object.keys(e).length; return n; };
  const chById = (id) => st.channels.find((c) => c.id === id);

  // ---------------------------------------------------------------- tải dữ liệu
  async function reload({ keepEdits = true } = {}) {
    const r = window.ChannelConfigUI ? await window.ChannelConfigUI.load().catch((e) => ({ ok: false, error: e.message })) : { ok: false, error: "Phiên bản app không hỗ trợ" };
    if (!r || !r.ok) { renderMessage((r && r.error) || "Không tải được cấu hình kênh."); return false; }
    st.data = r; st.offline = !!r.offline; st.schema = r.schema; st.channels = r.channels || [];
    st.fm = new Map(((r.schema && r.schema.fields) || []).map((f) => [f.key, f]));
    if (!keepEdits) { st.edits.clear(); st.errors.clear(); st.undo = []; }
    // Bỏ thay đổi của kênh không còn tồn tại
    const ids = new Set(st.channels.map((c) => c.id));
    for (const m of [st.edits, st.errors]) for (const id of [...m.keys()]) if (!ids.has(id)) m.delete(id);
    for (const id of [...st.selected]) if (!ids.has(id)) st.selected.delete(id);
    render();
    return true;
  }

  function renderMessage(text) {
    if (!st.host) return;
    st.host.replaceChildren(el("div", { class: "cg-empty" }, text));
  }

  // ---------------------------------------------------------------- sửa ô
  function setCell(id, key, raw, { record = true } = {}) {
    st.lastMsg = null;
    const c = chById(id), f = st.fm.get(key);
    if (!c || !f || !G.applies(f, c)) return false;
    const e = st.edits.get(id) || {}, er = st.errors.get(id) || {};
    if (record) st.undo.push({ id, key, had: Object.prototype.hasOwnProperty.call(e, key), value: e[key], err: er[key] });
    const p = G.parseCell(f, raw);
    if (p.error) { er[key] = { raw: String(raw ?? ""), msg: p.error }; delete e[key]; }
    else {
      delete er[key];
      if (G.same(p.value, G.rawValue(c, f))) delete e[key]; else e[key] = p.value;
      // Đổi kiểu render: các cột tham số đổi theo, nên vẽ lại cả cột.
    }
    if (Object.keys(e).length) st.edits.set(id, e); else st.edits.delete(id);
    if (Object.keys(er).length) st.errors.set(id, er); else st.errors.delete(id);
    return true;
  }
  // Kiểu render đang hiệu lực của dòng (kể cả khi vừa đổi mà chưa lưu): cột tham số dựa vào đây.
  function effective(c) {
    const e = st.edits.get(c.id);
    return e && e.renderMode ? { ...c, renderMode: e.renderMode } : c;
  }

  function undo() {
    const u = st.undo.pop();
    if (!u) return;
    const e = st.edits.get(u.id) || {}, er = st.errors.get(u.id) || {};
    if (u.had) e[u.key] = u.value; else delete e[u.key];
    if (u.err) er[u.key] = u.err; else delete er[u.key];
    if (Object.keys(e).length) st.edits.set(u.id, e); else st.edits.delete(u.id);
    if (Object.keys(er).length) st.errors.set(u.id, er); else st.errors.delete(u.id);
    refresh([u.id], u.key);
  }

  function discard() {
    st.edits.clear(); st.errors.clear(); st.undo = [];
    render();
  }

  // ---------------------------------------------------------------- lưu
  async function save() {
    if (st.saving || st.offline) return;
    if (errorCount()) { toast("Còn ô bị lỗi (tô đỏ). Sửa hoặc Hoàn tác trước khi lưu.", "error"); focusFirstError(); return; }
    const ups = G.buildUpdates(st.channels, st.edits, st.schema);
    if (!ups.length) { discard(); return; }
    st.saving = true; render();
    let ok = 0; const failed = [];
    for (const u of ups) {
      const r = await api().channelsUpdate(u.id, u.body, u.name).catch((e) => ({ ok: false, error: e.message }));
      if (r && r.ok) { ok++; st.edits.delete(u.id); }
      else failed.push({ name: u.name, error: (r && r.status === 409) ? "kênh vừa được sửa ở nơi khác — đã tải bản mới, kiểm tra rồi Lưu lại" : (r && r.error) || "lỗi" });
    }
    st.saving = false; st.undo = [];
    await reload();
    if (ok) {
      try { window.ChannelConfigUI.notify(null); } catch { /* danh sách sẽ nạp ở lần mở sau */ }
    }
    if (!failed.length) toast(`Đã lưu ${ok} kênh`, "success");
    else toast(`Lưu được ${ok} kênh, ${failed.length} kênh lỗi: ${failed.map((f) => `${f.name} (${f.error})`).join("; ")}`, "error");
  }

  // ---------------------------------------------------------------- nhân bản (clone)
  // Nhân bản các dòng đang chọn (không chọn dòng nào thì nhân bản dòng đang đứng). Dùng đúng logic Clone của khung chi tiết
  // (sheet/channel-clone.cjs): tên <tên>_clone, bản sao KHÔNG mang GPM Profile / proxy / link kênh vì đó là của riêng từng kênh.
  function cloneTargets() {
    if (st.selected.size) return st.channels.filter((c) => st.selected.has(c.id));
    const c = st.view[st.focus.r];
    return c ? [c] : [];
  }
  async function cloneRows(only) {
    const CC = window.ChannelClone, list = Array.isArray(only) ? only : cloneTargets();
    if (!CC || !list.length || st.cloning) return;
    if (dirtyCount() || errorCount()) { toast("Lưu hoặc bỏ các ô đang sửa trước khi nhân bản.", "error"); return; }
    const names = list.map((c) => c.name).join(", ");
    if (window.appConfirm && !(await window.appConfirm({
      title: list.length > 1 ? `Nhân bản ${list.length} kênh?` : "Nhân bản kênh?",
      message: `Tạo bản sao của: ${names}`,
      detail: "Bản sao giữ nguyên lịch đăng, nguồn video, thông số render, AI. Không mang GPM Profile, proxy và link kênh: chọn lại cho bản sao sau.",
      confirmText: "Nhân bản",
    }))) return;
    st.cloning = true; render();
    const taken = st.channels.map((c) => c.name), made = [], failed = [];
    try {
      for (const c of list) {
        const name = CC.cloneName(c.name, taken);
        const r = await window.electronAPI.sheet.channelsCreate(CC.buildCloneBody(c, name)).catch((e) => ({ ok: false, error: e.message }));
        if (r && r.ok) { made.push(name); taken.push(name); } else failed.push(`${c.name} (${(r && r.error) || "lỗi"})`);
      }
    } finally { st.cloning = false; }
    st.selected.clear();
    await reload();
    if (made.length) {
      // chọn sẵn các bản sao để sửa tiếp (chọn GPM Profile…)
      for (const c of st.channels) if (made.includes(c.name)) st.selected.add(c.id);
      render();
      if (window.ChannelConfigUI && window.ChannelConfigUI.notify) window.ChannelConfigUI.notify(null);
    }
    if (!failed.length) toast(`Đã nhân bản: ${made.join(", ")}. Nhớ chọn GPM Profile cho bản sao.`, "success");
    else toast(`Nhân bản được ${made.length}, lỗi ${failed.length}: ${failed.join("; ")}`, "error");
  }

  // ---------------------------------------------------------------- đổi tên / xóa
  // Đổi tên: nháy đúp vào tên kênh (hoặc nút "Đổi tên") → sửa ngay tại ô tên. Lưu NGAY khi Enter (không chờ nút Lưu),
  // đi đúng đường của hộp thoại chi tiết: máy chủ đổi tên, app đổi luôn thư mục / proxy / khóa AI của kênh trên máy.
  function startRename(c) {
    if (!c || st.offline || st.busy) return;
    if (st.edits.has(c.id) || st.errors.has(c.id)) { toast("Kênh này còn ô chưa lưu — Lưu hoặc bỏ trước khi đổi tên.", "error"); return; }
    const cell = st.host.querySelector(`th.cg-name[data-id="${c.id}"]`);
    if (!cell) return;
    const input = el("input", { class: "cg-editor cg-rename", type: "text", maxlength: "60", value: c.name, "aria-label": `Tên mới cho ${c.name}` });
    cell.replaceChildren(input);
    input.focus(); input.select();
    let done = false;
    const finish = async (ok) => {
      if (done) return; done = true;
      const name = input.value.trim().replace(/\s+/g, " ");
      if (!ok || !name || name === c.name) { render(); return; }
      if (/[\\/:*?"<>|]/.test(name)) { toast("Tên kênh không được chứa \\ / : * ? \" < > |", "error"); render(); return; }
      if (window.appConfirm && !(await window.appConfirm({ title: "Đổi tên kênh?", message: `Đổi “${c.name}” thành “${name}”?`,
        detail: "Tên kênh cũng là tên thư mục kênh trên máy. App đổi tên thư mục và giữ nguyên video, proxy, khóa AI của kênh.", confirmText: "Đổi tên" }))) { render(); return; }
      st.busy = "Đang đổi tên…"; render();
      const r = await api().channelsUpdate(c.id, { name, version: c.version }, c.name).catch((e) => ({ ok: false, error: e.message }));
      st.busy = null;
      await reload();
      if (r && r.ok) { toast(`Đã đổi tên thành “${name}”`, "success"); window.ChannelConfigUI && window.ChannelConfigUI.notify && window.ChannelConfigUI.notify(r.channel, { renamedFrom: c.name, renamedTo: name }); }
      else toast(r && r.status === 409 ? ((r && r.error) || "Trùng tên hoặc kênh vừa được sửa ở nơi khác.") : `Không đổi được tên: ${(r && r.error) || "lỗi"}`, "error");
    };
    input.addEventListener("keydown", (ev) => { ev.stopPropagation(); if (ev.key === "Enter") { ev.preventDefault(); finish(true); } else if (ev.key === "Escape") { ev.preventDefault(); finish(false); } });
    input.addEventListener("blur", () => finish(false));
  }
  async function deleteRows(only) {
    const list = Array.isArray(only) ? only : cloneTargets();
    if (!list.length || st.offline || st.busy) return;
    const names = list.map((c) => c.name).join(", ");
    if (!window.appConfirm || !(await window.appConfirm({ title: list.length > 1 ? `Xóa ${list.length} kênh?` : "Xóa kênh?", message: `Xóa khỏi hệ thống: ${names}`,
      detail: "Danh sách video của kênh cũng bị xóa. Không hoàn tác được. Thư mục video trên máy vẫn giữ nguyên.", confirmText: list.length > 1 ? `Xóa ${list.length} kênh` : "Xóa kênh" }))) return;
    st.busy = "Đang xóa…"; render();
    const failed = []; let ok = 0;
    for (const c of list) {
      const r = await api().channelsDelete(c.id).catch((e) => ({ ok: false, error: e.message }));
      if (r && r.ok) { ok++; st.edits.delete(c.id); st.errors.delete(c.id); st.selected.delete(c.id); if (api().dlProxyClear) await api().dlProxyClear(c.name).catch(() => {}); }
      else failed.push(`${c.name} (${(r && r.error) || "lỗi"})`);
    }
    st.busy = null;
    await reload();
    if (ok && window.ChannelConfigUI && window.ChannelConfigUI.notify) window.ChannelConfigUI.notify(null);
    if (!failed.length) toast(`Đã xóa ${ok} kênh`, "success");
    else toast(`Xóa được ${ok}, lỗi ${failed.length}: ${failed.join("; ")}`, "error");
  }

  // ---------------------------------------------------------------- vẽ
  function render() {
    if (!st.host) return;
    if (!st.schema) { renderMessage("Đang tải…"); return; }
    st.view = G.filterChannels(st.channels, st.filter, gpmNameOf);
    st.cols = G.columnsFor(st.schema, { groups: st.groups, channels: st.view.map(effective) });
    st.focus.r = Math.max(0, Math.min(st.focus.r, st.view.length - 1));
    st.focus.c = Math.max(0, Math.min(st.focus.c, st.cols.length - 1));
    const scroller = st.host.querySelector(".cg-scroll");
    const keep = scroller ? { top: scroller.scrollTop, left: scroller.scrollLeft } : null;
    st.host.replaceChildren(toolbar(), table(), footer());
    paintStatus();
    const sc = st.host.querySelector(".cg-scroll");
    if (keep && sc) { sc.scrollTop = keep.top; sc.scrollLeft = keep.left; }
  }

  // Bố cục như Công nợ: thanh thao tác (nút chính + nút chữ) → hàng lọc → dòng tổng → bảng → chân bảng.
  function toolbar() {
    const n = dirtyCount(), ne = errorCount();
    const kbd = (t) => el("kbd", { class: "cn-kbd", text: t });
    const discardBtn = el("button", { type: "button", class: "cn-btn cn-btn-text cn-danger", disabled: !(n || ne) || st.saving, title: "Bỏ mọi thay đổi chưa lưu", onclick: async () => {
      if (window.appConfirm && !(await window.appConfirm({ title: "Bỏ thay đổi?", message: `Bỏ ${n + ne} ô chưa lưu?`, confirmText: "Bỏ thay đổi" }))) return;
      discard();
    } }, icon(I.x), "Bỏ thay đổi");
    const groups = el("div", { class: "cg-groups", role: "group", "aria-label": "Nhóm cột hiện trên bảng" }, el("span", { class: "cg-groups-label", text: "Cột" }),
      G.GROUPS.map((g) => {
        const on = st.groups.includes(g.id);
        return el("button", { type: "button", class: `cg-chip cg-chip-${g.id}` + (on ? " on" : ""), "aria-pressed": on ? "true" : "false", title: on ? "Ẩn nhóm cột này" : "Hiện nhóm cột này", onclick: () => {
          st.groups = on ? st.groups.filter((x) => x !== g.id) : [...st.groups, g.id];
          if (!st.groups.length) st.groups = ["basic"];
          localStorage.setItem("cg_groups", JSON.stringify(st.groups)); render();
        } }, g.label);
      }));
    const status = el("span", { class: "cg-status" + (ne ? " err" : n ? " dirty" : ""), role: "status", "aria-live": "polite" },
      st.offline ? "Mất kết nối máy chủ — chỉ xem" : st.busy ? st.busy : st.saving ? "Đang lưu…" : ne ? `${ne} ô lỗi — sửa ô đỏ trước khi lưu` : n ? `${n} ô chưa lưu` : "Đã lưu hết");
    const bar = el("div", { class: "cn-bar cg-actionbar", role: "toolbar", "aria-label": "Thao tác với bảng" },
      el("button", { type: "button", class: "cn-btn cn-btn-primary", disabled: !(n || ne) || st.saving || st.offline, title: "Lưu lên máy chủ (Ctrl+S)", onclick: save }, icon(I.save), n ? `Lưu ${n} thay đổi` : "Lưu", kbd("Ctrl+S")),
      el("button", { type: "button", class: "cn-btn cn-btn-text", disabled: !st.undo.length || st.saving, title: "Hoàn tác ô vừa sửa (Ctrl+Z)", onclick: undo }, icon(I.undo), "Hoàn tác", kbd("Ctrl+Z")),
      discardBtn,
      el("span", { class: "cn-sep", "aria-hidden": "true" }),
      (() => { const k = cloneTargets().length; return el("button", { type: "button", class: "cn-btn cn-btn-text", disabled: !k || st.cloning || st.offline || !window.ChannelClone,
        title: st.selected.size ? `Nhân bản ${k} kênh đã chọn` : "Nhân bản kênh đang chọn ô (tích ô bên trái để nhân bản nhiều kênh)", onclick: () => cloneRows() },
        icon(I.copy), st.cloning ? "Đang nhân bản…" : st.selected.size > 1 ? `Nhân bản ${k} kênh` : "Nhân bản"); })(),
      (() => { const t = cloneTargets(); return el("button", { type: "button", class: "cn-btn cn-btn-text", disabled: t.length !== 1 || !!st.busy || st.offline,
        title: t.length > 1 ? "Chỉ đổi tên được từng kênh một" : "Đổi tên kênh (hoặc nháy đúp vào tên kênh)", onclick: () => startRename(cloneTargets()[0]) }, icon(I.pencil), "Đổi tên"); })(),
      (() => { const k = cloneTargets().length; return el("button", { type: "button", class: "cn-btn cn-btn-text cn-danger", disabled: !k || !!st.busy || st.offline,
        title: st.selected.size ? `Xóa ${k} kênh đã chọn` : "Xóa kênh đang chọn ô", onclick: () => deleteRows() }, icon(I.trash), st.busy === "Đang xóa…" ? "Đang xóa…" : st.selected.size > 1 ? `Xóa ${k} kênh` : "Xóa"); })(),
      el("span", { class: "cn-sep", "aria-hidden": "true" }),
      groups,
      el("span", { class: "cn-grow" }),
      status);

    const search = el("input", { class: "cg-input cg-search", type: "search", placeholder: "Tìm kênh, GPM, nguồn…", value: st.filter.q, "aria-label": "Tìm kênh" });
    search.addEventListener("input", () => { st.filter.q = search.value; render(); const s = st.host.querySelector(".cg-search"); s.focus(); s.setSelectionRange(s.value.length, s.value.length); });
    const mode = el("select", { class: "cg-input cg-mode", "aria-label": "Lọc kiểu render" }, el("option", { value: "", text: "Mọi kiểu render" }),
      ((st.schema && st.schema.modes) || []).map((m) => el("option", { value: m.id, text: m.label })));
    mode.value = st.filter.mode;
    mode.addEventListener("change", () => { st.filter.mode = mode.value; render(); });
    const counts = { "": st.channels.length, on: st.channels.filter((c) => c.enabled).length, off: st.channels.filter((c) => !c.enabled).length, warn: st.channels.filter((c) => c.warnings && c.warnings.length).length };
    const state = el("select", { class: "cg-input cg-state", "aria-label": "Lọc trạng thái" },
      [["", "Mọi trạng thái"], ["on", "Đang bật"], ["off", "Đang tắt"], ["warn", "Có cảnh báo"]].map(([v, t]) => el("option", { value: v, text: `${t} (${counts[v]})` })));
    state.value = st.filter.state;
    state.addEventListener("change", () => { st.filter.state = state.value; render(); });
    const filters = el("div", { class: "cg-filterbar" }, el("span", { class: "cg-filter-label", text: "Lọc" }), el("div", { class: "cg-search-wrap" }, icon(I.search, 15), search), mode, state);

    const sum = (label, val, cls = "") => el("span", { class: "cg-sum" }, label + ": ", el("b", { class: cls, text: String(val) }));
    const summary = el("div", { class: "cg-summary" },
      sum("Số kênh", st.view.length + (st.view.length !== st.channels.length ? `/${st.channels.length}` : "")),
      sum("Đang bật", counts.on, "ok"),
      counts.warn ? sum("Có cảnh báo", counts.warn, "warn") : null,
      st.selected.size ? sum("Đã chọn", st.selected.size, "sel") : null);
    return el("div", { class: "cg-top" }, bar, filters, summary);
  }

  function footer() {
    return el("div", { class: "cg-foot" },
      el("span", { class: "cg-foot-count", text: `${st.view.length} kênh` }),
      el("span", { class: "cg-hint" }, "↑↓←→ chọn ô · Enter / nháy đúp để sửa · Esc bỏ · Ctrl+V dán từ Excel · Ctrl+Enter áp cho các dòng đã chọn"));
  }

  function table() {
    if (!st.channels.length) return el("div", { class: "cg-empty" }, "Chưa có kênh nào. Bấm “Thêm kênh” hoặc “Nhập Excel” ở trên.");
    if (!st.view.length) return el("div", { class: "cg-empty" }, "Không có kênh nào khớp bộ lọc.");
    const allSel = st.view.every((c) => st.selected.has(c.id));
    const selAll = el("input", { type: "checkbox", class: "cg-check", "aria-label": "Chọn tất cả kênh đang hiện" });
    selAll.checked = allSel && st.view.length > 0;
    selAll.addEventListener("change", () => { for (const c of st.view) selAll.checked ? st.selected.add(c.id) : st.selected.delete(c.id); render(); });

    // Hàng 1: tên nhóm cột (gộp ô). Hàng 2: tên cột.
    const groupRow = el("tr", { class: "cg-grouprow" }, el("th", { class: "cg-sticky0" }), el("th", { class: "cg-sticky1" }));
    let i = 0;
    while (i < st.cols.length) {
      const g = st.cols[i].group; let span = 0;
      while (i < st.cols.length && st.cols[i].group === g) { span++; i++; }
      groupRow.append(el("th", { colspan: span, class: `cg-g cg-g-${g}`, text: (G.GROUPS.find((x) => x.id === g) || {}).label || "" }));
    }
    const headRow = el("tr", {}, el("th", { class: "cg-sticky0" }, selAll), el("th", { class: "cg-sticky1 cg-name-h", text: "Tên kênh" }),
      st.cols.map((col) => el("th", { class: `cg-h cg-t-${col.type}`, title: (col.field.help || col.label) + (col.field.min !== undefined ? ` (${col.field.min} – ${col.field.max})` : "") }, col.label)));

    const tbody = el("tbody");
    st.view.forEach((c, r) => tbody.append(row(c, r)));
    const t = el("table", { class: "cg-table", role: "grid", "aria-rowcount": st.view.length + 1, "aria-colcount": st.cols.length + 2 }, el("thead", {}, groupRow, headRow), tbody);
    t.addEventListener("keydown", onKey);
    t.addEventListener("paste", onPaste);
    t.addEventListener("copy", onCopy);
    return el("div", { class: "cg-scroll" }, t);
  }

  function row(c, r) {
    const ec = effective(c);
    const sel = st.selected.has(c.id);
    const check = el("input", { type: "checkbox", class: "cg-check", "aria-label": `Chọn ${c.name}` });
    check.checked = sel;
    check.addEventListener("click", (ev) => {
      // Shift+bấm: chọn cả khoảng từ dòng vừa bấm trước đó
      if (ev.shiftKey && st.lastPick !== undefined) {
        const [a, b] = [Math.min(st.lastPick, r), Math.max(st.lastPick, r)];
        for (let k = a; k <= b; k++) check.checked ? st.selected.add(st.view[k].id) : st.selected.delete(st.view[k].id);
      } else check.checked ? st.selected.add(c.id) : st.selected.delete(c.id);
      st.lastPick = r; render();
    });
    const warn = c.warnings && c.warnings.length
      ? el("span", { class: "cg-warn", title: c.warnings.map((w) => w.message).join("\n"), "aria-label": `${c.warnings.length} cảnh báo` }, icon(I.warn, 14))
      : null;
    const nameCell = el("th", { scope: "row", class: "cg-sticky1 cg-name" + (c.enabled ? "" : " off"), dataset: { id: String(c.id) }, title: "Nháy đúp để đổi tên", ondblclick: (ev) => { if (!ev.target.closest("button")) startRename(c); } },
      el("span", { class: "cg-name-text", title: c.name, text: c.name }), warn,
      el("button", { type: "button", class: "cg-open", title: "Mở chi tiết (proxy, AI, đổi tên…)", "aria-label": `Mở chi tiết ${c.name}`, onclick: () => window.ChannelConfigUI && window.ChannelConfigUI.open(c.name) }, icon(I.open, 14)),
el("button", { type: "button", class: "cg-open cg-links", title: "Xem và thêm link video của kênh này", "aria-label": `Link video của ${c.name}`, onclick: () => window.swOpenVideoList && window.swOpenVideoList(c.name) }, icon(I.link, 14), el("span", { text: "Link video" })),
            el("button", { type: "button", class: "cg-open", title: "Nhân bản kênh này", "aria-label": `Nhân bản ${c.name}`, onclick: () => cloneRows([c]) }, icon(I.copy, 14)));
    const tr = el("tr", { class: (sel ? "sel " : "") + (st.edits.has(c.id) ? "dirty-row" : "") }, el("td", { class: "cg-sticky0" }, check), nameCell);
    st.cols.forEach((col, ci) => tr.append(cell(ec, col, r, ci)));
    return tr;
  }

  function cell(c, col, r, ci) {
    const f = col.field;
    const focused = st.focus.r === r && st.focus.c === ci;
    const td = el("td", { class: `cg-c cg-t-${f.type}`, role: "gridcell", tabindex: focused ? "0" : "-1", dataset: { r: String(r), c: String(ci) } });
    if (!G.applies(f, c)) { td.classList.add("cg-na"); td.setAttribute("aria-disabled", "true"); td.title = `Không dùng cho kiểu “${modeLabel(c.renderMode)}”`; td.textContent = "—"; bindCell(td); return td; }
    const er = (st.errors.get(c.id) || {})[f.key];
    const e = st.edits.get(c.id);
    const dirty = !!(e && Object.prototype.hasOwnProperty.call(e, f.key));
    if (er) { td.classList.add("cg-err"); td.title = er.msg; td.setAttribute("aria-invalid", "true"); td.append(el("span", { class: "cg-txt", text: er.raw || "(trống)" })); bindCell(td); return td; }
    if (dirty) { td.classList.add("cg-dirty"); td.title = "Chưa lưu · trước đó: " + (display(f, G.rawValue(c, f)) || "(trống)"); }
    const v = G.cellValue(c, f, st.edits);
    td.append(content(f, v));
    bindCell(td);
    return td;
  }

  function display(f, v) {
    if (v === undefined || v === null || v === "") return "";
    if (f.type === "bool") return v ? "Bật" : "Tắt";
    if (f.key === "renderMode") return modeLabel(v);
    if (f.type === "source") return v === "local" ? "Có sẵn trên máy" : "Tải từ kênh nguồn";
    return G.toText(f, v);
  }

  function content(f, v) {
    if (f.type === "bool") {
      const on = v === true;
      return el("span", { class: "cg-switch" + (on ? " on" : ""), role: "switch", "aria-checked": on ? "true" : "false" }, el("span", { class: "cg-knob" }));
    }
    if (f.type === "hex" || f.type === "hexlist") {
      const list = Array.isArray(v) ? v : v ? [v] : [];
      if (!list.length) return el("span", { class: "cg-txt cg-muted", text: "" });
      return el("span", { class: "cg-colors" }, list.map((h) => el("span", { class: "cg-sw", title: "#" + h, style: `background:#${/^[0-9A-F]{6}$/i.test(h) ? h : "000000"}` })), el("span", { class: "cg-txt", text: list.join(", ") }));
    }
    if (f.key === "renderMode") return el("span", { class: "cg-pill", text: modeLabel(v) });
    if (f.key === "gpmProfileId" && v && st.gpm) {
      const p = st.gpm.get(String(v));
      if (!p) return el("span", { class: "cg-gpm", title: "ID này không có trong GPM đang mở" }, el("span", { class: "cg-gpm-miss", text: "Không thấy trong GPM" }), el("span", { class: "cg-gpm-id", text: String(v) }));
      return el("span", { class: "cg-gpm", title: `${p.name}${p.group ? " · nhóm " + p.group : ""}\n${v}` }, el("span", { class: "cg-gpm-name", text: p.name }), el("span", { class: "cg-gpm-id", text: String(v) }));
    }
    return el("span", { class: "cg-txt", text: display(f, v) });
  }

  // ---------------------------------------------------------------- tương tác ô
  function bindCell(td) {
    td.addEventListener("mousedown", (ev) => {
      if (st.editing && st.editing.td === td) return;
      const r = Number(td.dataset.r), c = Number(td.dataset.c);
      commitEdit();
      moveFocus(r, c, { render: false });
      if (ev.target.closest(".cg-switch")) { ev.preventDefault(); toggleBool(r, c); }
    });
    td.addEventListener("dblclick", () => startEdit(Number(td.dataset.r), Number(td.dataset.c)));
  }

  function tdAt(r, c) { return st.host.querySelector(`td[data-r="${r}"][data-c="${c}"]`); }
  function moveFocus(r, c, { render: rerender = false } = {}) {
    r = Math.max(0, Math.min(r, st.view.length - 1)); c = Math.max(0, Math.min(c, st.cols.length - 1));
    const prev = tdAt(st.focus.r, st.focus.c); if (prev) prev.tabIndex = -1;
    st.focus = { r, c };
    if (rerender) render();
    const td = tdAt(r, c);
    if (td) { td.tabIndex = 0; td.focus({ preventScroll: false }); td.scrollIntoView({ block: "nearest", inline: "nearest" }); }
  }

  function toggleBool(r, c) {
    const ch = st.view[r], col = st.cols[c];
    if (!ch || !col || col.field.type !== "bool" || st.offline) return;
    const ec = effective(ch);
    if (!G.applies(col.field, ec)) return;
    const cur = G.cellValue(ec, col.field, st.edits) === true;
    applyTo(rowsFor(r), col.key, !cur);
  }

  // Các dòng nhận giá trị: dòng đang sửa, và nếu dòng này nằm trong nhóm đã chọn thì cả nhóm (chỉ khi bulk=true).
  function rowsFor(r, bulk = false) {
    const id = st.view[r].id;
    if (bulk && st.selected.has(id) && st.selected.size > 1) return st.view.map((c) => c.id).filter((x) => st.selected.has(x));
    return [id];
  }
  function applyTo(ids, key, raw) {
    let n = 0;
    for (const id of ids) if (setCell(id, key, raw)) n++;
    refresh(ids, key);
    return n;
  }

  // Vẽ lại tối thiểu: chỉ các dòng vừa đổi + thanh trạng thái. Đổi kiểu render làm đổi bộ cột nên phải vẽ lại cả bảng.
  function refresh(ids, key) {
    const { r, c } = st.focus;
    if (key === "renderMode" || !st.host.querySelector(".cg-table")) { render(); moveFocus(r, c); return; }
    const want = new Set(ids);
    const body = st.host.querySelector(".cg-table tbody");
    st.view.forEach((ch, i) => { if (want.has(ch.id) && body.children[i]) body.children[i].replaceWith(row(ch, i)); });
    const tb = st.host.querySelector(".cg-top"); if (tb) tb.replaceWith(toolbar());
    const ft = st.host.querySelector(".cg-foot"); if (ft) ft.replaceWith(footer());
    moveFocus(r, c);
  }

  function startEdit(r, c, initial) {
    if (st.offline || st.saving) return;
    const ch = st.view[r], col = st.cols[c];
    if (!ch || !col) return;
    const ec = effective(ch), f = col.field;
    if (!G.applies(f, ec)) return;
    if (f.type === "bool") { toggleBool(r, c); return; }
    const td = tdAt(r, c); if (!td) return;
    const er = (st.errors.get(ch.id) || {})[f.key];
    const cur = er ? er.raw : G.toText(f, G.cellValue(ec, f, st.edits));
    let input;
    if (f.type === "enum" || f.type === "source") {
      const opts = f.type === "source" ? [["download", "Tải từ kênh nguồn"], ["local", "Có sẵn trên máy"]] : (f.options || []).map((o) => [o, f.key === "renderMode" ? modeLabel(o) : o]);
      input = el("select", { class: "cg-editor", "aria-label": col.label }, opts.map(([v, t]) => el("option", { value: v, text: t })));
      input.value = cur || opts[0][0];
    } else {
      input = el("input", { class: "cg-editor", type: "text", spellcheck: "false", autocomplete: "off", "aria-label": col.label, placeholder: f.placeholder || "" });
      input.value = initial !== undefined ? initial : cur;
      // GPM Profile: gõ tên để chọn trong danh sách profile của GPM (tự điền ID), hoặc dán ID trực tiếp như cũ.
      if (f.key === "gpmProfileId" && st.gpm && st.gpm.size) {
        const listId = "cg-gpm-list";
        let dl = document.getElementById(listId);
        if (!dl) { dl = el("datalist", { id: listId }); document.body.append(dl); }
        const used = new Map(st.channels.filter((x) => x.gpmProfileId && x.id !== ch.id).map((x) => [String(x.gpmProfileId), x.name]));
        dl.replaceChildren(...[...st.gpm].sort((a, b) => a[1].name.localeCompare(b[1].name, "vi", { numeric: true }))
          .map(([id, p]) => el("option", { value: id, label: `${p.name}${p.group ? " · " + p.group : ""}${used.has(id) ? " · đang dùng ở " + used.get(id) : ""}` })));
        input.setAttribute("list", listId);
        input.placeholder = "Gõ tên profile để chọn, hoặc dán ID";
        input.title = "Gõ tên profile GPM rồi chọn trong danh sách (tự điền ID), hoặc dán ID";
        // Chọn một mục trong danh sách = xong luôn (không phải bấm Enter).
        input.addEventListener("input", (ev) => { if ((!ev.inputType || ev.inputType === "insertReplacementText") && st.gpm.has(input.value.trim())) { commitEdit(); moveFocus(r, c); } });
      }
    }
    td.classList.add("cg-editing");
    td.replaceChildren(input);
    st.editing = { r, c, input, td };
    input.focus();
    if (input.select && initial === undefined) input.select();
    input.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape") { ev.preventDefault(); ev.stopPropagation(); st.editing = null; refresh([ch.id], ""); }
      else if (ev.key === "Enter") { ev.preventDefault(); ev.stopPropagation(); commitEdit({ bulk: ev.ctrlKey || ev.metaKey }); moveFocus(r + (ev.ctrlKey || ev.metaKey ? 0 : 1), c); }
      else if (ev.key === "Tab") { ev.preventDefault(); ev.stopPropagation(); commitEdit(); moveFocus(r, c + (ev.shiftKey ? -1 : 1)); }
    });
    input.addEventListener("blur", () => { if (st.editing && st.editing.input === input) { commitEdit(); } });
    if (input.tagName === "SELECT") input.addEventListener("change", () => { commitEdit(); moveFocus(r, c); });
  }

  function commitEdit({ bulk = false } = {}) {
    const ed = st.editing; if (!ed) return;
    st.editing = null;
    const col = st.cols[ed.c];
    if (!col || !st.view[ed.r]) { render(); return; }
    // Giá trị không đổi: chỉ vẽ lại dòng để bỏ ô nhập, không ghi vào hoàn tác.
    if (col.key === "gpmProfileId") ed.input.value = gpmIdFromText(ed.input.value);
    const ch0 = st.view[ed.r], f0 = col.field, er0 = (st.errors.get(ch0.id) || {})[f0.key];
    const cur0 = er0 ? er0.raw : G.toText(f0, G.cellValue(effective(ch0), f0, st.edits));
    if (!bulk && ed.input.value === cur0) { refresh([ch0.id], ""); return; }
    const n = applyTo(rowsFor(ed.r, bulk), col.key, ed.input.value);
    if (bulk && n > 1) toast(`Đã điền “${col.label}” cho ${n} kênh (chưa lưu)`, "info");
  }

  function onKey(ev) {
    if (st.editing) return;
    const { r, c } = st.focus;
    const k = ev.key, mod = ev.ctrlKey || ev.metaKey;
    const go = (dr, dc) => { ev.preventDefault(); moveFocus(r + dr, c + dc); };
    if (k === "ArrowDown") return go(1, 0);
    if (k === "ArrowUp") return go(-1, 0);
    if (k === "ArrowRight" || (k === "Tab" && !ev.shiftKey)) return go(0, 1);
    if (k === "ArrowLeft" || (k === "Tab" && ev.shiftKey)) return go(0, -1);
    if (k === "Home") return go(0, -c);
    if (k === "End") return go(0, st.cols.length - 1 - c);
    if (k === "Enter" || k === "F2") { ev.preventDefault(); return startEdit(r, c); }
    if (k === " ") { ev.preventDefault(); return toggleBool(r, c); }
    if ((k === "Delete" || k === "Backspace") && !st.offline) {
      ev.preventDefault();
      const col = st.cols[c]; if (col) applyTo(rowsFor(r, true), col.key, "");
      return;
    }
    if (mod && (k === "z" || k === "Z")) { ev.preventDefault(); return undo(); }
    if (k.length === 1 && !mod && !ev.altKey) { ev.preventDefault(); startEdit(r, c, k); }
  }

  function onCopy(ev) {
    if (st.editing) return;
    const ch = st.view[st.focus.r], col = st.cols[st.focus.c];
    if (!ch || !col) return;
    ev.preventDefault();
    ev.clipboardData.setData("text/plain", G.toText(col.field, G.cellValue(effective(ch), col.field, st.edits)));
  }

  function onPaste(ev) {
    if (st.editing || st.offline) return;
    const grid = G.parseClipboard(ev.clipboardData.getData("text/plain"));
    if (!grid.length) return;
    ev.preventDefault();
    const { r, c } = st.focus;
    let n = 0;
    // Một giá trị + nhiều dòng đã chọn: điền cho cả nhóm. Còn lại: dán theo khối, bắt đầu từ ô đang chọn.
    if (grid.length === 1 && grid[0].length === 1 && st.selected.size > 1 && st.selected.has(st.view[r].id)) {
      n = applyTo(rowsFor(r, true), st.cols[c].key, grid[0][0]);
    } else {
      const ids = [];
      let modeChanged = false;
      for (let i = 0; i < grid.length && r + i < st.view.length; i++) {
        ids.push(st.view[r + i].id);
        for (let j = 0; j < grid[i].length && c + j < st.cols.length; j++) {
          if (setCell(st.view[r + i].id, st.cols[c + j].key, grid[i][j])) { n++; if (st.cols[c + j].key === "renderMode") modeChanged = true; }
        }
      }
      refresh(ids, modeChanged ? "renderMode" : "");
    }
    toast(n ? `Đã dán ${n} ô (chưa lưu)` : "Không dán được ô nào (cột không dùng cho kiểu render của kênh)", n ? "info" : "error");
  }

  function focusFirstError() {
    for (let r = 0; r < st.view.length; r++) {
      const er = st.errors.get(st.view[r].id); if (!er) continue;
      const c = st.cols.findIndex((col) => er[col.key]);
      if (c >= 0) { moveFocus(r, c); return; }
    }
  }

  // Ctrl+S ở bất cứ đâu trong bảng
  function onGlobalKey(ev) {
    if (!st.host || st.host.hidden || !st.host.isConnected) return;
    if ((ev.ctrlKey || ev.metaKey) && (ev.key === "s" || ev.key === "S") && st.host.contains(document.activeElement)) {
      ev.preventDefault(); commitEdit(); save();
      return;
    }
    // Ctrl+Z ở bất kỳ đâu trong bảng (kể cả khi đang đứng ở nút trên thanh công cụ), trừ khi đang gõ trong ô nhập
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test((document.activeElement || {}).tagName || "");
    if ((ev.ctrlKey || ev.metaKey) && !ev.shiftKey && (ev.key === "z" || ev.key === "Z") && !typing && !st.editing && st.host.contains(document.activeElement) && !ev.defaultPrevented) {
      ev.preventDefault(); undo();
    }
  }

  // ---------------------------------------------------------------- gắn vào tab Kênh
  // ---------------------------------------------------------------- GPM profile
  function gpmNameOf(id) { const p = id && st.gpm && st.gpm.get(String(id)); return p ? p.name : ""; }
  // Gõ đúng tên một profile (không phân biệt hoa thường) -> đổi ra ID; còn lại giữ nguyên chữ đã gõ (ID dán tay).
  function gpmIdFromText(text) {
    const t = String(text || "").trim();
    if (!t || !st.gpm || st.gpm.has(t)) return t;
    const hits = [...st.gpm].filter(([, p]) => p.name.trim().toLowerCase() === t.toLowerCase());
    return hits.length === 1 ? hits[0][0] : t;
  }
  let gpmLoadedAt = 0;
  async function loadGpm() {
    const fn = window.electronAPI && window.electronAPI.sheet && window.electronAPI.sheet.gpmListProfilesFull;
    if (!fn || Date.now() - gpmLoadedAt < 60_000) return;
    gpmLoadedAt = Date.now();
    try {
      const r = await fn();
      if (!r || !r.ok) { gpmLoadedAt = 0; return; }
      const groups = Object.fromEntries((r.groups || []).map((g) => [g.id, g.name]));
      st.gpm = new Map((r.profiles || []).map((p) => [String(p.id), { name: String(p.name || p.id), group: groups[p.groupId ?? p.group_id] || "" }]));
      if (st.host && st.host.isConnected && !st.editing && st.host.querySelector(".cg-table")) { const { r: fr, c: fc } = st.focus; render(); if (st.host.contains(document.activeElement) || document.activeElement === document.body) moveFocus(fr, fc); }
    } catch { gpmLoadedAt = 0; }
  }

  async function mount(host) {
    loadGpm();
    st.host = host;
    if (!host.dataset.cgBound) {
      host.dataset.cgBound = "1";
      document.addEventListener("keydown", onGlobalKey);
      if (window.ChannelConfigUI) window.ChannelConfigUI.onChange(() => { if (!st.saving && host.isConnected && !host.hidden) reload(); });
    }
    renderMessage("Đang tải…");
    await reload();
  }

  // Nút chuyển "Danh sách | Bảng cấu hình" trên thanh công cụ tab Kênh. Nhớ lựa chọn giữa các lần mở app.
  function bindViewSwitch() {
    const sw = $("sw-view-switch"), grid = $("sw-grid"), list = document.querySelector("#sheet-watch .sw-layout");
    if (!sw || !grid || !list || sw.dataset.bound) return;
    sw.dataset.bound = "1";
    const set = (v) => {
      const isGrid = v === "grid";
      if (!isGrid && (dirtyCount() || errorCount())) { toast("Bảng còn thay đổi chưa lưu — vẫn giữ, quay lại bảng để Lưu.", "info"); }
      grid.hidden = !isGrid; list.hidden = isGrid;
      for (const b of sw.querySelectorAll("[data-view]")) { const on = b.dataset.view === v; b.classList.toggle("on", on); b.setAttribute("aria-pressed", on ? "true" : "false"); }
      localStorage.setItem("sw_view_v2", v);
      if (isGrid) mount(grid);
    };
    sw.addEventListener("click", (ev) => { const b = ev.target.closest("[data-view]"); if (b) set(b.dataset.view); });
    set(localStorage.getItem("sw_view_v2") === "list" ? "list" : "grid"); // mặc định: Bảng cấu hình (khóa mới để máy đang lưu "Danh sách" cũng mở Bảng một lần)
  }
  document.addEventListener("DOMContentLoaded", bindViewSwitch);
  // Ctrl+N ở tab Kênh = Thêm kênh (như Công nợ: Ctrl+N = Thêm)
  document.addEventListener("keydown", (ev) => {
    if (!(ev.ctrlKey || ev.metaKey) || ev.shiftKey || ev.altKey || (ev.key !== "n" && ev.key !== "N")) return;
    const tab = $("sheet-watch");
    if (!tab || !tab.classList.contains("active") || document.querySelector(".modal.active, .modal.show, .modal[open]")) return;
    const add = $("sw-add-channel");
    if (add && !add.disabled) { ev.preventDefault(); add.click(); }
  });

  window.ChannelGrid = { mount, reload, hasUnsaved: () => dirtyCount() + errorCount() > 0 };
})();
