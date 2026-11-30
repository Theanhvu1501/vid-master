import test from "node:test";
import assert from "node:assert/strict";
import { sanitizeHours, sanitizeScanTz, normalizeScheduleFields, scheduleTimezone, lastSlotAtOrBefore, nextSlotAfter, usesFixedHours,
  isDueByHours, nextScanByHours, describeHours, countryTimezone } from "../sheet/trend-schedule.js";

const T = (iso) => new Date(iso).getTime();

test("sanitizeHours: chỉ nhận số nguyên 0-23, bỏ trùng, tăng dần, rác -> []", () => {
  assert.deepEqual(sanitizeHours([20, 8, "14", 8, 24, -1, 7.5, "x", null, "", true, false]), [8, 14, 20]);
  assert.deepEqual(sanitizeHours("8,20"), []);
  assert.deepEqual(sanitizeHours(null), []);
  assert.deepEqual(sanitizeHours([0, 23]), [0, 23]);
});

test("sanitizeScanTz: chỉ 'market' hoặc 'local' (mặc định)", () => {
  assert.equal(sanitizeScanTz("market"), "market");
  assert.equal(sanitizeScanTz("Asia/Tokyo"), "local");
  assert.equal(sanitizeScanTz(undefined), "local");
});

test("normalizeScheduleFields: chỉ đụng trường có mặt, không sửa đầu vào", () => {
  const input = { name: "A", scanHours: [20, 8, 99] };
  const out = normalizeScheduleFields(input);
  assert.deepEqual(out.scanHours, [8, 20]);
  assert.equal("scanTz" in out, false);
  assert.deepEqual(input.scanHours, [20, 8, 99]);
  assert.equal(normalizeScheduleFields(null), null);
});

test("scheduleTimezone: local dùng múi giờ máy, market dùng múi giờ quốc gia profile", () => {
  assert.equal(scheduleTimezone({ country: "JP" }, "Asia/Ho_Chi_Minh"), "Asia/Ho_Chi_Minh");
  assert.equal(scheduleTimezone({ country: "JP", scanTz: "market" }, "Asia/Ho_Chi_Minh"), "Asia/Tokyo");
  assert.equal(scheduleTimezone({ country: "ZZ", scanTz: "market" }, "Asia/Ho_Chi_Minh"), "UTC");
});

// Việt Nam UTC+7, không đổi giờ mùa hè: 8h VN = 01:00Z
test("lastSlotAtOrBefore: mốc gần nhất đã qua trong ngày theo múi giờ", () => {
  const VN = "Asia/Ho_Chi_Minh";
  assert.equal(lastSlotAtOrBefore(T("2026-11-28T08:00:00Z"), [8, 14, 20], VN), T("2026-11-28T07:00:00Z"), "15h VN -> mốc 14h");
  assert.equal(lastSlotAtOrBefore(T("2026-11-28T01:00:00Z"), [8, 14, 20], VN), T("2026-11-28T01:00:00Z"), "đúng 8h VN thì chính là mốc đó");
  assert.equal(lastSlotAtOrBefore(T("2026-11-27T23:00:00Z"), [8, 14, 20], VN), T("2026-11-27T13:00:00Z"), "6h VN sáng -> mốc 20h hôm trước");
  assert.equal(lastSlotAtOrBefore(T("2026-11-28T08:00:00Z"), [], VN), null);
});

test("nextSlotAfter: mốc kế tiếp, qua nửa đêm sang ngày mai", () => {
  const VN = "Asia/Ho_Chi_Minh";
  assert.equal(nextSlotAfter(T("2026-11-28T08:00:00Z"), [8, 14, 20], VN), T("2026-11-28T13:00:00Z"), "15h VN -> 20h hôm nay");
  assert.equal(nextSlotAfter(T("2026-11-28T14:00:00Z"), [8, 14, 20], VN), T("2026-11-29T01:00:00Z"), "21h VN -> 8h sáng mai");
  assert.equal(nextSlotAfter(T("2026-11-28T01:00:00Z"), [8], VN), T("2026-11-29T01:00:00Z"), "đúng mốc thì mốc kế là ngày mai");
});

test("múi giờ khác nhau cho giờ khác nhau: 8h Tokyo = 23:00Z hôm trước", () => {
  assert.equal(lastSlotAtOrBefore(T("2026-11-28T00:00:00Z"), [8], "Asia/Tokyo"), T("2026-11-27T23:00:00Z"));
});

test("đổi giờ mùa hè (New York): 8h sáng luôn đúng 8h địa phương, trước và sau khi đổi", () => {
  // 2026: đổi giờ mùa hè bắt đầu 8/3 (EST UTC-5 -> EDT UTC-4), kết thúc 1/11
  assert.equal(lastSlotAtOrBefore(T("2026-03-07T20:00:00Z"), [8], "America/New_York"), T("2026-03-07T13:00:00Z"), "trước đổi: 8h = 13:00Z");
  assert.equal(lastSlotAtOrBefore(T("2026-03-09T20:00:00Z"), [8], "America/New_York"), T("2026-03-09T12:00:00Z"), "sau đổi: 8h = 12:00Z");
});

