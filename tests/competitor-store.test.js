import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const testDir = path.join(os.tmpdir(), `competitor-store-${Date.now()}`);
process.env.COMPETITOR_DATA_DIR = testDir;
const store = await import("../sheet/competitor-store.js");

test("settings mặc định; publicSettings ẩn apiKey", () => {
  const s = store.loadSettings();
  assert.equal(s.maxVideos, 20);
  assert.equal(store.publicSettings({ ...s, apiKey: "secret" }).apiKey, undefined);
  assert.equal(store.publicSettings({ ...s, apiKey: "secret" }).hasApiKey, true);
});

test("addChannel chống trùng và chặn quá 50 kênh", () => {
  const a = store.addChannel({ channelId: "UC1", title: "A" });
  assert.equal(a.added, true);
  assert.equal(store.addChannel({ channelId: "UC1", title: "A" }).added, false);
  for (let i = 0; i < 60; i++) store.addChannel({ channelId: "UC" + (100 + i), title: "T" + i });
  assert.equal(store.loadChannels().length, 50);
});

test("upsertVideos cập nhật theo videoId; prune bỏ video cũ > 90 ngày", () => {
  store.saveVideos([]);
  const now = Date.parse("2026-12-02T00:00:00Z");
  const old = { videoId: "old", scannedAt: new Date(now - 91 * 86400000).toISOString() };
  const fresh = { videoId: "new", scannedAt: new Date(now).toISOString(), views: 1 };
  store.upsertVideos([old, fresh]);
  assert.deepEqual(store.pruneVideos(store.loadVideos(), now).map((v) => v.videoId), ["new"]);
  store.upsertVideos([{ videoId: "new", views: 2 }]);
  assert.equal(store.loadVideos().find((v) => v.videoId === "new").views, 2);
});

// ---- bổ sung: thư mục dữ liệu, file hỏng, settings, kênh, prune ----

test("getDataDir dùng env COMPETITOR_DATA_DIR và tạo thư mục", () => {
  assert.equal(store.getDataDir(), path.resolve(testDir));
  assert.equal(fs.existsSync(testDir), true);
});

test("file JSON hỏng thì trả giá trị mặc định, không throw", () => {
  fs.writeFileSync(path.join(testDir, "settings.json"), "{khong phai json", "utf8");
  fs.writeFileSync(path.join(testDir, "channels.json"), "<<<", "utf8");
  fs.writeFileSync(path.join(testDir, "videos.json"), '{"khong":"mang"}', "utf8");
  assert.equal(store.loadSettings().maxVideos, 20);
  assert.deepEqual(store.loadChannels(), []);
  assert.deepEqual(store.loadVideos(), []);
});

test("saveSettings gộp patch, giữ các trường không nhắc tới", () => {
  store.saveSettings({ apiKey: "k-abc", maxVideos: 30 });
  const s = store.saveSettings({ minViews: 5000 });
  assert.equal(s.apiKey, "k-abc");
  assert.equal(s.maxVideos, 30);
  assert.equal(s.minViews, 5000);
  assert.equal(store.loadSettings().apiKey, "k-abc");
  // dọn lại cho các test sau
  store.saveSettings({ apiKey: "", maxVideos: 20, minViews: 1000 });
});

test("publicSettings không lộ key và không sửa object gốc", () => {
  const input = { ...store.loadSettings(), apiKey: "secret" };
  const pub = store.publicSettings(input);
  assert.equal(pub.apiKey, undefined);
  assert.equal("apiKey" in pub, false);
  assert.equal(pub.hasApiKey, true);
  assert.equal(input.apiKey, "secret");
  assert.equal(store.publicSettings({ ...store.loadSettings(), apiKey: "   " }).hasApiKey, false);
  assert.equal(store.publicSettings(store.loadSettings()).hasApiKey, false);
});

