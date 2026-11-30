import test from "node:test";
import assert from "node:assert/strict";
import { dayNumber, dayString, seenDayNumbers, spanDays, topicMomentum, momentumLabel } from "../sheet/trend-momentum.js";

const T = (s) => Date.parse(s + "T12:00:00Z");
const V = (id, tags, days, o = {}) => ({ videoId: id, title: "x", tags, seenDays: days, sourceType: "homepage", ...o });

test("dayNumber/dayString: hai chiều khớp nhau, rác -> null", () => {
  assert.equal(dayNumber("2026-11-28") - dayNumber("2026-11-27"), 1);
  assert.equal(dayString(Date.parse("2026-11-28T23:59:00Z")), "2026-11-28");
  assert.equal(dayNumber("rác"), null);
  assert.equal(dayNumber(""), null);
  assert.equal(dayNumber(null), null);
  assert.equal(dayNumber("2026-13-45") === null || Number.isFinite(dayNumber("2026-13-45")), true);
});

test("seenDayNumbers: dùng seenDays, thiếu thì lấy ngày thu thập đầu tiên, bỏ ngày hỏng và trùng", () => {
  assert.equal(seenDayNumbers({ seenDays: ["2026-11-28", "2026-11-28", "xấu"] }).length, 1);
  assert.deepEqual(seenDayNumbers({ collectedAt: "2026-11-28T05:00:00Z" }), [dayNumber("2026-11-28")]);
  assert.deepEqual(seenDayNumbers({}), []);
  assert.deepEqual(seenDayNumbers(null), []);
});

test("spanDays: tính cả hai đầu, chỉ video do YouTube đề xuất", () => {
  const vs = [V("a", ["topicx"], ["2026-11-26"]), V("b", ["topicx"], ["2026-11-28"]), V("c", ["topicx"], ["2026-01-01"], { sourceType: "trending_api" })];
  assert.equal(spanDays(vs), 3);
  assert.equal(spanDays([]), 0);
  assert.equal(spanDays(null), 0);
});

test("topicMomentum: chưa đủ dữ liệu (chưa trải quá một kỳ) thì trả null, không bịa xu hướng", () => {
  const vs = [V("a", ["revenge"], ["2026-11-28"]), V("b", ["revenge"], ["2026-11-28"]), V("c", ["revenge"], ["2026-11-28"])];
  assert.equal(topicMomentum(vs, { windowDays: 3, today: T("2026-11-28") }), null);
  assert.equal(topicMomentum([], { today: T("2026-11-28") }), null);
  assert.equal(topicMomentum(null, { today: T("2026-11-28") }), null);
});

// Kỳ này = 26,27,28 ; kỳ trước = 23,24,25 (windowDays 3)
const build = () => [
  // "billionaire": 1 video kỳ trước, 4 video kỳ này => tăng
  V("p1", ["billionaire"], ["2026-11-24"]),
  V("n1", ["billionaire"], ["2026-11-26"]), V("n2", ["billionaire"], ["2026-11-27"]), V("n3", ["billionaire"], ["2026-11-28"]), V("n4", ["billionaire"], ["2026-11-28"]),
  // "revenge": 4 kỳ trước, 3 kỳ này => giảm
  V("r1", ["revenge"], ["2026-11-23"]), V("r2", ["revenge"], ["2026-11-24"]), V("r3", ["revenge"], ["2026-11-25"]), V("r4", ["revenge"], ["2026-11-25"]),
  V("r5", ["revenge"], ["2026-11-26"]), V("r6", ["revenge"], ["2026-11-27"]), V("r7", ["revenge"], ["2026-11-28"]),
  // "mafia": chỉ kỳ này => mới
  V("m1", ["mafia"], ["2026-11-27"]), V("m2", ["mafia"], ["2026-11-28"]), V("m3", ["mafia"], ["2026-11-28"]),
];

