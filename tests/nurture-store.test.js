import test, { beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const testDir = path.join(os.tmpdir(), `nurture-store-${Date.now()}`);
process.env.NURTURE_DATA_DIR = testDir;
const store = await import("../sheet/nurture-store.js");

// Mỗi test bắt đầu với thư mục dữ liệu sạch để không phụ thuộc thứ tự chạy.
beforeEach(() => {
  if (!fs.existsSync(testDir)) return;
  for (const f of fs.readdirSync(testDir)) fs.unlinkSync(path.join(testDir, f));
});

test("settings mặc định và clamp concurrency 1..10", () => {
  assert.equal(store.loadSettings().concurrency, 2);
  assert.equal(store.normalizeSettings({ concurrency: 0 }).concurrency, 1);
  assert.equal(store.normalizeSettings({ concurrency: 99 }).concurrency, 10);
});

test("upsertProfile theo gpmProfileId, không tạo trùng", () => {
  const a = store.upsertProfile({ gpmProfileId: "g1", name: "A", source: { type: "keywords", keywords: ["x"] } });
  const b = store.upsertProfile({ gpmProfileId: "g1", name: "A2" });
  assert.equal(a.profile.id, b.profile.id);
  assert.equal(store.loadProfiles().length, 1);
  assert.equal(store.loadProfiles()[0].name, "A2");
});

test("appendRun giữ tối đa 50 lần", () => {
  for (let i = 0; i < 55; i++) store.appendRun({ at: new Date().toISOString(), profileId: "p" + i });
  assert.equal(store.loadRuns().length, 50);
});

test("totalsForDay chỉ cộng đúng profile và đúng ngày", () => {
  const runs = [
    { at: "2026-12-02T01:00:00", profileId: "p", liked: 1, commented: 0 },
    { at: "2026-12-02T02:00:00", profileId: "p", liked: 2, commented: 1 },
    { at: "2026-12-01T23:00:00", profileId: "p", liked: 9, commented: 9 },
    { at: "2026-12-02T03:00:00", profileId: "q", liked: 9, commented: 9 },
  ];
  assert.deepEqual(store.totalsForDay(runs, "p", "2026-12-02"), { liked: 3, commented: 1 });
});

// ---- bổ sung: thư mục dữ liệu, file hỏng, settings, profile, runs ----

test("getDataDir dùng env NURTURE_DATA_DIR và tạo thư mục", () => {
  assert.equal(store.getDataDir(), path.resolve(testDir));
  assert.equal(fs.existsSync(testDir), true);
});

test("file JSON hỏng thì trả giá trị mặc định, không throw", () => {
  fs.writeFileSync(path.join(testDir, "settings.json"), "{khong phai json", "utf8");
  fs.writeFileSync(path.join(testDir, "profiles.json"), "<<<", "utf8");
  fs.writeFileSync(path.join(testDir, "runs.json"), '{"khong":"mang"}', "utf8");
  assert.equal(store.loadSettings().concurrency, 2);
  assert.deepEqual(store.loadProfiles(), []);
  assert.deepEqual(store.loadRuns(), []);
});

test("normalizeSettings clamp tỉ lệ 0..1 và số lượng là số nguyên không âm", () => {
  const s = store.normalizeSettings({
    likeRate: 5,
    dislikeRate: -1,
    commentRate: 0.5,
    seekChance: 9,
    suggestedChance: -3,
    maxLikesPerRun: -5,
    maxCommentsPerRun: 2.7,
    maxLikesPerDay: -1,
    maxCommentsPerDay: 3,
    maxSuggestedPerRun: 1,
  });
  assert.equal(s.likeRate, 1);
  assert.equal(s.dislikeRate, 0);
  assert.equal(s.commentRate, 0.5);
  assert.equal(s.seekChance, 1);
  assert.equal(s.suggestedChance, 0);
  assert.equal(s.maxLikesPerRun, 0);
  assert.equal(s.maxCommentsPerRun, 2);
  assert.equal(s.maxLikesPerDay, 0);
  assert.equal(s.maxCommentsPerDay, 3);
  assert.equal(s.maxSuggestedPerRun, 1);
});

test("normalizeSettings có đủ mặc định theo spec 6.1 và không dùng chung object", () => {
  const s = store.normalizeSettings({});
  assert.equal(s.videosPerRun, 5);
  assert.equal(s.watchMinSec, 45);
  assert.equal(s.watchMaxSec, 120);
  assert.equal(s.skipAds, true);
  assert.equal(s.keepBrowserOpen, false);
  assert.equal(s.gpmHost, "127.0.0.1:19995");
  assert.deepEqual(s.commentAdapter, {
    enabled: false,
    openSelector: "",
    suggestionSelector: "",
    sendSelector: "",
    waitMs: 4000,
  });
  // Không chia sẻ object lồng với hằng mặc định (sửa bản trả về không được đụng hằng).
  s.commentAdapter.openSelector = "#x";
  assert.equal(store.DEFAULT_NURTURE_SETTINGS.commentAdapter.openSelector, "");
  assert.notEqual(store.normalizeSettings({}).commentAdapter, store.DEFAULT_NURTURE_SETTINGS.commentAdapter);
});

test("normalizeSettings không sửa object đầu vào", () => {
  const input = { concurrency: 99, commentAdapter: { waitMs: 10 } };
  const snapshot = JSON.stringify(input);
  store.normalizeSettings(input);
  assert.equal(JSON.stringify(input), snapshot);
});

test("saveSettings gộp patch, giữ các trường không nhắc tới", () => {
  store.saveSettings({ concurrency: 4, likeRate: 0.4 });
  const s = store.saveSettings({ videosPerRun: 8 });
  assert.equal(s.concurrency, 4);
  assert.equal(s.likeRate, 0.4);
  assert.equal(s.videosPerRun, 8);
  assert.equal(store.loadSettings().concurrency, 4);
  // commentAdapter gộp sâu, không mất trường cũ.
  store.saveSettings({ commentAdapter: { openSelector: "#open" } });
  assert.equal(store.loadSettings().commentAdapter.openSelector, "#open");
  assert.equal(store.loadSettings().commentAdapter.waitMs, 4000);
});

test("upsertProfile tạo id, giữ createdAt và source khi cập nhật", () => {
  const a = store.upsertProfile({ gpmProfileId: "g2", name: "Kênh A", source: { type: "channels", channels: ["c1"] } });
  assert.equal(typeof a.profile.id, "string");
  assert.ok(a.profile.id.length > 0);
  assert.equal(typeof a.profile.createdAt, "string");
  assert.equal(a.profiles.length, 1);

  const b = store.upsertProfile({ gpmProfileId: "g2", name: "Kênh A đổi tên" });
  assert.equal(b.profile.id, a.profile.id);
  assert.equal(b.profile.createdAt, a.profile.createdAt);
  assert.deepEqual(b.profile.source, { type: "channels", channels: ["c1"] });
  assert.equal(store.loadProfiles().length, 1);
});

test("removeProfile xoá đúng profile và trả về danh sách còn lại", () => {
  store.upsertProfile({ gpmProfileId: "g3", name: "A" });
  const b = store.upsertProfile({ gpmProfileId: "g4", name: "B" });
  const after = store.removeProfile(b.profile.id);
  assert.equal(after.length, 1);
  assert.equal(after[0].gpmProfileId, "g3");
  assert.deepEqual(store.loadProfiles().map((p) => p.gpmProfileId), ["g3"]);
  // Xoá id không tồn tại thì danh sách giữ nguyên.
  assert.equal(store.removeProfile("khong-co").length, 1);
});

test("removeProfile xoá được khi truyền gpmProfileId", () => {
  store.upsertProfile({ gpmProfileId: "g5", name: "A" });
  assert.equal(store.removeProfile("g5").length, 0);
  assert.deepEqual(store.loadProfiles(), []);
});

test("upsertProfile thiếu gpmProfileId nhưng có id thì cập nhật bản ghi cũ, không tạo trùng", () => {
  const a = store.upsertProfile({ gpmProfileId: "g6", name: "A" });
  const b = store.upsertProfile({ id: a.profile.id, name: "A2" });
  assert.equal(b.profile.id, a.profile.id);
  assert.equal(store.loadProfiles().length, 1);
  assert.equal(store.loadProfiles()[0].name, "A2");
});

test("appendRun giữ 50 lần mới nhất", () => {
  for (let i = 0; i < 55; i++) store.appendRun({ at: new Date().toISOString(), profileId: "p" + i });
  const runs = store.loadRuns();
  assert.equal(runs.length, 50);
  // Lần cũ nhất bị cắt, lần mới nhất còn.
  assert.equal(runs.some((r) => r.profileId === "p0"), false);
  assert.equal(runs[runs.length - 1].profileId, "p54");
});

test("appendRun ghi đủ bộ đếm và tự điền `at` khi thiếu", () => {
  const runs = store.appendRun({ profileId: "p1", gpmProfileId: "g1", watched: 5, liked: 1, disliked: 0, commented: 2, errors: ["e"] });
  assert.equal(runs.length, 1);
  assert.equal(typeof runs[0].at, "string");
  assert.equal(runs[0].watched, 5);
  assert.equal(runs[0].liked, 1);
  assert.equal(runs[0].commented, 2);
  assert.deepEqual(runs[0].errors, ["e"]);
});

test("totalsForDay trả 0 khi không có dữ liệu hoặc thiếu profileId", () => {
  assert.deepEqual(store.totalsForDay([], "p", "2026-12-02"), { liked: 0, commented: 0 });
  assert.deepEqual(store.totalsForDay(null, "p", "2026-12-02"), { liked: 0, commented: 0 });
  assert.deepEqual(store.totalsForDay([{ at: "2026-12-02T01:00:00", profileId: "p", liked: 1 }], "", "2026-12-02"), { liked: 0, commented: 0 });
});

test("appendComment lưu bình luận đã đăng; commentedVideoIds trả các video đã bình luận, không trùng", async () => {
  const { appendComment, loadComments, commentedVideoIds } = await import("../sheet/nurture-store.js");
  const before = loadComments().length;
  const rec = appendComment({ profileId: "p1", profileName: "Kênh A", videoId: "abcdefghijk", title: "T", text: "ninh lâu thật" });
  appendComment({ profileId: "p2", videoId: "abcdefghijk", text: "x" });
  appendComment({ profileId: "p2", videoId: "", text: "không rõ video" });
  assert.match(rec.at, /^\d{4}-\d{2}-\d{2}T/);
  assert.equal(loadComments().length, before + 3);
  assert.equal(loadComments().at(-3).text, "ninh lâu thật");
  assert.deepEqual(commentedVideoIds().filter((id) => id === "abcdefghijk"), ["abcdefghijk"]);
  assert.ok(!commentedVideoIds().includes(""));
});

test("dayKeyOf lấy ngày theo giờ máy, không phải UTC", () => {
  const d = new Date(2026, 11, 30, 0, 30); // 00:30 ngày 30/12 giờ máy
  assert.equal(store.dayKeyOf(d), "2026-12-30");
  assert.equal(store.dayKeyOf(d.getTime()), "2026-12-30");
  assert.equal(store.dayKeyOf(d.toISOString()), "2026-12-30");
  assert.equal(store.dayKeyOf(new Date(2026, 11, 29, 23, 59)), "2026-12-29");
});

test("budgetUsed vẫn đếm đủ khi runs.json đã bị cắt vì chạy nhiều profile", () => {
  const at = new Date(2026, 5, 15, 9, 0).toISOString();
  store.appendRun({ at, profileId: "bud", liked: 2, commented: 1 });
  store.appendRun({ at, profileId: "bud", liked: 1, commented: 1 });
  for (let i = 0; i < 60; i++) store.appendRun({ at, profileId: "khac" + i, liked: 1 }); // đẩy 2 lần chạy trên ra khỏi runs.json
  assert.deepEqual(store.totalsForDay(store.loadRuns(), "bud", "2026-06-15"), { liked: 0, commented: 0 });
  assert.deepEqual(store.budgetUsed("bud", "2026-06-15"), { liked: 3, commented: 2 });
  assert.deepEqual(store.budgetUsed("bud", "2026-06-16"), { liked: 0, commented: 0 });
});

test("budgetUsed tính cả lần chạy có trước khi có sổ ngày (chỉ nằm trong runs.json)", () => {
  const at = new Date(2026, 6, 1, 9, 0).toISOString();
  store.saveRuns([{ at, profileId: "cu", liked: 4, commented: 2 }]);
  assert.deepEqual(store.budgetUsed("cu", "2026-07-01"), { liked: 4, commented: 2 });
});

test("normalizeSettings: profile mới bình luận sau 3 ngày theo mặc định, đặt 0 để bình luận ngay", () => {
  assert.equal(store.normalizeSettings({}).commentAfterDays, 3);
  assert.equal(store.normalizeSettings({ commentAfterDays: 0 }).commentAfterDays, 0);
  assert.equal(store.normalizeSettings({ commentAfterDays: -5 }).commentAfterDays, 0);
});