test("addChannel báo lý do khi thiếu channelId hoặc hết quota", () => {
  store.saveChannels([]);
  const noId = store.addChannel({ title: "Không mã" });
  assert.equal(noId.added, false);
  assert.match(String(noId.reason), /channelId/i);
  const dup = store.addChannel({ channelId: "UC-dup", title: "A" });
  assert.equal(dup.added, true);
  const dup2 = store.addChannel({ channelId: "UC-dup", title: "A" });
  assert.equal(dup2.added, false);
  assert.match(String(dup2.reason), /đã có/i);
  store.saveChannels(Array.from({ length: 50 }, (_, i) => ({ channelId: "UC" + i, title: "T" + i })));
  const full = store.addChannel({ channelId: "UC-moi", title: "Mới" });
  assert.equal(full.added, false);
  assert.match(String(full.reason), /50/);
  assert.equal(store.loadChannels().length, 50);
});

test("removeChannel xoá đúng kênh và giữ nguyên khi không có", () => {
  store.saveChannels([{ channelId: "UC1", title: "A" }, { channelId: "UC2", title: "B" }]);
  const after = store.removeChannel("UC1");
  assert.deepEqual(after.map((c) => c.channelId), ["UC2"]);
  assert.deepEqual(store.loadChannels().map((c) => c.channelId), ["UC2"]);
  const same = store.removeChannel("UC-khong-co");
  assert.deepEqual(same.map((c) => c.channelId), ["UC2"]);
});

test("upsertVideos giữ trường cũ khi bản mới không có trường đó", () => {
  store.saveVideos([]);
  store.upsertVideos([{ videoId: "v1", title: "Tiêu đề", views: 10, scannedAt: "2026-12-01T00:00:00.000Z" }]);
  store.upsertVideos([{ videoId: "v1", views: 20 }]);
  const v = store.loadVideos().find((x) => x.videoId === "v1");
  assert.equal(v.views, 20);
  assert.equal(v.title, "Tiêu đề");
  assert.equal(v.scannedAt, "2026-12-01T00:00:00.000Z");
});

test("pruneVideos bỏ video quá 90 ngày, giữ video chưa biết scannedAt", () => {
  const now = Date.parse("2026-12-02T00:00:00Z");
  const list = [
    { videoId: "old", scannedAt: new Date(now - 91 * 86400000).toISOString() },
    { videoId: "edge", scannedAt: new Date(now - 89 * 86400000).toISOString() },
    { videoId: "khong-ro", views: 5 },
  ];
  assert.deepEqual(store.pruneVideos(list, now).map((v) => v.videoId), ["edge", "khong-ro"]);
});

test("pruneVideos cắt còn 2000 video mới nhất", () => {
  const now = Date.parse("2026-12-02T00:00:00Z");
  const list = Array.from({ length: 2100 }, (_, i) => ({
    videoId: "v" + i,
    scannedAt: new Date(now - i * 1000).toISOString(),
  }));
  const out = store.pruneVideos(list, now);
  assert.equal(out.length, 2000);
  // v0 mới nhất (scannedAt = now), v2099 cũ nhất -> giữ 2000 video mới nhất là v0..v1999
  assert.equal(out.some((v) => v.videoId === "v0"), true);
  assert.equal(out.some((v) => v.videoId === "v1999"), true);
  assert.equal(out.some((v) => v.videoId === "v2000"), false);
  assert.equal(out.some((v) => v.videoId === "v2099"), false);
});

test("video mới chưa có scannedAt thì được gán thời điểm lưu", () => {
  store.saveVideos([]);
  store.upsertVideos([{ videoId: "v-mo", title: "T" }]);
  const v = store.loadVideos().find((x) => x.videoId === "v-mo");
  assert.equal(typeof v.scannedAt, "string");
  assert.equal(Number.isFinite(Date.parse(v.scannedAt)), true);
});

test("saveVideos/loadVideos ghi đọc lại đúng mảng", () => {
  const list = [{ videoId: "a", title: "A" }, { videoId: "b", title: "B" }];
  store.saveVideos(list);
  assert.deepEqual(store.loadVideos(), list);
  store.saveVideos([]);
  assert.deepEqual(store.loadVideos(), []);
});
