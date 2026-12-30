// Ngăn kéo nhật ký: log của trang đang mở không chiếm chỗ trên trang nữa, cần xem thì bấm nút "Nhật ký".
// Các trang vẫn ghi log vào đúng chỗ cũ (đã ẩn bằng CSS); ngăn kéo chỉ soi lại nội dung đó nên không đụng tới logic từng trang.
(function () {
  "use strict";
  const SOURCES = ".output, .aic-log, .nn-log, .sw-log";
  let open = false, seen = "", timer = null, lastHtml = "";
  const mk = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text) n.textContent = text; return n; };

  const btn = mk("button", "logd-btn"); btn.type = "button"; btn.setAttribute("aria-expanded", "false"); btn.setAttribute("aria-controls", "logd-panel");
  btn.innerHTML = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 4h14v16H5zM9 9h6M9 13h6M9 17h3"/></svg><span>Nhật ký</span><i class="logd-dot" aria-hidden="true"></i>';
  const panel = mk("aside", "logd-panel"); panel.id = "logd-panel"; panel.setAttribute("aria-label", "Nhật ký của trang đang mở"); panel.hidden = true;
  const head = mk("div", "logd-head"), title = mk("b", "", "Nhật ký"), sub = mk("span", "logd-sub");
  const copy = mk("button", "logd-act", "Sao chép"), close = mk("button", "logd-act", "Đóng");
  copy.type = close.type = "button"; close.setAttribute("aria-label", "Đóng nhật ký");
  head.append(title, sub, copy, close);
  const body = mk("div", "logd-body"); body.tabIndex = 0;
  panel.append(head, body);

  const sources = () => { const tab = document.querySelector(".tab-content.active"); return tab ? [...tab.querySelectorAll(SOURCES)].filter((n) => n.textContent.trim()) : []; };
  const signature = (list) => list.map((n) => n.textContent.length + ":" + n.textContent.slice(-80)).join("|");

  function paint() {
    const list = sources(), sig = signature(list);
    btn.classList.toggle("has", list.length > 0);
    btn.classList.toggle("new", !open && !!sig && sig !== seen);
    if (!open) return;
    seen = sig;
    const html = list.map((n) => n.innerHTML).join("\u0000");
    if (html === lastHtml) return;
    lastHtml = html;
    const stick = body.scrollTop + body.clientHeight >= body.scrollHeight - 30;
    body.replaceChildren();
    if (!list.length) body.append(mk("p", "logd-empty", "Trang này chưa có nhật ký. Chạy một việc rồi mở lại để xem."));
    for (const n of list) { const sec = mk("div", "logd-sec"); sec.innerHTML = n.innerHTML; body.append(sec); }
    const crumb = document.querySelector(".tab-content.active h2");
    sub.textContent = crumb ? crumb.textContent.trim() : "";
    if (stick) body.scrollTop = body.scrollHeight;
  }
  function setOpen(v) {
    open = v; panel.hidden = !v; btn.setAttribute("aria-expanded", String(v)); document.body.classList.toggle("logd-open", v);
    lastHtml = ""; paint();
    if (v) { body.scrollTop = body.scrollHeight; close.focus(); } else btn.focus();
  }
  btn.addEventListener("click", () => setOpen(!open));
  close.addEventListener("click", () => setOpen(false));
  copy.addEventListener("click", async () => {
    const text = sources().map((n) => (n.children.length ? [...n.children].map((c) => c.textContent).join("\n") : n.textContent)).join("\n\n");
    try { await navigator.clipboard.writeText(text); copy.textContent = "Đã chép"; } catch { copy.textContent = "Không chép được"; }
    setTimeout(() => { copy.textContent = "Sao chép"; }, 1500);
  });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && open && !document.querySelector(".pfm-menu")) setOpen(false); });

  function start() { document.body.append(btn, panel); timer = setInterval(paint, 700); paint(); }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start); else start();
})();
