import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const CP = require("../assistant/channel-plan.cjs");

const good = (over = {}) => ({ title: "Quiet Rain Stories", handles: ["quietrainstories", "quiet.rain.tv", "rain_stories-1"], description: "mô tả", videoDescription: "mô tả video", tags: "rain, sleep", ...over });

test("normalizePlan: cắt khoảng trắng, bỏ @ ở handle, nhận tag dạng mảng", () => {
  const p = CP.normalizePlan({ title: "  A B  ", handles: ["@abc", " @@def "], tags: ["x", " y "] });
  assert.deepEqual(p, { title: "A B", handles: ["abc", "def"], description: "", videoDescription: "", tags: "x, y" });
});

test("normalizePlan: topic chỉ có mặt khi AI viết, gộp khoảng trắng và cắt còn 160 ký tự", () => {
  assert.equal("topic" in CP.normalizePlan({ title: "A" }), false);
  assert.equal(CP.normalizePlan({ title: "A", topic: "  truyện \n audio  " }).topic, "truyện audio");
  assert.equal(CP.normalizePlan({ title: "A", topic: "x".repeat(500) }).topic.length, 160);
});

test("uniqueName: bỏ ký tự Windows cấm vì tên kênh cũng là tên thư mục", () => {
  assert.equal(CP.uniqueName('Truyện: "Đêm" / Mưa? ', []), "Truyện Đêm Mưa");
  assert.equal(CP.uniqueName("Kênh A.", ["kênh a"]), "Kênh A 2");
  assert.equal(CP.uniqueName(' <>|*. ', []), "kenh");
});

test("normalizePlan: đầu vào rác không ném lỗi", () => {
  assert.deepEqual(CP.normalizePlan(null).handles, []);
  assert.deepEqual(CP.normalizePlan("x").title, "");
});

test("validatePlan: bản hợp lệ không có lỗi", () => {
  assert.deepEqual(CP.validatePlan(good()), []);
});

test("validatePlan: tên quá ngắn và quá dài", () => {
  assert.match(CP.validatePlan(good({ title: "ab" }))[0], /ít nhất 3/);
  assert.match(CP.validatePlan(good({ title: "x".repeat(51) }))[0], /tối đa 50/);
  assert.deepEqual(CP.validatePlan(good({ title: "x".repeat(50) })), []);
});

test("validatePlan: phải đúng 3 handle, đúng ký tự, đúng độ dài", () => {
  assert.match(CP.validatePlan(good({ handles: ["abc", "def"] })).join("|"), /đúng 3 handle, đang có 2/);
  assert.match(CP.validatePlan(good({ handles: ["có dấu", "abcd", "efgh"] })).join("|"), /chữ không dấu/);
  assert.match(CP.validatePlan(good({ handles: ["ab", "abcd", "efgh"] })).join("|"), /3 đến 30/);
  assert.match(CP.validatePlan(good({ handles: ["x".repeat(31), "abcd", "efgh"] })).join("|"), /3 đến 30/);
  assert.match(CP.validatePlan(good({ handles: ["same", "SAME", "other"] })).join("|"), /bị lặp/);
});

test("validatePlan: giới hạn mô tả 1000, mô tả video 1000, tag 500", () => {
  assert.match(CP.validatePlan(good({ description: "x".repeat(1001) }))[0], /mô tả kênh dài 1001/);
  assert.match(CP.validatePlan(good({ videoDescription: "x".repeat(1001) }))[0], /mô tả video dài 1001/);
  assert.match(CP.validatePlan(good({ tags: "x".repeat(501) }))[0], /tag dài 501/);
  assert.deepEqual(CP.validatePlan(good({ description: "x".repeat(1000), tags: "x".repeat(500) })), []);
});

test("validatePlan: trùng tên/handle đã dùng (không phân biệt hoa thường, bỏ @)", () => {
  const taken = { titles: ["QUIET RAIN STORIES"], handles: ["@Quiet.Rain.TV"] };
  const errs = CP.validatePlan(good(), { taken }).join("|");
  assert.match(errs, /tên kênh "Quiet Rain Stories" đã được dùng/);
  assert.match(errs, /handle "quiet.rain.tv" đã được dùng/);
});

