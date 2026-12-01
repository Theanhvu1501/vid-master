/* Hạn tài khoản + mã máy: hàm thuần cho header. */
(function () {
  "use strict";
  const DAY = 86400000;

  function parseExpiry(s) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || ""));
    if (!m) return null;
    const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
    const t = new Date(y, mo - 1, d);
    if (t.getFullYear() !== y || t.getMonth() !== mo - 1 || t.getDate() !== d) return null;
    return { y, m: mo, d, end: new Date(y, mo - 1, d + 1).getTime() };
  }

  function formatExpiry({ expiresAt, daysLeft, now } = {}) {
    const date = parseExpiry(expiresAt);
    if (!date) {
      return expiresAt
        ? { text: "", level: "none", title: "", dateLabel: "" }
        : { text: "", level: "none", title: "Không giới hạn", dateLabel: "" };
    }
    const left = Number.isFinite(daysLeft)
      ? daysLeft
      : Math.ceil((date.end - (Number.isFinite(now) ? now : Date.now())) / DAY);
    const days = Math.ceil(left);
    const expired = days <= 0;
    const dd = String(date.d).padStart(2, "0");
    const mm = String(date.m).padStart(2, "0");
    return {
      text: expired ? "đã hết hạn" : "còn " + days + " ngày",
      level: expired ? "expired" : days <= 3 ? "warn" : "ok",
      title: "Hạn dùng: " + dd + "/" + mm + "/" + date.y + (expired ? " (đã hết hạn)" : " (còn " + days + " ngày)"),
      dateLabel: dd + "/" + mm + "/" + date.y,
    };
  }

  function shortMachineId(machineId) {
    const id = String(machineId || "").trim();
    if (!id || id === "ERROR") return "";
    return id.length > 14 ? id.slice(0, 8) + "…" + id.slice(-6) : id;
  }

  window.AccountBadge = { formatExpiry, shortMachineId };
})();
