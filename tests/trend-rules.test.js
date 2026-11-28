import test from "node:test";
import assert from "node:assert/strict";
import { sanitizeRule, sanitizeRules, matchesRule, PRESET_RULES, countMatches } from "../sheet/trend-rules.js";

const V = (o = {}) => ({ videoId: "v1", subscriberCount: 5000, viewCount: 90000, outlierRatio: 12, baselineViews: 3000, seenCount: 3, ageInDays: 4, velocity: 800, ...o });

test("sanitizeRule: cắt tên, ép số về >= 0, bỏ trường lạ, ngưỡng rỗng/không phải số thành null", () => {
  const r = sanitizeRule({ name: "  Kênh nhỏ đột biến  ", maxSubs: "50000", minOutlier: -3, minSeen: "abc", maxAgeDays: 14.6, evil: "x", enabled: 0 });
  assert.equal(r.name, "Kênh nhỏ đột biến");
  assert.equal(r.maxSubs, 50000);
  assert.equal(r.minOutlier, 0);
  assert.equal(r.minSeen, null);
  assert.equal(r.maxAgeDays, 15);
  assert.equal(r.enabled, false);
  assert.equal("evil" in r, false);
  assert.ok(r.id && typeof r.id === "string");
});

test("sanitizeRule: giữ id cũ hợp lệ; tên rỗng/rác thì từ chối", () => {
  assert.equal(sanitizeRule({ id: "abc-123", name: "A" }).id, "abc-123");
  assert.equal(sanitizeRule({ name: "   " }), null);
  assert.equal(sanitizeRule(null), null);
  assert.equal(sanitizeRule("x"), null);
  assert.equal(sanitizeRule({ name: "x".repeat(200) }).name.length, 40);
});

test("sanitizeRules: tối đa 20 rule, bỏ rule hỏng, id không trùng", () => {
  const list = Array.from({ length: 30 }, (_, i) => ({ id: "same", name: "R" + i }));
  const out = sanitizeRules([...list, null, { name: "" }]);
  assert.equal(out.length, 20);
  assert.equal(new Set(out.map((r) => r.id)).size, 20);
  assert.deepEqual(sanitizeRules("rác"), []);
});

test("matchesRule: đủ điều kiện thì khớp, thiếu một điều kiện thì trượt", () => {
  const rule = sanitizeRule({ name: "R", maxSubs: 50000, minOutlier: 10, minSeen: 2, maxAgeDays: 14, minBaseline: 500, minVelocity: 100 });
  assert.equal(matchesRule(V(), rule), true);
  assert.equal(matchesRule(V({ subscriberCount: 80000 }), rule), false);
  assert.equal(matchesRule(V({ outlierRatio: 9.9 }), rule), false);
  assert.equal(matchesRule(V({ seenCount: 1 }), rule), false);
  assert.equal(matchesRule(V({ ageInDays: 20 }), rule), false);
  assert.equal(matchesRule(V({ baselineViews: 100 }), rule), false);
  assert.equal(matchesRule(V({ velocity: 50 }), rule), false);
});

test("matchesRule: ngưỡng null = không kiểm tra điều kiện đó", () => {
  const rule = sanitizeRule({ name: "R", minOutlier: 5 });
  assert.equal(matchesRule(V({ subscriberCount: 9e9, seenCount: 0, ageInDays: 999 }), rule), true);
});

test("matchesRule: thiếu số liệu thì KHÔNG khớp (không đoán): outlier null, velocity null, sub=0/không rõ kênh", () => {
  assert.equal(matchesRule(V({ outlierRatio: null }), sanitizeRule({ name: "R", minOutlier: 5 })), false);
  assert.equal(matchesRule(V({ velocity: null }), sanitizeRule({ name: "R", minVelocity: 1 })), false);
  assert.equal(matchesRule(V({ subscriberCount: 0 }), sanitizeRule({ name: "R", maxSubs: 50000 })), false);
  assert.equal(matchesRule(V({ channelUnknown: true }), sanitizeRule({ name: "R", maxSubs: 50000 })), false);
});

test("matchesRule: rule tắt hoặc không có điều kiện nào thì không khớp gì (tránh rule rỗng bắt hết)", () => {
  assert.equal(matchesRule(V(), sanitizeRule({ name: "R", minOutlier: 5, enabled: false })), false);
  assert.equal(matchesRule(V(), sanitizeRule({ name: "Trống" })), false);
  assert.equal(matchesRule(V(), null), false);
});

