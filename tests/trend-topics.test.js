import test from "node:test";
import assert from "node:assert/strict";
import { videoTerms, topicsFromVideos } from "../sheet/trend-store.js";

test("videoTerms: ưu tiên tag, chuẩn hóa chữ thường, bỏ trùng", () => {
  assert.deepEqual(videoTerms({ tags: ["Family Story", "family story", "Revenge"] }).sort(), ["family story", "revenge"]);
});

test("videoTerms: thiếu tag thì lấy từ trong tiêu đề, bỏ từ ngắn/từ chung/số", () => {
  const t = videoTerms({ title: "My Daughter Auctioned Me at the Charity 2024", tags: [] });
  assert.ok(t.includes("daughter") && t.includes("auctioned") && t.includes("charity"));
  assert.ok(!t.includes("the") && !t.includes("2024"));
});

test("topicsFromVideos: đếm theo chủ đề, nhiều video nhất trước; ít dữ liệu thì giữ chủ đề 1 video", () => {
  const vs = [
    { tags: ["revenge", "family"], potentialScore: 4 },
    { tags: ["revenge"], potentialScore: 2 },
    { tags: ["christmas"], potentialScore: 9 },
  ];
  const r = topicsFromVideos(vs);
  assert.equal(r[0].topic, "revenge");
  assert.equal(r[0].count, 2);
  assert.equal(r[0].avgScore, 3);
  assert.ok(r.some((x) => x.topic === "christmas"));
});

test("topicsFromVideos: đủ dữ liệu (>=10 video) thì bỏ chủ đề chỉ xuất hiện 1 lần", () => {
  const vs = Array.from({ length: 10 }, (_, i) => ({ tags: ["revenge", "lonely" + i], potentialScore: 1 }));
  const r = topicsFromVideos(vs);
  assert.deepEqual(r.map((x) => x.topic), ["revenge"]);
});

test("topicsFromVideos: đầu vào rỗng/null không lỗi", () => {
  assert.deepEqual(topicsFromVideos([]), []);
  assert.deepEqual(topicsFromVideos(null), []);
});
