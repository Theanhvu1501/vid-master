import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const H = require("../sheet/trend-ui-helpers.cjs");

const P = (id, name, groupId, hasProxy = true) => ({ id, name, groupId, hasProxy });
const PROFILES = [P("a1", "TRUYEN_TRANH_02", "g1"), P("a2", "2ch_BKT", "g2"), P("a3", "Kênh Mẫu", ""), P("a4", "LINE_01", "g1"), P("a5", "Lẻ", undefined)];
const GROUPS = [{ id: "g1", name: "Group_1" }, { id: "g2", name: "2CH_BKT" }];

test("foldText: bỏ dấu tiếng Việt, đ->d, hạ chữ thường", () => {
  assert.equal(H.foldText("  Kênh   Mẫu ĐẸP "), "kenh mau dep");
  assert.equal(H.foldText(null), "");
});

test("groupGpmProfiles: gom theo group, group có tên xếp chữ cái, 'Chung' xếp cuối", () => {
  const g = H.groupGpmProfiles(PROFILES, GROUPS, "");
  assert.deepEqual(g.map((x) => x.name), ["2CH_BKT", "Group_1", "Chung"]);
  assert.deepEqual(g[1].items.map((p) => p.id), ["a1", "a4"]);
  assert.deepEqual(g[2].items.map((p) => p.id), ["a3", "a5"], "groupId rỗng/undefined đều vào Chung");
});

test("groupGpmProfiles: tìm theo tên / id / tên group, không phân biệt hoa thường và dấu", () => {
  const ids = (q) => H.groupGpmProfiles(PROFILES, GROUPS, q).flatMap((g) => g.items.map((p) => p.id)).sort();
  assert.deepEqual(ids("truyen"), ["a1"]);
  assert.deepEqual(ids("TRANH_02"), ["a1"]);
  assert.deepEqual(ids("a4"), ["a4"], "theo id");
  assert.deepEqual(ids("group_1"), ["a1", "a4"], "theo tên group");
  assert.deepEqual(ids("kenh mau"), ["a3"], "gõ không dấu vẫn ra 'Kênh Mẫu'");
  assert.deepEqual(ids("không-có"), []);
  assert.deepEqual(H.groupGpmProfiles(PROFILES, GROUPS, "zzz"), [], "không khớp thì không còn nhóm rỗng");
});

test("groupGpmProfiles: groups dạng map {id:name} cũng được; không sửa dữ liệu đầu vào", () => {
  const before = JSON.stringify(PROFILES);
  const g = H.groupGpmProfiles(PROFILES, { g1: "Group_1", g2: "2CH_BKT" }, "");
  assert.deepEqual(g.map((x) => x.name), ["2CH_BKT", "Group_1", "Chung"]);
  assert.equal(JSON.stringify(PROFILES), before);
  assert.deepEqual(H.groupGpmProfiles(null, null, "x"), []);
});

test("groupGpmProfiles: group không có tên trong bảng thì dùng mã group", () => {
  assert.equal(H.groupGpmProfiles([P("x", "X", "gz")], [], "")[0].name, "gz");
});

test("gpmLabel: 'Tên (Group)'; không thấy trong GPM (GPM tắt) thì hiện mã rút gọn; rỗng thì ''", () => {
  assert.equal(H.gpmLabel(PROFILES, GROUPS, "a1"), "TRUYEN_TRANH_02 (Group_1)");
  assert.equal(H.gpmLabel(PROFILES, GROUPS, "a3"), "Kênh Mẫu (Chung)");
  assert.equal(H.gpmLabel([], GROUPS, "12345678-aaaa"), "Profile 12345678…");
  assert.equal(H.gpmLabel(PROFILES, GROUPS, ""), "");
});

test("formatNumber: K/M/B, không NaN", () => {
  assert.equal(H.formatNumber(999), "999");
  assert.equal(H.formatNumber(1500), "1.5K");
  assert.equal(H.formatNumber(753700), "753.7K");
  assert.equal(H.formatNumber(5_000_000), "5.0M");
  assert.equal(H.formatNumber(2e9), "2.0B");
  assert.equal(H.formatNumber(undefined), "0");
  assert.equal(H.formatNumber("abc"), "0");
});

test("formatAgo: các mốc thời gian và 'Chưa quét'", () => {
  const now = Date.parse("2026-11-28T12:00:00Z");
  const ago = (ms) => new Date(now - ms).toISOString();
  assert.equal(H.formatAgo(null, now), "Chưa quét");
  assert.equal(H.formatAgo("rác", now), "Chưa quét");
  assert.equal(H.formatAgo(ago(10_000), now), "vừa xong");
  assert.equal(H.formatAgo(ago(7 * 60_000), now), "7 phút trước");
  assert.equal(H.formatAgo(ago(3 * 3600_000), now), "3 giờ trước");
  assert.equal(H.formatAgo(ago(2 * 86400_000), now), "2 ngày trước");
  assert.equal(H.formatAgo(new Date(now + 5000).toISOString(), now), "vừa xong", "mốc ở tương lai không ra số âm");
});

test("publishWindowToISO: mốc đúng; all/lạ -> null", () => {
  const now = Date.parse("2026-11-28T00:00:00Z");
  assert.equal(H.publishWindowToISO("24h", now), "2026-11-27T00:00:00.000Z");
  assert.equal(H.publishWindowToISO("7d", now), "2026-11-21T00:00:00.000Z");
  assert.equal(H.publishWindowToISO("all", now), null);
  assert.equal(H.publishWindowToISO("xyz", now), null);
});

test("cleanIpcError: bỏ tiền tố 'Error invoking remote method'", () => {
  assert.equal(H.cleanIpcError(new Error("Error invoking remote method 'trend:run-scan': Error: Profile đang được quét, vui lòng đợi")), "Profile đang được quét, vui lòng đợi");
  assert.equal(H.cleanIpcError("Lỗi thường"), "Lỗi thường");
  assert.equal(H.cleanIpcError(null), "Lỗi không rõ");
});

test("scoreClass: ngưỡng 10 / 5", () => {
  assert.equal(H.scoreClass(10), "high");
  assert.equal(H.scoreClass(9.99), "medium");
  assert.equal(H.scoreClass(5), "medium");
  assert.equal(H.scoreClass(4.9), "low");
  assert.equal(H.scoreClass(undefined), "low");
});
