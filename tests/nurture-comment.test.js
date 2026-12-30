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
  assert.deepEqual(await makeCommentWriter({ ready: () => ({ ok: false, error: "chưa có khóa" }) }, () => ".")(video), { ok: false, fault: true, message: "chưa có khóa" });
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
function fakePage({ hasBox = true, closes = true, listed = false } = {}) {
  const typed = []; let open = false, sent = false;
  const node = (onClick) => ({ click: async () => onClick && onClick(), isVisible: async () => true, scrollIntoViewIfNeeded: async () => {} });
  return {
    typed, get sent() { return sent; },
    mouse: { wheel: async () => {} }, evaluate: async (_fn, arg) => (arg !== undefined && sent && listed ? { found: true, commentId: "Ugabc.123" } : null), keyboard: { type: async (c) => typed.push(c) },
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
  assert.deepEqual(await postComment(page, " ninh lâu thế ", () => 0.5, async () => {}), { ok: true, confirmed: false, commentId: "" });
  assert.equal(page.typed.join(""), "ninh lâu thế"); assert.equal(page.sent, true);
});
test("postComment: video tắt bình luận hoặc YouTube không nhận thì báo lỗi, không báo xong", async () => {
  assert.equal((await postComment(fakePage({ hasBox: false }), "abc def", () => 0.5, async () => {})).ok, false);
  assert.match((await postComment(fakePage({ closes: false }), "abc def", () => 0.5, async () => {})).message, /chưa nhận/);
});

// ---- runner: lịch sử bình luận và không bình luận hai lần dưới một video
const okAi = (over) => baseDeps({ readVideoContext: async () => video, writeAiComment: async () => ({ ok: true, text: "ninh lâu thật", style: "react/plain" }), postComment: async () => ({ ok: true }), ...over });
const two = [{ id: "n1", gpmProfileId: "g1", name: "Kênh A", source: { type: "channels", channels: ["c1"] } }, { id: "n2", gpmProfileId: "g2", name: "Kênh B", source: { type: "channels", channels: ["c1"] } }];

test("runner: đăng xong thì ghi lịch sử (profile, video, câu đã đăng)", async () => {
  const saved = [];
  await runNurture({ profiles: [two[0]], settings, gpmHost: "h", deps: okAi({ recordComment: (c) => saved.push(c) }) });
  assert.deepEqual(saved, [{ profileId: "n1", gpmProfileId: "g1", profileName: "Kênh A", videoId: "abcdefghijk", title: video.title, channel: "Bếp Nhà", text: "ninh lâu thật", style: "react/plain", commentId: "", confirmed: false }]);
});

test("runner: video đã có profile của mình bình luận thì bỏ qua, không gọi AI", async () => {
  const events = [];
  const out = await runNurture({ profiles, settings, gpmHost: "h", onProgress: (e) => events.push(e), deps: okAi({
    commentedVideoIds: () => ["abcdefghijk"], writeAiComment: async () => { throw new Error("không được gọi AI"); }, readVideoContext: async () => { throw new Error("không được đọc trang"); },
  }) });
  assert.equal(out.results[0].commented, 0);
  assert.ok(events.some((e) => e.status === "comment-skipped" && /đã có một profile/.test(e.message)));
});

test("runner: hai profile chạy song song cùng một video thì chỉ một profile bình luận", async () => {
  const saved = [];
  const out = await runNurture({ profiles: two, settings: { ...settings, concurrency: 2 }, gpmHost: "h", deps: okAi({
    writeAiComment: async () => { await new Promise((r) => setTimeout(r, 10)); return { ok: true, text: "ninh lâu thật" }; }, recordComment: (c) => saved.push(c),
  }) });
  assert.equal(out.results[0].commented + out.results[1].commented, 1); assert.equal(saved.length, 1);
});

