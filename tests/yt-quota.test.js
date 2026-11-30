import test from "node:test";
import assert from "node:assert/strict";
import { keyFingerprint, quotaDay, nextQuotaReset, isQuotaError, createQuotaTracker, quotaLevel, estimateUnits, COST, DAILY_LIMIT } from "../sheet/yt-quota.js";

const memIO = () => { let data = {}; return { read: () => data, write: (d) => { data = JSON.parse(JSON.stringify(d)); }, raw: () => data }; };
const KEY = "AIzaSECRETKEYSECRETKEYSECRETKEY123456";

test("keyFingerprint: ổn định, không lộ key, key rỗng -> null", () => {
  const f = keyFingerprint(KEY);
  assert.equal(f, keyFingerprint("  " + KEY + " "));
  assert.equal(f.length, 12);
  assert.ok(!f.includes("AIza") && !KEY.includes(f));
  assert.notEqual(f, keyFingerprint(KEY + "x"));
  assert.equal(keyFingerprint(""), null);
  assert.equal(keyFingerprint(null), null);
});

test("quotaDay: ngày theo giờ Pacific, không phải UTC", () => {
  // 2026-11-28 03:00Z = 2026-11-27 19:00 Pacific (PST, UTC-8)
  assert.equal(quotaDay(Date.parse("2026-11-28T03:00:00Z")), "2026-11-27");
  assert.equal(quotaDay(Date.parse("2026-11-28T09:00:00Z")), "2026-11-28");
  // mùa hè: 2026-07-15 06:59Z = 2026-07-14 23:59 PDT (UTC-7)
  assert.equal(quotaDay(Date.parse("2026-07-15T06:59:00Z")), "2026-07-14");
  assert.equal(quotaDay(Date.parse("2026-07-15T07:00:00Z")), "2026-07-15");
});

test("nextQuotaReset: đúng nửa đêm Pacific kế tiếp, chịu được ngày đổi giờ", () => {
  const r = nextQuotaReset(Date.parse("2026-11-28T03:00:00Z")); // 19:00 PST 27/11 -> reset 08:00Z 28/11
  assert.ok(Math.abs(r - Date.parse("2026-11-28T08:00:00Z")) <= 1000);
  const s = nextQuotaReset(Date.parse("2026-07-15T03:00:00Z")); // PDT -> reset 07:00Z
  assert.ok(Math.abs(s - Date.parse("2026-07-15T07:00:00Z")) <= 1000);
  // ngày bắt đầu giờ mùa hè 2026-03-08: nửa đêm Pacific kế tiếp vẫn đúng và nằm sau thời điểm gọi
  const d = Date.parse("2026-03-08T12:00:00Z");
  assert.ok(nextQuotaReset(d) > d);
});

test("isQuotaError: nhận lỗi hết hạn mức theo reason; lỗi khác (key sai) thì không", () => {
  const mk = (reason) => ({ code: 403, response: { data: { error: { errors: [{ reason }] } } } });
  assert.equal(isQuotaError(mk("quotaExceeded")), true);
  assert.equal(isQuotaError(mk("dailyLimitExceeded")), true);
  assert.equal(isQuotaError(mk("rateLimitExceeded")), true);
  assert.equal(isQuotaError(mk("badRequest")), false);
  assert.equal(isQuotaError(mk("forbidden")), false);
  assert.equal(isQuotaError({ message: "The request cannot be completed because you have exceeded your quota." }), true);
  assert.equal(isQuotaError({ message: "API key not valid" }), false);
  assert.equal(isQuotaError(null), false);
  assert.equal(isQuotaError({ errors: [{ reason: "quotaExceeded" }] }), true);
});

test("tracker: cộng dồn theo ngày, search tốn 100, lệnh lạ tính 1", () => {
  const io = memIO(); let now = Date.parse("2026-11-28T10:00:00Z");
  const t = createQuotaTracker({ io, now: () => now });
  t.record(KEY, "videos.list"); t.record(KEY, "search.list"); t.record(KEY, "kỳ.lạ");
  const s = t.status(KEY);
  assert.equal(s.used, 1 + 100 + 1);
  assert.equal(s.calls, 3);
  assert.equal(s.remaining, DAILY_LIMIT - 102);
  assert.equal(s.exhausted, false);
  assert.equal(COST["search.list"], 100);
});