test("validatePlans: sai số bản thì báo lỗi, không cắt hay độn", () => {
  const r = CP.validatePlans([good()], { count: 2 });
  assert.equal(r.ok, false);
  assert.match(r.errors[0], /cần đúng 2 bản, đang có 1/);
  assert.equal(r.plans.length, 1);
});

test("validatePlans: hai bản trùng tên hoặc handle của nhau bị từ chối, ghi rõ bản nào", () => {
  const a = good(), b = good({ title: "Other Name", handles: ["quietrainstories", "bbb1", "ccc1"] });
  const r = CP.validatePlans([a, b], { count: 2 });
  assert.equal(r.ok, false);
  assert.match(r.errors.join("|"), /Bản 2: handle "quietrainstories" đã được dùng/);
  const same = CP.validatePlans([a, good({ handles: ["h11", "h22", "h33"] })], { count: 2 });
  assert.match(same.errors.join("|"), /Bản 2: tên kênh/);
});

test("validatePlans: mẻ hợp lệ, và plans không phải mảng", () => {
  const r = CP.validatePlans([good(), good({ title: "Second One", handles: ["sec1", "sec2", "sec3"] })], { count: 2 });
  assert.equal(r.ok, true);
  assert.equal(r.plans[1].title, "Second One");
  assert.equal(CP.validatePlans(undefined, { count: 1 }).ok, false);
});

test("splitEvenly: 20 profile cho 5 đối thủ ra 4 mỗi nhóm, giữ thứ tự", () => {
  const ps = Array.from({ length: 20 }, (_, i) => "p" + (i + 1));
  const r = CP.splitEvenly(ps, ["A", "B", "C", "D", "E"]);
  assert.deepEqual(r.A, ["p1", "p2", "p3", "p4"]);
  assert.deepEqual(r.E, ["p17", "p18", "p19", "p20"]);
});

test("splitEvenly: phần dư dồn cho các kênh đầu; không có đối thủ thì rỗng", () => {
  const r = CP.splitEvenly(["1", "2", "3", "4", "5", "6", "7"], ["A", "B", "C"]);
  assert.deepEqual([r.A.length, r.B.length, r.C.length], [3, 2, 2]);
  assert.deepEqual(CP.splitEvenly(["1"], []), {});
  assert.deepEqual(CP.splitEvenly(["1"], ["A", "B"]), { A: ["1"], B: [] });
});

test("uniqueName: trùng thì thêm số, luôn ≤ 60 ký tự", () => {
  assert.equal(CP.uniqueName("Kenh", []), "Kenh");
  assert.equal(CP.uniqueName("Kenh", ["kenh"]), "Kenh 2");
  assert.equal(CP.uniqueName("Kenh", new Set(["Kenh", "Kenh 2"])), "Kenh 3");
  assert.ok(CP.uniqueName("x".repeat(80), ["x".repeat(60)]).length <= 60);
});

test("buildChannelBody: chép cấu hình mẫu, gắn profile/link/nguồn, mặc định TẮT", () => {
  const body = CP.buildChannelBody({ cloneBody: { name: "cu", renderMode: "topTransparent", enabled: true, uploadEnabled: true, videosPerDay: 3 }, name: "Moi", profileId: "gpm-1", channelId: "UCabc", sourceHandle: "doithu" });
  assert.equal(body.name, "Moi");
  assert.equal(body.gpmProfileId, "gpm-1");
  assert.equal(body.channelUrl, "https://www.youtube.com/channel/UCabc");
  assert.equal(body.sourceHandle, "@doithu");
  assert.equal(body.renderMode, "topTransparent");
  assert.equal(body.videosPerDay, 3);
  assert.equal(body.enabled, false);
  assert.equal(body.uploadEnabled, false);
});

test("buildChannelBody: bật luôn khi được chọn; không có mã kênh thì không bịa link", () => {
  const body = CP.buildChannelBody({ cloneBody: {}, name: "A", profileId: "p", enable: true, sourceHandle: "@x" });
  assert.equal(body.enabled, true);
  assert.equal(body.uploadEnabled, true);
  assert.equal("channelUrl" in body, false);
  assert.equal(body.sourceHandle, "@x");
});
