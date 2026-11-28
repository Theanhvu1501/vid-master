import test from "node:test";
import assert from "node:assert/strict";
import { median, outlierRatio, computeVelocity, BASELINE_FLOOR } from "../sheet/trend-metrics.js";

test("median: lẻ/chẵn, bỏ giá trị không phải số, rỗng -> null", () => {
  assert.equal(median([5, 1, 3]), 3);
  assert.equal(median([1, 2, 3, 4]), 3); // (2+3)/2 = 2.5 làm tròn -> 3
  assert.equal(median([10, NaN, "x", null, 20]), 15);
  assert.equal(median([]), null);
  assert.equal(median(null), null);
});

test("outlierRatio: view / mức thường ngày; không có mức thường ngày thì null (không bịa)", () => {
  assert.equal(outlierRatio(50000, 5000), 10);
  assert.equal(outlierRatio(7500, 5000), 1.5);
  assert.equal(outlierRatio(1000, null), null);
  assert.equal(outlierRatio(1000, 0), null);
  assert.equal(outlierRatio("abc", 100), null);
});

test("outlierRatio: mức thường ngày quá nhỏ bị chặn dưới để không ra tỉ lệ phóng đại", () => {
  assert.equal(outlierRatio(5000, 5), 5000 / BASELINE_FLOOR);
});

import { baselineFromUploads } from "../sheet/trend-metrics.js";

test("baselineFromUploads: trung vị của video đăng quá 3 ngày; bỏ video mới; tối đa 10 video", () => {
  const now = Date.UTC(2026, 10, 28);
  const day = 86400000;
  const ups = [
    { publishedAt: new Date(now - 1 * day).toISOString(), views: 999999 }, // quá mới -> bỏ
    ...[1000, 3000, 2000, 5000].map((v, i) => ({ publishedAt: new Date(now - (4 + i) * day).toISOString(), views: v })),
  ];
  assert.deepEqual(baselineFromUploads(ups, now), { median: 2500, n: 4 });
  const many = Array.from({ length: 15 }, (_, i) => ({ publishedAt: new Date(now - (5 + i) * day).toISOString(), views: 100 }));
  assert.equal(baselineFromUploads(many, now).n, 10);
});

test("baselineFromUploads: dưới 3 video đủ tuổi hoặc dữ liệu rác -> null", () => {
  const now = Date.UTC(2026, 10, 28);
  assert.equal(baselineFromUploads([], now), null);
  assert.equal(baselineFromUploads(null, now), null);
  assert.equal(baselineFromUploads([{ publishedAt: "rác", views: 5 }, { publishedAt: new Date(now - 9 * 86400000).toISOString(), views: 5 }], now), null);
});

const at = (h) => new Date(Date.UTC(2026, 10, 28, 0, 0, 0) + h * 3600000).toISOString();

test("computeVelocity: view/giờ giữa điểm đo mới nhất và điểm sớm nhất trong 72h", () => {
  assert.equal(computeVelocity([{ at: at(0), views: 1000 }, { at: at(10), views: 6000 }]), 500);
  // điểm cũ hơn 72h bị bỏ qua, dùng điểm sớm nhất còn trong cửa sổ
  assert.equal(computeVelocity([{ at: at(0), views: 0 }, { at: at(100), views: 1000 }, { at: at(110), views: 2000 }]), 100);
});

test("computeVelocity: dữ liệu không đủ hoặc hai lần đo quá sát nhau -> null", () => {
  assert.equal(computeVelocity([]), null);
  assert.equal(computeVelocity(null), null);
  assert.equal(computeVelocity([{ at: at(0), views: 10 }]), null);
  assert.equal(computeVelocity([{ at: at(0), views: 10 }, { at: at(0.1), views: 500 }]), null);
});

test("computeVelocity: view giảm (YouTube lọc view) kẹp về 0; thứ tự đầu vào lộn xộn vẫn đúng", () => {
  assert.equal(computeVelocity([{ at: at(5), views: 900 }, { at: at(0), views: 1000 }]), 0);
  assert.equal(computeVelocity([{ at: at(10), views: 6000 }, { at: at(0), views: 1000 }]), 500);
});