test("runner: profile trước đăng không được thì nhả chỗ, profile sau vẫn bình luận được", async () => {
  let n = 0;
  const out = await runNurture({ profiles: two, settings, gpmHost: "h", deps: okAi({ postComment: async () => (++n === 1 ? { ok: false, message: "YouTube chưa nhận" } : { ok: true }) }) });
  assert.deepEqual(out.results.map((r) => r.commented), [0, 1]);
});

test("postComment: thấy câu vừa gửi trong danh sách thì báo confirmed kèm id bình luận", async () => {
  assert.deepEqual(await postComment(fakePage({ listed: true }), "ninh lâu thế", () => 0.5, async () => {}), { ok: true, confirmed: true, commentId: "Ugabc.123" });
});

test("runner: lưu id bình luận và việc đã thấy nó hiện ra", async () => {
  const saved = [];
  await runNurture({ profiles: [two[0]], settings, gpmHost: "h", deps: okAi({ postComment: async () => ({ ok: true, confirmed: true, commentId: "Ugabc.123" }), recordComment: (c) => saved.push(c) }) });
  assert.equal(saved[0].commentId, "Ugabc.123"); assert.equal(saved[0].confirmed, true);
});

test("cleanComment: câu khen rỗng ở ngôn ngữ khác cũng bị từ chối, câu có nội dung thì nhận", () => {
  for (const bad of ["最高！", "ありがとうございます", "좋은 영상 감사합니다!", "太棒了", "Muy buen video 👍", "Ótimo vídeo!", "Mantap", "สุดยอด", "Супер!", "Love this video!!", "Thank you"])
    assert.equal(cleanComment(bad).ok, false, bad);
  for (const good of ["スープが透明で最高すぎる", "8시간 끓인다니 대박이네요", "el caldo se ve increíble, 8 horas vale la pena"])
    assert.equal(cleanComment(good).ok, true, good);
});

// ---- Viết thử bằng link video
import { videoIdFromInput, fetchVideoInfo } from "../sheet/nurture-video-info.js";

test("videoIdFromInput: nhận link YouTube các dạng, không nhận tiêu đề thường", () => {
  for (const u of ["https://www.youtube.com/watch?v=jNQXAC9IVRw", "youtube.com/watch?list=x&v=jNQXAC9IVRw&t=3", "https://youtu.be/jNQXAC9IVRw?si=abc", "https://m.youtube.com/shorts/jNQXAC9IVRw", "https://www.youtube.com/live/jNQXAC9IVRw"])
    assert.equal(videoIdFromInput(u), "jNQXAC9IVRw", u);
  for (const t of ["Cách nấu phở bò", "xem youtube.com hay lắm", "https://example.com/watch?v=jNQXAC9IVRw", "https://www.youtube.com/@kenh"]) assert.equal(videoIdFromInput(t), "", t);
});

test("fetchVideoInfo: lấy tiêu đề, kênh, mô tả, bình luận từ yt-dlp; lỗi thì báo lý do chứ không ném", async () => {
  const json = JSON.stringify({ title: " Phở  bò ", channel: "Bếp Nhà", description: "Ninh xương\n8 tiếng", comments: [{ text: "nước trong" }, { text: "" }, { text: "ngon" }] });
  let seen;
  const r = await fetchVideoInfo({ ytdlpPath: "yt", videoId: "jNQXAC9IVRw", execFile: (bin, args, _o, cb) => { seen = [bin, args]; cb(null, json); } });
  assert.deepEqual(r, { ok: true, video: { title: "Phở bò", channel: "Bếp Nhà", description: "Ninh xương 8 tiếng", comments: ["nước trong", "ngon"] } });
  assert.equal(seen[0], "yt"); assert.ok(seen[1].at(-1).endsWith("watch?v=jNQXAC9IVRw"));
  assert.equal((await fetchVideoInfo({ ytdlpPath: "yt", videoId: "jNQXAC9IVRw", execFile: (_b, _a, _o, cb) => cb(new Error("x"), "") })).ok, false);
  assert.equal((await fetchVideoInfo({ ytdlpPath: "yt", videoId: "../etc", execFile: () => { throw new Error("không được gọi"); } })).ok, false);
});

