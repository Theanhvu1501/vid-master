// Tình trạng Nuôi kênh: xếp loại lỗi, nguồn theo nhóm, sức khỏe nguồn AI, phát hiện đăng xuất.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
process.env.NURTURE_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "nurture-health-"));
const store = await import("../sheet/nurture-store.js");
const { classifyError, issuesOf, daySummary } = await import("../sheet/nurture-health.js");
const { normalizeGroupSources, syncGroupSources } = await import("../sheet/nurture-groups.js");
const { checkSignedIn } = await import("../sheet/interactions.js");
const { runNurture } = await import("../sheet/nurture-runner.js");
const { makeCommentWriter } = await import("../assistant/comment.js");

test("classifyError: nhận đúng loại và biết lỗi nào người dùng phải xử lý", () => {
  const k = (m) => { const c = classifyError(m); return c && [c.kind, c.action]; };
  assert.deepEqual(k('GPM error: {"success":false,"data":null,"message":"PROFILE_IN_TRASH"}'), ["deleted", true]);
  assert.deepEqual(k('GPM error: {"success":false,"data":null,"message":"Không thể kết nối tới proxy"}'), ["proxy", true]);
  assert.deepEqual(k("page.goto: net::ERR_TUNNEL_CONNECTION_FAILED at https://www.youtube.com"), ["proxy", true]);
  assert.deepEqual(k("Profile đã đăng xuất khỏi YouTube. Mở profile trong GPM, đăng nhập lại rồi chạy tiếp."), ["loggedout", true]);
  assert.deepEqual(k("GPM profile này đang chạy một tác vụ khác (upload). Đợi xong rồi thử lại."), ["busy", false]);
  assert.deepEqual(k("page.evaluate: Target page, context or browser has been closed"), ["closed", false]);
  assert.deepEqual(k("GPM HTTP 500"), ["gpm", false]);
  assert.deepEqual(k("cái gì đó lạ"), ["other", false]);
  assert.equal(classifyError("Đã dừng."), null); assert.equal(classifyError(""), null);
});

test("issuesOf: lấy lỗi của lần chạy gần nhất, ưu tiên lỗi cần xử lý; lần gần nhất ổn thì không còn vấn đề", () => {
  const r = issuesOf([
    { gpmProfileId: "a", lastResult: { ok: false, errors: ["GPM HTTP 500", "Không thể kết nối tới proxy"] } },
    { gpmProfileId: "b", lastResult: { ok: true, errors: [] } },
    { gpmProfileId: "c", lastResult: { ok: false, stopped: true, errors: ["Đã dừng."] } },
    { gpmProfileId: "d", lastResult: null },
  ]);
  assert.deepEqual(Object.keys(r), ["a"]); assert.equal(r.a.kind, "proxy"); assert.ok(r.a.fix);
});

test("sổ ngày đếm cả số lượt chạy; daySummary cộng theo ngày", () => {
  const at = new Date(2026, 3, 2, 9).toISOString();
  store.appendRun({ at, profileId: "p1", watched: 5, liked: 2, commented: 1 });
  store.appendRun({ at, profileId: "p1", watched: 3, liked: 1 });
  store.appendRun({ at, profileId: "p2", watched: 1 }); // xem mà không like/bình luận vẫn được tính là đã chạy
  store.appendRun({ at, profileId: "p3", watched: 0, errors: ["GPM HTTP 500"] }); // không xem được video nào thì không tính
  store.appendRun({ at, profileId: "p4", watched: 1, errors: ["Profile đã đăng xuất khỏi YouTube."] }); // lượt lỗi không tính là đã chạy
  store.appendRun({ at, profileId: "p5", watched: 2, stopped: true }); // bị dừng giữa chừng cũng không tính
  assert.deepEqual(daySummary(store.dailyRecord("2026-04-02")), { ran: 2, runs: 3, liked: 3, commented: 1 });
  assert.deepEqual(daySummary(store.dailyRecord("2026-04-03")), { ran: 0, runs: 0, liked: 0, commented: 0 });
  assert.deepEqual(store.budgetUsed("p1", "2026-04-02"), { liked: 3, commented: 1 });
});

test("normalizeGroupSources: gọn dòng trống, bỏ trùng, bỏ nhóm không còn gì", () => {
  assert.deepEqual(normalizeGroupSources({ g1: { channels: [" @a ", "", "@a", "@b"], keywords: null }, g2: { channels: [], keywords: [] }, "": { channels: ["x"] } }), { g1: { channels: ["@a", "@b"], keywords: [] } });
  assert.deepEqual(store.normalizeSettings({ groupSources: { 7: { keywords: ["phở"] } } }).groupSources, { 7: { channels: [], keywords: ["phở"] } });
  assert.deepEqual(store.normalizeSettings({}).groupSources, {});
});

test("syncGroupSources: profile trong nhóm chưa có nguồn thì nhận nguồn nhóm; có nguồn riêng thì giữ", () => {
  const gpm = [{ id: "a", name: "A", groupId: 1 }, { id: "b", name: "B", groupId: 1 }, { id: "c", name: "C", groupId: 2 }, { id: "d", name: "D", groupId: 1 }];
  const mine = { type: "channels", channels: ["@rieng"], keywords: [], videos: [] };
  const recs = [{ gpmProfileId: "b", source: mine }, { gpmProfileId: "d", source: {} }];
  const out = syncGroupSources({ gpmProfiles: gpm, nurtureProfiles: recs, groupSources: { 1: { channels: ["@nhom"], keywords: ["từ khóa"] } } });
  assert.deepEqual(out.map((x) => x.gpmProfileId), ["a", "d"]);
  assert.deepEqual(out[0], { gpmProfileId: "a", name: "A", groupId: 1, sourceFromGroup: true, source: { type: "mixed", channels: ["@nhom"], keywords: ["từ khóa"], videos: [] } });
});

