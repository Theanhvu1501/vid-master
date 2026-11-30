import test from "node:test";
import assert from "node:assert/strict";
import { parseChannelInput, analyzeChannelUploads, mergeWatchResult, addToWatch, removeFromWatch, estimateWatchUnits, MAX_WATCH } from "../sheet/trend-watch.js";

const UC = "UCX6OQ3DkcsbYNE6H8uQQuVA"; // 24 ký tự
const DAY = 86400000;

test("parseChannelInput: mã kênh, @handle, các dạng link kênh", () => {
  assert.deepEqual(parseChannelInput(UC), { type: "id", value: UC });
  assert.deepEqual(parseChannelInput("@MrBeast"), { type: "handle", value: "MrBeast" });
  assert.deepEqual(parseChannelInput("https://www.youtube.com/@MrBeast/videos"), { type: "handle", value: "MrBeast" });
  assert.deepEqual(parseChannelInput("youtube.com/@some.channel"), { type: "handle", value: "some.channel" });
  assert.deepEqual(parseChannelInput("https://m.youtube.com/channel/" + UC), { type: "id", value: UC });
  assert.deepEqual(parseChannelInput("  https://www.youtube.com/@%E3%83%86%E3%82%B9%E3%83%88  "), { type: "handle", value: "テスト" });
});

test("parseChannelInput: link video lấy kênh của video đó", () => {
  assert.deepEqual(parseChannelInput("https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=5"), { type: "video", value: "dQw4w9WgXcQ" });
  assert.deepEqual(parseChannelInput("https://youtu.be/dQw4w9WgXcQ?si=abc"), { type: "video", value: "dQw4w9WgXcQ" });
  assert.deepEqual(parseChannelInput("https://www.youtube.com/shorts/dQw4w9WgXcQ"), { type: "video", value: "dQw4w9WgXcQ" });
});

test("parseChannelInput: /c/ và /user/ báo không hỗ trợ kèm hướng dẫn; rác và host lạ -> null", () => {
  assert.equal(parseChannelInput("https://www.youtube.com/c/SomeName").type, "unsupported");
  assert.match(parseChannelInput("https://www.youtube.com/user/abc").reason, /@tênkênh/);
  for (const bad of ["", "   ", null, undefined, "không phải link", "https://evil.com/@x", "https://www.youtube.com/", "https://www.youtube.com/watch?v=ngắn", "ftp://youtube.com/@x", "UCngắn", "@a"]) {
    assert.equal(parseChannelInput(bad), null, JSON.stringify(bad));
  }
});

const NOW = Date.parse("2026-11-28T00:00:00Z");
const up = (id, daysAgo, views, o = {}) => ({ videoId: id, title: "T " + id, thumbnail: "https://i.ytimg.com/vi/" + id + "/hqdefault.jpg", publishedAt: new Date(NOW - daysAgo * DAY).toISOString(), views, ...o });
// 8 video cũ ~2000 view (mức thường ngày 2000) + video mới
const olds = Array.from({ length: 8 }, (_, i) => up("old" + i, 20 + i * 2, 2000 + i * 10));

test("analyzeChannelUploads: video mới gấp nhiều lần mức thường ngày thì bị báo", () => {
  const r = analyzeChannelUploads([up("hot", 2, 20000), up("meh", 5, 2500), ...olds], { now: NOW });
  assert.equal(r.baseline.n >= 3, true);
  assert.deepEqual(r.alerts.map((a) => a.videoId), ["hot"]);
  assert.ok(r.alerts[0].outlier >= 9 && r.alerts[0].outlier <= 11);
  assert.equal(r.recent.length, 2);
  assert.equal(r.recent.find((x) => x.videoId === "meh").outlier < 3, true);
});

test("analyzeChannelUploads: không đủ video cũ thì KHÔNG báo (không có mức thường ngày để so)", () => {
  const r = analyzeChannelUploads([up("a", 1, 99999), up("b", 2, 50000), up("c", 20, 100)], { now: NOW });
  assert.equal(r.baseline, null);
  assert.deepEqual(r.alerts, []);
  assert.equal(r.recent.every((x) => x.outlier === null), true);
});

test("analyzeChannelUploads: kênh có mức thường ngày quá thấp thì không báo (tỉ lệ ảo)", () => {
  const tiny = Array.from({ length: 8 }, (_, i) => up("t" + i, 20 + i, 30));
  const r = analyzeChannelUploads([up("x", 1, 3000), ...tiny], { now: NOW });
  assert.equal(r.baseline.median, 30);
  assert.deepEqual(r.alerts, []);
});

