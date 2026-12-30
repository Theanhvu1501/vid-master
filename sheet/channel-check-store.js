/**
 * Kết quả kiểm "profile đã có kênh YouTube chưa" (sheet/channel-check.js), theo GPM profile id.
 * Lưu ở .channel-nurture/channel-check.json (cùng thư mục dữ liệu với Nuôi kênh; env NURTURE_DATA_DIR để test).
 */
import fs from "fs";
import path from "path";
import { getDataDir } from "./nurture-store.js";
import { CHANNEL_STATUSES } from "./channel-check.js";

const file = () => path.join(getDataDir(), "channel-check.json");

/** @returns {Record<string,{status,channelId,channelName,checkedAt}>} */
export function loadChannelChecks() {
  try {
    const raw = JSON.parse(fs.readFileSync(file(), "utf8"));
    const out = {};
    for (const [id, r] of Object.entries(raw && typeof raw === "object" ? raw : {})) {
      if (!r || !CHANNEL_STATUSES.includes(r.status)) continue;
      out[id] = { status: r.status, channelId: String(r.channelId || ""), channelName: String(r.channelName || ""), checkedAt: Number(r.checkedAt) || 0 };
    }
    return out;
  } catch { return {}; }
}

export function saveChannelCheck(id, rec) {
  if (!id || !rec || !CHANNEL_STATUSES.includes(rec.status)) return;
  const all = loadChannelChecks();
  all[String(id)] = { status: rec.status, channelId: String(rec.channelId || ""), channelName: String(rec.channelName || ""), checkedAt: Number(rec.checkedAt) || Date.now() };
  const tmp = file() + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(all, null, 2));
  fs.renameSync(tmp, file());
}
