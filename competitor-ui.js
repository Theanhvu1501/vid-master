/* Tab "Video đối thủ": theo dõi các kênh cạnh tranh, chấm điểm video đột biến và tải về để phân tích.
 *
 * IIFE, dựng UI bằng DOM + textContent (không innerHTML với dữ liệu ngoài).
 * Pattern giống trend-ui.js: window.CompetitorUI.mount(root) -> { reload() }.
 */
(function () {
  "use strict";

  const api = () => window.electronAPI && window.electronAPI.competitor;

  // Icon nét mảnh cùng bộ với sidebar (lucide, viewBox 24)
  const ICONS = {
    users: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
    search: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
    plus: '<path d="M12 5v14"/><path d="M5 12h14"/>',
    trash: '<path d="M3 6h18"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>',
    settings: '<path d="M20 7h-9"/><path d="M14 17H5"/><circle cx="17" cy="17" r="3"/><circle cx="7" cy="7" r="3"/>',
    download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" x2="12" y1="15" y2="3"/>',
    refresh: '<path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/><path d="M8 16H3v5"/>',
    key: '<path d="m21 2-9.6 9.6"/><circle cx="7.5" cy="15.5" r="5.5"/><path d="m21 2-2 2"/><path d="m18 5 3 3"/>',
    folder: '<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/>',
    send: '<path d="m22 2-7 20-4-9-9-4Z"/><path d="M22 2 11 13"/>',
    play: '<polygon points="6 3 20 12 6 21 6 3"/>',
    external: '<path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>',
    check: '<path d="M20 6 9 17l-5-5"/>',
    info: '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/>',
    x: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
    flame: '<path d="M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.07-2.14-.22-4.05 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.15.43-2.29 1-3a2.5 2.5 0 0 0 2.5 2.5z"/>',
  };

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
  function icon(name, cls) {
    const s = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    s.setAttribute("class", "ico " + (cls || ""));
    s.setAttribute("viewBox", "0 0 24 24");
    s.setAttribute("aria-hidden", "true");
    s.innerHTML = ICONS[name] || "";
    return s;
  }
  const mkBtn = (label, iconName, props) => {
    const p = Object.assign({ type: "button" }, props || {});
    return el("button", p,
      iconName ? icon(iconName) : null,
      label ? el("span", { text: label }) : null);
  };

  const toast = (m, kind) => {
    if (typeof window.appToast === "function") window.appToast(m, { kind: kind || "success" });
  };

  const fmtNumber = (n) => {
    const x = Number(n);
    if (!Number.isFinite(x)) return "0";
    if (x >= 1e9) return (x / 1e9).toFixed(1).replace(/\.0$/, "") + "B";
    if (x >= 1e6) return (x / 1e6).toFixed(1).replace(/\.0$/, "") + "M";
    if (x >= 1e3) return (x / 1e3).toFixed(1).replace(/\.0$/, "") + "K";
    return String(Math.floor(x));
  };

  const fmtPct = (r) => {
    const x = Number(r);
    if (!Number.isFinite(x)) return "0%";
    return (x * 100).toFixed(2) + "%";
  };

  const cleanError = (e) => {
    const m = (e && (e.message || e.error)) || String(e || "");
    return m.replace(/^IPC call failed: /, "").replace(/^Error: /, "") || "Lỗi không xác định";
  };

  // ------------------------------------------------------------------ state
  const st = {
    root: null,
    settings: null,
    channels: [],
    videos: [],
    quota: null,
    busy: false,
    scanning: null,        // null | "all" | channelId
    downloading: false,
    progress: "",
    error: null,
    selected: new Set(),
    channelInput: "",
    nurtureOpen: false,
    nurtureLoading: false,
    nurtureError: null,
    nurtureProfiles: [],
    nurtureSelectedIds: new Set(),
    settingsOpen: false,
    settingsDraft: null,
    settingsMsg: null,
    progressUnsub: null,
  };

  // ------------------------------------------------------------------ load / save
  async function load() {
    try {
      const r = await api().getState();
      if (!r || !r.ok) throw new Error((r && r.error) || "Không lấy được trạng thái");
      st.settings = r.settings || null;
      st.channels = Array.isArray(r.channels) ? r.channels : [];
      st.videos = Array.isArray(r.videos) ? r.videos : [];
      st.quota = r.quota || null;
      st.error = null;
    } catch (e) {
      st.error = cleanError(e);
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

  // ------------------------------------------------------------------ actions
  async function addChannel() {
    const input = String(st.channelInput || "").trim();
    if (!input) { toast("Dán link kênh hoặc mã kênh vào ô trên.", "warning"); return; }
    if (!st.settings || !st.settings.hasApiKey) {
      toast("Chưa có YouTube API key. Mở tab Cài đặt chung để nhập.", "error");
      return;
    }
    st.busy = true; render();
    try {
      const r = await api().addChannel(input);
      if (!r || !r.ok) throw new Error(r && r.error);
      st.channelInput = "";
      st.channels = Array.isArray(r.channels) ? r.channels : st.channels;
      toast("Đã thêm kênh: " + (r.channel && r.channel.title ? r.channel.title : input));
    } catch (e) { toast(cleanError(e), "error"); }
    finally { st.busy = false; render(); }
  }

  async function removeChannel(channelId) {
    if (!channelId) return;
    try {
      const r = await api().removeChannel(channelId);
      if (!r || !r.ok) throw new Error(r && r.error);
      st.channels = Array.isArray(r.channels) ? r.channels : st.channels.filter((c) => c.channelId !== channelId);
    } catch (e) { toast(cleanError(e), "error"); }
  }

  async function doScan(channelId) {
    if (st.scanning) return;
    if (!st.settings || !st.settings.hasApiKey) { toast("Chưa có YouTube API key.", "error"); return; }
    st.scanning = channelId || "all";
    st.progress = channelId ? "Đang quét kênh…" : "Đang quét tất cả kênh…";
    render();
    try {
      const r = channelId ? await api().scanChannel(channelId) : await api().scan();
      if (!r || !r.ok) throw new Error(r && r.error);
      const bits = [];
      if (r.scanned != null) bits.push("đã quét " + r.scanned + " kênh");
      if (r.found != null) bits.push("thêm " + r.found + " video");
      toast(bits.length ? bits.join(", ") : "Quét xong.", r.stoppedByQuota ? "warning" : "success");
      await load();
    } catch (e) { toast(cleanError(e), "error"); }
    finally { st.scanning = null; st.progress = ""; render(); }
  }

  async function doDownload() {
    if (st.downloading) return;
    const ids = [...st.selected];
    if (!ids.length) { toast("Chưa chọn video nào.", "warning"); return; }
    if (!st.settings) return;
    const dl = st.settings.download || {};
    if (!dl.folder) {
      toast("Chưa chọn thư mục lưu.", "error");
      st.settingsOpen = true; render();
      return;
    }
    if (!dl.video) {
      toast("Tắt video = không tải gì. Bật Video trước.", "warning");
      return;
    }
    st.downloading = true;
    st.progress = "Đang tải " + ids.length + " video…";
    render();
    try {
      const r = await api().download(ids, dl);
      if (!r || !r.ok) throw new Error(r && r.error);
      toast("Đã tải " + (r.downloaded || ids.length) + " video.");
      st.selected.clear();
      await load();
    } catch (e) { toast(cleanError(e), "error"); }
    finally { st.downloading = false; st.progress = ""; render(); }
  }

  async function pickFolder() {
    try {
      const r = await api().chooseFolder();
      // Main trả `{ ok, folder }`; cũ chấp nhận `folderPath` cho tương thích.
      const folder = folderFromChooseResult(r);
      if (!folder) return;
      // Hộp cài đặt đang mở: cập nhật cả bản nháp để lần bấm "Lưu" sau không ghi đè.
      if (st.settingsDraft) {
        st.settingsDraft.download = Object.assign({}, st.settingsDraft.download || {}, { folder });
      }
      const currentDownload = (st.settings && st.settings.download) || {};
      const ok = await saveSettings({ download: Object.assign({}, currentDownload, { folder }) });
      if (!ok) return;
      // `saveSettings` đã cập nhật `st.settings` → `doDownload` sẽ thấy thư mục vừa chọn.
      render();
    } catch (e) { toast(cleanError(e), "error"); }
  }

  async function openVideo(videoId) {
    try { await api().openVideo(videoId); }
    catch (e) { toast(cleanError(e), "error"); }
  }

  async function openNurtureDialog() {
    const ids = [...st.selected];
    if (!ids.length) { toast("Chưa chọn video nào.", "warning"); return; }
    st.nurtureOpen = true;
    st.nurtureLoading = true;
    st.nurtureError = null;
    st.nurtureSelectedIds = new Set();
    render();
    try {
      const host = (st.settings && st.settings.gpmHost) || "127.0.0.1:19995";
      const r = await window.electronAPI.sheet.gpmListProfilesFull(host);
      if (!r || !r.ok) throw new Error((r && r.error) || "GPM không trả lời");
      st.nurtureProfiles = Array.isArray(r.profiles) ? r.profiles : [];
      st.nurtureLoading = false;
      render();
    } catch (e) {
      st.nurtureError = cleanError(e);
      st.nurtureLoading = false;
      toast(st.nurtureError, "error");
      render();
    }
  }

  async function doSendToNurture() {
    const ids = [...st.selected];
    const profileIds = [...st.nurtureSelectedIds];
    if (!ids.length) { toast("Chưa chọn video.", "warning"); return; }
    if (!profileIds.length) { toast("Chưa chọn GPM profile.", "warning"); return; }
    st.nurtureLoading = true;
    render();
    try {
      const r = await api().sendToNurture(ids, profileIds);
      if (!r || !r.ok) throw new Error(r && r.error);
      toast("Đã gửi " + ids.length + " video sang Nuôi kênh.");
      st.nurtureOpen = false;
    } catch (e) {
      const msg = cleanError(e);
      st.nurtureError = msg;
      toast(msg, "error");
    } finally {
      st.nurtureLoading = false;
      render();
    }
  }

  function closeNurtureDialog() {
    st.nurtureOpen = false;
    st.nurtureError = null;
    st.nurtureProfiles = [];
    st.nurtureSelectedIds = new Set();
    render();
  }

  // ------------------------------------------------------------------ render
  function render() {
    if (!st.root) return;
    const kids = [];
    kids.push(renderToolbar());
    if (st.error) {
      kids.push(el("div", { class: "card-section cv-alert" },
        el("p", { class: "cv-error" }, icon("info"), el("span", { text: st.error }))));
    }
    kids.push(renderSettings());
    kids.push(renderChannels());
    kids.push(renderResults());
    if (st.nurtureOpen) kids.push(renderNurtureDialog());
    st.root.replaceChildren(el("div", { class: "cv-wrap" }, kids));
  }

  function renderToolbar() {
    const s = st.settings;
    const hasKey = !!(s && s.hasApiKey);
    const q = st.quota;
    const quotaText = q && q.hasKey
      ? "Hạn mức: " + fmtNumber(q.used || 0) + " / " + fmtNumber(q.limit || 10000)
      : (hasKey ? "Hạn mức: —" : "Chưa có API key");
    const statusCls = hasKey ? "cv-status ok" : "cv-status warn";
    return el("div", { class: "tab-header cv-toolbar" },
      el("div", { class: "cv-title" },
        icon("users", "cv-title-ico"),
        el("div", {},
          el("h2", { text: "Video đối thủ" }),
          el("p", { class: "cv-sub", text: "Theo dõi kênh cạnh tranh, tìm video đột biến và tải về phân tích." }))),
      el("div", { class: "cv-toolbar-actions" },
        el("div", { class: statusCls },
          icon("key"),
          el("span", { text: hasKey ? "Có API key" : "Chưa có API key" })),
        el("div", { class: "cv-quota" },
          icon("flame"),
          el("span", { text: quotaText })),
        mkBtn("Cài đặt", "settings", { class: "btn btn-secondary", onclick: () => {
          st.settingsOpen = !st.settingsOpen;
          if (st.settingsOpen) st.settingsDraft = cloneSettings(st.settings);
          render();
        } }),
        mkBtn(st.scanning === "all" ? "Đang quét…" : "Quét tất cả", st.scanning === "all" ? null : "refresh", {
          class: "btn btn-primary",
          disabled: st.scanning != null || !hasKey || !st.channels.length,
          onclick: () => doScan(null),
        }, st.scanning === "all" ? el("span", { class: "spinner" }) : null)));
  }

  function renderSettings() {
    if (!st.settingsOpen) return null;
    const d = st.settingsDraft || cloneSettings(st.settings);
    const dl = d.download || {};
    const videoOn = dl.video !== false;

    const apiKeyInp = el("input", { type: "password", autocomplete: "off", placeholder: d.hasApiKey ? "Đã lưu — nhập key mới để thay, để trống để giữ nguyên" : "Nhập YouTube Data API v3 key" });
    apiKeyInp.value = "";
    apiKeyInp.addEventListener("input", () => { d._apiKeyDraft = apiKeyInp.value; });

    const recentInp = numberInput(d.recentDays, (v) => { d.recentDays = v; });
    const maxVidInp = numberInput(d.maxVideos, (v) => { d.maxVideos = v; });
    const minViewsInp = numberInput(d.minViews, (v) => { d.minViews = v; });
    const minOutlierInp = numberInput(d.minOutlier, (v) => { d.minOutlier = v; }, { step: "0.1" });
    const minErInp = numberInput(d.minEngagementRate, (v) => { d.minEngagementRate = v; }, { step: "0.001" });

    const folderInp = el("input", { type: "text", readonly: true, placeholder: "Chưa chọn thư mục", value: dl.folder || "" });
    const pickFolderBtn = mkBtn("Chọn thư mục", "folder", { class: "btn btn-secondary", onclick: pickFolder });

    const videoChk = checkbox("Video (file .mp4)", dl.video !== false, (v) => { dl.video = v; render(); });
    const thumbChk = checkbox("Thumbnail", dl.thumbnail !== false, (v) => { dl.thumbnail = v; });
    const descChk = checkbox("Mô tả", dl.description !== false, (v) => { dl.description = v; });
    const transChk = checkbox("Transcript (phụ đề)", dl.transcript !== false, (v) => { dl.transcript = v; });
    const audioChk = checkbox("Audio (mp3)", dl.audio !== false, (v) => { dl.audio = v; });
    // Khi tắt "Video", khoá các ô con (chỉ tải được khi có file video) và hiện ghi chú.
    thumbChk.disabled = !videoOn;
    descChk.disabled = !videoOn;
    transChk.disabled = !videoOn;
    audioChk.disabled = !videoOn;

    const concSel = el("select", {});
    concSel.append(el("option", { value: "1", text: "1 (tuần tự)" }));
    concSel.append(el("option", { value: "2", text: "2 (song song)" }));
    concSel.value = String(dl.concurrency == null ? 1 : dl.concurrency);
    concSel.addEventListener("change", () => { dl.concurrency = parseInt(concSel.value, 10) || 1; });

    const allOff = !dl.video && !dl.thumbnail && !dl.description && !dl.transcript && !dl.audio;
    const msg = el("div", { class: "cv-cfg-msg", role: "alert" });
    if (st.settingsMsg) {
      msg.className = "cv-cfg-msg " + (st.settingsMsg.kind || "info");
      msg.textContent = st.settingsMsg.text;
    }

    return el("div", { class: "card-section cv-settings" },
      el("h3", { class: "cv-sec-title" }, icon("settings"), "Cài đặt"),
      el("div", { class: "form-group" },
        el("label", { text: "YouTube API key" }),
        el("p", { class: "hint", text: d.hasApiKey ? "Đang dùng key từ " + ((st.settings && st.settings.keySource) || "Cài đặt chung") + ". Key nhập một chỗ ở tab Cài đặt chung, mọi tab dùng chung." : "Chưa có key. Nhập một lần ở tab Cài đặt chung, mọi tab dùng chung." }),
        el("button", { type: "button", class: "btn btn-secondary", text: "Mở Cài đặt chung", onclick: () => { if (typeof window.openSharedSettings === "function") window.openSharedSettings(); } })),
      el("div", { class: "cv-settings-grid" },
        el("div", { class: "form-group" }, el("label", { text: "Video đăng trong (ngày)" }), recentInp),
        el("div", { class: "form-group" }, el("label", { text: "Số video tối đa / kênh" }), maxVidInp),
        el("div", { class: "form-group" }, el("label", { text: "View tối thiểu" }), minViewsInp),
        el("div", { class: "form-group" }, el("label", { text: "Đột biến tối thiểu (x)" }), minOutlierInp),
        el("div", { class: "form-group" }, el("label", { text: "Tương tác tối thiểu" }), minErInp)),
      el("div", { class: "form-group" },
        el("label", { text: "Thư mục lưu video" }),
        el("div", { class: "cv-folder-row" }, folderInp, pickFolderBtn)),
      el("div", { class: "form-group" },
        el("label", { text: "Tải về" }),
        el("div", { class: "cv-dl-opts" },
          videoChk, thumbChk, descChk, transChk, audioChk),
        !videoOn
          ? el("p", { class: "cv-dl-note warn", text: "Tắt video = không tải gì" })
          : (allOff
              ? el("p", { class: "cv-dl-note warn", text: "Chưa bật mục nào — sẽ không tải gì." })
              : null)),
      el("div", { class: "form-group" },
        el("label", { text: "Số luồng tải đồng thời" }),
        concSel),
      msg,
      el("div", { class: "cv-cfg-actions" },
        mkBtn("Đóng", null, { class: "btn btn-secondary", onclick: () => { st.settingsOpen = false; st.settingsMsg = null; render(); } }),
        mkBtn("Lưu", null, {
          class: "btn btn-primary",
          onclick: async () => {
            const patch = Object.assign({}, d);
            delete patch._apiKeyDraft;
            const keyDraft = typeof d._apiKeyDraft === "string" ? d._apiKeyDraft.trim() : "";
            if (keyDraft) patch.apiKey = keyDraft;
            patch.download = Object.assign({}, d.download || {});
            const ok = await saveSettings(patch);
            if (ok) {
              st.settingsMsg = { kind: "ok", text: "Đã lưu." };
              st.settingsDraft = cloneSettings(st.settings);
              toast("Đã lưu cài đặt.");
              render();
            }
          }
        })));
  }

  function renderChannels() {
    const hasKey = !!(st.settings && st.settings.hasApiKey);
    const input = el("input", {
      type: "text",
      placeholder: "Dán link kênh (youtube.com/@ten), mã UC..., hoặc link video của kênh",
      autocomplete: "off",
      spellcheck: "false",
      value: st.channelInput || "",
    });
    input.addEventListener("input", () => { st.channelInput = input.value; });
    input.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); addChannel(); } });

    const list = st.channels.length
      ? el("div", { class: "cv-channel-list" },
          st.channels.map((c) => el("div", { class: "cv-channel" },
            el("div", { class: "cv-channel-info" },
              el("strong", { text: c.title || c.channelId }),
              el("span", { class: "cv-muted", text: (c.handle ? "@" + c.handle + " · " : "") + (c.channelId || "") })),
            el("div", { class: "cv-channel-actions" },
              mkBtn("", st.scanning === c.channelId ? null : "play", {
                class: "btn-icon",
                title: "Quét kênh này",
                "aria-label": "Quét kênh này",
                disabled: st.scanning != null || !hasKey,
                onclick: () => doScan(c.channelId),
              }, st.scanning === c.channelId ? el("span", { class: "spinner" }) : null),
              mkBtn("", "trash", {
                class: "btn-icon danger",
                title: "Xóa kênh",
                "aria-label": "Xóa kênh",
                disabled: st.scanning != null,
                onclick: () => removeChannel(c.channelId),
              })))))
      : el("div", { class: "cv-empty" },
          icon("users"),
          el("strong", { text: "Chưa có kênh đối thủ" }),
          el("p", { text: "Thêm vài kênh cạnh tranh ở ngách của bạn." }));

    return el("div", { class: "card-section" },
      el("h3", { class: "cv-sec-title" }, icon("users"), "Kênh đối thủ (" + st.channels.length + ")"),
      el("div", { class: "cv-add-row" },
        input,
        mkBtn(st.busy ? "Đang thêm…" : "Thêm kênh", st.busy ? null : "plus", {
          class: "btn btn-primary",
          disabled: st.busy || !hasKey,
          onclick: addChannel,
        }, st.busy ? el("span", { class: "spinner" }) : null)),
      list);
  }

  function renderResults() {
    const videos = st.videos || [];
    const header = el("div", { class: "cv-results-head" },
      el("h3", { class: "cv-sec-title" }, icon("flame"), "Video (" + videos.length + ")"),
      el("div", { class: "cv-results-actions" },
        el("span", { class: "cv-muted", text: st.selected.size ? st.selected.size + " video đã chọn" : "Tick để chọn video" }),
        mkBtn("Tải đã chọn", "download", {
          class: "btn btn-primary",
          disabled: st.downloading || !st.selected.size,
          onclick: doDownload,
        }, st.downloading ? el("span", { class: "spinner" }) : el("span", { text: st.downloading ? "Đang tải…" : "Tải đã chọn" })),
        mkBtn("Gửi sang Nuôi kênh", "send", {
          class: "btn btn-secondary",
          disabled: !st.selected.size,
          onclick: openNurtureDialog,
        })));

    if (st.progress) {
      header.append(el("div", { class: "cv-progress" }, el("span", { class: "spinner" }), el("span", { text: st.progress })));
    }

    let body;
    if (!videos.length) {
      body = el("div", { class: "cv-empty" },
        icon("search"),
        el("strong", { text: st.channels.length ? "Chưa có video nào khớp bộ lọc" : "Chưa có kênh đối thủ" }),
        el("p", { text: st.channels.length ? "Thử nới lỏng bộ lọc ở Cài đặt hoặc quét lại." : "Thêm vài kênh ở trên rồi bấm Quét tất cả." }));
    } else {
      const selectAllChecked = videos.length > 0 && videos.every((v) => st.selected.has(videoKey(v)));
      const table = el("table", { class: "cv-table" },
        el("thead", {},
          el("tr", {},
            el("th", {},
              el("input", {
                type: "checkbox",
                "aria-label": "Chọn tất cả",
                onclick: (e) => {
                  const checked = e.target.checked;
                  if (checked) videos.forEach((v) => st.selected.add(videoKey(v)));
                  else st.selected.clear();
                  render();
                },
                checked: selectAllChecked ? true : false,
              })),
            el("th", { text: "" }),
            el("th", { text: "Tiêu đề" }),
            el("th", { text: "Kênh" }),
            el("th", { text: "Views" }),
            el("th", { text: "Likes" }),
            el("th", { text: "Comments" }),
            el("th", { text: "Outlier" }),
            el("th", { text: "Engagement" }),
            el("th", { text: "Điểm" }),
            el("th", { text: "" }))),
        el("tbody", {}, videos.map((v) => videoRow(v))));
      body = el("div", { class: "cv-table-wrap" }, table);
    }

    return el("div", { class: "card-section" }, header, body);
  }

  function videoKey(v) {
    return (v && v.videoId) ? String(v.videoId) : "";
  }

  function videoRow(v) {
    const key = videoKey(v);
    const checked = st.selected.has(key);
    const outlier = Number(v.outlierRatio || v.baselineViews ? v.outlierRatio : null);
    const er = Number(v.engagementRate || ((Number(v.likes) || 0) + (Number(v.comments) || 0)) / (Number(v.views) || 1));
    const score = Number(v.score || 0);
    return el("tr", { class: checked ? "cv-row selected" : "cv-row" },
      el("td", {}, el("input", {
        type: "checkbox",
        "aria-label": "Chọn video",
        checked: checked ? true : false,
        onclick: (e) => {
          if (e.target.checked) st.selected.add(key);
          else st.selected.delete(key);
          render();
        }
      })),
      el("td", { class: "cv-thumb" },
        v.thumbnail ? el("img", { src: v.thumbnail, alt: "", loading: "lazy" }) : null),
      el("td", { class: "cv-title" },
        el("a", {
          href: "https://www.youtube.com/watch?v=" + encodeURIComponent(v.videoId || ""),
          target: "_blank", rel: "noopener noreferrer",
          title: v.title || "",
          text: v.title || "(không có tiêu đề)",
        })),
      el("td", { text: v.channelTitle || v.channelId || "" }),
      el("td", { class: "num", text: fmtNumber(v.views) }),
      el("td", { class: "num", text: fmtNumber(v.likes) }),
      el("td", { class: "num", text: fmtNumber(v.comments) }),
      el("td", { class: "num" }, Number.isFinite(outlier) && outlier > 0 ? (outlier.toFixed(1) + "x") : "—"),
      el("td", { class: "num", text: fmtPct(er) }),
      el("td", { class: "num cv-score", text: score.toFixed(1) }),
      el("td", {},
        mkBtn("", "external", {
          class: "btn-icon",
          title: "Mở trên YouTube",
          "aria-label": "Mở trên YouTube",
          onclick: () => openVideo(v.videoId),
        })));
  }

  function renderNurtureDialog() {
    const body = st.nurtureLoading
      ? el("div", { class: "cv-empty" }, el("span", { class: "spinner large" }), "Đang tải danh sách GPM profile…")
      : st.nurtureError
        ? el("div", { class: "cv-nurture-error" },
            icon("info"),
            el("p", { text: "Không tải được GPM profile: " + st.nurtureError }),
            el("p", { class: "cv-muted", text: "Backend là stub cho tới Task 15 — lỗi này là bình thường ở bản hiện tại." }))
        : renderNurtureList();

    return el("div", { class: "cv-modal-backdrop", onclick: (e) => { if (e.target === e.currentTarget) closeNurtureDialog(); } },
      el("div", { class: "cv-modal" },
        el("div", { class: "cv-modal-head" },
          el("h3", { text: "Gửi sang Nuôi kênh" }),
          mkBtn("", "x", { class: "btn-icon", "aria-label": "Đóng", onclick: closeNurtureDialog })),
        el("p", { class: "cv-muted", text: "Chọn GPM profile để mở các video đã chọn như người thật (YouTube xem là đang nuôi kênh)." }),
        body,
        el("div", { class: "cv-modal-foot" },
          mkBtn("Hủy", null, { class: "btn btn-secondary", onclick: closeNurtureDialog }),
          mkBtn(st.nurtureLoading ? "Đang gửi…" : "Gửi", "send", {
            class: "btn btn-primary",
            disabled: st.nurtureLoading || !st.nurtureSelectedIds.size,
            onclick: doSendToNurture,
          }, st.nurtureLoading ? el("span", { class: "spinner" }) : null))));
  }

  function renderNurtureList() {
    const list = st.nurtureProfiles;
    if (!list.length) return el("div", { class: "cv-empty small" }, el("p", { text: "Không có GPM profile nào." }));
    return el("div", { class: "cv-nurture-list" },
      list.map((p) => {
        const id = p.id || p.profileId;
        const label = p.name || p.profileId || id;
        const checked = st.nurtureSelectedIds.has(id);
        return el("label", { class: "cv-nurture-item" + (checked ? " on" : "") },
          el("input", {
            type: "checkbox",
            checked: checked ? true : false,
            onclick: (e) => {
              if (e.target.checked) st.nurtureSelectedIds.add(id);
              else st.nurtureSelectedIds.delete(id);
              render();
            },
          }),
          el("span", { text: label }));
      }));
  }

  // ------------------------------------------------------------------ helpers
  /**
   * Lấy thư mục đã chọn từ kết quả IPC `competitor:choose-folder`.
   * Main trả `{ ok, folder }`; `folderPath` là tên cũ (giữ để tương thích).
   */
  function folderFromChooseResult(r) {
    const v = r && (r.folder || r.folderPath);
    return typeof v === "string" && v ? v : "";
  }

  /**
   * Định dạng sự kiện progress của backend thành dòng thông báo.
   * Backend gửi: scan { channel, done, total, found, error },
   * scan-start { total }, scan-done { found, scanned },
   * download-start/download-done { index, total, videoId, title, ok, ... }.
   */
  function formatProgress(data) {
    const d = data || {};
    if (d.type === "scan") {
      const done = d.done != null ? d.done : (d.current != null ? d.current : 0);
      return "Đang quét " + done + " / " + (d.total || 0) + "…";
    }
    if (d.type === "scan-start") {
      return "Bắt đầu quét " + (d.total || 0) + " kênh…";
    }
    if (d.type === "download-start" || d.type === "download") {
      // `index` của backend đếm từ 0; `current` (bản cũ) đếm từ 1.
      const hasIndex = d.index != null;
      const raw = hasIndex ? Number(d.index) : Number(d.current);
      const n = Number.isFinite(raw) ? (hasIndex ? raw + 1 : raw) : 0;
      const label = d.title ? " · " + d.title : (d.videoId ? " · " + d.videoId : "");
      return "Đang tải " + n + (d.total ? " / " + d.total : "") + label + "…";
    }
    if (d.type === "download-done") {
      const raw = Number(d.index);
      const n = Number.isFinite(raw) ? raw + 1 : 0;
      return "Đã tải " + n + (d.total ? " / " + d.total : "")
        + (d.ok === false ? " · lỗi" : "");
    }
    if (d.type === "scan-done") return "";
    return "";
  }

  function cloneSettings(s) {
    if (!s) return { recentDays: 30, maxVideos: 20, minViews: 1000, minOutlier: 1.5, minEngagementRate: 0.01, hasApiKey: false, download: { folder: "", video: true, thumbnail: true, description: true, transcript: true, audio: true, concurrency: 1 } };
    const dl = s.download || {};
    return {
      hasApiKey: !!s.hasApiKey,
      recentDays: s.recentDays,
      maxVideos: s.maxVideos,
      minViews: s.minViews,
      minOutlier: s.minOutlier,
      minEngagementRate: s.minEngagementRate,
      download: {
        folder: dl.folder || "",
        video: dl.video !== false,
        thumbnail: dl.thumbnail !== false,
        description: dl.description !== false,
        transcript: dl.transcript !== false,
        audio: dl.audio !== false,
        concurrency: dl.concurrency == null ? 1 : dl.concurrency,
      },
    };
  }

  function numberInput(value, onChange, opts) {
    const inp = el("input", Object.assign({
      type: "number",
      step: "any",
      inputmode: "decimal",
    }, opts || {}));
    inp.value = value == null ? "" : String(value);
    inp.addEventListener("input", () => {
      const v = inp.value === "" ? null : Number(inp.value);
      onChange(Number.isFinite(v) ? v : null);
    });
    return inp;
  }

  function checkbox(label, checked, onChange) {
    const id = "cv-chk-" + Math.random().toString(36).slice(2, 8);
    const inp = el("input", { type: "checkbox", id });
    inp.checked = !!checked;
    inp.addEventListener("change", () => onChange(inp.checked));
    return el("label", { class: "cv-chk", for: id }, inp, el("span", { text: label }));
  }

  // ------------------------------------------------------------------ mount
  function mount(root) {
    st.root = root;
    if (st.progressUnsub) { try { st.progressUnsub(); } catch { /* ignore */ } }
    try {
      const a = api();
      if (a && a.onProgress) {
        st.progressUnsub = a.onProgress((data) => {
          if (!data) return;
          st.progress = formatProgress(data);
          render();
        });
      }
    } catch (e) { /* bỏ qua */ }
    load().then(render);
    return {
      reload() { load().then(render); },
    };
  }

  window.CompetitorUI = { mount, folderFromChooseResult, formatProgress };
})();