test("usesFixedHours: có giờ hợp lệ mới tính; mảng rỗng/rác thì dùng cách cũ", () => {
  assert.equal(usesFixedHours({ scanHours: [8] }), true);
  assert.equal(usesFixedHours({ scanHours: [] }), false);
  assert.equal(usesFixedHours({ scanHours: [99] }), false);
  assert.equal(usesFixedHours({}), false);
  assert.equal(usesFixedHours(null), false);
});

const P = { scanHours: [8, 20], country: "JP" };
const VN = "Asia/Ho_Chi_Minh";

test("isDueByHours: chưa từng quét hoặc ngày hỏng -> đến hạn ngay", () => {
  assert.equal(isDueByHours(P, null, T("2026-11-28T03:00:00Z"), VN), true);
  assert.equal(isDueByHours(P, "rác", T("2026-11-28T03:00:00Z"), VN), true);
});

test("isDueByHours: quét sau mốc gần nhất thì chưa đến hạn; hết mốc kế tiếp thì đến hạn", () => {
  // 11h VN (04:00Z). Mốc gần nhất = 8h VN (01:00Z)
  assert.equal(isDueByHours(P, "2026-11-28T02:00:00Z", T("2026-11-28T04:00:00Z"), VN), false, "đã quét 9h VN, sau mốc 8h");
  assert.equal(isDueByHours(P, "2026-11-27T14:00:00Z", T("2026-11-28T04:00:00Z"), VN), true, "lần cuối 21h hôm qua, trước mốc 8h nay");
  // qua 20h VN (13:00Z): lần quét 9h không còn đủ
  assert.equal(isDueByHours(P, "2026-11-28T02:00:00Z", T("2026-11-28T13:05:00Z"), VN), true);
});

test("isDueByHours: quét tay ngay TRƯỚC mốc thì tới mốc vẫn quét (đúng giờ đã đặt)", () => {
  assert.equal(isDueByHours(P, "2026-11-28T00:50:00Z", T("2026-11-28T01:01:00Z"), VN), true, "quét 7:50 VN, mốc 8:00 VN");
});

test("isDueByHours: quét xong đúng/sau mốc không bị quét lặp", () => {
  assert.equal(isDueByHours(P, "2026-11-28T01:00:00Z", T("2026-11-28T01:00:30Z"), VN), false, "lần cuối đúng mốc");
  assert.equal(isDueByHours(P, "2026-11-28T01:20:00Z", T("2026-11-28T01:21:00Z"), VN), false, "quét kéo dài qua mốc, ghi nhận lúc xong");
});

test("isDueByHours: app tắt nhiều ngày thì mở lên chỉ đến hạn MỘT lần, quét xong là hết", () => {
  const now = T("2026-12-05T04:00:00Z");
  assert.equal(isDueByHours(P, "2026-11-28T02:00:00Z", now, VN), true);
  assert.equal(isDueByHours(P, new Date(now + 60000).toISOString(), now + 120000, VN), false);
});

test("isDueByHours: scanTz=market tính giờ theo múi giờ quốc gia profile", () => {
  const m = { scanHours: [8], country: "JP", scanTz: "market" };
  // 8h Tokyo = 23:00Z. Lúc 23:30Z lần cuối 22:00Z (trước mốc) -> đến hạn
  assert.equal(isDueByHours(m, "2026-11-27T22:00:00Z", T("2026-11-27T23:30:00Z"), VN), true);
  assert.equal(isDueByHours(m, "2026-11-27T23:10:00Z", T("2026-11-27T23:30:00Z"), VN), false);
});

test("nextScanByHours: quá hạn thì trả 'bây giờ'; chưa thì trả mốc kế tiếp", () => {
  const now = T("2026-11-28T04:00:00Z");
  assert.equal(nextScanByHours(P, "2026-11-27T14:00:00Z", now, VN).getTime(), now);
  assert.equal(nextScanByHours(P, "2026-11-28T02:00:00Z", now, VN).getTime(), T("2026-11-28T13:00:00Z"), "20h VN");
});

test("describeHours: hiện giờ và múi giờ; không đặt giờ thì rỗng", () => {
  assert.equal(describeHours({ scanHours: [20, 8] }), "8h, 20h (giờ máy này)");
  assert.equal(describeHours({ scanHours: [8], scanTz: "market", country: "JP" }), "8h (giờ Asia/Tokyo)");
  assert.equal(describeHours({}), "");
  assert.equal(countryTimezone("VN"), "Asia/Ho_Chi_Minh");
});
