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
  };

  // ------------------------------------------------------------------ load / save
  async function load() {
    try {
      const r = await api().getState();
      if (!r || !r.ok) throw new Error((r && r.error) || "Không lấy được trạng thái");
      st.settings = r.settings || null;
      st.profiles = Array.isArray(r.profiles) ? r.profiles : [];
      st.runs = Array.isArray(r.runs) ? r.runs : [];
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
      toast("Đã gửi lệnh dừng.");
      st.busy = false;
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
  function formatNurtureEvent(data) {
    const d = data || {};
    const status = d.status || d.type || "progress";
    const bits = [status];
    const pid = d.profileId || d.gpmProfileId || "";
    if (pid) bits.push(pid);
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
  function render() {
    if (!st.root) return;
    const wrap = el("div", { class: "nn-wrap" });
    wrap.appendChild(renderTopbar());
    const body = el("div", { class: "nn-body" });
    body.appendChild(renderSidebar());
    body.appendChild(renderEditor());
    wrap.appendChild(body);
    wrap.appendChild(renderLog());
    st.root.replaceChildren(wrap);
  }

  function renderTopbar() {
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

    return el("div", { class: "nn-topbar" },
      el("label", { class: "nn-field" }, "Concurrency", concSel),
      el("label", { class: "nn-field" }, "Videos/run", vprInp),
      el("label", { class: "nn-field" }, "Suggested/run", sprInp),
      el("label", { class: "nn-field" }, "GPM host", hostInp),
      el("button", {
        class: "btn btn-primary",
        disabled: st.busy || !st.selected.size,
        onclick: doRun,
        text: st.busy ? "Đang chạy…" : "Chạy đã chọn",
      }),
      el("button", {
        class: "btn btn-secondary",
        disabled: !st.busy,
        onclick: doStop,
        text: "Dừng",
      }));
  }

  function renderSidebar() {
    const aside = el("aside", { class: "auto-sidebar" });
    const head = el("div", { class: "auto-sidebar-head" });
    head.appendChild(el("strong", { text: "Profile GPM (" + st.gpm.length + ")" }));
    head.appendChild(el("button", {
      class: "btn btn-secondary",
      style: "min-width:0;padding:4px 10px;",
      title: "Tải lại danh sách từ GPM",
      onclick: async () => { await loadGpm(); render(); },
      text: "🔄",
    }));
    aside.appendChild(head);

    const searchInp = el("input", {
      type: "text",
      placeholder: "Tìm theo tên hoặc Profile ID…",
      autocomplete: "off",
      value: st.search,
      oninput: (e) => { st.search = e.target.value; renderProfileList(); },
    });
    aside.appendChild(searchInp);

    const groupSel = el("select", { "aria-label": "Lọc theo group", onchange: (e) => { st.groupFilter = e.target.value; renderProfileList(); } });
    groupSel.appendChild(el("option", { value: "", text: "Tất cả group" }));
    for (const g of st.groups) {
      groupSel.appendChild(el("option", { value: String(g.id || g), text: toText(g.name || g.id || g) }));
    }
    groupSel.value = st.groupFilter;
    aside.appendChild(groupSel);

    const list = el("div", { id: "nurture-profile-list", class: "auto-profile-list" });
    populateProfileList(list);
    aside.appendChild(list);

    // Pick foot
    const pickFoot = el("div", { class: "pick-foot" });
    pickFoot.appendChild(el("span", { class: "pick-count", text: st.selected.size ? st.selected.size + " đã chọn" : "" }));
    const btns = el("span", { class: "pick-btns" });
    btns.appendChild(el("button", {
      class: "btn btn-secondary",
      type: "button",
      text: "Chọn hết",
      onclick: () => { for (const p of st.gpm) st.selected.add(String(p.profileId || p.id)); render(); },
    }));
    btns.appendChild(el("button", {
      class: "btn btn-secondary",
      type: "button",
      text: "Bỏ chọn",
      onclick: () => { st.selected.clear(); render(); },
    }));
    pickFoot.appendChild(btns);
    aside.appendChild(pickFoot);

    return aside;
  }

  /** Đổ danh sách profile đã lọc (theo search + groupFilter) vào container cho trước. */
  function populateProfileList(list) {
    if (!list) return;
    list.replaceChildren();
    const q = (st.search || "").toLowerCase().trim();
    const gf = st.groupFilter;
    const filtered = st.gpm.filter((p) => {
      if (gf) {
        const gId = String(p.groupId == null ? "" : p.groupId);
        if (gId !== gf) return false;
      }
      if (!q) return true;
      const name = toText(p.name || "").toLowerCase();
      const pid = toText(p.profileId || p.id || "").toLowerCase();
      return name.includes(q) || pid.includes(q);
    });

    if (!filtered.length) {
      list.appendChild(el("div", { class: "auto-profile-empty", text: st.gpm.length ? "Không khớp bộ lọc" : "Chưa có profile GPM. Kiểm tra host." }));
      return;
    }
    const byGroup = new Map();
    for (const p of filtered) {
      const gId = String(p.groupId == null ? "_ungrouped" : p.groupId);
      if (!byGroup.has(gId)) byGroup.set(gId, []);
      byGroup.get(gId).push(p);
    }
    for (const [gId, items] of byGroup) {
      const gObj = st.groups.find((g) => String(g.id || g) === gId);
      if (gId !== "_ungrouped" && gObj) {
        list.appendChild(el("div", { class: "auto-profile-group", text: toText(gObj.name || gId) }));
      }
      for (const p of items) {
        const pid = String(p.profileId || p.id);
        const checked = st.selected.has(pid);
        const nurtureP = nurtureProfileForGpm(pid);
        const missingProxy = isMissingProxy(p);
        const item = el("label", { class: "auto-profile-item" + (st.curGpmId === pid ? " selected" : "") });
        const cb = el("input", {
          type: "checkbox",
          checked: checked ? true : false,
          onclick: (e) => {
            e.stopPropagation();
            if (e.target.checked) st.selected.add(pid);
            else st.selected.delete(pid);
            render();
          },
        });
        item.appendChild(cb);
        const nameDiv = el("div", { class: "nm" });
        nameDiv.appendChild(el("span", { text: toText(p.name || pid) }));
        if (nurtureP) {
          nameDiv.appendChild(el("small", { text: "Đã cấu hình nuôi kênh" }));
        }
        if (missingProxy) {
          nameDiv.appendChild(el("span", { class: "warn-icon", title: "Chưa gắn proxy", text: " ⚠" }));
        }
        item.appendChild(nameDiv);
        item.addEventListener("click", (e) => {
          if (e.target && e.target.type === "checkbox") return;
          st.curGpmId = pid;
          render();
        });
        list.appendChild(item);
      }
    }
  }

  function renderEditor() {
    const pane = el("div", { class: "nn-editor" });
    if (!st.curGpmId) {
      pane.appendChild(el("div", { class: "nn-empty", text: "Chọn một GPM profile bên trái để cấu hình." }));
      return pane;
    }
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
      saveProfile({ ...nurtureP, gpmProfileId: pid, name: gpmProfile.name || pid, source: newSource });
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
        el("label", { class: "nn-field" }, "Watch min (s)", watchMinInp),
        el("label", { class: "nn-field" }, "Watch max (s)", watchMaxInp),
        el("label", { class: "nn-chk" }, skipAdsChk, " Bỏ qua quảng cáo"),
        el("label", { class: "nn-field" }, "Seek chance", seekInp)));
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

    const intSection = el("div", { class: "card-section nn-section" },
      el("div", { class: "card-section-title", text: "👍 Tương tác" }),
      el("div", { class: "nn-row" },
        el("label", { class: "nn-field" }, "Like rate", likeRateInp),
        el("label", { class: "nn-field" }, "Dislike rate", dislikeRateInp),
        el("label", { class: "nn-field" }, "Comment rate", commentRateInp)),
      el("div", { class: "nn-row" },
        el("label", { class: "nn-field" }, "Max likes/run", maxLikesRunInp),
        el("label", { class: "nn-field" }, "Max comments/run", maxCommentsRunInp),
        el("label", { class: "nn-field" }, "Max likes/day", maxLikesDayInp),
        el("label", { class: "nn-field" }, "Max comments/day", maxCommentsDayInp)));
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
        el("label", { class: "nn-chk" }, caEnabled, " Adapter bình luận")),
      el("div", { class: "form-group" },
        el("label", { text: "Open selector" }), openSel),
      el("div", { class: "form-group" },
        el("label", { text: "Suggestion selector" }), sugSel),
      el("div", { class: "form-group" },
        el("label", { text: "Send selector" }), sendSel),
      el("div", { class: "form-group" },
        el("label", { text: "Wait (ms)" }), waitInp));
    pane.appendChild(caSection);

    return pane;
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
      line.appendChild(el("span", { text: " profile " + (r.gpmProfileId || r.profileId || "?") }));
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
    if (st.progressUnsub) { try { st.progressUnsub(); } catch { /* ignore */ } }
    try {
      const a = api();
      if (a && a.onProgress) {
        st.progressUnsub = a.onProgress((data) => {
          if (!data) return;
          const status = data.status || data.type || "progress";
          st.log.unshift({
            t: data.at || new Date().toISOString(),
            text: formatNurtureEvent(data),
            err: status === "error",
          });
          if (st.log.length > 200) st.log.length = 200;
          // Cập nhật vùng log trực tiếp — không rebuild toàn bộ DOM để giữ focus cho các input đang nhập.
          refreshLog();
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