test("countMatches: đếm theo từng rule", () => {
  const rules = sanitizeRules([{ id: "a", name: "A", minOutlier: 10 }, { id: "b", name: "B", minOutlier: 50 }]);
  const vs = [V({ outlierRatio: 12 }), V({ outlierRatio: 60 }), V({ outlierRatio: 2 })];
  assert.deepEqual(countMatches(vs, rules), { a: 2, b: 1 });
});

test("PRESET_RULES: hợp lệ và có ít nhất một rule", () => {
  assert.ok(PRESET_RULES.length >= 2);
  for (const p of PRESET_RULES) assert.ok(sanitizeRule(p), p.name);
});

import { DEFAULT_RULES, defaultRules } from "../sheet/trend-rules.js";

test("onlyRecommended: bỏ video không do YouTube đề xuất dù số liệu đẹp", () => {
  const rule = sanitizeRule({ name: "R", minOutlier: 5, onlyRecommended: true });
  assert.equal(matchesRule(V({ sourceType: "homepage" }), rule), true);
  assert.equal(matchesRule(V({ sourceType: "suggested" }), rule), true);
  assert.equal(matchesRule(V({ sourceType: "trending_api" }), rule), false);
  assert.equal(matchesRule(V({ sourceType: "search" }), rule), false);
  assert.equal(matchesRule(V({ sourceType: "trending_api" }), sanitizeRule({ name: "R", minOutlier: 5 })), true, "không bật thì không lọc nguồn");
});

test("onlyRecommended: chỉ nhận đúng true, rác thì coi là tắt", () => {
  assert.equal(sanitizeRule({ name: "R", minOutlier: 1, onlyRecommended: "true" }).onlyRecommended, false);
  assert.equal(sanitizeRule({ name: "R", minOutlier: 1 }).onlyRecommended, false);
});

test("DEFAULT_RULES: hợp lệ, tên không trùng, đều có điều kiện số và chỉ tính video đề xuất", () => {
  const rules = defaultRules();
  assert.equal(rules.length, DEFAULT_RULES.length);
  assert.equal(new Set(rules.map((r) => r.name)).size, rules.length);
  for (const r of rules) {
    assert.ok(r.onlyRecommended, r.name);
    assert.ok(["maxSubs", "minOutlier", "minSeen", "minVelocity"].some((k) => r[k] != null), r.name);
  }
});

test("defaultRules: mỗi lần gọi ra id riêng (hai profile không dùng chung id)", () => {
  const a = defaultRules(), b = defaultRules();
  assert.notEqual(a[0].id, b[0].id);
});

test("rule mặc định bắt đúng video 'kênh nhỏ view cao' và bỏ video quảng cáo từ bảng Trending", () => {
  const rules = defaultRules();
  const small = V({ sourceType: "homepage", subscriberCount: 2600, outlierRatio: 547, baselineViews: 800, ageInDays: 3, seenCount: 1 });
  const bigAd = V({ sourceType: "trending_api", subscriberCount: 51000, outlierRatio: 1600, velocity: 900, ageInDays: 2 });
  assert.ok(rules.some((r) => matchesRule(small, r)));
  assert.equal(rules.some((r) => matchesRule(bigAd, r)), false);
});

import { missingPresets } from "../sheet/trend-rules.js";

test("missingPresets: profile chưa có rule nào thì được đề xuất đủ bộ mặc định", () => {
  assert.equal(missingPresets([]).length, DEFAULT_RULES.length);
  assert.equal(missingPresets(null).length, DEFAULT_RULES.length);
});

test("missingPresets: có 1 rule mẫu rồi thì CÁC RULE MẪU CÒN LẠI vẫn được đề xuất (lỗi cũ: chúng biến mất hết)", () => {
  const have = [{ name: DEFAULT_RULES[3].name }];
  const m = missingPresets(have);
  assert.equal(m.length, DEFAULT_RULES.length - 1);
  assert.ok(!m.some((p) => p.name === DEFAULT_RULES[3].name));
});

test("missingPresets: so tên không phân biệt hoa thường/khoảng trắng; đủ hết thì rỗng; rule tự đặt tên khác không ảnh hưởng", () => {
  const all = DEFAULT_RULES.map((p) => ({ name: "  " + p.name.toUpperCase() + " " }));
  assert.deepEqual(missingPresets(all), []);
  assert.equal(missingPresets([{ name: "Của tôi" }]).length, DEFAULT_RULES.length);
});
