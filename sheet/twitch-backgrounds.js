/**
 * Tự lấp thư mục backgrounds của một kênh bằng video Twitch (bỏ tiếng, cắt từng phần).
 *
 * Lúc dựng video, app bốc NGẪU NHIÊN một file trong backgrounds và lặp nó cho đủ độ dài; file không bị "dùng hết".
 * Nên số file cần được ƯỚC LƯỢNG theo tỉ lệ người dùng đặt: một file nền dùng cho khoảng N video.
 */

import fs from "fs";
import path from "path";
import { passesYoutubeFilter } from "./twitch-store.js";

const VIDEO_EXT = /\.(mp4|mov|mkv|webm)$/i;
export const countBackgrounds = (dir) => { try { return fs.readdirSync(dir).filter((f) => VIDEO_EXT.test(f)).length; } catch { return 0; } };

/**
 * Số file nền còn thiếu: (video mỗi ngày × số ngày) ÷ (số video dùng chung một nền), làm tròn lên, ít nhất 1,
 * không quá `maxFiles`, trừ đi số file đã có.
 */
export function backgroundsNeeded({ videosPerDay, days, videosPerBackground, maxFiles, existing = 0 }) {
  const perDay = Math.max(1, Number(videosPerDay) || 1), d = Math.max(1, Number(days) || 1), per = Math.max(1, Number(videosPerBackground) || 1);
  let target = Math.max(1, Math.ceil((perDay * d) / per));
  if (Number(maxFiles) > 0) target = Math.min(target, Number(maxFiles));
  return { target, missing: Math.max(0, target - (Number(existing) || 0)) };
}

/**
 * Quét Twitch theo cài đặt của tab Twitch rồi tải cho đủ `missing` file vào `dir`.
 * Mỗi kênh YouTube lấy streamer chưa dùng cho kênh nào khác; chỉ tải đúng số giờ còn thiếu của mỗi buổi live.
 * @param {{ dir, missing, settings, state, save, api, download, signal, log }} o
 *   state = bản dùng chung của twitch-store (downloaded, usedStreamers); download = downloadVodRotating đã gắn paths/proxy.
 * @returns {Promise<{ added:number, missing:number, streamers:string[] }>}
 */
export async function fillBackgrounds({ dir, missing, settings: s, state, save, api, download, signal, log = () => {} }) {
  fs.mkdirSync(dir, { recursive: true });
  const segMin = s.segmentMinutes > 0 ? s.segmentMinutes : 60;
  let left = missing, added = 0;
  const streamers = [];
  if (left <= 0) return { added, missing: 0, streamers };

  let categorySlug = "";
  if (s.category) {
    const cat = await api.findCategory(s.category, { signal });
    if (!cat) throw new Error(`không tìm thấy danh mục "${s.category}" trên Twitch`);
    categorySlug = cat.slug;
  }
  // Xin dư kênh: nhiều kênh sẽ rớt vì đã dùng, không qua bộ lọc YouTube hoặc không còn video cũ.
  const live = await api.listLive({ categorySlug, language: s.language, minViewers: s.minViewers, maxViewers: s.maxViewers, limit: Math.max(s.scanLimit, 30) }, { signal });
  for (const st of live) {
    if (left <= 0) break;
    if (signal && signal.aborted) throw new Error("đã dừng");
    if (state.usedStreamers[st.login]) continue;
    let info;
    try { info = await api.channelInfo(st.login, { vodCount: 10, signal }); } catch (e) { if (signal && signal.aborted) throw e; continue; }
    if (!info || !passesYoutubeFilter(info.youtube, s.youtubeFilter)) continue;
    const vod = info.vods.find((v) => !state.downloaded[v.id] && v.lengthSeconds >= Math.max(s.minVodMinutes, 10) * 60);
    if (!vod) continue;
    // Chỉ tải đúng số phần còn thiếu: buổi 9 tiếng mà thiếu 2 file thì lấy 2 tiếng đầu.
    const parts = Math.min(left, Math.max(1, Math.ceil(vod.lengthSeconds / (segMin * 60))));
    const whole = parts * segMin * 60 >= vod.lengthSeconds;
    log(`nền: lấy ${parts} phần từ twitch.tv/${st.login} (buổi live dài ${Math.round(vod.lengthSeconds / 60)} phút)`);
    try {
      const files = await download({ vod, login: st.login, dir, base: `twitch_${st.login}_${vod.id}`, sections: whole ? undefined : `*0-${parts * segMin * 60}`,
        settings: { ...s, segmentMinutes: segMin, noAudio: true } });
      // Cắt theo khung hình chính nên có thể dư một mẩu ngắn ở cuối: bỏ phần thừa.
      for (const extra of files.slice(parts)) { try { fs.unlinkSync(extra); } catch { /* bỏ qua */ } }
      const got = Math.min(parts, files.length);
      left -= got; added += got; streamers.push(st.login);
      state.usedStreamers[st.login] = Date.now(); state.downloaded[vod.id] = { at: Date.now(), login: st.login, parts: got, for: path.basename(path.dirname(dir)) };
      save();
    } catch (e) {
      if (signal && signal.aborted) throw e;
      log(`nền: ⚠️ twitch.tv/${st.login} tải hỏng: ${String(e?.message || e).split("\n")[0]}`);
    }
  }
  return { added, missing: left, streamers };
}
