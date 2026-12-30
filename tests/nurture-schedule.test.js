// Lịch tự chạy Nuôi kênh: giờ hẹn mỗi profile, ai tới lượt, lượt kế tiếp.
import { test } from "node:test";
import assert from "node:assert/strict";
import { normalizeAuto, slotsForDay, planAuto, hasSource, dayStart } from "../sheet/nurture-schedule.js";

const H = 3600000;
const D0 = new Date(2026, 11, 30).getTime(); // 0 giờ 30/12 giờ máy
const at = (h, m = 0) => D0 + h * H + m * 60000;
const iso = (ms) => new Date(ms).toISOString();
const src = { type: "channels", channels: ["@a"] };
const P = (id, over) => ({ id: "n" + id, gpmProfileId: id, name: "Kênh " + id, source: src, lastRunAt: null, ...over });
const on = { autoRun: true, autoRunsPerDay: 1, autoStartHour: 8, autoEndHour: 23 };

test("normalizeAuto: mặc định tắt, 1 lần/ngày, 8-23 giờ; giờ kết thúc luôn sau giờ bắt đầu", () => {
  assert.deepEqual(normalizeAuto({}), { enabled: false, runsPerDay: 1, startHour: 8, endHour: 23 });
  assert.deepEqual(normalizeAuto({ autoRun: true, autoRunsPerDay: 99, autoStartHour: 20, autoEndHour: 5 }), { enabled: true, runsPerDay: 6, startHour: 20, endHour: 21 });
  assert.deepEqual(normalizeAuto({ autoStartHour: 0, autoEndHour: 24 }), { enabled: false, runsPerDay: 1, startHour: 0, endHour: 24 });
});

test("slotsForDay: đủ số giờ hẹn, nằm trong khung giờ, mỗi khúc một cái, tính lại vẫn ra y vậy", () => {
  const cfg = normalizeAuto({ ...on, autoRunsPerDay: 3 });
  const s = slotsForDay("g1", D0, cfg);
  assert.equal(s.length, 3);
  s.forEach((x, i) => { assert.ok(x >= at(8 + i * 5) && x < at(8 + (i + 1) * 5), "giờ hẹn " + i + " nằm trong khúc của nó"); });
  assert.deepEqual(slotsForDay("g1", D0, cfg), s);
  assert.notDeepEqual(slotsForDay("g2", D0, cfg), s, "profile khác thì giờ khác");
  assert.notDeepEqual(slotsForDay("g1", D0 + 24 * H, cfg).map((x) => x - 24 * H), s, "ngày khác thì giờ khác");
});

test("hasSource: có kênh, từ khóa hoặc video thì mới tự chạy", () => {
  assert.equal(hasSource(P("a")), true);
  assert.equal(hasSource({ source: { keywords: ["x"] } }), true);
  assert.equal(hasSource({ source: { channels: [] } }), false);
  assert.equal(hasSource({}), false);
});

test("planAuto: trước giờ hẹn thì chưa tới lượt; qua giờ hẹn thì tới lượt; chạy rồi thì thôi tới mai", () => {
  const p = P("g1"), slot = slotsForDay("g1", D0, normalizeAuto(on))[0];
  const before = planAuto({ profiles: [p], settings: on, now: slot - 60000 });
  assert.equal(before.due.length, 0); assert.equal(before.next.at, slot); assert.equal(before.nextByGpm.g1, slot);
  const after = planAuto({ profiles: [p], settings: on, now: slot + 60000 });
  assert.deepEqual(after.due, [p]); assert.equal(after.next.name, "Kênh g1");
  const done = planAuto({ profiles: [P("g1", { lastRunAt: iso(slot + 9 * 60000) })], settings: on, now: slot + 10 * 60000 });
  assert.equal(done.due.length, 0);
  assert.ok(done.next.at >= D0 + 24 * H + 8 * H && done.next.at < D0 + 24 * H + 23 * H, "lượt kế là ngày mai, trong khung giờ");
});

test("planAuto: lỡ nhiều giờ hẹn thì chỉ chạy bù một lần; hết khung giờ thì để mai", () => {
  const s3 = { ...on, autoRunsPerDay: 3 };
  const slots = slotsForDay("g1", D0, normalizeAuto(s3));
  const late = slots[2] + 60000; // đã qua cả ba giờ hẹn, chưa chạy lần nào
  assert.equal(planAuto({ profiles: [P("g1")], settings: s3, now: late }).due.length, 1);
  assert.equal(planAuto({ profiles: [P("g1", { lastRunAt: iso(late + 5 * 60000) })], settings: s3, now: late + 6 * 60000 }).due.length, 0);
  const night = planAuto({ profiles: [P("g1")], settings: on, now: at(23, 30) });
  assert.equal(night.due.length, 0); assert.ok(night.next.at > D0 + 24 * H);
});

test("planAuto: hai lượt của một profile không sát nhau", () => {
  const s6 = { ...on, autoRunsPerDay: 6 }; // mỗi khúc 2,5 giờ -> cách nhau ít nhất 1,25 giờ
  const slots = slotsForDay("g1", D0, normalizeAuto(s6));
  const justRan = P("g1", { lastRunAt: iso(slots[1] - 10 * 60000) }); // vừa chạy xong 10 phút trước giờ hẹn thứ hai
  assert.equal(planAuto({ profiles: [justRan], settings: s6, now: slots[1] + 60000 }).due.length, 0);
  assert.equal(planAuto({ profiles: [justRan], settings: s6, now: slots[1] + 75 * 60000 }).due.length, 1);
});

test("planAuto: bỏ profile chưa có nguồn và profile đang được Tạo kênh tự động nuôi; profile đang bận thì nhường", () => {
  const now = at(22, 59);
  const list = [P("a"), P("b", { source: {} }), P("c"), P("d")];
  const r = planAuto({ profiles: list, settings: on, now, exclude: new Set(["c"]), isBusy: (id) => id === "d" });
  assert.equal(r.eligible, 2);
  assert.deepEqual(r.due.map((p) => p.gpmProfileId), ["a"]);
  assert.equal(r.nextByGpm.d, now, "profile bận vẫn được tính là tới lượt");
  assert.equal("b" in r.nextByGpm, false); assert.equal("c" in r.nextByGpm, false);
  assert.equal(r.excluded, 1); assert.equal(r.missing, 0);
  // profile đã xóa khỏi GPM thì không xếp lịch
  const k = planAuto({ profiles: list, settings: on, now, known: new Set(["a", "b", "c"]) });
  assert.deepEqual(k.due.map((p) => p.gpmProfileId).sort(), ["a", "c"]); assert.equal(k.missing, 1); assert.equal(k.eligible, 2);
});

test("planAuto: nhiều profile tới lượt thì lượt lỡ lâu nhất chạy trước", () => {
  const cfg = normalizeAuto(on), ids = ["a", "b", "c", "d", "e"];
  const r = planAuto({ profiles: ids.map((i) => P(i)), settings: on, now: at(22, 59) });
  const order = r.due.map((p) => slotsForDay(p.gpmProfileId, D0, cfg)[0]);
  assert.equal(r.due.length, 5); assert.deepEqual(order, [...order].sort((x, y) => x - y));
  assert.equal(dayStart(at(13, 5)), D0);
});
