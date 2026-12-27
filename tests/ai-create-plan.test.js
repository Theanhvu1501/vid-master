import test from "node:test";
import assert from "node:assert/strict";
import { createChannelOne, channelIdFromUrl, preparePlanProfiles } from "../sheet/create-channel.js";

const NOWAIT = async () => {};
const plan = (n, over = {}) => ({ title: "Calm Night " + n, handles: [`calm${n}a`, `calm${n}b`, `calm${n}c`], description: "d", videoDescription: "v", tags: "t", ...over });

/** Page giả: `rejected` = các handle Studio sẽ từ chối. Ô báo lỗi "hiện" khi giá trị vừa điền vào ô handle nằm trong đó. */
function fakePage({ rejected = [], url = "https://studio.youtube.com/channel/UCabcdefghij12345/editing/profile" } = {}) {
  const ops = [];
  let handleValue = "";
  const loc = (sel) => ({
    first() { return loc(sel); },
    last() { return loc(sel); },
    async fill(v) { ops.push(["fill", sel, v]); if (sel.includes("channel-handle")) handleValue = v; },
    async click() { ops.push(["click", sel]); },
    async count() { return rejected.includes(handleValue) ? 1 : 0; },
  });
  return { ops, url: () => url, async goto() {}, async click(sel) { ops.push(["click", sel]); }, locator: loc };
}
const handleFills = (page) => page.ops.filter((o) => o[0] === "fill" && o[1].includes("channel-handle")).map((o) => o[2]);
const published = (page) => page.ops.some((o) => o[0] === "click" && o[1] === "#publish-button");

test("channelIdFromUrl: lấy mã UC từ địa chỉ Studio, không có thì rỗng", () => {
  assert.equal(channelIdFromUrl("https://studio.youtube.com/channel/UCabcdefghij12345/editing/profile"), "UCabcdefghij12345");
  assert.equal(channelIdFromUrl("https://studio.youtube.com/channel/UC_x-YzAbCdEfGh?x=1"), "UC_x-YzAbCdEfGh");
  assert.equal(channelIdFromUrl("https://studio.youtube.com/"), "");
  assert.equal(channelIdFromUrl(undefined), "");
});

test("handle đầu dùng được: điền một lần, trả mã kênh và handle đã dùng", async () => {
  const page = fakePage();
  const r = await createChannelOne(page, plan(1), () => {}, NOWAIT);
  assert.deepEqual(handleFills(page), ["calm1a"]);
  assert.deepEqual(r, { message: "đã tạo channel", channelId: "UCabcdefghij12345", handle: "calm1a" });
  assert.equal(published(page), true);
});

test("handle đầu bị từ chối thì thử cái kế, và ghi log", async () => {
  const page = fakePage({ rejected: ["calm1a", "calm1b"] });
  const logs = [];
  const r = await createChannelOne(page, plan(1), (m) => logs.push(m), NOWAIT);
  assert.deepEqual(handleFills(page), ["calm1a", "calm1b", "calm1c"]);
  assert.equal(r.handle, "calm1c");
  assert.equal(logs.filter((m) => /không dùng được/.test(m)).length, 2);
});

test("cả 3 handle bị từ chối: báo lỗi và KHÔNG bấm Xuất bản", async () => {
  const page = fakePage({ rejected: ["calm1a", "calm1b", "calm1c"] });
  await assert.rejects(createChannelOne(page, plan(1), () => {}, NOWAIT), /cả 3 handle đều bị YouTube từ chối/);
  assert.equal(published(page), false);
});

test("không đọc được mã kênh từ địa chỉ thì để trống, không coi là lỗi", async () => {
  const r = await createChannelOne(fakePage({ url: "about:blank" }), plan(1), () => {}, NOWAIT);
  assert.equal(r.channelId, "");
});

test("preparePlanProfiles: mẻ hợp lệ được chuẩn hóa", () => {
  const r = preparePlanProfiles([{ id: 7, name: "P7", plan: plan(1, { handles: ["@calm1a", "calm1b", "calm1c"] }) }, { id: "8", name: "P8", label: "P8 (…8)", plan: plan(2) }]);
  assert.deepEqual(r.errors, []);
  assert.equal(r.profiles[0].id, "7");
  assert.deepEqual(r.profiles[0].plan.handles, ["calm1a", "calm1b", "calm1c"]);
  assert.equal(r.profiles[1].label, "P8 (…8)");
});

test("preparePlanProfiles: ô người dùng sửa sai luật bị từ chối, ghi rõ profile nào", () => {
  const r = preparePlanProfiles([{ id: "1", name: "P1", plan: plan(1) }, { id: "2", name: "P2", plan: plan(2, { title: "x".repeat(51), handles: ["có dấu", "ok2", "ok3"] }) }]);
  assert.match(r.errors.join("|"), /P2: tên kênh dài 51/);
  assert.match(r.errors.join("|"), /P2: handle "có dấu"/);
  assert.equal(r.errors.some((e) => e.startsWith("P1:")), false);
});

test("preparePlanProfiles: hai profile trùng tên hoặc handle, thiếu Profile ID, mẻ rỗng", () => {
  const dup = preparePlanProfiles([{ id: "1", name: "P1", plan: plan(1) }, { id: "2", name: "P2", plan: plan(1) }]);
  assert.match(dup.errors.join("|"), /P2: tên kênh "Calm Night 1" đã được dùng/);
  assert.match(preparePlanProfiles([{ name: "X", plan: plan(1) }]).errors[0], /thiếu Profile ID/);
  assert.match(preparePlanProfiles([]).errors[0], /Chưa có kênh nào/);
  assert.match(preparePlanProfiles(null).errors[0], /Chưa có kênh nào/);
});
