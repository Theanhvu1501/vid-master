// Bình luận do AI viết cho Nuôi kênh: đề bài, bộ lọc câu máy móc, lời gọi AI và việc runner dùng nó.
import { test } from "node:test";
import assert from "node:assert/strict";
import { pickStyle, buildCommentPrompt, cleanComment, STYLES, HABITS } from "../sheet/nurture-comment.js";
import { writeComment, makeCommentWriter } from "../assistant/comment.js";
import { runNurture } from "../sheet/nurture-runner.js";
import { postComment } from "../sheet/interactions.js";
import { normalizeSettings } from "../sheet/nurture-store.js";

const video = { title: "Cách nấu phở bò tại nhà chuẩn vị Hà Nội", channel: "Bếp Nhà", description: "Ninh xương 8 tiếng...", comments: ["nước dùng trong thật", "mình làm theo ngon lắm"] };

test("pickStyle: chọn kiểu theo rng, đủ loại khi rng chạy hết dải", () => {
  const seen = new Set();
  for (let i = 0; i < 100; i++) seen.add(pickStyle(() => i / 100).style.id);
  assert.equal(seen.size, STYLES.length);
  assert.ok(HABITS.some((h) => h.id === pickStyle(() => 0.99).habit.id));
});

test("buildCommentPrompt: có tiêu đề, mô tả, bình luận mẫu và kiểu viết; không có gì ngoài thông tin của video", () => {
  const p = buildCommentPrompt(video, { style: STYLES[0], habit: HABITS[1] });
  for (const s of [video.title, "Bếp Nhà", "Ninh xương", "nước dùng trong thật", STYLES[0].brief, HABITS[1].brief]) assert.ok(p.includes(s), s);
});

test("cleanComment: nhận câu tự nhiên, bỏ ngoặc kép bao ngoài và gạch ngang dài", () => {
  assert.deepEqual(cleanComment('"ninh 8 tiếng thật á, nhà mình toàn 3 tiếng là tắt bếp"'), { ok: true, text: "ninh 8 tiếng thật á, nhà mình toàn 3 tiếng là tắt bếp" });
  assert.equal(cleanComment("nước dùng trong — nhìn thèm ghê").text, "nước dùng trong, nhìn thèm ghê");
});

test("cleanComment: từ chối câu máy móc, khen rỗng, link, hashtag, mời đăng ký, câu trùng", () => {
  for (const bad of ["Great video!", "video hay quá", "Thanks for sharing", "As an AI I cannot watch videos", "xem thêm ở https://x.com/abc", "phở ngon #pho #food", "nhớ đăng ký kênh mình nhé", "ngon 😍😍😍", "", "ok", "x".repeat(230)])
    assert.equal(cleanComment(bad).ok, false, bad);
  assert.equal(cleanComment("Nước dùng trong thật!", video.comments).ok, false, "trùng bình luận đã có");
});

// Nguồn AI giả: gọi công cụ với lần lượt các câu trong `answers`.
const fakeProvider = (answers) => ({
  createSession: () => ({}), explain: (e) => String(e.message || e),
  runTurn: async ({ tools, shouldStop, userText, system }) => { fakeProvider.last = { userText, system }; for (const a of answers) { if (shouldStop()) break; await tools[0].run({ comment: a }); } },
});

test("writeComment: câu đầu chưa đạt thì AI phải viết lại, lấy câu đạt đầu tiên", async () => {
  const r = await writeComment({ provider: fakeProvider(["Great video!", "ninh 8 tiếng mà nước vẫn trong, phục thật", "câu thứ ba"]), config: {}, video, rng: () => 0 });
  assert.equal(r.ok, true); assert.equal(r.text, "ninh 8 tiếng mà nước vẫn trong, phục thật");
  assert.ok(fakeProvider.last.userText.includes(video.title));
});

test("writeComment: viết mãi không đạt, AI lỗi hoặc thiếu tiêu đề thì trả lỗi chứ không đăng bừa", async () => {
  assert.equal((await writeComment({ provider: fakeProvider(["Great video!", "nice video", "video hay quá"]), config: {}, video })).ok, false);
  const boom = { createSession: () => ({}), explain: () => "hết hạn mức", runTurn: async () => { throw new Error("x"); } };
  assert.match((await writeComment({ provider: boom, config: {}, video })).message, /hết hạn mức/);
  assert.equal((await writeComment({ provider: fakeProvider(["abc def"]), config: {}, video: { title: " " } })).ok, false);
});

test("makeCommentWriter: nguồn AI chưa sẵn sàng thì báo lý do; nhiều lời gọi cùng lúc được xếp hàng", async () => {
  assert.deepEqual(await makeCommentWriter({ ready: () => ({ ok: false, error: "chưa có khóa" }) }, () => ".")(video), { ok: false, message: "chưa có khóa" });
  let active = 0, peak = 0;
  const slow = { createSession: () => ({}), runTurn: async ({ tools }) => { active++; peak = Math.max(peak, active); await new Promise((r) => setTimeout(r, 15)); await tools[0].run({ comment: "ninh lâu vậy tốn gas ghê" }); active--; } };
  const w = makeCommentWriter({ ready: () => ({ ok: true, provider: slow, cfg: {} }) }, () => ".");
  const out = await Promise.all([w(video), w(video), w(video)]);
  assert.ok(out.every((r) => r.ok)); assert.equal(peak, 1);
});