test("syncGroupSources: nguồn nhóm đổi thì profile dùng nguồn nhóm đổi theo; nhóm hết nguồn hoặc profile rời nhóm thì bỏ nguồn", () => {
  const rec = (id, ch) => ({ gpmProfileId: id, sourceFromGroup: true, source: { type: "channels", channels: ch, keywords: [], videos: [] } });
  const gpm = [{ id: "a", groupId: 1 }, { id: "b", groupId: 1 }, { id: "c", groupId: 9 }];
  const recs = [rec("a", ["@cu"]), rec("b", ["@moi"]), rec("c", ["@cu"])];
  const out = syncGroupSources({ gpmProfiles: gpm, nurtureProfiles: recs, groupSources: { 1: { channels: ["@moi"] } } });
  assert.deepEqual(out.map((x) => [x.gpmProfileId, x.sourceFromGroup, x.source.channels]), [["a", true, ["@moi"]], ["c", false, []]]);
  assert.deepEqual(syncGroupSources({ gpmProfiles: gpm, nurtureProfiles: [rec("b", ["@moi"])], groupSources: { 1: { channels: ["@moi"] } } }).map((x) => x.gpmProfileId), ["a"], "đã khớp thì không ghi lại");
});

test("upsertProfile giữ cờ sourceFromGroup cho bản ghi mới và cho phép tắt cờ khi người dùng tự đặt nguồn", () => {
  const { profile } = store.upsertProfile({ gpmProfileId: "grp1", name: "G", sourceFromGroup: true, source: { channels: ["@n"] } });
  assert.equal(profile.sourceFromGroup, true);
  assert.equal(store.upsertProfile({ gpmProfileId: "grp1", sourceFromGroup: false, source: { channels: ["@rieng"] } }).profile.sourceFromGroup, false);
});

test("noteAiResult: chỉ đếm khi nguồn AI hỏng, viết được thì về 0, câu bị bộ lọc loại không tính", () => {
  store.noteAiResult({ ok: false, fault: true, message: "AI lỗi: chưa đăng nhập" });
  store.noteAiResult({ ok: false, fault: true, message: "AI lỗi: chưa đăng nhập" });
  store.noteAiResult({ ok: false, message: "AI viết chưa đạt: câu khen chung chung" });
  let h = store.loadAiHealth();
  assert.equal(h.failStreak, 2); assert.match(h.lastError, /chưa đăng nhập/); assert.ok(h.lastErrorAt);
  store.noteAiResult({ ok: true, text: "x" });
  h = store.loadAiHealth(); assert.equal(h.failStreak, 0); assert.ok(h.lastOkAt);
});

test("makeCommentWriter: báo kết quả cho onResult, nguồn chưa sẵn sàng là fault; bị dừng thì không báo", async () => {
  const seen = [];
  const w = makeCommentWriter({ ready: () => ({ ok: false, error: "chưa có khóa" }) }, () => ".", (r) => seen.push(r));
  await w({ title: "t" });
  assert.deepEqual(seen, [{ ok: false, fault: true, message: "chưa có khóa" }]);
  const ac = new AbortController(); ac.abort();
  await w({ title: "t" }, ac.signal);
  assert.equal(seen.length, 1);
});

test("checkSignedIn: có ảnh đại diện là đã đăng nhập, có nút Đăng nhập là đã đăng xuất, còn lại là không rõ", async () => {
  const page = (r) => ({ evaluate: async () => r });
  assert.equal(await checkSignedIn(page({ avatar: true, signin: false })), true);
  assert.equal(await checkSignedIn(page({ avatar: false, signin: true })), false);
  assert.equal(await checkSignedIn(page({ avatar: false, signin: false })), null);
  assert.equal(await checkSignedIn({ evaluate: async () => { throw new Error("x"); } }), null);
});

test("runner: profile đã đăng xuất thì dừng profile đó ngay sau video đầu, báo lỗi rõ, không like hay bình luận", async () => {
  let interacted = 0, watched = 0;
  const deps = (signed) => ({
    connectProfile: async () => ({ browser: {}, page: { url: () => "" } }), closeProfile: async () => {},
    collectCandidates: async () => ({ channelVideos: { c1: [{ videoId: "aaaaaaaaaaa", url: "u1" }, { videoId: "bbbbbbbbbbb", url: "u2" }] }, keywordVideos: {} }),
    watchVideo: async (_p, o) => { watched++; if (o.onWatched) await o.onWatched(); return {}; },
    planInteractions: () => { interacted++; return { like: false, dislike: false, comment: false }; },
    likeVideo: async () => ({ ok: true }), dislikeVideo: async () => ({ ok: true }), trySuggestionComment: async () => ({ ok: false }),
    totalsForDay: () => ({ liked: 0, commented: 0 }), loadRuns: () => [], sleep: async () => {}, checkSignedIn: async () => signed,
  });
  const run = (signed) => { interacted = 0; watched = 0; return runNurture({ profiles: [{ id: "n1", gpmProfileId: "g1", source: { type: "channels", channels: ["c1"] } }], settings: { videosPerRun: 2, keepBrowserOpen: true }, gpmHost: "h", deps: deps(signed) }); };
  const out = await run(false);
  assert.equal(out.results[0].ok, false); assert.match(out.results[0].errors[0], /đăng xuất/); assert.equal(watched, 1); assert.equal(interacted, 0);
  assert.equal(classifyError(out.results[0].errors[0]).kind, "loggedout");
  for (const signed of [true, null]) { const ok = await run(signed); assert.equal(ok.results[0].ok, true); assert.equal(watched, 2); assert.equal(interacted, 2); }
});