// ---- profile mới: mấy ngày đầu chỉ xem và like
test("runner: profile mới thêm chưa đủ số ngày thì không bình luận; đủ ngày hoặc đặt 0 thì bình luận", async () => {
  const NOW = Date.UTC(2026, 11, 30, 5, 0), day = 86400000;
  const run = async (createdAt, extra = {}) => {
    const plans = [], events = [];
    const out = await runNurture({ profiles: [{ ...two[0], createdAt }], settings: { ...settings, ...extra }, gpmHost: "h", onProgress: (e) => events.push(e), deps: okAi({
      now: () => NOW, planInteractions: (c) => { plans.push(c); return { like: false, dislike: false, comment: c.remainingCommentsToday > 0 }; },
    }) });
    return { commented: out.results[0].commented, left: plans[0].remainingCommentsToday, warming: events.some((e) => e.status === "warming") };
  };
  assert.deepEqual(await run(new Date(NOW - 1 * day).toISOString()), { commented: 0, left: 0, warming: true });
  assert.deepEqual(await run(new Date(NOW - 4 * day).toISOString()), { commented: 1, left: 5, warming: false });
  assert.deepEqual(await run(new Date(NOW - 1 * day).toISOString(), { commentAfterDays: 0 }), { commented: 1, left: 5, warming: false });
  assert.deepEqual(await run(undefined), { commented: 1, left: 5, warming: false });
});

test("ngôn ngữ: bình luận phải cùng hệ chữ với video; tiếng Việt không được lọt vào video tiếng khác", async () => {
  const { scriptOf, languageMismatch } = await import("../sheet/nurture-comment.js");
  assert.equal(scriptOf("猫がかわいい動画").script, "kana");
  assert.equal(scriptOf("今日的视频很有意思").script, "han");
  assert.equal(scriptOf("고양이 영상 좋아요").script, "hangul");
  assert.equal(scriptOf("mocking a boiler tech").script, "latin");
  assert.equal(scriptOf("😂😂").script, "");
  const ja = { title: "【猫】子猫を保護しました Rescue kitten", comments: ["かわいすぎる、元気に育ってほしい", "保護してくれてありがとうございます"] };
  const en = { title: "My boss fired me so I took his clients", comments: ["the part where he calls back begging got me", "never burn the guy who knows the boiler"] };
  const vi = { title: "Nấu phở bò tại nhà", comments: ["nước dùng trong thật sự, nhìn mà thèm", "ninh xương mấy tiếng vậy bạn ơi"] };
  assert.equal(languageMismatch("この子の目がきれい", ja), "");
  assert.equal(languageMismatch("最高", ja), "");                                   // toàn chữ Hán vẫn hợp với video tiếng Nhật
  assert.match(languageMismatch("the kitten looks so healthy now", ja), /tiếng Nhật/);
  assert.match(languageMismatch("ông sếp này đáng đời thật", en), /không phải tiếng Việt/);
  assert.equal(languageMismatch("he really thought the clients were his lol", en), "");
  assert.match(languageMismatch("the broth looks really clear, how long did you simmer it", vi), /tiếng Việt/);
  assert.equal(languageMismatch("nhìn thèm ghê", vi), "");
  assert.equal(languageMismatch("ok", vi), "");
  assert.equal(languageMismatch("😂", ja), "");
  // Tiêu đề tiếng Anh nhưng người xem toàn gõ tiếng Hàn -> theo người xem.
  assert.match(languageMismatch("this dance break is unreal", { title: "Dance Practice (Moving ver.)", comments: ["안무 진짜 미쳤다 연습 얼마나 한거야", "마지막 부분 표정 연기 대박이다"] }), /tiếng Hàn/);
  assert.equal(cleanComment("the kitten looks so healthy now", [], ja).ok, false);
  assert.equal(cleanComment("the kitten looks so healthy now").ok, true);
});
