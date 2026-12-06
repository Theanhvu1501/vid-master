// Ghi log ra file theo ngày: <thư mục>/vidmaster-YYYY-MM-DD.log, giữ `keepDays` ngày gần nhất.
// Trước đây log chỉ hiện trên giao diện: tắt app là mất, không tra lại được lỗi của hôm qua.
// Mọi lỗi ghi file đều bị nuốt: mất một dòng log không bao giờ được làm hỏng việc chạy thật.

import fs from "fs";
import path from "path";

const pad = (n) => String(n).padStart(2, "0");
export const dayOf = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const timeOf = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;

/** Một sự kiện của runner -> dòng log (null = không ghi). */
export function eventLine(evt) {
  if (!evt || typeof evt !== "object") return null;
  const ch = evt.channel ? `[${evt.channel}] ` : "";
  switch (evt.type) {
    case "log": return String(evt.message ?? "");
    case "error": return `❌ ${ch}${evt.message ?? ""}`;
    case "upload-status": return `${ch}${evt.title ? evt.title + " → " : ""}${evt.status ?? ""}`;
    case "channel-summary": return `${ch}tổng kết: ${evt.ok ?? 0} lên lịch · ${evt.draft ?? 0} đã up chưa xong · ${evt.uploadErr ?? 0} lỗi upload · ${evt.waiting ?? 0} chờ · ${evt.failed ?? 0} lỗi tải/render`;
    default: return null;
  }
}

export function createFileLog(dir, { keepDays = 14, now = () => new Date() } = {}) {
  let cleanedDay = "";
  function cleanup(today) {
    if (cleanedDay === today) return;
    cleanedDay = today;
    try {
      const limit = new Date(now().getTime() - keepDays * 86400000);
      for (const f of fs.readdirSync(dir)) {
        const m = f.match(/^vidmaster-(\d{4})-(\d{2})-(\d{2})\.log$/);
        if (m && new Date(+m[1], +m[2] - 1, +m[3]) < limit) { try { fs.unlinkSync(path.join(dir, f)); } catch { /* đang mở */ } }
      }
    } catch { /* thư mục chưa có */ }
  }
  function write(line, source = "") {
    if (line == null || line === "") return;
    try {
      const d = now();
      const day = dayOf(d);
      fs.mkdirSync(dir, { recursive: true });
      cleanup(day);
      const prefix = `${timeOf(d)} ${source ? `{${source}} ` : ""}`;
      const text = String(line).split("\n").map((l, i) => (i ? " ".repeat(prefix.length) : prefix) + l).join("\n");
      fs.appendFileSync(path.join(dir, `vidmaster-${day}.log`), text + "\n", "utf-8");
    } catch { /* không quan trọng */ }
  }
  return { dir, write, event: (evt) => write(eventLine(evt)), fileOf: (d = now()) => path.join(dir, `vidmaster-${dayOf(d)}.log`) };
}