test("analyzeChannelUploads: chỉ video trong recentDays; ngưỡng và dữ liệu rác được xử lý", () => {
  const r = analyzeChannelUploads([up("old-hot", 30, 90000), ...olds], { now: NOW, recentDays: 14 });
  assert.deepEqual(r.alerts, []);
  const r2 = analyzeChannelUploads([up("h", 2, 5000), ...olds], { now: NOW, alertOutlier: 2 });
  assert.deepEqual(r2.alerts.map((a) => a.videoId), ["h"]);
  const r3 = analyzeChannelUploads([null, { videoId: "z", publishedAt: "rác", views: 5 }, { publishedAt: new Date(NOW).toISOString() }, up("ok", 2, "abc"), ...olds], { now: NOW });
  assert.equal(r3.recent.length, 1);
  assert.deepEqual(analyzeChannelUploads(null, { now: NOW }), { baseline: null, recent: [], alerts: [] });
});

test("analyzeChannelUploads: alerts sắp theo độ đột biến giảm dần", () => {
  const r = analyzeChannelUploads([up("a", 2, 8000), up("b", 3, 40000), up("c", 4, 16000), ...olds], { now: NOW });
  assert.deepEqual(r.alerts.map((x) => x.videoId), ["b", "c", "a"]);
});

test("mergeWatchResult: video đã báo giữ firstFlaggedAt, video mới báo được đếm", () => {
  const first = analyzeChannelUploads([up("a", 2, 20000), ...olds], { now: NOW });
  const m1 = mergeWatchResult(null, { channelId: UC, title: "Kênh A", subscriberCount: 1200 }, first, NOW);
  assert.equal(m1.newCount, 1);
  assert.equal(m1.channel.title, "Kênh A");
  assert.equal(m1.channel.subscriberCount, 1200);
  assert.equal(m1.channel.baselineViews > 0, true);
  const later = NOW + 6 * 3600 * 1000;
  const second = analyzeChannelUploads([up("b", 1, 30000), up("a", 2, 21000), ...olds], { now: later });
  const m2 = mergeWatchResult(m1.channel, { channelId: UC, title: "Kênh A", subscriberCount: 1300 }, second, later);
  assert.equal(m2.newCount, 1, "chỉ video b là mới");
  assert.equal(m2.channel.alerts.find((x) => x.videoId === "a").firstFlaggedAt, m1.channel.alerts[0].firstFlaggedAt);
  assert.equal(m2.channel.addedAt, m1.channel.addedAt);
  assert.equal(m2.channel.subscriberCount, 1300);
});

test("mergeWatchResult: thiếu thông tin thì giữ giá trị cũ; cắt tối đa 10 video báo", () => {
  const prev = { channelId: UC, title: "Cũ", handle: "cu", subscriberCount: 500, addedAt: "2026-01-01T00:00:00.000Z", alerts: [] };
  const m = mergeWatchResult(prev, { channelId: UC }, { baseline: null, recent: [], alerts: [] }, NOW);
  assert.equal(m.channel.title, "Cũ"); assert.equal(m.channel.handle, "cu"); assert.equal(m.channel.subscriberCount, 500);
  const many = Array.from({ length: 15 }, (_, i) => ({ videoId: "v" + i, title: "t", publishedAt: new Date(NOW).toISOString(), views: 1, outlier: 5 + i, ageDays: 1 }));
  assert.equal(mergeWatchResult(null, { channelId: UC }, { baseline: { median: 1, n: 3 }, recent: many, alerts: many }, NOW).channel.alerts.length, 10);
});

test("addToWatch / removeFromWatch: trùng, quá giới hạn, mã kênh sai; không sửa mảng vào", () => {
  const a = addToWatch([], { channelId: UC, title: "A", subscriberCount: 10 }, NOW);
  assert.equal(a.added, true); assert.equal(a.list.length, 1);
  const dup = addToWatch(a.list, { channelId: UC, title: "A" }, NOW);
  assert.equal(dup.added, false); assert.match(dup.reason, /đã có/);
  assert.equal(addToWatch([], { channelId: "bậy" }, NOW).added, false);
  assert.equal(addToWatch([], null, NOW).added, false);
  const full = Array.from({ length: MAX_WATCH }, (_, i) => ({ channelId: "UC" + String(i).padStart(22, "0") }));
  const over = addToWatch(full, { channelId: UC }, NOW);
  assert.equal(over.added, false); assert.match(over.reason, /Tối đa/);
  assert.equal(full.length, MAX_WATCH);
  assert.deepEqual(removeFromWatch(a.list, UC), []);
  assert.equal(removeFromWatch(a.list, "khác").length, 1);
  assert.deepEqual(removeFromWatch(null, UC), []);
});

test("estimateWatchUnits: mỗi kênh 2 đơn vị + 1 cho mỗi lô 50", () => {
  assert.equal(estimateWatchUnits(0), 0);
  assert.equal(estimateWatchUnits(10), 21);
  assert.equal(estimateWatchUnits(30), 61);
});
