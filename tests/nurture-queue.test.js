import test from "node:test";
import assert from "node:assert/strict";
import { normalizeSource, buildNurtureQueue } from "../sheet/nurture-queue.js";

test("normalizeSource chống trùng và mặc định type", () => {
  assert.deepEqual(normalizeSource({ channels: ["a", "a"], keywords: ["k", "k"], videos: ["v", "v"] }), {
    type: "channels", channels: ["a"], keywords: ["k"], videos: ["v"],
  });
});

test("video import được ưu tiên trước", () => {
  const r = buildNurtureQueue({
    source: { type: "mixed", channels: ["c"], keywords: ["k"], videos: ["imp"] },
    channelVideos: { c: [{ videoId: "ch1" }] },
    keywordVideos: { k: [{ videoId: "kw1" }] },
    videosPerRun: 3,
    rng: () => 0,
  });
  assert.deepEqual(r.videos.map((v) => v.videoId), ["imp", "ch1", "kw1"]);
});

test("mixed luân phiên kênh/từ khóa, chống trùng, cắt đúng số", () => {
  const r = buildNurtureQueue({
    source: { type: "mixed", channels: ["c"], keywords: ["k"], videos: ["imp"] },
    channelVideos: { c: [{ videoId: "ch1" }, { videoId: "ch2" }] },
    keywordVideos: { k: [{ videoId: "kw1" }, { videoId: "kw2" }] },
    videosPerRun: 4,
    rng: () => 0,
  });
  assert.deepEqual(r.videos.map((v) => v.videoId), ["imp", "ch1", "kw1", "ch2"]);
});

// ---- normalizeSource ----

test("normalizeSource giữ type hợp lệ và bỏ qua type rác", () => {
  assert.equal(normalizeSource({ type: "mixed", channels: ["a"] }).type, "mixed");
  assert.equal(normalizeSource({ type: "MIXED", channels: ["a"] }).type, "mixed");
  assert.equal(normalizeSource({ type: "abc", keywords: ["k"] }).type, "keywords");
  assert.equal(normalizeSource({ type: "abc", videos: ["v"] }).type, "mixed");
  assert.equal(normalizeSource({}).type, "channels");
  assert.deepEqual(normalizeSource(null), { type: "channels", channels: [], keywords: [], videos: [] });
});

test("normalizeSource loại bỏ rỗng và trim", () => {
  const s = normalizeSource({ channels: [" a ", "", "a", null], keywords: ["k"], videos: [" v "] });
  assert.deepEqual(s.channels, ["a"]);
  assert.deepEqual(s.keywords, ["k"]);
  assert.deepEqual(s.videos, ["v"]);
});

test("normalizeSource chống trùng video import dạng object", () => {
  const s = normalizeSource({ videos: [{ videoId: "v1" }, { videoId: "v1" }, { videoId: "v2" }] });
  assert.equal(s.videos.length, 2);
  assert.equal(s.videos[0].videoId, "v1");
  assert.equal(s.videos[1].videoId, "v2");
});

// ---- thứ tự queue ----

test("type channels chỉ lấy video kênh, type keywords chỉ lấy video từ khóa", () => {
  const r1 = buildNurtureQueue({
    source: { type: "channels", channels: ["c"], keywords: ["k"] },
    channelVideos: { c: [{ videoId: "ch1" }, { videoId: "ch2" }] },
    keywordVideos: { k: [{ videoId: "kw1" }] },
    videosPerRun: 10,
    rng: () => 0,
  });
  assert.deepEqual(r1.videos.map((v) => v.videoId), ["ch1", "ch2"]);

  const r2 = buildNurtureQueue({
    source: { type: "keywords", channels: ["c"], keywords: ["k"] },
    channelVideos: { c: [{ videoId: "ch1" }] },
    keywordVideos: { k: [{ videoId: "kw1" }, { videoId: "kw2" }] },
    videosPerRun: 10,
    rng: () => 0,
  });
  assert.deepEqual(r2.videos.map((v) => v.videoId), ["kw1", "kw2"]);
});

test("nhiều nguồn: lấy lần lượt theo thứ tự kênh/từ khóa đã cấu hình", () => {
  const r = buildNurtureQueue({
    source: { type: "channels", channels: ["c1", "c2"] },
    channelVideos: { c1: [{ videoId: "a1" }], c2: [{ videoId: "b1" }, { videoId: "b2" }] },
    keywordVideos: {},
    videosPerRun: 10,
    rng: () => 0,
  });
  assert.deepEqual(r.videos.map((v) => v.videoId), ["a1", "b1", "b2"]);
});

test("chống trùng videoId giữa import, kênh và từ khóa", () => {
  const r = buildNurtureQueue({
    source: { type: "mixed", channels: ["c"], keywords: ["k"], videos: ["dup"] },
    channelVideos: { c: [{ videoId: "dup" }, { videoId: "ch1" }] },
    keywordVideos: { k: [{ videoId: "ch1" }, { videoId: "kw1" }] },
    videosPerRun: 10,
    rng: () => 0,
  });
  assert.deepEqual(r.videos.map((v) => v.videoId), ["dup", "ch1", "kw1"]);
});