test("normalizeSettings: AI viết bình luận mặc định bật, tắt được", () => {
  assert.equal(normalizeSettings({}).aiComment, true);
  assert.equal(normalizeSettings({ aiComment: false }).aiComment, false);
});

// ---- runner: đọc trang -> AI viết -> đăng
const baseDeps = (over) => ({
  connectProfile: async () => ({ browser: { close: async () => {} }, page: { url: () => "https://www.youtube.com/watch?v=abcdefghijk" } }),
  closeProfile: async () => {}, collectCandidates: async () => ({ channelVideos: { c1: [{ videoId: "abcdefghijk", url: "u" }] }, keywordVideos: {} }),
  watchVideo: async (_p, o) => { if (o.onWatched) await o.onWatched(); return {}; },
  planInteractions: () => ({ like: false, dislike: false, comment: true }),
  likeVideo: async () => ({ ok: false }), dislikeVideo: async () => ({ ok: false }), trySuggestionComment: async () => { throw new Error("không được gọi cách cũ khi AI bật"); },
  totalsForDay: () => ({ liked: 0, commented: 0 }), loadRuns: () => [], sleep: async () => {}, ...over,
});
const profiles = [{ id: "n1", gpmProfileId: "g1", source: { type: "channels", channels: ["c1"] } }];
const settings = { concurrency: 1, videosPerRun: 1, commentRate: 1, maxCommentsPerRun: 2, maxCommentsPerDay: 5, keepBrowserOpen: true };

test("runner: AI bật thì đọc video, nhờ AI viết rồi đăng đúng câu đó và tính một bình luận", async () => {
  const posted = [], events = [];
  const out = await runNurture({ profiles, settings, gpmHost: "h", onProgress: (e) => events.push(e), deps: baseDeps({
    readVideoContext: async () => video, writeAiComment: async (v) => ({ ok: true, text: "ninh " + v.channel }), postComment: async (_p, t) => { posted.push(t); return { ok: true }; },
  }) });
  assert.deepEqual(posted, ["ninh Bếp Nhà"]);
  assert.equal(out.results[0].commented, 1);
  assert.ok(events.some((e) => e.status === "commented" && /ninh Bếp Nhà/.test(e.message)));
});

test("runner: AI không viết được hoặc video tắt bình luận thì bỏ bình luận, vẫn xem xong và không tính", async () => {
  for (const over of [
    { readVideoContext: async () => video, writeAiComment: async () => ({ ok: false, message: "AI lỗi" }), postComment: async () => { throw new Error("không được đăng"); } },
    { readVideoContext: async () => ({ ...video, commentsOff: true }), writeAiComment: async () => { throw new Error("không được gọi AI"); }, postComment: async () => ({ ok: true }) },
    { readVideoContext: async () => { throw new Error("trang lỗi"); }, writeAiComment: async () => ({ ok: true, text: "x" }), postComment: async () => ({ ok: true }) },
  ]) {
    const events = [];
    const out = await runNurture({ profiles, settings, gpmHost: "h", onProgress: (e) => events.push(e), deps: baseDeps(over) });
    assert.equal(out.results[0].commented, 0); assert.equal(out.results[0].watched, 1); assert.equal(out.results[0].ok, true);
    assert.ok(events.some((e) => e.status === "comment-skipped"));
  }
});

test("runner: tắt AI thì quay về cách cũ (bấm câu gợi ý)", async () => {
  let old = 0;
  const out = await runNurture({ profiles, settings: { ...settings, aiComment: false }, gpmHost: "h", deps: baseDeps({
    trySuggestionComment: async () => { old++; return { ok: true }; }, readVideoContext: async () => { throw new Error("không đọc"); }, writeAiComment: async () => ({ ok: true, text: "x" }), postComment: async () => ({ ok: true }),
  }) });
  assert.equal(old, 1); assert.equal(out.results[0].commented, 1);
});

// ---- postComment trên trang giả
function fakePage({ hasBox = true, closes = true } = {}) {
  const typed = []; let open = false, sent = false;
  const node = (onClick) => ({ click: async () => onClick && onClick(), isVisible: async () => true, scrollIntoViewIfNeeded: async () => {} });
  return {
    typed, get sent() { return sent; },
    mouse: { wheel: async () => {} }, evaluate: async () => null, keyboard: { type: async (c) => typed.push(c) },
    $: async (sel) => {
      if (/simplebox-placeholder|placeholder-area/.test(sel)) return hasBox ? node(() => { open = true; }) : null;
      if (/contenteditable-root/.test(sel)) return open ? node() : null;
      if (/submit-button/.test(sel)) return open ? node(() => { sent = true; if (closes) open = false; }) : null;
      return null;
    },
  };
}
test("postComment: gõ đủ từng ký tự, bấm gửi, báo xong khi ô soạn đóng", async () => {
  const page = fakePage();
  assert.deepEqual(await postComment(page, " ninh lâu thế ", () => 0.5, async () => {}), { ok: true });
  assert.equal(page.typed.join(""), "ninh lâu thế"); assert.equal(page.sent, true);
});
test("postComment: video tắt bình luận hoặc YouTube không nhận thì báo lỗi, không báo xong", async () => {
  assert.equal((await postComment(fakePage({ hasBox: false }), "abc def", () => 0.5, async () => {})).ok, false);
  assert.match((await postComment(fakePage({ closes: false }), "abc def", () => 0.5, async () => {})).message, /chưa nhận/);
});