test("tracker: sang ngày Pacific mới thì số đếm về 0; lịch sử giữ lại", () => {
  const io = memIO(); let now = Date.parse("2026-11-28T10:00:00Z");
  const t = createQuotaTracker({ io, now: () => now });
  t.record(KEY, "search.list");
  now = Date.parse("2026-11-29T10:00:00Z");
  assert.equal(t.status(KEY).used, 0);
  t.record(KEY, "videos.list");
  const h = t.status(KEY).history;
  assert.deepEqual(h.map((x) => x.used), [100, 1]);
});

test("tracker: markExhausted đưa còn lại về 0 dù số đếm thấp; ngày mới tự hết cờ", () => {
  const io = memIO(); let now = Date.parse("2026-11-28T10:00:00Z");
  const t = createQuotaTracker({ io, now: () => now });
  t.record(KEY, "videos.list"); t.markExhausted(KEY);
  const s = t.status(KEY);
  assert.equal(s.exhausted, true); assert.equal(s.remaining, 0); assert.equal(s.used, 1);
  now = Date.parse("2026-11-29T10:00:00Z");
  assert.equal(t.status(KEY).exhausted, false);
});

test("tracker: mỗi key một bộ đếm riêng; file lưu KHÔNG chứa key gốc", () => {
  const io = memIO(); const t = createQuotaTracker({ io, now: () => Date.parse("2026-11-28T10:00:00Z") });
  t.record(KEY, "search.list"); t.record("AIzaOTHER000000000000000000000000000", "videos.list");
  assert.equal(t.status(KEY).used, 100);
  assert.equal(t.status("AIzaOTHER000000000000000000000000000").used, 1);
  assert.ok(!JSON.stringify(io.raw()).includes("AIza"));
});

test("tracker: chỉ giữ 7 ngày gần nhất", () => {
  const io = memIO(); let now = Date.parse("2026-11-01T10:00:00Z");
  const t = createQuotaTracker({ io, now: () => now });
  for (let i = 0; i < 12; i++) { t.record(KEY, "videos.list"); now += 24 * 3600 * 1000; }
  assert.equal(t.status(KEY).history.length, 7);
});

test("tracker: đọc/ghi lỗi hoặc key rỗng không bao giờ ném lỗi", () => {
  const bad = createQuotaTracker({ io: { read: () => { throw new Error("đĩa"); }, write: () => { throw new Error("đĩa"); } } });
  assert.doesNotThrow(() => bad.record(KEY, "videos.list"));
  assert.doesNotThrow(() => bad.markExhausted(KEY));
  assert.equal(bad.status(KEY).used, 0);
  const t = createQuotaTracker({ io: memIO() });
  assert.doesNotThrow(() => t.record("", "videos.list"));
  assert.equal(t.status("").used, 0);
});

test("quotaLevel: ngưỡng 70% / 90% / hết", () => {
  assert.equal(quotaLevel({ used: 100, limit: 10000 }), "ok");
  assert.equal(quotaLevel({ used: 7000, limit: 10000 }), "warn");
  assert.equal(quotaLevel({ used: 9000, limit: 10000 }), "danger");
  assert.equal(quotaLevel({ used: 5, limit: 10000, exhausted: true }), "exhausted");
  assert.equal(quotaLevel(null), "ok");
});

test("estimateUnits: làm tròn lên theo lô 50, search 100, kênh mới 2", () => {
  assert.equal(estimateUnits({ videos: 120 }), 3);
  assert.equal(estimateUnits({ videos: 50, channels: 51 }), 1 + 2);
  assert.equal(estimateUnits({ searches: 2 }), 200);
  assert.equal(estimateUnits({ newBaselineChannels: 10 }), 20);
  assert.equal(estimateUnits({}), 0);
  assert.equal(estimateUnits({ videos: -5, searches: -1 }), 0);
});
