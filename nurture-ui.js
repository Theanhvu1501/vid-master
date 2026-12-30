/* Tab "Nuôi kênh": quản lý các GPM profile và cấu hình nuôi kênh (xem, like, comment...)
 * giống người thật để YouTube xem là kênh đang hoạt động bình thường.
 *
 * IIFE, dựng UI bằng DOM + textContent (không innerHTML với dữ liệu ngoài).
 * Pattern giống competitor-ui.js: window.NurtureUI.mount(root) -> { reload() }.
 */
(function () {
  "use strict";

  const api = () => window.electronAPI && window.electronAPI.nurture;
  const gpmApi = () => window.electronAPI && window.electronAPI.sheet && window.electronAPI.sheet.gpmListProfilesFull;

  // ------------------------------------------------------------------ DOM helper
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
    const flat = kids.flat(Infinity);
    for (const kid of flat) {
      if (kid == null || kid === false) continue;
      n.append(kid && kid.nodeType ? kid : document.createTextNode(String(kid)));
    }
    return n;
  }

  const toast = (m, kind) => {
    if (typeof window.appToast === "function") window.appToast(m, { kind: kind || "success" });
  };

  const cleanError = (e) => {
    const m = (e && (e.message || e.error)) || String(e || "");
    return m.replace(/^IPC call failed: /, "").replace(/^Error: /, "") || "Lỗi không xác định";
  };

  const toText = (v) => (typeof v === "string" ? v : v == null ? "" : String(v));

  const fmtDate = (iso) => {
    if (!iso) return "";
    try { return new Date(iso).toLocaleString("vi-VN"); } catch { return iso; }
  };

  // ------------------------------------------------------------------ state
  const st = {
    ytCheck: { running: false }, ytErrors: {}, ytUnsub: null, channelChecks: {},
    root: null,
    settings: null,
    profiles: [],
    runs: [],
    gpm: [],
    groups: [],
    selected: new Set(),
    curGpmId: null,
    busy: false,
    log: [],
    progressUnsub: null,
    search: "",
    groupFilter: "",
    view: "all",
    settingsOpen: false,
  };

  // ------------------------------------------------------------------ load / save
  async function load() {
    try {
      const r = await api().getState();
      if (!r || !r.ok) throw new Error((r && r.error) || "Không lấy được trạng thái");
      st.settings = r.settings || null;
      st.profiles = Array.isArray(r.profiles) ? r.profiles : [];
      st.runs = Array.isArray(r.runs) ? r.runs : [];
      st.comments = Array.isArray(r.comments) ? r.comments : [];
      st.auto = r.auto && typeof r.auto === "object" ? r.auto : null;
      st.health = r.health && typeof r.health === "object" ? r.health : null;
      st.channelChecks = r.channelChecks && typeof r.channelChecks === "object" ? r.channelChecks : {};
      st.busy = !!r.running;
    } catch (e) {
      toast(cleanError(e), "error");
    }
  }

  async function loadGpm() {
    const host = (st.settings && st.settings.gpmHost) || "127.0.0.1:19995";
    try {
      const r = await gpmApi()(host);
      if (!r || !r.ok) throw new Error((r && r.error) || "GPM không trả lời");
      st.gpm = Array.isArray(r.profiles) ? r.profiles : [];
      st.groups = Array.isArray(r.groups) ? r.groups : [];
    } catch (e) {
      st.gpm = [];
      st.groups = [];
      toast(cleanError(e), "error");
    }
  }

  async function saveSettings(patch) {
    try {
      const r = await api().saveSettings(patch);
      if (!r || !r.ok) throw new Error((r && r.error) || "Không lưu được");
      st.settings = r.settings;
      return true;
    } catch (e) {
      toast(cleanError(e), "error");
      return false;
    }
  }

  async function saveProfile(profile) {
    try {
      const r = await api().saveProfile(profile);
      if (!r || !r.ok) throw new Error((r && r.error) || "Không lưu được profile");
      st.profiles = Array.isArray(r.profiles) ? r.profiles : st.profiles;
      return true;
    } catch (e) {
      toast(cleanError(e), "error");
      return false;
    }
  }

  async function removeProfile(id) {
    try {
      const r = await api().removeProfile(id);
      if (!r || !r.ok) throw new Error((r && r.error) || "Không xoá được profile");
      st.profiles = Array.isArray(r.profiles) ? r.profiles : st.profiles.filter((p) => String(p.id) !== String(id));
      st.selected.delete(String(id));
      if (st.curGpmId === String(id)) st.curGpmId = null;
      return true;
    } catch (e) {
      toast(cleanError(e), "error");
      return false;
    }
  }

  async function doRun() {
    const ids = [...st.selected];
    if (!ids.length) { toast("Chưa chọn GPM profile nào.", "warning"); return; }
    st.busy = true;
    st.log.unshift({ t: new Date().toISOString(), text: "Bắt đầu chạy " + ids.length + " profile" });
    render();
    try {
      // `run()` chỉ resolve sau khi cả lần chạy + ghi runs.json đã xong.
      const r = await api().run(ids);
      if (!r || !r.ok) throw new Error(r && r.error);
      st.log.unshift({ t: new Date().toISOString(), text: "Xong " + ids.length + " profile" });
      toast("Đã chạy xong nuôi kênh cho " + ids.length + " profile.");
    } catch (e) {
      const msg = cleanError(e);
      st.log.unshift({ t: new Date().toISOString(), text: "Lỗi: " + msg, err: true });
      toast(msg, "error");
    } finally {
      // Tải lại để có settings/profiles/runs mới nhất, rồi thoát trạng thái busy
      // (nút "Chạy đã chọn" phải bật lại và lịch sử chạy phải được làm mới).
      await load();
      st.busy = false;
      render();
    }
  }

  async function doStop() {
    try {
      const r = await api().stop();
      if (!r || !r.ok) throw new Error(r && r.error);
      toast(r.pausedUntil ? "Đã dừng. Lịch tự chạy nghỉ tới " + fmtWhen(r.pausedUntil) + "." : "Đã gửi lệnh dừng.");
      st.busy = false;
      await load();
    } catch (e) {
      toast(cleanError(e), "error");
    }
    render();
  }

  // ------------------------------------------------------------------ helpers
  /**
   * Định dạng 1 sự kiện progress của runner thành dòng log.
   * Runner gửi `{ type:"nurture", status, message, profileId, gpmProfileId, videoId, ... }`
   * — dùng `status`/`message` (runner KHÔNG gửi `done`/`finished`).
   */
  function formatNurtureEvent(data, nameOf) {
    const d = data || {};
    const status = d.status || d.type || "progress";
    const bits = [status];
    const pid = d.profileId || d.gpmProfileId || "";
    if (pid) bits.push(typeof nameOf === "function" ? nameOf(pid) : pid);
    if (d.videoId) bits.push(d.videoId);
    if (d.message) {
      bits.push(String(d.message));
    } else {
      if (d.watched != null) bits.push("xem " + d.watched);
      if (d.liked) bits.push("like " + d.liked);
      if (d.commented) bits.push("cmt " + d.commented);
      if (d.error) bits.push(String(d.error));
    }
    return bits.join(" · ");
  }

  /**
   * Profile GPM có thiếu proxy không.
   * `gpm:list-profiles-full` trả `hasProxy` và BỎ `proxy` khỏi payload
   * → không được kiểm tra `p.proxy` (sẽ báo thiếu proxy cho mọi profile).
   */
  function isMissingProxy(profile) {
    return !((profile || {}).hasProxy);
  }

  /** Tên dễ đọc của một profile từ id Nuôi kênh hoặc id GPM; không tìm ra thì trả lại chính id. */
  function profileLabel(id) {
    const k = String(id || "");
    const np = st.profiles.find((p) => String(p.id) === k || String(p.gpmProfileId) === k);
    if (np && np.name) return np.name;
    const g = st.gpm.find((p) => String(p.id) === (np ? String(np.gpmProfileId) : k));
    return (g && g.name) || k;
  }

  function nurtureProfileForGpm(gpmId) {
    const id = String(gpmId);
    return st.profiles.find((p) => String(p.gpmProfileId) === id) || null;
  }

  function sourceTypeLabel(source) {
    if (!source || typeof source !== "object") return "channels";
    const t = source.type;
    if (t === "keywords") return "keywords";
    if (t === "mixed") return "mixed";
    return "channels";
  }

  // ------------------------------------------------------------------ render
  // Biểu tượng nét mảnh (SVG), không dùng ký tự hay emoji làm biểu tượng.
  const ICONS = {
    play: "M7 5l12 7-12 7z", stop: "M6 6h12v12H6z", scan: "M4 8V5a1 1 0 0 1 1-1h3M16 4h3a1 1 0 0 1 1 1v3M20 16v3a1 1 0 0 1-1 1h-3M8 20H5a1 1 0 0 1-1-1v-3M8 12h8",
    edit: "M4 20h4l10.5-10.5a2.1 2.1 0 0 0-3-3L5 17v3zM13.5 7.5l3 3", search: "M21 21l-4.3-4.3M10.8 18a7.2 7.2 0 1 1 0-14.4 7.2 7.2 0 0 1 0 14.4z",
    refresh: "M20 11a8 8 0 0 0-14.9-3M4 5v3.5h3.5M4 13a8 8 0 0 0 14.9 3M20 19v-3.5h-3.5", group: "M4 6h7v5H4zM13 6h7v5h-7zM4 13h7v5H4zM13 13h7v5h-7z",
    gear: "M4 7h10M18 7h2M4 17h2M10 17h10M16 5v4M8 15v4", chat: "M5 5h14v10H10l-5 4z",
  };
  function icon(name, size) {
    const NS = "http://www.w3.org/2000/svg", svg = document.createElementNS(NS, "svg"), path = document.createElementNS(NS, "path");
    for (const [k, v] of Object.entries({ viewBox: "0 0 24 24", width: size || 16, height: size || 16, fill: "none", stroke: "currentColor", "stroke-width": "1.8", "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true" })) svg.setAttribute(k, v);
    path.setAttribute("d", ICONS[name]); svg.append(path); return svg;
  }
  const tool = (ic, label, props) => el("button", Object.assign({ type: "button", class: "pfd-tool" }, props || {}), icon(ic), el("span", { text: label }));
  const dot = (tone, label, title) => el("span", { class: "pfd-st " + (tone || ""), title: title || "" }, el("i", { class: "pfx-dot", "aria-hidden": "true" }), label);

  /** Bố cục trang bảng: thanh thao tác, dải lịch tự chạy, hàng lọc, dòng tóm tắt, bảng (kèm khung sửa nguồn bên phải), dòng trạng thái. */
  function render() {
    if (!st.root) return;
    const wrap = el("div", { class: "pfd nn-page" });
    wrap.appendChild(renderRunbar());
    const ai = (st.health || {}).ai || {};
    if ((ai.failStreak || 0) >= 2) wrap.appendChild(el("div", { class: "pfd-alert", role: "alert", text: "Nguồn AI đang hỏng: " + ai.failStreak + " lần liên tiếp không viết được bình luận" + (ai.lastErrorAt ? " (gần nhất " + fmtDate(ai.lastErrorAt) + ")" : "")
      + ". Các profile vẫn xem và like bình thường nhưng không bình luận. Lý do: " + String(ai.lastError || "không rõ").replace(/[.\s]+$/, "") + ". Kiểm tra nguồn AI ở Cài đặt chung, rồi bấm Viết thử trong Cách chạy." }));
    wrap.appendChild(renderAutoBar());
    if (st.panel) {
      const inner = st.panel === "group" ? renderGroupSources() : st.panel === "settings" ? renderSettings() : renderComments();
      if (inner.tagName === "DETAILS") inner.open = true;
      wrap.appendChild(el("div", { class: "pfd-panel" }, inner));
    }
    wrap.appendChild(renderFilters());
    wrap.appendChild(renderSummary());
    const body = el("div", { class: "pfd-split" });
    body.appendChild(renderTable());
    if (st.curGpmId) body.appendChild(renderEditor());
    wrap.appendChild(body);
    wrap.appendChild(el("div", { class: "pfd-status" }, el("span", { id: "nn-count" }),
      st.selected.size ? el("span", { text: "Đã tick " + st.selected.size }) : null,
      st.selected.size ? el("button", { type: "button", class: "pfd-link", text: "Bỏ tick", onclick: () => { st.selected.clear(); render(); } })
        : el("span", { class: "pfd-dim", text: "Bấm vào dòng để tick · bấm Sửa nguồn để đặt nguồn video cho profile" })));
    wrap.appendChild(renderLog());
    st.root.replaceChildren(wrap);
    paintCount();
  }
  function paintCount() {
    const n = st.root && st.root.querySelector("#nn-count"); if (!n) return;
    const shown = visibleProfiles().length;
    n.textContent = shown + " dòng" + (shown !== st.gpm.length ? " / " + st.gpm.length + " profile" : "");
  }

  /** Hàng lọc: ô tìm và nhóm. */
  function renderFilters() {
    const groupSel = el("select", { class: "pfd-sel", "aria-label": "Lọc theo nhóm", onchange: (e) => { st.groupFilter = e.target.value; renderProfileList(); } });
    groupSel.appendChild(el("option", { value: "", text: "Mọi nhóm" }));
    for (const g of st.groups) groupSel.appendChild(el("option", { value: String(g.id || g), text: toText(g.name || g.id || g) }));
    groupSel.value = st.groupFilter;
    const viewSel = el("select", { class: "pfd-sel", "aria-label": "Lọc theo tình trạng", onchange: (e) => { st.view = e.target.value; render(); } },
      VIEWS.map(([key, label]) => el("option", { value: key, text: key === "all" ? "Mọi tình trạng" : label, selected: st.view === key })));
    return el("div", { class: "pfd-filters" },
      el("label", { class: "pfd-search" }, icon("search", 15),
        el("input", { type: "search", placeholder: "Tìm theo tên hoặc Profile ID", autocomplete: "off", "aria-label": "Tìm profile", value: st.search, oninput: (e) => { st.search = e.target.value; renderProfileList(); } })),
      groupSel, viewSel);
  }

  /**
   * Dòng tóm tắt: mỗi số là một ô lọc (bấm để lọc bảng theo số đó), cuối dòng là việc đã làm hôm nay.
   */
  function renderSummary() {
    const t = (st.health || {}).today || {};
    const infos = st.gpm.map((p) => rowInfo(String(p.profileId || p.id)));
    const TONE = { action: "bad", stale: "warn", nosource: "warn", error: "warn", ythas: "ok", ytnone: "warn", ytout: "bad", ready: "info" };
    const ready = infos.filter((i) => i.hasSource).length;
    return el("div", { class: "pfd-summary" },
      VIEWS.map(([key, label]) => { const n = infos.filter((i) => inView(key, i)).length; return el("button", { type: "button", class: "pfd-sum" + (st.view === key ? " on" : ""), "aria-pressed": String(st.view === key),
        onclick: () => { st.view = st.view === key ? "all" : key; render(); } }, (key === "all" ? "Số profile" : label) + ": ", el("b", { class: n ? TONE[key] || "" : "", text: String(n) })); }),
      el("span", { class: "pfd-grow" }),
      el("span", { class: "pfd-today", title: "Việc đã làm trong hôm nay" }, "Hôm nay: chạy ", el("b", { text: (t.ran || 0) + "/" + ready }), " · like ", el("b", { text: String(t.liked || 0) }), " · bình luận ", el("b", { text: String(t.commented || 0) })));
  }

  /**
   * Nguồn video mặc định theo nhóm GPM: đặt một lần cho cả nhóm, profile nào trong nhóm chưa có nguồn riêng thì dùng,
   * kể cả profile thêm vào nhóm sau này. Đây là cách gán nguồn cho hàng chục profile mà không phải mở từng cái.
   */
  function renderGroupSources() {
    const gs = (st.settings && st.settings.groupSources) || {};
    const edits = st.groupEdits || (st.groupEdits = {});
    const set = Object.keys(gs).length;
    const body = el("div", { class: "nn-grp-body" });
    if (!st.groups.length) body.appendChild(el("div", { class: "nn-muted", text: "Chưa đọc được nhóm nào từ GPM Login." }));
    for (const g of st.groups) {
      const gid = String(g.id || g), cur = gs[gid] || { channels: [], keywords: [] };
      const members = st.gpm.filter((p) => String(p.groupId) === gid);
      if (!members.length && !gs[gid]) continue; // nhóm trống và chưa đặt nguồn: không hiện cho đỡ rối
      const using = members.filter((p) => rowInfo(String(p.profileId || p.id)).fromGroup).length, own = members.filter((p) => { const i = rowInfo(String(p.profileId || p.id)); return i.hasSource && !i.fromGroup; }).length;
      const e = edits[gid] || (edits[gid] = { channels: cur.channels.join("\n"), keywords: cur.keywords.join("\n"), busy: false });
      const chTa = el("textarea", { class: "nn-grp-ta", rows: "3", placeholder: "Mỗi dòng một kênh đối thủ: @handle hoặc link kênh", "aria-label": "Kênh đối thủ của nhóm " + toText(g.name || gid), oninput: (ev) => { e.channels = ev.target.value; } });
      chTa.value = e.channels;
      const kwTa = el("textarea", { class: "nn-grp-ta", rows: "3", placeholder: "Mỗi dòng một từ khóa tìm kiếm", "aria-label": "Từ khóa của nhóm " + toText(g.name || gid), oninput: (ev) => { e.keywords = ev.target.value; } });
      kwTa.value = e.keywords;
      const split = (v) => v.split("\n").map((x) => x.trim()).filter(Boolean);
      const save = async () => {
        e.busy = true; render();
        try {
          const r = await api().saveGroupSource(gid, split(e.channels), split(e.keywords));
          if (!r || !r.ok) throw new Error((r && r.error) || "Không lưu được");
          delete edits[gid];
          toast(r.applied ? "Đã lưu và áp cho " + r.applied + " profile trong nhóm." : "Đã lưu nguồn của nhóm.");
          await load();
        } catch (err) { e.busy = false; toast(cleanError(err), "error"); }
        render();
      };
      body.appendChild(el("div", { class: "nn-grp" },
        el("div", { class: "nn-grp-head" }, el("b", { text: toText(g.name || gid) }),
          el("span", { class: "nn-muted", text: members.length + " profile · " + using + " đang dùng nguồn nhóm" + (own ? " · " + own + " có nguồn riêng (giữ nguyên)" : "") })),
        el("div", { class: "nn-grp-row" },
          el("label", { class: "nn-grp-f" }, "Kênh đối thủ", chTa), el("label", { class: "nn-grp-f" }, "Từ khóa", kwTa),
          el("button", { class: "btn btn-primary nn-grp-save", type: "button", disabled: e.busy, text: e.busy ? "Đang lưu…" : "Lưu cho cả nhóm", onclick: save }))));
    }
    const d = el("details", { class: "nn-settings nn-grp-box" },
      el("summary", {}, el("b", { text: "Nguồn video theo nhóm" }), el("span", { class: "nn-muted", text: " — đặt một lần cho cả nhóm GPM; profile chưa có nguồn riêng trong nhóm tự nhận, kể cả profile thêm sau." + (set ? " Đang đặt cho " + set + " nhóm." : "") })),
      body);
    if (st.groupOpen) d.setAttribute("open", "");
    d.addEventListener("toggle", () => { st.groupOpen = d.open; });
    return d;
  }

  function renderRunbar() {
    const picked = st.selected.size, one = picked === 1 ? [...st.selected][0] : "";
    const noSource = [...st.selected].filter((id) => !rowInfo(id).hasSource).length;
    const panelBtn = (key, ic, label) => tool(ic, label, { class: "pfd-tool" + (st.panel === key ? " on" : ""), "aria-expanded": String(st.panel === key), onclick: () => { st.panel = st.panel === key ? "" : key; render(); } });
    return el("div", { class: "pfd-bar" },
      el("button", { type: "button", class: "btn btn-primary pfd-btn", disabled: st.busy || !picked, title: picked ? "" : "Tick profile ở bảng rồi bấm Chạy", onclick: doRun }, icon("play"), el("span", { text: st.busy ? "Đang chạy…" : "Chạy nuôi kênh" }), picked ? el("kbd", { text: picked + " đã tick" }) : null),
      st.busy ? el("button", { type: "button", class: "btn btn-danger pfd-btn", onclick: doStop }, icon("stop"), el("span", { text: "Dừng" })) : null,
      st.ytCheck.running
        ? [el("span", { class: "pfd-run", role: "status" }, el("span", { class: "pfx-spin", "aria-hidden": "true" }), "Đang kiểm kênh " + (st.ytCheck.index || 1) + "/" + st.ytCheck.total + (st.ytCheck.name ? " · " + st.ytCheck.name : "")),
           el("button", { type: "button", class: "btn btn-danger pfd-btn", onclick: () => window.electronAPI.shared.channelCheckStop(), text: "Dừng kiểm" })]
        : tool("scan", "Kiểm kênh YouTube", { disabled: st.busy || !picked, title: picked ? "Mở lần lượt các profile đã tick, vào YouTube Studio xem đã có kênh chưa. Chỉ xem, không bấm gì." : "Tick profile trước", onclick: doCheckChannels }),
      tool("edit", "Sửa nguồn", { disabled: !one, title: one ? "Đặt nguồn video riêng cho profile này" : "Tick đúng một profile để sửa nguồn", onclick: () => { st.curGpmId = one; render(); } }),
      noSource ? el("span", { class: "pfd-warn pfd-note", text: noSource + " profile đã tick chưa có nguồn video" }) : null,
      el("span", { class: "pfd-grow" }),
      panelBtn("group", "group", "Nguồn theo nhóm"), panelBtn("settings", "gear", "Cách chạy"), panelBtn("comments", "chat", "Bình luận đã đăng (" + (st.comments || []).length + ")"),
      tool("refresh", "Tải lại", { title: "Tải lại danh sách từ GPM", onclick: async () => { await loadGpm(); render(); } }));
  }

  async function doCheckChannels() {
    const ids = [...st.selected];
    if (!ids.length || st.ytCheck.running || st.busy) return;
    if (typeof window.appConfirm === "function" && !(await window.appConfirm("Kiểm kênh YouTube của " + ids.length + " profile đã tick?\n\nApp mở lần lượt từng profile, vào YouTube Studio xem đã có kênh chưa rồi đóng lại. Chỉ xem, không bấm hay tạo gì. Mỗi profile mất khoảng 10 giây. Profile nào đang mở sẵn trong GPM sẽ bị đóng rồi mở lại."))) return;
    st.ytErrors = {};
    const r = await window.electronAPI.shared.channelCheck(ids).catch((e) => ({ ok: false, error: cleanError(e) }));
    if (r && r.ok) st.ytCheck = r.state; else toast((r && r.error) || "Không bắt đầu kiểm được", "error");
    render();
  }
  function onChannelCheckEvent(e) {
    if (!e) return;
    st.ytCheck = e.state || { running: false };
    if (e.type === "checked" && e.result) {
      if (e.result.status === "error") st.ytErrors[e.profileId] = e.result.error || "không mở được profile";
      else st.channelChecks = { ...(st.channelChecks || {}), [e.profileId]: { status: e.result.status, channelId: e.result.channelId, channelName: e.result.channelName, checkedAt: e.result.checkedAt } };
    }
    if (!st.root || !st.root.isConnected) return;
    // Trang Quản lý profile cũng nghe sự kiện này: chỉ trang đang hiện mới báo, để không báo hai lần.
    if (e.type === "finished" && st.root.offsetParent !== null) {
      const d = e.done || {}, bits = [d.has ? d.has + " có kênh" : "", d.none ? d.none + " chưa có kênh" : "", d.loggedout ? d.loggedout + " đã đăng xuất" : "", d.unknown ? d.unknown + " không rõ" : "", d.error ? d.error + " không mở được" : ""].filter(Boolean);
      toast(e.error ? "Kiểm kênh dừng vì lỗi: " + e.error : (e.stopped ? "Đã dừng kiểm kênh. " : "Kiểm kênh xong: ") + (bits.join(", ") || "chưa kiểm được profile nào") + ".", e.error || d.error ? "error" : "success");
    }
    const f = document.activeElement;
    if (f && st.root.contains(f) && /^(INPUT|TEXTAREA|SELECT)$/.test(f.tagName)) renderProfileList(); else render();
  }

  /** Giờ:phút của một thời điểm; khác ngày hôm nay thì ghi thêm "ngày mai" hoặc ngày/tháng. */
  function fmtWhen(ms) {
    const d = new Date(ms), now = new Date(), p = (n) => String(n).padStart(2, "0");
    const hm = p(d.getHours()) + ":" + p(d.getMinutes());
    if (d.toDateString() === now.toDateString()) return hm;
    const tmr = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
    return hm + (d.toDateString() === tmr.toDateString() ? " ngày mai" : " ngày " + d.getDate() + "/" + (d.getMonth() + 1));
  }

  /**
   * Lịch tự chạy: bật/tắt, số lần mỗi ngày, khung giờ, và tình trạng hiện tại (bao nhiêu profile, lượt kế lúc nào).
   * Ước lượng luôn xem khung giờ có đủ cho ngần ấy profile không, để người dùng biết khi nào phải tăng số luồng.
   */
  function renderAutoBar() {
    const s = st.settings || {}, a = st.auto || {}, on = s.autoRun === true;
    const save = async (patch) => { await saveSettings(patch); await load(); render(); };
    const chk = el("input", { type: "checkbox", checked: on, onchange: () => save({ autoRun: chk.checked }) });
    const num = (key, val, min, max, label) => { const i = numberInput(val, (v) => { if (Number.isFinite(v)) save({ [key]: Math.floor(v) }); }, { min, max, step: 1 }); i.setAttribute("aria-label", label); return i; };
    const start = s.autoStartHour == null ? 8 : s.autoStartHour, end = s.autoEndHour == null ? 23 : s.autoEndHour, per = s.autoRunsPerDay || 1;
    let status, warn = "";
    if (!on) status = "Đang tắt. Bật lên thì app tự chạy mọi profile đã có nguồn video, mỗi profile vào một giờ ngẫu nhiên trong khung giờ, không cần tick hay bấm Chạy. App phải đang mở.";
    else if (!a.eligible) status = "Chưa có profile nào có nguồn video nên chưa có gì để chạy. Thêm nguồn cho profile ở bảng dưới.";
    else {
      status = a.eligible + " profile có nguồn sẽ tự chạy. " + (a.gpmDown ? "Chưa kết nối được GPM Login nên lịch đang đứng yên; mở GPM lên là chạy tiếp."
        : a.running ? "Đang chạy một lượt."
        : a.pausedUntil ? "Đang nghỉ tới " + fmtWhen(a.pausedUntil) + " vì bạn vừa bấm Dừng (tắt rồi bật lại ô này để chạy tiếp ngay)."
        : a.due ? a.due + " profile đang tới lượt, sẽ bắt đầu trong vòng một phút."
        : a.next ? "Lượt kế: " + a.next.name + " lúc " + fmtWhen(a.next.at) + "." : "");
      // Mỗi lượt ≈ số video × thời gian xem trung bình + khoảng 1 phút mở/đóng profile và nghỉ giữa các video.
      const perRunMin = ((s.videosPerRun || 5) * (((s.watchMinSec || 45) + (s.watchMaxSec || 120)) / 2 + 8)) / 60 + 1;
      const needH = (a.eligible * per * perRunMin) / 60 / (s.concurrency || 1), haveH = end - start;
      if (needH > haveH) warn = "Khung giờ không đủ: " + a.eligible + " profile × " + per + " lần cần khoảng " + Math.ceil(needH) + " giờ, khung chỉ có " + haveH + " giờ. Tăng số luồng ở Cách chạy, nới khung giờ hoặc giảm số lần; nếu không, một số profile sẽ bị bỏ lượt.";
    }
    // Những profile có nguồn nhưng không nằm trong lịch, kèm lý do, để khỏi thắc mắc "sao profile này không tự chạy".
    const skipped = on ? [a.excluded ? a.excluded + " profile đang được Tạo kênh tự động nuôi theo lịch riêng nên không nằm trong lịch này (nuôi xong ở đó sẽ tự vào đây)" : "",
      a.missing ? a.missing + " profile đã bị xóa khỏi GPM nên bị bỏ qua" : ""].filter(Boolean).join("; ") : "";
    if (on && !a.eligible && (a.excluded || a.gpmDown)) status = a.gpmDown ? "Chưa kết nối được GPM Login nên lịch đang đứng yên; mở GPM lên là chạy tiếp." : "Hiện chưa có profile nào trong lịch này.";
    if (skipped) status += " " + skipped.charAt(0).toUpperCase() + skipped.slice(1) + ".";
    return el("div", { class: "nn-auto" + (on ? " on" : "") },
      el("div", { class: "nn-auto-row" },
        el("label", { class: "nn-chk nn-auto-chk" }, chk, " Tự chạy theo lịch"),
        el("span", { class: "nn-auto-opts" }, "mỗi profile ", num("autoRunsPerDay", per, 1, 6, "Số lần chạy mỗi ngày của mỗi profile"), " lần mỗi ngày, từ ", num("autoStartHour", start, 0, 23, "Giờ bắt đầu"), " giờ đến ", num("autoEndHour", end, 1, 24, "Giờ kết thúc"), " giờ")),
      el("div", { class: "nn-muted nn-auto-status", text: status }),
      warn ? el("div", { class: "nn-auto-warn", text: warn }) : null);
  }

  /** Thông tin quản lý của một profile GPM: nguồn video, lần chạy gần nhất. */
  function rowInfo(gpmId) {
    const np = nurtureProfileForGpm(gpmId);
    const src = (np && np.source && typeof np.source === "object") ? np.source : {};
    const nCh = Array.isArray(src.channels) ? src.channels.length : 0, nKw = Array.isArray(src.keywords) ? src.keywords.length : 0, nVid = Array.isArray(src.videos) ? src.videos.length : 0;
    // runs.json xếp cũ trước mới sau -> phải lấy lần chạy CUỐI của profile, không phải lần đầu.
    const run = st.runs.slice().reverse().find((r) => String(r.gpmProfileId || r.profileId) === String(gpmId) || (np && String(r.profileId) === String(np.id))) || null;
    const lastAt = (run && run.at) || (np && np.lastRunAt) || "";
    const errors = run && Array.isArray(run.errors) ? run.errors.length : 0;
    const hasSource = nCh + nKw + nVid > 0;
    // Vấn đề của lần chạy gần nhất, đã xếp loại (tiến trình chính tính); profile có nguồn mà quá 3 ngày chưa chạy thì coi là bị bỏ quên.
    const issue = (st.health && st.health.issues && st.health.issues[String(gpmId)]) || null;
    const stale = hasSource && (!lastAt || Date.now() - Date.parse(lastAt) > STALE_MS);
    const ytRec = (st.channelChecks || {})[String(gpmId)];
    return { np, nCh, nKw, nVid, hasSource, run, lastAt, errors, issue, stale, yt: ytRec ? ytRec.status : "", fromGroup: !!(np && np.sourceFromGroup) };
  }
  const VIEWS = [["all", "Tất cả"], ["action", "Cần bạn xử lý"], ["stale", "Quá 3 ngày chưa chạy"], ["ready", "Đã có nguồn"], ["nosource", "Chưa có nguồn"], ["never", "Chưa chạy lần nào"], ["error", "Lần trước có lỗi"],
    ["ythas", "Có kênh"], ["ytnone", "Chưa có kênh"], ["ytout", "Đã đăng xuất"], ["ytunchecked", "Chưa kiểm kênh"]];
  const STALE_MS = 3 * 86400000;
  function inView(view, info) {
    if (view === "action") return !!(info.issue && info.issue.action);
    if (view === "stale") return info.stale;
    if (view === "ready") return info.hasSource;
    if (view === "nosource") return !info.hasSource;
    if (view === "never") return !info.lastAt;
    if (view === "error") return info.errors > 0;
    if (view === "ythas") return info.yt === "has";
    if (view === "ytnone") return info.yt === "none";
    if (view === "ytout") return info.yt === "loggedout";
    if (view === "ytunchecked") return !info.yt;
    return true;
  }

  function runFields() {
    const s = st.settings || {};
    const concSel = numberInput(s.concurrency || 2, (v) => {
      if (Number.isFinite(v) && v >= 1 && v <= 10) {
        saveSettings({ concurrency: Math.floor(v) });
      }
    }, { min: 1, max: 10, step: 1, title: "Số luồng chạy đồng thời (1-10)" });
    concSel.style.width = "60px";

    const vprInp = numberInput(s.videosPerRun || 5, (v) => {
      if (Number.isFinite(v) && v >= 1) {
        saveSettings({ videosPerRun: Math.floor(v) });
      }
    }, { min: 1, max: 100, step: 1, title: "Video mỗi lần chạy" });
    vprInp.style.width = "80px";

    const sprInp = numberInput(s.maxSuggestedPerRun || 1, (v) => {
      if (Number.isFinite(v) && v >= 0) {
        saveSettings({ maxSuggestedPerRun: Math.floor(v) });
      }
    }, { min: 0, max: 50, step: 1, title: "Video gợi ý tối đa mỗi lần chạy" });
    sprInp.style.width = "80px";

    const hostInp = el("input", {
      type: "text",
      value: s.gpmHost || "127.0.0.1:19995",
      placeholder: "127.0.0.1:19995",
      title: "GPM API host (host:port)",
    });
    hostInp.style.width = "170px";
    hostInp.addEventListener("change", async () => {
      const val = hostInp.value.trim();
      if (!val) return;
      const ok = await saveSettings({ gpmHost: val });
      if (!ok) return;
      await loadGpm();
      render();
    });

    return [
      el("label", { class: "nn-field" }, "Số profile chạy cùng lúc", concSel),
      el("label", { class: "nn-field" }, "Số video mỗi lần chạy", vprInp),
      el("label", { class: "nn-field" }, "Video gợi ý tối đa mỗi lần", sprInp),
      el("label", { class: "nn-field" }, "Địa chỉ GPM Login", hostInp)];
  }

  function renderTable() {
    const tbody = el("tbody", { id: "nurture-profile-list" });
    populateProfileList(tbody);
    const th = (text, cls) => el("th", cls ? { class: cls, text } : { text });
    const shown = visibleProfiles(), allOn = shown.length > 0 && shown.every((p) => st.selected.has(String(p.profileId || p.id)));
    return el("div", { class: "pfd-tablewrap" }, el("table", { class: "pfd-table" },
      el("thead", {}, el("tr", {},
        el("th", { class: "pfd-chk" }, el("input", { type: "checkbox", checked: allOn, "aria-label": "Tick tất cả profile đang hiện", onchange: (e) => { for (const p of visibleProfiles()) { const id = String(p.profileId || p.id); if (e.target.checked) st.selected.add(id); else st.selected.delete(id); } render(); } })),
        th("STT", "pfd-num"), th("Profile"), th("Nhóm"), th("Kênh YouTube"), th("Tên kênh"), th("Nguồn video"), th("Proxy"), th("Lần chạy gần nhất"), th("Kết quả"), th("Tự chạy kế"), el("th", { class: "pfd-act" }, el("span", { class: "pfx-sr", text: "Thao tác" })))),
      tbody));
  }

  /** Các profile khớp ô tìm, nhóm và ô lọc nhanh đang chọn. */
  function visibleProfiles() {
    const q = toText(st.search).trim().toLowerCase(), gf = st.groupFilter;
    return st.gpm.filter((p) => {
      const pid = String(p.profileId || p.id);
      if (gf && String(p.groupId) !== gf) return false;
      if (q && !(toText(p.name || "").toLowerCase().includes(q) || pid.toLowerCase().includes(q))) return false;
      return inView(st.view, rowInfo(pid));
    });
  }

  /** Dòng "tự chạy: giờ" dưới lần chạy gần nhất, khi lịch tự chạy đang bật và profile này nằm trong lịch. */
  function autoNext(pid) {
    const a = st.auto, at = a && a.enabled && a.nextByGpm ? a.nextByGpm[pid] : 0;
    if (!at) return null;
    return el("div", { class: "nn-muted nn-auto-next", text: at <= Date.now() + 60000 ? "tự chạy: tới lượt" : "tự chạy: " + fmtWhen(at) });
  }

  function populateProfileList(tbody) {
    tbody.replaceChildren();
    const shown = visibleProfiles();
    paintCount();
    const dim = (text) => el("span", { class: "pfd-dim", text });
    if (!shown.length) {
      tbody.appendChild(el("tr", { class: "pfd-none" }, el("td", { colspan: "12", text: st.gpm.length ? "Không có profile nào khớp bộ lọc." : "Chưa đọc được profile nào từ GPM Login. Kiểm tra GPM đã mở và địa chỉ GPM ở Cài đặt chung." })));
      return;
    }
    shown.forEach((p, index) => {
      const pid = String(p.profileId || p.id), info = rowInfo(pid), name = toText(p.name || pid);
      const gObj = st.groups.find((g) => String(g.id || g) === String(p.groupId));
      // Kết quả kiểm kênh YouTube gần nhất: có kênh / chưa có kênh / đã đăng xuất.
      const c = (st.channelChecks || {})[pid], err = st.ytErrors[pid];
      const yt = st.ytCheck.running && st.ytCheck.name === name ? el("span", { class: "pfd-st run" }, el("span", { class: "pfx-spin", "aria-hidden": "true" }), "Đang kiểm")
        : !c ? (err ? dot("bad", "Không mở được", err) : dim("Chưa kiểm"))
        : dot(c.status === "has" ? "ok" : c.status === "none" ? "warn" : c.status === "loggedout" ? "bad" : "", c.status === "has" ? "Có kênh" : c.status === "none" ? "Chưa có kênh" : c.status === "loggedout" ? "Đã đăng xuất" : "Không rõ",
            (c.checkedAt ? "Kiểm " + new Date(c.checkedAt).toLocaleDateString("vi-VN") : "") + (err ? ". Lượt kiểm vừa rồi không mở được profile: " + err : ""));
      const toggle = (on) => { if (on === undefined ? !st.selected.has(pid) : on) st.selected.add(pid); else st.selected.delete(pid); render(); };
      const srcBits = [info.nCh && info.nCh + " kênh", info.nKw && info.nKw + " từ khóa", info.nVid && info.nVid + " video"].filter(Boolean);
      const r = info.run, at = st.auto && st.auto.enabled && st.auto.nextByGpm ? st.auto.nextByGpm[pid] : 0;
      const result = !info.lastAt ? dim("—")
        : info.issue ? el("span", { class: info.issue.action ? "pfd-err" : "pfd-warn", title: info.issue.fix + "\n\n" + info.issue.message, text: info.issue.label })
        : r ? el("span", { class: info.errors ? "pfd-err" : "", text: "xem " + (r.watched || 0) + (r.liked ? " · like " + r.liked : "") + (r.commented ? " · bình luận " + r.commented : "") + (info.errors ? " · " + info.errors + " lỗi" : "") }) : dim("—");
      const tr = el("tr", { class: (st.selected.has(pid) ? "on" : "") + (st.curGpmId === pid ? " open" : "") },
        el("td", { class: "pfd-chk" }, el("input", { type: "checkbox", checked: st.selected.has(pid), "aria-label": "Tick chạy " + name, onchange: (e) => toggle(e.target.checked) })),
        el("td", { class: "pfd-num", text: String(index + 1) }),
        el("td", { class: "pfd-strong", text: name }),
        el("td", { text: gObj ? toText(gObj.name) : "" }),
        el("td", {}, yt),
        el("td", { class: "pfd-clip" }, c && c.channelName ? c.channelName : dim("—")),
        el("td", {}, info.hasSource ? el("span", { title: info.fromGroup ? "Nguồn lấy từ nguồn mặc định của nhóm. Bấm Sửa nguồn để đặt nguồn riêng cho profile này." : "", text: srcBits.join(" · ") + (info.fromGroup ? " · theo nhóm" : "") }) : dot("warn", "Chưa có nguồn")),
        el("td", {}, isMissingProxy(p) ? dot("warn", "Chưa có", "Profile này chưa gắn proxy trong GPM") : dot("ok", "Có")),
        el("td", {}, info.lastAt ? fmtDate(info.lastAt) : dim("chưa chạy")),
        el("td", { class: "pfd-clip" }, result),
        el("td", {}, at ? (at <= Date.now() + 60000 ? "tới lượt" : fmtWhen(at)) : dim("—")),
        el("td", { class: "pfd-act" }, el("button", { class: "pfd-link", type: "button", text: info.hasSource ? "Sửa nguồn" : "Thêm nguồn", onclick: () => { st.curGpmId = pid; render(); } })));
      tr.addEventListener("click", (e) => { if (!e.target.closest("input, button, select, a")) toggle(); });
      tbody.appendChild(tr);
    });
  }

  function renderEditor() {
    const pane = el("div", { class: "nn-editor" });
    const pid = st.curGpmId;
    const gpmProfile = st.gpm.find((p) => String(p.profileId || p.id) === pid);
    if (!gpmProfile) {
      pane.appendChild(el("div", { class: "nn-empty", text: "Không tìm thấy GPM profile này." }));
      return pane;
    }
    let nurtureP = nurtureProfileForGpm(pid);
    if (!nurtureP) {
      // Tạo mới
      nurtureP = {
        id: null,
        gpmProfileId: pid,
        name: gpmProfile.name || pid,
        groupId: gpmProfile.groupId == null ? null : gpmProfile.groupId,
        source: {},
        createdAt: new Date().toISOString(),
        lastRunAt: null,
        lastResult: null,
      };
    }
    const source = (nurtureP.source && typeof nurtureP.source === "object") ? nurtureP.source : {};
    const channelsArr = Array.isArray(source.channels) ? source.channels : [];
    const keywordsArr = Array.isArray(source.keywords) ? source.keywords : [];
    const videosArr = Array.isArray(source.videos) ? source.videos : [];
    let sType = sourceTypeLabel(source);

    // Header
    pane.appendChild(el("div", { class: "nn-editor-head" },
      el("h3", { text: toText(gpmProfile.name || pid) }),
      el("button", { class: "btn btn-secondary nn-mini nn-close", type: "button", text: "Đóng", onclick: () => { st.curGpmId = null; render(); } }),
      el("span", { class: "nn-muted", text: "Profile ID: " + pid }),
      nurtureP.lastRunAt ? el("span", { class: "nn-muted", text: "Chạy gần nhất: " + fmtDate(nurtureP.lastRunAt) }) : null,
      el("button", {
        class: "btn btn-secondary",
        text: "Xoá cấu hình",
        onclick: async () => {
          if (!nurtureP.id) { toast("Chưa có cấu hình để xoá.", "warning"); return; }
          if (typeof window.appConfirm === "function") {
            const ok = await window.appConfirm("Xoá cấu hình nuôi kênh cho profile này?");
            if (!ok) return;
          }
          await removeProfile(nurtureP.id);
          render();
        },
      })));

    // Source mode
    const channelsTa = el("textarea", {
      rows: 5,
      placeholder: "Mỗi dòng một kênh: @handle hoặc UC... hoặc link youtube.com/@handle",
      text: channelsArr.join("\n"),
    });
    const keywordsTa = el("textarea", {
      rows: 5,
      placeholder: "Mỗi dòng một từ khóa, ví dụ: review iphone 15",
      text: keywordsArr.join("\n"),
    });

    const srcSel = el("select", {});
    srcSel.appendChild(el("option", { value: "channels", text: "Kênh đối thủ" }));
    srcSel.appendChild(el("option", { value: "keywords", text: "Từ khóa" }));
    srcSel.appendChild(el("option", { value: "mixed", text: "Cả kênh và từ khóa" }));
    srcSel.value = sType;

    const videoCount = el("span", { class: "nn-muted", text: videosArr.length ? "Video import: " + videosArr.length : "" });

    const saveSource = () => {
      const ch = channelsTa.value.split("\n").map((s) => s.trim()).filter(Boolean);
      const kw = keywordsTa.value.split("\n").map((s) => s.trim()).filter(Boolean);
      const hasCh = ch.length > 0;
      const hasKw = kw.length > 0;
      let type = sType;
      if (hasCh && hasKw) type = "mixed";
      else if (hasCh) type = "channels";
      else if (hasKw) type = "keywords";
      const newSource = { ...source, type, channels: ch, keywords: kw };
      saveProfile({ ...nurtureP, gpmProfileId: pid, name: gpmProfile.name || pid, source: newSource, sourceFromGroup: false }).then(renderProfileList);
    };
    channelsTa.addEventListener("blur", saveSource);
    keywordsTa.addEventListener("blur", saveSource);
    srcSel.addEventListener("change", () => {
      sType = srcSel.value;
      saveSource();
    });

    const srcSection = el("div", { class: "card-section nn-section" },
      el("div", { class: "card-section-title", text: "📥 Nguồn video" }),
      el("div", { class: "form-group" },
        el("label", { text: "Chế độ nguồn" }, srcSel)),
      el("div", { class: "form-group" },
        el("label", { text: "Kênh đối thủ (mỗi dòng một kênh)" }),
        channelsTa),
      el("div", { class: "form-group" },
        el("label", { text: "Từ khóa (mỗi dòng một từ khóa)" }),
        keywordsTa),
      videoCount);
    pane.appendChild(srcSection);

    // Chép nguồn của profile này cho các profile khác đang tick: khỏi nhập lại từng cái
    const others = [...st.selected].filter((id) => id !== pid);
    pane.appendChild(el("div", { class: "card-section nn-section nn-copy" },
      el("div", { class: "card-section-title", text: "Dùng lại nguồn này" }),
      el("p", { class: "nn-muted", text: others.length ? "Chép kênh đối thủ và từ khóa của profile này sang " + others.length + " profile khác đang tick. Nguồn cũ của các profile đó bị thay." : "Tick thêm profile khác trong bảng để chép nguồn này sang cho chúng." }),
      el("button", { class: "btn btn-secondary", type: "button", disabled: !others.length, text: others.length ? "Chép cho " + others.length + " profile đang tick" : "Chép cho profile đang tick",
        onclick: async () => {
          const ch = channelsTa.value.split("\n").map((x) => x.trim()).filter(Boolean), kw = keywordsTa.value.split("\n").map((x) => x.trim()).filter(Boolean);
          if (!ch.length && !kw.length) { toast("Profile này chưa có kênh đối thủ hay từ khóa để chép.", "warning"); return; }
          if (typeof window.appConfirm === "function" && !(await window.appConfirm("Chép " + ch.length + " kênh đối thủ và " + kw.length + " từ khóa sang " + others.length + " profile đang tick?\n\nNguồn cũ của các profile đó bị thay."))) return;
          const type = ch.length && kw.length ? "mixed" : ch.length ? "channels" : "keywords";
          let done = 0;
          for (const id of others) {
            const g = st.gpm.find((x) => String(x.profileId || x.id) === id); if (!g) continue;
            const cur = nurtureProfileForGpm(id) || { id: null, gpmProfileId: id, groupId: g.groupId == null ? null : g.groupId, createdAt: new Date().toISOString(), lastRunAt: null, lastResult: null };
            const curSrc = (cur.source && typeof cur.source === "object") ? cur.source : {};
            if (await saveProfile({ ...cur, gpmProfileId: id, name: g.name || id, sourceFromGroup: false, source: { ...curSrc, type, channels: ch, keywords: kw } })) done++;
          }
          toast("Đã chép nguồn cho " + done + " / " + others.length + " profile.");
          render();
        } })));

    return pane;
  }

  /** Viết thử: dán một tiêu đề video, xem AI sẽ bình luận thế nào. Không mở trình duyệt, không đăng gì. */
  function renderTryComment() {
    const t = st.tryC || (st.tryC = { title: "", busy: false, out: [], error: "", video: "" });
    const inp = el("input", { type: "text", class: "nn-try-inp", value: t.title, placeholder: "Dán link (hoặc tiêu đề) một video để xem AI viết thử", "aria-label": "Link hoặc tiêu đề video để viết thử", oninput: (e) => { t.title = e.target.value; } });
    const go = async () => {
      if (t.busy || !t.title.trim()) return;
      t.busy = true; t.error = ""; render();
      try {
        const r = await api().tryComment({ title: t.title.trim() });
        if (r && r.ok) { t.out.unshift(r.text); t.video = r.title || ""; } else t.error = (r && r.error) || "AI không viết được";
        if (t.out.length > 5) t.out.length = 5;
      } catch (e) { t.error = cleanError(e); }
      t.busy = false; render();
    };
    inp.addEventListener("keydown", (e) => { if (e.key === "Enter") go(); });
    return el("div", { class: "nn-try" },
      el("div", { class: "nn-try-row" }, inp, el("button", { class: "btn btn-secondary", type: "button", disabled: t.busy, text: t.busy ? (/youtu\.?be/i.test(t.title) ? "Đang đọc video…" : "AI đang viết…") : t.out.length ? "Viết câu khác" : "Viết thử", onclick: go })),
      el("div", { class: "nn-muted nn-try-hint", text: t.video ? "Video: " + t.video : "Dán link thì AI đọc cả mô tả và bình luận có sẵn như lúc chạy thật (mất khoảng 15 giây). Dán tiêu đề thì nhanh hơn nhưng AI chỉ biết tiêu đề." }),
      t.error ? el("div", { class: "nn-muted nn-bad", text: t.error }) : null,
      t.out.length ? el("ul", { class: "nn-try-out" }, t.out.map((x) => el("li", { text: x }))) : null);
  }

  /** Cách chạy: áp dụng cho MỌI profile (không phải của riêng profile đang mở). Mặc định thu gọn. */
  function renderSettings() {
    const pane = el("div", { class: "nn-settings-body" });
    pane.appendChild(el("div", { class: "card-section nn-section" },
      el("div", { class: "card-section-title", text: "⚙️ Mỗi lần chạy" }),
      el("div", { class: "nn-row" }, runFields())));

    // Watch settings
    const s = st.settings || {};
    const watchMinInp = numberInput(s.watchMinSec || 45, (v) => {
      if (Number.isFinite(v) && v >= 0) saveSettings({ watchMinSec: Math.floor(v) });
    }, { min: 0, max: 3600, step: 1, title: "Thời gian xem tối thiểu (giây)" });
    watchMinInp.style.width = "100px";
    const watchMaxInp = numberInput(s.watchMaxSec || 120, (v) => {
      if (Number.isFinite(v) && v >= 0) saveSettings({ watchMaxSec: Math.floor(v) });
    }, { min: 0, max: 3600, step: 1, title: "Thời gian xem tối đa (giây)" });
    watchMaxInp.style.width = "100px";
    const skipAdsChk = el("input", { type: "checkbox", checked: s.skipAds !== false, onchange: () => saveSettings({ skipAds: skipAdsChk.checked }) });
    const seekInp = numberInput(s.seekChance || 0.3, (v) => {
      if (Number.isFinite(v) && v >= 0 && v <= 1) saveSettings({ seekChance: v });
    }, { min: 0, max: 1, step: 0.05 });
    seekInp.style.width = "80px";

    const watchSection = el("div", { class: "card-section nn-section" },
      el("div", { class: "card-section-title", text: "👁️ Xem video" }),
      el("div", { class: "nn-row" },
        el("label", { class: "nn-field" }, "Xem ít nhất (giây)", watchMinInp),
        el("label", { class: "nn-field" }, "Xem nhiều nhất (giây)", watchMaxInp),
        el("label", { class: "nn-chk" }, skipAdsChk, " Bỏ qua quảng cáo"),
        el("label", { class: "nn-field" }, "Xác suất tua video (0–1)", seekInp)));
    pane.appendChild(watchSection);

    // Interactions
    const likeRateInp = numberInput(s.likeRate || 0.2, (v) => {
      if (Number.isFinite(v)) saveSettings({ likeRate: Math.max(0, Math.min(1, v)) });
    }, { min: 0, max: 1, step: 0.05 });
    likeRateInp.style.width = "80px";
    const dislikeRateInp = numberInput(s.dislikeRate || 0, (v) => {
      if (Number.isFinite(v)) saveSettings({ dislikeRate: Math.max(0, Math.min(1, v)) });
    }, { min: 0, max: 1, step: 0.05 });
    dislikeRateInp.style.width = "80px";
    const commentRateInp = numberInput(s.commentRate || 0.1, (v) => {
      if (Number.isFinite(v)) saveSettings({ commentRate: Math.max(0, Math.min(1, v)) });
    }, { min: 0, max: 1, step: 0.05 });
    commentRateInp.style.width = "80px";

    const maxLikesRunInp = numberInput(s.maxLikesPerRun || 3, (v) => {
      if (Number.isFinite(v)) saveSettings({ maxLikesPerRun: Math.max(0, Math.floor(v)) });
    }, { min: 0, step: 1 });
    maxLikesRunInp.style.width = "80px";
    const maxCommentsRunInp = numberInput(s.maxCommentsPerRun || 1, (v) => {
      if (Number.isFinite(v)) saveSettings({ maxCommentsPerRun: Math.max(0, Math.floor(v)) });
    }, { min: 0, step: 1 });
    maxCommentsRunInp.style.width = "80px";
    const maxLikesDayInp = numberInput(s.maxLikesPerDay || 10, (v) => {
      if (Number.isFinite(v)) saveSettings({ maxLikesPerDay: Math.max(0, Math.floor(v)) });
    }, { min: 0, step: 1 });
    maxLikesDayInp.style.width = "80px";
    const maxCommentsDayInp = numberInput(s.maxCommentsPerDay || 3, (v) => {
      if (Number.isFinite(v)) saveSettings({ maxCommentsPerDay: Math.max(0, Math.floor(v)) });
    }, { min: 0, step: 1 });
    maxCommentsDayInp.style.width = "80px";
    const cmtAfterInp = numberInput(s.commentAfterDays == null ? 3 : s.commentAfterDays, (v) => {
      if (Number.isFinite(v)) saveSettings({ commentAfterDays: Math.max(0, Math.floor(v)) });
    }, { min: 0, step: 1, title: "Profile mới thêm vào Nuôi kênh (kể cả kênh vừa tạo tự động) chỉ xem và like trong số ngày này, sau đó mới bình luận. 0 = bình luận ngay." });
    cmtAfterInp.style.width = "80px";

    const aiChk = el("input", { type: "checkbox", checked: s.aiComment !== false, onchange: async () => { await saveSettings({ aiComment: aiChk.checked }); render(); } });
    const intSection = el("div", { class: "card-section nn-section" },
      el("div", { class: "card-section-title", text: "👍 Tương tác" }),
      el("label", { class: "nn-chk nn-ai-chk" }, aiChk, " Để AI viết bình luận theo nội dung video"),
      el("p", { class: "nn-muted nn-ai-note", text: s.aiComment !== false
        ? "App đọc tiêu đề, mô tả và vài bình luận có sẵn của video, nhờ nguồn AI ở Cài đặt chung viết một câu bằng đúng ngôn ngữ của video, rồi gõ từng chữ như người thật. Mỗi câu một kiểu (phản ứng ngắn, câu hỏi, liên hệ bản thân…). Câu nào nghe máy móc hoặc khen chung chung thì app bỏ, không đăng. Có bình luận hay không là theo Tỉ lệ bình luận bên dưới."
        : "Đang tắt: app chỉ bình luận nếu bạn bật Adapter bình luận ở dưới và điền selector." }),
      s.aiComment !== false ? renderTryComment() : null,
      el("div", { class: "nn-row" },
        el("label", { class: "nn-field" }, "Tỉ lệ like", likeRateInp),
        el("label", { class: "nn-field" }, "Tỉ lệ dislike", dislikeRateInp),
        el("label", { class: "nn-field" }, "Tỉ lệ bình luận", commentRateInp)),
      el("div", { class: "nn-row" },
        el("label", { class: "nn-field" }, "Like tối đa mỗi lần chạy", maxLikesRunInp),
        el("label", { class: "nn-field" }, "Bình luận tối đa mỗi lần chạy", maxCommentsRunInp),
        el("label", { class: "nn-field" }, "Like tối đa mỗi ngày", maxLikesDayInp),
        el("label", { class: "nn-field" }, "Bình luận tối đa mỗi ngày", maxCommentsDayInp),
        el("label", { class: "nn-field" }, "Profile mới: bình luận sau (ngày)", cmtAfterInp)));
    pane.appendChild(intSection);

    // Comment adapter
    const ca = s.commentAdapter || {};
    const caEnabled = el("input", { type: "checkbox", checked: ca.enabled === true, onchange: () => saveSettings({ commentAdapter: { ...ca, enabled: caEnabled.checked } }) });
    const openSel = el("input", { type: "text", value: ca.openSelector || "", placeholder: "CSS selector mở hộp bình luận", onblur: () => saveSettings({ commentAdapter: { ...ca, openSelector: openSel.value } }) });
    const sugSel = el("input", { type: "text", value: ca.suggestionSelector || "", placeholder: "CSS selector ô gợi ý bình luận", onblur: () => saveSettings({ commentAdapter: { ...ca, suggestionSelector: sugSel.value } }) });
    const sendSel = el("input", { type: "text", value: ca.sendSelector || "", placeholder: "CSS selector nút gửi", onblur: () => saveSettings({ commentAdapter: { ...ca, sendSelector: sendSel.value } }) });
    const waitInp = numberInput(ca.waitMs || 4000, (v) => {
      if (Number.isFinite(v) && v >= 0) saveSettings({ commentAdapter: { ...ca, waitMs: Math.floor(v) } });
    }, { min: 0, max: 120000, step: 100 });
    waitInp.style.width = "100px";

    const caSection = el("div", { class: "card-section nn-section" },
      el("div", { class: "card-section-title" },
        el("label", { class: "nn-chk" }, caEnabled, " Adapter bình luận (cách cũ: bấm câu gợi ý có sẵn, chỉ dùng khi tắt AI viết bình luận)")),
      el("div", { class: "form-group" },
        el("label", { text: "Open selector" }), openSel),
      el("div", { class: "form-group" },
        el("label", { text: "Suggestion selector" }), sugSel),
      el("div", { class: "form-group" },
        el("label", { text: "Send selector" }), sendSel),
      el("div", { class: "form-group" },
        el("label", { text: "Thời gian chờ (ms)" }), waitInp));
    pane.appendChild(caSection);

    const det = el("details", { class: "nn-settings" + (st.settingsOpen ? " open" : "") });
    if (st.settingsOpen) det.open = true;
    det.addEventListener("toggle", () => { st.settingsOpen = det.open; });
    det.append(el("summary", {}, el("b", { text: "Cách chạy" }), el("span", { class: "nn-muted", text: " — số video, thời gian xem, tỉ lệ like và bình luận. Áp dụng cho mọi profile." })), pane);
    return det;
  }

  /** Các bình luận app đã đăng (mới trước): câu đã viết, profile nào, dưới video nào. Đây cũng là danh sách video app sẽ không bình luận lại. */
  function renderComments() {
    const list = st.comments || [];
    const section = el("div", { class: "card-section nn-cmt-section" },
      el("div", { class: "card-section-title", text: "💬 Bình luận đã đăng (" + list.length + ")" }),
      el("p", { class: "nn-muted nn-cmt-note", text: "Mỗi video chỉ nhận một bình luận từ các profile của bạn: video đã có trong danh sách này thì những profile khác sẽ bỏ qua. YouTube có thể giữ ẩn bình luận mà vẫn hiện cho chính người viết; muốn chắc người ngoài thấy thì bấm Mở bình luận." }));
    if (!list.length) { section.appendChild(el("div", { class: "nn-empty", text: "Chưa đăng bình luận nào." })); return section; }
    const open = async (c) => { try { const r = await api().openComment(c.videoId, c.commentId || ""); if (!r || !r.ok) toast((r && r.error) || "Không mở được", "error"); } catch (e) { toast(cleanError(e), "error"); } };
    section.appendChild(el("ul", { class: "nn-cmt-list" }, list.map((c) => el("li", { class: "nn-cmt" },
      el("div", { class: "nn-cmt-line" },
        el("div", { class: "nn-cmt-text", text: c.text || "(bấm câu gợi ý có sẵn của YouTube)" }),
        c.text && c.confirmed === false ? el("span", { class: "nn-cmt-warn", title: "App đã bấm gửi và YouTube đóng ô soạn, nhưng không thấy câu này hiện ra trong danh sách bình luận ngay sau đó.", text: "chưa thấy hiện" }) : null,
        c.videoId ? el("button", { type: "button", class: "nn-cmt-open", title: "Mở bằng trình duyệt của máy (không phải profile đã bình luận) để xem người ngoài có thấy bình luận không", text: c.commentId ? "Mở bình luận" : "Mở video", onclick: () => open(c) }) : null),
      el("div", { class: "nn-muted nn-cmt-meta", title: c.videoId ? "youtube.com/watch?v=" + c.videoId : "" },
        (c.profileName || c.gpmProfileId || c.profileId || "?") + " · " + fmtDate(c.at) + " · dưới video: " + (c.title || c.videoId || "không rõ") + (c.channel ? " (" + c.channel + ")" : ""))))));
    return section;
  }

  function renderLog() {
    const runs = st.runs.slice().reverse();
    const section = el("div", { class: "card-section nn-log-section" },
      el("div", { class: "card-section-title", text: "📜 Nhật ký (" + runs.length + " lần chạy gần nhất)" }));
    const logEl = el("div", { class: "nn-log", id: "nn-log" });
    populateLogNode(logEl);
    section.appendChild(logEl);
    return section;
  }

  /** Đổ nội dung log (live events + runs lịch sử) vào node cho trước. Dùng chung cho full render và cập nhật nhanh. */
  function populateLogNode(logEl) {
    if (!logEl) return;
    logEl.replaceChildren();
    const runs = st.runs.slice().reverse();
    if (!runs.length && !st.log.length) {
      logEl.appendChild(el("div", { class: "nn-empty", text: "Chưa có lần chạy nào." }));
      return;
    }
    for (const entry of st.log) {
      logEl.appendChild(el("div", { class: "nn-log-live" + (entry.err ? " err" : "") },
        el("span", { class: "nn-time", text: fmtDate(entry.t) }),
        " ",
        el("span", { text: entry.text || "" })));
    }
    for (const r of runs) {
      const ok = !(r.errors && r.errors.length);
      const line = el("div", { class: "nn-log-entry" + (ok ? "" : " err") });
      line.appendChild(el("span", { class: "nn-time", text: fmtDate(r.at) }));
      line.appendChild(el("span", { title: String(r.gpmProfileId || r.profileId || ""), text: " " + profileLabel(r.gpmProfileId || r.profileId || "?") }));
      line.appendChild(el("span", { text: " — xem " + (r.watched || 0) }));
      if (r.liked) line.appendChild(el("span", { text: " · like " + r.liked }));
      if (r.commented) line.appendChild(el("span", { text: " · cmt " + r.commented }));
      if (!ok) {
        line.appendChild(el("span", { class: "nn-err-badge", text: " " + r.errors.length + " lỗi" }));
      }
      logEl.appendChild(line);
    }
  }

  // Cập nhật nhanh danh sách profile: chỉ dựng lại #nurture-profile-list, không rebuild toàn bộ DOM.
  // Giữ focus cho ô tìm kiếm và select khi người dùng đang gõ/chọn.
  function renderProfileList() {
    if (!st.root) return;
    const list = st.root.querySelector("#nurture-profile-list");
    if (!list) { render(); return; }
    populateProfileList(list);
  }

  // Cập nhật nhanh vùng log: chỉ dựng lại #nn-log khi có progress event mới, không rebuild toàn bộ DOM.
  // Giữ focus cho textarea/input khi người dùng đang nhập liệu trong khi run đang chạy.
  function refreshLog() {
    if (!st.root) return;
    const logEl = st.root.querySelector("#nn-log");
    if (!logEl) return;
    populateLogNode(logEl);
  }

  function numberInput(value, onChange, opts) {
    const o = opts || {};
    const inp = el("input", {
      type: "number",
      step: o.step != null ? String(o.step) : "any",
      inputmode: Number.isInteger(o.step) || o.step === 1 ? "numeric" : "decimal",
    });
    if (o.min != null) inp.min = String(o.min);
    if (o.max != null) inp.max = String(o.max);
    if (o.title) inp.title = o.title;
    inp.value = value == null ? "" : String(value);
    inp.addEventListener("change", () => {
      const v = inp.value === "" ? null : Number(inp.value);
      onChange(Number.isFinite(v) ? v : null);
    });
    return inp;
  }

  // ------------------------------------------------------------------ mount
  function mount(root) {
    st.root = root;
    if (!st.ytUnsub && window.electronAPI.shared && window.electronAPI.shared.onChannelCheck) st.ytUnsub = window.electronAPI.shared.onChannelCheck(onChannelCheckEvent);
    if (st.progressUnsub) { try { st.progressUnsub(); } catch { /* ignore */ } }
    try {
      const a = api();
      if (a && a.onProgress) {
        st.progressUnsub = a.onProgress((data) => {
          if (!data) return;
          const status = data.status || data.type || "progress";
          st.log.unshift({
            t: data.at || new Date().toISOString(),
            text: formatNurtureEvent(data, profileLabel),
            err: status === "error",
          });
          if (st.log.length > 200) st.log.length = 200;
          // Cập nhật vùng log trực tiếp — không rebuild toàn bộ DOM để giữ focus cho các input đang nhập.
          refreshLog();
          // Lịch tự chạy bắt đầu/xong một mẻ: nạp lại trạng thái (nút Chạy, lần chạy gần nhất, lượt kế). Đang gõ dở thì chỉ làm mới bảng và log.
          if (status === "auto-start" || status === "auto-done") {
            load().then(() => {
              const f = document.activeElement;
              if (f && st.root && st.root.contains(f) && /^(INPUT|TEXTAREA|SELECT)$/.test(f.tagName)) { renderProfileList(); refreshLog(); } else render();
            });
          }
        });
      }
    } catch (e) { /* bỏ qua */ }
    Promise.all([load(), loadGpm()]).then(render);
    return {
      reload() { Promise.all([load(), loadGpm()]).then(render); },
    };
  }

  window.NurtureUI = { mount, formatNurtureEvent, isMissingProxy };
})();
