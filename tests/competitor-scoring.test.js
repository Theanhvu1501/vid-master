import test from "node:test";
import assert from "node:assert/strict";
import { engagementRate, competitorScore, qualifiesCompetitorVideo, rankCompetitorVideos, DEFAULT_COMPETITOR_FILTERS } from "../sheet/competitor-scoring.js";

test("engagementRate = (like + comment) / view, view 0 -> 0", () => {
  assert.equal(engagementRate({ views: 10000, likes: 100, comments: 50 }), 0.015);
  assert.equal(engagementRate({ views: 0, likes: 10, comments: 5 }), 0);
});

test("competitorScore có baseline = outlier * (1 + er*10)", () => {
  assert.equal(competitorScore({ views: 30000, likes: 300, comments: 150, baselineViews: 10000 }), 3.45);
});

test("competitorScore không baseline dùng log10(view)", () => {
  assert.equal(competitorScore({ views: 9999, likes: 100, comments: 50, baselineViews: null }), 0.92);
});

const v = (id, ageDays, views, baselineViews, likes = 0, comments = 0) => ({ videoId: id, ageDays, views, baselineViews, likes, comments });
const f = { ...DEFAULT_COMPETITOR_FILTERS, recentDays: 30, maxVideos: 2, minViews: 1000, minOutlier: 1.5, minEngagementRate: 0.01 };

test("qualifies: tuổi, view, outlier, tương tác", () => {
  assert.equal(qualifiesCompetitorVideo(v("ok", 10, 5000, 2000, 100, 50), f), true);
  assert.equal(qualifiesCompetitorVideo(v("old", 40, 5000, 2000, 100, 50), f), false);
  assert.equal(qualifiesCompetitorVideo(v("low", 10, 500, 200, 50, 10), f), false);
  assert.equal(qualifiesCompetitorVideo(v("flat", 10, 2000, 2000, 100, 50), f), false);
  assert.equal(qualifiesCompetitorVideo(v("quiet", 10, 5000, 2000, 10, 5), f), false);
});

test("video chưa có baseline vẫn qua nếu đủ view/tương tác", () => {
  assert.equal(qualifiesCompetitorVideo(v("new", 2, 5000, null, 100, 50), f), true);
});

test("rank chống trùng, sắp giảm dần, cắt maxVideos", () => {
  const out = rankCompetitorVideos([v("a", 5, 5000, 1000, 100, 50), v("b", 5, 9000, 1000, 100, 50), v("a", 5, 9000, 1000, 100, 50)], f);
  assert.deepEqual(out.map((x) => x.videoId), ["b", "a"]);
});

// ---- bổ sung: mặc định, làm tròn, dữ liệu thiếu ----

test("DEFAULT_COMPETITOR_FILTERS đúng mặc định của spec", () => {
  assert.deepEqual(DEFAULT_COMPETITOR_FILTERS, { recentDays: 30, maxVideos: 20, minViews: 1000, minOutlier: 1.5, minEngagementRate: 0.01 });
});

test("engagementRate: thiếu like/comment hoặc view rác -> 0", () => {
  assert.equal(engagementRate({ views: 1000 }), 0);
  assert.equal(engagementRate({ views: "abc", likes: 5, comments: 5 }), 0);
  assert.equal(engagementRate(null), 0);
});

test("competitorScore làm tròn 2 chữ số và chặn er quá cao ở mức 0.2", () => {
  // er = 10/1000 = 0.01 -> log10(1001) * 1.1 / 5 = 0.6601 -> 0.66
  assert.equal(competitorScore({ views: 1000, likes: 10, comments: 0, baselineViews: null }), 0.66);
  // er bị chặn ở 0.2: outlier 5 * (1 + 0.2 * 10) = 15
  assert.equal(competitorScore({ views: 5000, likes: 5000, comments: 0, baselineViews: 1000 }), 15);
});

test("qualifies dùng bộ lọc mặc định khi không truyền filters", () => {
  assert.equal(qualifiesCompetitorVideo(v("ok", 10, 5000, 2000, 100, 50)), true);
  assert.equal(qualifiesCompetitorVideo(v("low", 10, 500, 200, 50, 10)), false);
});

test("rank dùng maxVideos mặc định (20) và gắn score", () => {
  const many = Array.from({ length: 25 }, (_, i) => v("x" + i, 5, 5000 + i, 1000, 100, 50));
  const out = rankCompetitorVideos(many);
  assert.equal(out.length, 20);
  assert.equal(typeof out[0].score, "number");
  // điểm giảm dần
  for (let i = 1; i < out.length; i++) assert.ok(out[i - 1].score >= out[i].score);
});
