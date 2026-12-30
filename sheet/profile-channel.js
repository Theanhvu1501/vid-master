/**
 * Thêm một profile ĐÃ CÓ kênh YouTube (theo lượt kiểm kênh) vào danh sách Kênh của app: sao cấu hình từ một kênh mẫu,
 * gắn profile + link kênh. Phần dựng dữ liệu ở đây thuần, để test; gọi server nằm ở ipc/shared.js.
 */
import { createRequire } from "module";
const nodeRequire = createRequire(import.meta.url);
const ChannelPlan = nodeRequire("../assistant/channel-plan.cjs");
const ChannelClone = nodeRequire("../sheet/channel-clone.cjs");
export const NO_TEMPLATE = "none";

/**
 * @param {{ channels:object[], templateChannelId:string, profileId:string, profileName?:string, check:object, sourceHandle?:string, enable?:boolean }} o
 * @returns {{ ok:true, name:string, body:object, template:string } | { ok:false, error:string }}
 */
export function buildProfileChannel({ channels, templateChannelId, profileId, profileName, check, sourceHandle, enable } = {}) {
  const list = channels || [], pid = String(profileId || "");
  if (!pid) return { ok: false, error: "Chưa chọn profile." };
  if (!check || check.status !== "has" || !check.channelId) return { ok: false, error: "Profile này chưa được kiểm là có kênh YouTube. Bấm Kiểm kênh trước." };
  // "none" = không dùng mẫu: kênh nhận cấu hình mặc định của app và luôn ở trạng thái TẮT (chưa có cấu hình render, lịch đăng).
  const noTpl = templateChannelId === NO_TEMPLATE;
  if (!templateChannelId) return { ok: false, error: "Chưa chọn kênh mẫu." };
  const tpl = noTpl ? null : list.find((c) => String(c.id) === String(templateChannelId));
  if (!noTpl && !tpl) return { ok: false, error: "Kênh mẫu không còn trong danh sách Kênh." };
  const linked = list.find((c) => String(c.gpmProfileId || "") === pid);
  if (linked) return { ok: false, error: "Profile này đã được gắn với kênh " + linked.name + " trong app." };
  const url = "https://www.youtube.com/channel/" + check.channelId;
  const sameUrl = list.find((c) => String(c.channelUrl || "").includes(check.channelId));
  if (sameUrl) return { ok: false, error: "Kênh YouTube này đã có trong app với tên " + sameUrl.name + "." };
  const name = ChannelPlan.uniqueName(check.channelName || profileName || pid, list.map((c) => c.name));
  const body = ChannelPlan.buildChannelBody({ cloneBody: tpl ? ChannelClone.buildCloneBody(tpl, name) : {}, name, profileId: pid, channelId: check.channelId, sourceHandle: sourceHandle || "", enable: !!enable && !!tpl });
  return { ok: true, name, body, template: tpl ? tpl.name : "", url, enabled: !!enable && !!tpl };
}
