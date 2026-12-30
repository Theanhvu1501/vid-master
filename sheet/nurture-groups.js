/**
 * Nguồn video mặc định theo nhóm GPM — phần thuần.
 * Người dùng đặt nguồn (kênh đối thủ, từ khóa) cho một NHÓM; mọi profile GPM trong nhóm chưa có nguồn riêng sẽ nhận nguồn đó,
 * kể cả profile thêm vào nhóm về sau. Profile đã tự đặt nguồn riêng thì không bị đụng tới.
 */

const lines = (v) => [...new Set((Array.isArray(v) ? v : []).map((x) => String(x == null ? "" : x).trim()).filter(Boolean))].slice(0, 200);

/** Chuẩn hóa bảng nguồn theo nhóm: { [groupId]: { channels:[], keywords:[] } }; nhóm không còn gì thì bỏ. */
export function normalizeGroupSources(raw) {
  const out = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const [gid, v] of Object.entries(raw)) {
    const channels = lines(v && v.channels), keywords = lines(v && v.keywords);
    if (String(gid).trim() && (channels.length || keywords.length)) out[String(gid)] = { channels, keywords };
  }
  return out;
}

const sameList = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
const ownSource = (rec) => { const s = rec && rec.source && typeof rec.source === "object" ? rec.source : {}; return ["channels", "keywords", "videos"].some((k) => Array.isArray(s[k]) && s[k].length > 0); };

/**
 * So danh sách profile GPM với bản ghi Nuôi kênh và bảng nguồn theo nhóm, trả các bản ghi cần lưu (truyền cho upsertProfile).
 * - Profile trong nhóm có nguồn mà chưa có nguồn riêng -> nhận nguồn nhóm (sourceFromGroup: true).
 * - Profile đang dùng nguồn nhóm mà nguồn nhóm đổi -> cập nhật theo.
 * - Profile đang dùng nguồn nhóm mà nhóm hết nguồn (hoặc profile rời nhóm) -> bỏ nguồn.
 * @param {{gpmProfiles:Array<{id:string,name?:string,groupId?:any}>, nurtureProfiles:Array, groupSources:object}} o
 */
export function syncGroupSources({ gpmProfiles, nurtureProfiles, groupSources }) {
  const gs = normalizeGroupSources(groupSources), out = [];
  const byGpm = new Map((Array.isArray(nurtureProfiles) ? nurtureProfiles : []).map((r) => [String(r.gpmProfileId || ""), r]));
  for (const p of Array.isArray(gpmProfiles) ? gpmProfiles : []) {
    const id = String((p && (p.profileId || p.id)) || "");
    if (!id) continue;
    const rec = byGpm.get(id), want = p.groupId == null ? null : gs[String(p.groupId)] || null;
    const fromGroup = !!(rec && rec.sourceFromGroup === true);
    if (want) {
      if (rec && !fromGroup && ownSource(rec)) continue; // có nguồn riêng: giữ nguyên
      const cur = (rec && rec.source) || {};
      if (fromGroup && sameList(cur.channels || [], want.channels) && sameList(cur.keywords || [], want.keywords)) continue;
      const type = want.channels.length && want.keywords.length ? "mixed" : want.channels.length ? "channels" : "keywords";
      out.push({ gpmProfileId: id, name: String(p.name || (rec && rec.name) || id), groupId: p.groupId, sourceFromGroup: true, source: { type, channels: [...want.channels], keywords: [...want.keywords], videos: [] } });
    } else if (fromGroup) {
      out.push({ gpmProfileId: id, sourceFromGroup: false, source: { type: "channels", channels: [], keywords: [], videos: [] } });
    }
  }
  return out;
}