test("topicMomentum: đếm số video khác nhau theo kỳ, phân loại mới/tăng/giảm", () => {
  const r = topicMomentum(build(), { windowDays: 3, today: T("2026-11-28"), minNow: 3 });
  assert.equal(r.windowDays, 3);
  const by = Object.fromEntries(r.topics.map((t) => [t.topic, t]));
  assert.equal(by.billionaire.now, 4); assert.equal(by.billionaire.prev, 1); assert.equal(by.billionaire.delta, 3); assert.equal(by.billionaire.ratio, 4); assert.equal(by.billionaire.isNew, false);
  assert.equal(by.mafia.isNew, true); assert.equal(by.mafia.ratio, null);
  assert.equal(by.revenge.now, 3); assert.equal(by.revenge.prev, 4); assert.equal(by.revenge.delta, -1);
});

test("topicMomentum: sắp xếp chủ đề mới trước, rồi theo mức tăng", () => {
  const r = topicMomentum(build(), { windowDays: 3, today: T("2026-11-28"), minNow: 3 });
  assert.deepEqual(r.topics.map((t) => t.topic), ["mafia", "billionaire", "revenge"]);
});

test("topicMomentum: một video thấy nhiều ngày trong cùng kỳ chỉ tính MỘT lần", () => {
  const vs = [
    V("a", ["topicx"], ["2026-11-24"]),
    V("b", ["topicx"], ["2026-11-26", "2026-11-27", "2026-11-28"]), V("c", ["topicx"], ["2026-11-28"]), V("d", ["topicx"], ["2026-11-27"]),
  ];
  const r = topicMomentum(vs, { windowDays: 3, today: T("2026-11-28"), minNow: 1 });
  assert.equal(r.topics.find((t) => t.topic === "topicx").now, 3);
});

test("topicMomentum: video thấy ở CẢ HAI kỳ được tính vào cả hai (nó vẫn đang được đề xuất)", () => {
  const vs = [V("a", ["topicx"], ["2026-11-24", "2026-11-28"]), V("b", ["topicx"], ["2026-11-24"]), V("c", ["topicx"], ["2026-11-28"]), V("d", ["topicx"], ["2026-11-27"])];
  const t = topicMomentum(vs, { windowDays: 3, today: T("2026-11-28"), minNow: 1 }).topics.find((x) => x.topic === "topicx");
  assert.equal(t.prev, 2);
  assert.equal(t.now, 3);
});

test("topicMomentum: minNow loại chủ đề quá nhỏ; limit cắt danh sách", () => {
  const r = topicMomentum(build(), { windowDays: 3, today: T("2026-11-28"), minNow: 4 });
  assert.deepEqual(r.topics.map((t) => t.topic), ["billionaire"]);
  assert.equal(topicMomentum(build(), { windowDays: 3, today: T("2026-11-28"), minNow: 1, limit: 2 }).topics.length, 2);
});

test("topicMomentum: partialPrev báo kỳ trước chưa đủ ngày (mức tăng có thể bị phóng đại)", () => {
  const vs = [V("a", ["topicx"], ["2026-11-25"]), V("b", ["topicx"], ["2026-11-27"]), V("c", ["topicx"], ["2026-11-28"]), V("d", ["topicx"], ["2026-11-28"])];
  assert.equal(topicMomentum(vs, { windowDays: 3, today: T("2026-11-28"), minNow: 1 }).partialPrev, true);
  assert.equal(topicMomentum(build(), { windowDays: 3, today: T("2026-11-28") }).partialPrev, false);
});

test("topicMomentum: bỏ video không phải do YouTube đề xuất; không sửa dữ liệu vào", () => {
  const vs = [...build(), V("t1", ["trendy"], ["2026-11-26", "2026-11-27", "2026-11-28"], { sourceType: "trending_api" })];
  const before = JSON.stringify(vs);
  const r = topicMomentum(vs, { windowDays: 3, today: T("2026-11-28"), minNow: 1 });
  assert.ok(!r.topics.some((t) => t.topic === "trendy"));
  assert.equal(JSON.stringify(vs), before);
});

test("momentumLabel", () => {
  assert.equal(momentumLabel({ isNew: true }), "mới");
  assert.equal(momentumLabel({ isNew: false, delta: 3, ratio: 4 }), "tăng 4x (+3)");
  assert.equal(momentumLabel({ isNew: false, delta: -1, ratio: 0.8 }), "giảm (-1)");
  assert.equal(momentumLabel({ isNew: false, delta: 0, ratio: 1 }), "ổn định");
  assert.equal(momentumLabel(null), "");
});
