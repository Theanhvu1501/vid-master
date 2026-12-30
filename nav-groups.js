/**
 * Menu trái gộp theo việc + thanh tab con ở đầu trang. Sơ đồ nằm ở sheet/nav-plan.cjs (window.NavPlan).
 *
 * Cách làm: KHÔNG tạo cách chuyển trang mới. Mọi nút .tab-button cũ vẫn nằm trong trang (chỉ bị ẩn khi thuộc
 * một nhóm gộp) và vẫn là thứ duy nhất chuyển trang: tên nhóm trên menu và tab con ở đầu trang chỉ bấm hộ nút cũ.
 * Nhờ vậy phân quyền (ẩn tab), trợ lý mở tab, và mọi xử lý gắn trên nút cũ chạy y như trước.
 *
 * Phải nạp TRƯỚC renderer.js: renderer.js gắn xử lý gập nhóm lên .tab-group-title lúc chạy, còn file này
 * thay các nhóm cũ bằng nhóm mới (không có .tab-group-title) nên việc gập nhóm tự tắt.
 */
(function () {
  "use strict";
  const P = window.NavPlan;
  const tabs = document.querySelector(".tabs"), content = document.querySelector(".container > .content");
  if (!P || !tabs || !content) return;

  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
  const keyOfBtn = (b) => P.keyOf(b.dataset.tab, b.dataset.sub);
  const usable = (b) => !!b && !b.hasAttribute("hidden") && !b.disabled;
  const KEY_LAST = "vidmaster.nav.last";
  const loadLast = () => { try { return JSON.parse(localStorage.getItem(KEY_LAST) || "{}") || {}; } catch { return {}; } };
  const saveLast = (v) => { try { localStorage.setItem(KEY_LAST, JSON.stringify(v)); } catch { /* bỏ qua */ } };
  const last = loadLast();

  /* ---------- dựng lại menu: giữ nguyên các nút cũ, chỉ xếp lại chỗ ---------- */
  const byKey = new Map();
  tabs.querySelectorAll(".tab-button[data-tab]").forEach((b) => byKey.set(keyOfBtn(b), b));
  const placed = new Set(), hubs = new Map(), frag = document.createDocumentFragment();

  for (const m of P.MENU) {
    if (m.tab) { // trang đứng riêng: nút cũ nằm thẳng trên menu
      const b = byKey.get(P.keyOf(m.tab));
      if (b) { frag.append(b); placed.add(b); }
      continue;
    }
    const btns = m.items.map((it) => { const b = byKey.get(P.keyOf(it.tab, it.sub)); if (b) { const lab = b.querySelector(".tab-label"); if (lab) lab.textContent = it.label; } return b; }).filter(Boolean);
    if (!btns.length) continue;
    const group = el("div", "tab-group nav-group"); group.dataset.group = m.id;
    const hub = el("button", "nav-hub"); hub.type = "button"; hub.dataset.hub = m.id;
    const ico = btns[0].querySelector("svg"); if (ico) hub.append(ico.cloneNode(true));
    // .grp-label: thanh "Nhóm › Trang" ở đầu cửa sổ đọc tên nhóm từ lớp này
    hub.append(el("span", "grp-label tab-label", m.label), el("span", "tab-badge nav-hub-badge"));
    hub.lastChild.style.display = "none";
    group.append(hub, ...btns); btns.forEach((b) => placed.add(b));
    frag.append(group); hubs.set(m.id, { group, hub, def: m, btns });
  }
  // Nút nào chưa có trong sơ đồ (trang thêm sau này) vẫn hiện trên menu, không bị mất.
  byKey.forEach((b) => { if (!placed.has(b)) frag.append(b); });
  tabs.replaceChildren(frag);
  tabs.classList.add("nav-merged");

  hubs.forEach(({ hub, def, btns }) => hub.addEventListener("click", () => {
    const pick = P.pickEntry(def, last[def.id] || null, (k) => usable(byKey.get(k)));
    const target = pick ? byKey.get(pick) : btns.find(usable);
    if (target) target.click();
  }));

  /* ---------- thanh tab con: nằm trên vùng nội dung, không chiếm chỗ bên trong trang ---------- */
  const col = el("div", "content-col"); content.before(col);
  const bar = el("div", "nav-subbar"); bar.hidden = true; bar.setAttribute("role", "navigation");
  col.append(bar, content);

  let sig = "";
  function paint() {
    const active = tabs.querySelector(".tab-button.active");
    const g = active ? P.groupOf(active.dataset.tab, active.dataset.sub) : null;
    // số báo trên tên nhóm = tổng các số báo đang hiện của trang con (vd. số video trend mới)
    hubs.forEach(({ hub, btns }) => {
      const n = btns.reduce((s, b) => { const bd = usable(b) && b.querySelector(".tab-badge"); return s + (bd && bd.style.display !== "none" ? Number(bd.textContent) || 0 : 0); }, 0);
      const out = hub.querySelector(".nav-hub-badge"), txt = n > 0 ? String(n) : "";
      if (out.textContent !== txt) out.textContent = txt;
      const disp = n > 0 ? "" : "none"; if (out.style.display !== disp) out.style.display = disp;
      const cur = !!(g && hubs.get(g.id) && hubs.get(g.id).hub === hub);
      if (hub.classList.contains("active") !== cur) hub.classList.toggle("active", cur);
      if (cur) hub.setAttribute("aria-current", "true"); else hub.removeAttribute("aria-current");
    });
    if (!g) { if (!bar.hidden) { bar.hidden = true; bar.replaceChildren(); } sig = ""; return; }
    const items = g.items.map((it) => ({ it, b: byKey.get(P.keyOf(it.tab, it.sub)) })).filter((x) => usable(x.b));
    const activeKey = keyOfBtn(active);
    if (last[g.id] !== activeKey) { last[g.id] = activeKey; saveLast(last); }
    const next = g.id + "|" + activeKey + "|" + items.map((x) => keyOfBtn(x.b)).join(",");
    if (next === sig) return; // không vẽ lại khi không đổi (bộ theo dõi DOM gọi rất nhiều lần)
    sig = next;
    // Nhóm nhiều trang (Video): chỉ trang đang mở hiện mô tả, để cả danh sách vừa một màn hình.
    bar.className = "nav-subbar" + (items.length > 8 ? " nav-subbar-dense" : "");
    bar.setAttribute("aria-label", g.label);
    const kids = [el("div", "nav-sub-title", g.label)];
    if (g.lead) kids.push(el("span", "nav-sub-lead", g.lead));
    const list = el("div", "nav-sub-list");
    let pendingSection = "", curItems = null;
    for (const { it, b } of g.items.map((it) => ({ it, b: byKey.get(P.keyOf(it.tab, it.sub)) }))) {
      // Tiêu đề phần gắn với trang đầu của phần; trang đó bị ẩn theo quyền thì tiêu đề chuyển sang trang kế tiếp còn dùng được.
      if (it.section) pendingSection = it.section;
      if (!usable(b)) continue;
      // Mỗi phần là một cụm: tên cụm + các trang của cụm. Nhóm nhiều trang thì chỉ cụm đang dùng mở ra, cụm khác thu về tên cụm.
      if (pendingSection) {
        const grp = el("div", "nav-sub-group"), head = el("button", "nav-sub-section", pendingSection.split(" — ")[0]);
        head.type = "button"; head.setAttribute("aria-expanded", "false");
        head.addEventListener("click", () => {
          for (const g2 of list.querySelectorAll(".nav-sub-group")) { const open = g2 === grp; g2.classList.toggle("open", open); g2.firstChild.setAttribute("aria-expanded", String(open)); }
        });
        grp.append(head, el("div", "nav-sub-items")); list.append(grp); curItems = grp.lastChild; pendingSection = "";
      }
      const on = keyOfBtn(b) === activeKey;
      const s = el("button", "nav-sub" + (on ? " active" : "")); s.type = "button";
      if (on) s.setAttribute("aria-current", "page");
      const lab = el("span", "nav-sub-label", it.label);
      s.append(lab);
      // Mô tả và tên cũ luôn có trong DOM; cửa sổ hẹp (thanh ngang) thì CSS ẩn bớt, khi đó vẫn xem được qua title.
if (it.desc) { s.append(el("span", "nav-sub-desc", it.desc)); s.title = it.desc; }
      s.addEventListener("click", () => { if (!on) b.click(); });
      (curItems || list).append(s);
      if (on && curItems) { curItems.parentElement.classList.add("open", "current"); curItems.parentElement.firstChild.setAttribute("aria-expanded", "true"); }
    }
    kids.push(list);
    bar.replaceChildren(...kids); bar.hidden = false;
  }

  // Trang đổi bằng nhiều đường (bấm menu, trợ lý mở tab, phân quyền ẩn tab): theo dõi lớp/thuộc tính của các nút cũ.
  let queued = false;
  const schedule = () => { if (queued) return; queued = true; requestAnimationFrame(() => { queued = false; paint(); }); };
  new MutationObserver(schedule).observe(tabs, { subtree: true, attributes: true, attributeFilter: ["class", "hidden", "style"], childList: true, characterData: true });
  paint();

  window.NavGroups = { repaint: paint };
})();