test("import không bị xáo trộn, nhóm khác thì có xáo trộn theo rng", () => {
  const r = buildNurtureQueue({
    source: { type: "channels", channels: ["c"], keywords: [], videos: ["v1", "v2", "v3"] },
    channelVideos: { c: [{ videoId: "c1" }, { videoId: "c2" }, { videoId: "c3" }] },
    keywordVideos: {},
    videosPerRun: 10,
    rng: () => 0.99,
  });
  assert.deepEqual(r.videos.slice(0, 3).map((v) => v.videoId), ["v1", "v2", "v3"]);
  assert.deepEqual(r.videos.slice(3).map((v) => v.videoId), ["c3", "c1", "c2"]);
});

test("cùng rng thì cho cùng kết quả", () => {
  const args = {
    source: { type: "mixed", channels: ["c"], keywords: ["k"], videos: ["v1"] },
    channelVideos: { c: [{ videoId: "c1" }, { videoId: "c2" }] },
    keywordVideos: { k: [{ videoId: "k1" }, { videoId: "k2" }] },
    videosPerRun: 10,
    rng: () => 0.42,
  };
  const a = buildNurtureQueue(args);
  const b = buildNurtureQueue(args);
  assert.deepEqual(a.videos.map((v) => v.videoId), b.videos.map((v) => v.videoId));
});

// ---- dữ liệu video ----

test("giữ title/url có sẵn và tự tạo url khi thiếu", () => {
  const r = buildNurtureQueue({
    source: { type: "channels", channels: ["c"], keywords: [], videos: [] },
    channelVideos: { c: [{ videoId: "c1", title: "Tên", url: "https://youtu.be/c1" }, { videoId: "c2" }] },
    keywordVideos: {},
    videosPerRun: 10,
    rng: () => 0,
  });
  assert.deepEqual(r.videos[0], { videoId: "c1", title: "Tên", url: "https://youtu.be/c1" });
  assert.deepEqual(r.videos[1], { videoId: "c2", url: "https://www.youtube.com/watch?v=c2" });
});

test("video import dạng object vẫn dùng được", () => {
  const r = buildNurtureQueue({
    source: { type: "mixed", channels: [], keywords: [], videos: [{ videoId: "v1", title: "VT" }] },
    channelVideos: {},
    keywordVideos: {},
    videosPerRun: 5,
    rng: () => 0,
  });
  assert.deepEqual(r.videos.map((v) => v.videoId), ["v1"]);
  assert.equal(r.videos[0].title, "VT");
});

// ---- cắt & cảnh báo ----

test("cắt đúng videosPerRun", () => {
  const r = buildNurtureQueue({
    source: { type: "channels", channels: ["c"], keywords: [], videos: [] },
    channelVideos: { c: [{ videoId: "c1" }, { videoId: "c2" }, { videoId: "c3" }] },
    keywordVideos: {},
    videosPerRun: 2,
    rng: () => 0,
  });
  assert.deepEqual(r.videos.map((v) => v.videoId), ["c1", "c2"]);
});

test("cảnh báo khi không đủ video", () => {
  const r = buildNurtureQueue({
    source: { type: "channels", channels: ["c"], keywords: [], videos: [] },
    channelVideos: { c: [{ videoId: "c1" }] },
    keywordVideos: {},
    videosPerRun: 3,
    rng: () => 0,
  });
  assert.equal(r.videos.length, 1);
  assert.ok(r.warnings.some((w) => /1 video/.test(w) && /3 video/.test(w)), JSON.stringify(r.warnings));
});

test("videosPerRun thiếu/rác thì dùng mặc định 5", () => {
  const src = { type: "channels", channels: ["c"], keywords: [], videos: [] };
  const cv = { c: [{ videoId: "c1" }, { videoId: "c2" }, { videoId: "c3" }, { videoId: "c4" }, { videoId: "c5" }, { videoId: "c6" }] };
  const r1 = buildNurtureQueue({ source: src, channelVideos: cv, keywordVideos: {}, rng: () => 0 });
  assert.equal(r1.videos.length, 5);
  const r2 = buildNurtureQueue({ source: src, channelVideos: cv, keywordVideos: {}, videosPerRun: "abc", rng: () => 0 });
  assert.equal(r2.videos.length, 5);
  assert.equal(r2.warnings.length, 0);
});

test("cảnh báo khi không có nguồn nào", () => {
  const r = buildNurtureQueue({
    source: { type: "channels", channels: [], keywords: [], videos: [] },
    channelVideos: {},
    keywordVideos: {},
    videosPerRun: 5,
    rng: () => 0,
  });
  assert.deepEqual(r.videos, []);
  assert.ok(r.warnings.some((w) => /không có nguồn/i.test(w)), JSON.stringify(r.warnings));
});

test("cảnh báo khi một nguồn không lấy được video nào", () => {
  const r = buildNurtureQueue({
    source: { type: "mixed", channels: ["c"], keywords: ["k"], videos: [] },
    channelVideos: { c: [{ videoId: "c1" }] },
    keywordVideos: {},
    videosPerRun: 5,
    rng: () => 0,
  });
  assert.ok(r.warnings.some((w) => /từ khóa "k"/.test(w)), JSON.stringify(r.warnings));
});

test("nhóm không dùng theo type thì không cảnh báo", () => {
  const r = buildNurtureQueue({
    source: { type: "channels", channels: ["c"], keywords: ["k"] },
    channelVideos: { c: [{ videoId: "c1" }] },
    keywordVideos: {},
    videosPerRun: 5,
    rng: () => 0,
  });
  assert.ok(!r.warnings.some((w) => /từ khóa/.test(w)), JSON.stringify(r.warnings));
});
