import test from "node:test";
import assert from "node:assert/strict";
import { runNurture } from "../sheet/nurture-runner.js";
import { normalizeChannelRef, collectCandidates } from "../sheet/nurture-collect.js";

const settings = { concurrency: 2, videosPerRun: 1, keepBrowserOpen: true, commentAdapter: { enabled: false } };
const profile = (id) => ({ id, gpmProfileId: id, source: { type: "mixed", channels: [], keywords: [], videos: ["v1"] } });
const profileWith = (id, videos) => ({ id, gpmProfileId: id, source: { type: "mixed", channels: [], keywords: [], videos } });

const watchWithHook = (result = {}) => async (page, opts) => {
  if (opts && typeof opts.onWatched === "function") await opts.onWatched();
  return result;
};

/** deps tối thiểu: không chạm browser/mạng, không ngủ thật. */
const baseDeps = (over = {}) => ({
  sleep: async () => {},
  withProfileLock: (id, fn) => fn(),
  connectProfile: async () => ({ browser: {}, page: {} }),
  closeProfile: async () => {},
  collectCandidates: async () => ({ imported: [], channelVideos: {}, keywordVideos: {} }),
  watchVideo: watchWithHook(),
  planInteractions: () => ({ like: false, dislike: false, comment: false }),
  likeVideo: async () => ({ ok: true }),
  dislikeVideo: async () => ({ ok: false }),
  trySuggestionComment: async () => ({ ok: false }),
  totalsForDay: () => ({ liked: 0, commented: 0 }),
  loadRuns: () => [],
  ...over,
});

test("một profile lỗi không dừng profile khác", async () => {
  const events = [];
  const r = await runNurture({
    profiles: [profile("a"), profile("b")],
    settings,
    gpmHost: "h",
    deps: {
      withProfileLock: (id, fn) => fn(),
      connectProfile: async (h, id) => { if (id === "a") throw new Error("bận"); return { browser: {}, page: {} }; },
      closeProfile: async () => {},
      collectCandidates: async () => ({ imported: [{ videoId: "v1" }], channelVideos: {}, keywordVideos: {} }),
      watchVideo: async () => {},
      planInteractions: () => ({ like: false, dislike: false, comment: false }),
      likeVideo: async () => {},
      dislikeVideo: async () => {},
      trySuggestionComment: async () => ({ ok: false }),
      totalsForDay: () => ({ liked: 0, commented: 0 }),
    },
    onProgress: (e) => events.push(e),
  });
  assert.equal(r.results.length, 2);
  assert.equal(r.results.find((x) => x.profileId === "a").ok, false);
  assert.equal(r.results.find((x) => x.profileId === "b").ok, true);
});

test("signal aborted dừng sạch", async () => {
  const ac = new AbortController();
  ac.abort();
  const r = await runNurture({ profiles: [profile("a")], settings, gpmHost: "h", signal: ac.signal, deps: {} });
  assert.equal(r.stopped, true);
});

// ---- normalizeChannelRef ----

test("normalizeChannelRef chuẩn hóa id/handle/video", () => {
  assert.equal(normalizeChannelRef("UCabcdefghijklmnopqrstuv"), "https://www.youtube.com/channel/UCabcdefghijklmnopqrstuv");
  assert.equal(normalizeChannelRef("@kenhA"), "https://www.youtube.com/@kenhA");
  assert.equal(normalizeChannelRef("https://www.youtube.com/@kenhA"), "https://www.youtube.com/@kenhA");
  assert.equal(normalizeChannelRef("https://www.youtube.com/watch?v=abc123def45"), "https://www.youtube.com/watch?v=abc123def45");
  assert.equal(normalizeChannelRef("https://youtu.be/abc123def45"), "https://www.youtube.com/watch?v=abc123def45");
});

test("normalizeChannelRef không nhận ra thì null", () => {
  assert.equal(normalizeChannelRef(""), null);
  assert.equal(normalizeChannelRef("rác rác rác"), null);
  assert.equal(normalizeChannelRef("https://www.youtube.com/c/kenhA"), null);
  assert.equal(normalizeChannelRef("https://www.youtube.com/user/kenhA"), null);
});

// ---- collectCandidates ----

test("collectCandidates dừng ngay khi đủ need (không gọi nguồn thừa)", async () => {
  const calls = [];
  const r = await collectCandidates({
    page: {},
    source: { type: "channels", channels: ["c1", "c2"], keywords: [], videos: [] },
    need: 3,
    deps: {
      collectChannelVideos: async (p, key, max) => {
        calls.push({ key, max });
        return Array.from({ length: Math.min(max, 3) }, (_, i) => ({ videoId: `${key}_${i}`, url: `https://www.youtube.com/watch?v=${key}_${i}` }));
      },
    },
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].key, "c1");
  assert.equal(calls[0].max, 3);
  assert.deepEqual(r.channelVideos.c1.map((v) => v.videoId), ["c1_0", "c1_1", "c1_2"]);
  assert.deepEqual(r.keywordVideos, {});
});

test("collectCandidates mixed luân phiên kênh/từ khóa", async () => {
  const r = await collectCandidates({
    page: {},
    source: { type: "mixed", channels: ["c1"], keywords: ["k1"], videos: [] },
    need: 3,
    deps: {
      collectChannelVideos: async (p, key, max) => Array.from({ length: max }, (_, i) => ({ videoId: `${key}_${i}`, url: key })),
      collectKeywordVideos: async (p, key, max) => Array.from({ length: max }, (_, i) => ({ videoId: `${key}_${i}`, url: key })),
    },
  });
  assert.deepEqual(r.channelVideos.c1.map((v) => v.videoId), ["c1_0", "c1_1"]);
  assert.deepEqual(r.keywordVideos.k1.map((v) => v.videoId), ["k1_0"]);
});

test("collectCandidates keywords: nguồn sau nhận đúng need còn thiếu", async () => {
  const calls = [];
  const r = await collectCandidates({
    page: {},
    source: { type: "keywords", channels: [], keywords: ["k1", "k2"], videos: [] },
    need: 4,
    deps: {
      collectKeywordVideos: async (p, key, max) => {
        calls.push({ key, max });
        // k1 chỉ có 1 video, k2 mới đủ phần còn lại
        if (key === "k1") return [{ videoId: "k1_0", url: "k1" }];
        return Array.from({ length: max }, (_, i) => ({ videoId: `${key}_${i}`, url: key }));
      },
    },
  });
  assert.deepEqual(calls, [{ key: "k1", max: 4 }, { key: "k2", max: 3 }]);
  assert.deepEqual(r.keywordVideos.k1.map((v) => v.videoId), ["k1_0"]);
  assert.deepEqual(r.keywordVideos.k2.map((v) => v.videoId), ["k2_0", "k2_1", "k2_2"]);
});

test("collectCandidates need = 0 không thu gì", async () => {
  const r = await collectCandidates({
    page: {},
    source: { type: "channels", channels: ["c1"], keywords: [], videos: ["v1"] },
    need: 0,
    deps: { collectChannelVideos: async () => { throw new Error("không được gọi"); } },
  });
  assert.deepEqual(r.channelVideos, {});
  assert.deepEqual(r.keywordVideos, {});
  assert.deepEqual(r.imported.map((v) => v.videoId), ["v1"]);
});

// ---- đóng profile & abort (fix review) ----

test("dep ném lỗi sau khi connect vẫn đóng profile; profile khác vẫn chạy", async () => {
  const closed = [];
  const r = await runNurture({
    profiles: [profile("a"), profile("b")],
    settings: { ...settings, keepBrowserOpen: false },
    gpmHost: "h",
    deps: {
      withProfileLock: (id, fn) => fn(),
      connectProfile: async (h, id) => ({ browser: {}, page: { profileId: id } }),
      closeProfile: async (h, id) => { closed.push(id); },
      collectCandidates: async () => ({ imported: [{ videoId: "v1" }], channelVideos: {}, keywordVideos: {} }),
      watchVideo: async (page) => { if (page.profileId === "a") throw new Error("watch hỏng"); },
      planInteractions: () => ({ like: false, dislike: false, comment: false }),
      likeVideo: async () => {},
      dislikeVideo: async () => {},
      trySuggestionComment: async () => ({ ok: false }),
      totalsForDay: () => ({ liked: 0, commented: 0 }),
    },
  });
  const a = r.results.find((x) => x.profileId === "a");
  const b = r.results.find((x) => x.profileId === "b");
  assert.equal(a.ok, false);
  assert.ok(a.errors.some((e) => /watch hỏng/.test(e)), JSON.stringify(a.errors));
  assert.equal(b.ok, true);
  assert.ok(closed.includes("a"));
  assert.ok(closed.includes("b"));
});

test("abort giữa lúc nghỉ giữa các video: không thành công, stopped, vẫn đóng profile", async () => {
  const ac = new AbortController();
  const closed = [];
  const events = [];
  const r = await runNurture({
    profiles: [{ id: "a", gpmProfileId: "a", source: { type: "mixed", channels: [], keywords: [], videos: ["v1", "v2"] } }],
    settings: { ...settings, keepBrowserOpen: false, videosPerRun: 2 },
    gpmHost: "h",
    signal: ac.signal,
    deps: {
      withProfileLock: (id, fn) => fn(),
      connectProfile: async () => ({ browser: {}, page: {} }),
      closeProfile: async (h, id) => { closed.push(id); },
      collectCandidates: async () => ({ imported: [], channelVideos: {}, keywordVideos: {} }),
      watchVideo: async () => { setTimeout(() => ac.abort(), 100); },
      planInteractions: () => ({ like: false, dislike: false, comment: false }),
      likeVideo: async () => {},
      dislikeVideo: async () => {},
      trySuggestionComment: async () => ({ ok: false }),
      totalsForDay: () => ({ liked: 0, commented: 0 }),
    },
    onProgress: (e) => events.push(e),
  });
  const statuses = events.map((e) => e.status);
  assert.equal(r.stopped, true);
  assert.equal(r.results[0].ok, false);
  assert.equal(r.results[0].stopped, true);
  assert.ok(closed.includes("a"));
  assert.ok(statuses.includes("stopped"), JSON.stringify(statuses));
  assert.ok(!statuses.includes("done"), JSON.stringify(statuses));
});

// ---- ngân sách ngày / run ----

test("ngân sách ngày: totalsForDay được truyền vào planInteractions và giảm sau mỗi like", async () => {
  const plans = [];
  const r = await runNurture({
    profiles: [profile("a")],
    // 1 video + bấm video gợi ý => 2 lần tương tác (không cần ngủ giữa các video).
    settings: { ...settings, maxLikesPerDay: 5, maxCommentsPerDay: 3, maxSuggestedPerRun: 1 },
    gpmHost: "h",
    deps: baseDeps({
      watchVideo: watchWithHook({ suggestedClicked: true }),
      planInteractions: (cfg) => { plans.push(cfg); return { like: true, dislike: false, comment: false }; },
      likeVideo: async () => ({ ok: true }),
      totalsForDay: () => ({ liked: 2, commented: 1 }),
    }),
  });
  assert.equal(plans.length, 2);
  // Ngân sách ngày còn lại = maxLikesPerDay - đã like hôm nay.
  assert.equal(plans[0].remainingLikesToday, 3);
  assert.equal(plans[0].remainingCommentsToday, 2);
  // Sau 1 like thành công, ngân sách ngày giảm 1.
  assert.equal(plans[1].remainingLikesToday, 2);
  assert.equal(r.results[0].liked, 2);
});

test("video đã like sẵn (already) không tiêu ngân sách và không tính vào kết quả", async () => {
  const plans = [];
  const r = await runNurture({
    profiles: [profile("a")],
    settings: { ...settings, maxLikesPerDay: 5, maxLikesPerRun: 3, maxSuggestedPerRun: 1 },
    gpmHost: "h",
    deps: baseDeps({
      watchVideo: watchWithHook({ suggestedClicked: true }),
      planInteractions: (cfg) => { plans.push(cfg); return { like: true, dislike: false, comment: false }; },
      likeVideo: async () => ({ ok: true, already: true, message: "đã like rồi" }),
      totalsForDay: () => ({ liked: 0, commented: 0 }),
    }),
  });
  assert.equal(plans.length, 2);
  assert.equal(plans[0].remainingLikesToday, 5);
  assert.equal(plans[1].remainingLikesToday, 5); // không bị trừ
  assert.equal(r.results[0].liked, 0);
});

test("dislike đã bật sẵn (already) không tính vào kết quả", async () => {
  const r = await runNurture({
    profiles: [profile("a")],
    settings: { ...settings, dislikeRate: 1 },
    gpmHost: "h",
    deps: baseDeps({
      planInteractions: () => ({ like: false, dislike: true, comment: false }),
      dislikeVideo: async () => ({ ok: true, already: true }),
    }),
  });
  assert.equal(r.results[0].disliked, 0);
});

test("maxSuggestedPerRun giới hạn số video gợi ý được bấm trong một lần chạy", async () => {
  let interacts = 0;
  const r = await runNurture({
    profiles: [profileWith("a", ["v1", "v2"])],
    settings: { ...settings, videosPerRun: 2, maxSuggestedPerRun: 1 },
    gpmHost: "h",
    deps: baseDeps({
      watchVideo: watchWithHook({ suggestedClicked: true }),
      planInteractions: () => { interacts++; return { like: false, dislike: false, comment: false }; },
    }),
  });
  // 2 video + 1 lần gợi ý (bị chặn bởi maxSuggestedPerRun = 1).
  assert.equal(interacts, 3);
  assert.equal(r.results[0].watched, 2);
});

test("maxSuggestedPerRun = 0 thì không bấm video gợi ý nào", async () => {
  let interacts = 0;
  await runNurture({
    profiles: [profileWith("a", ["v1", "v2"])],
    settings: { ...settings, videosPerRun: 2, maxSuggestedPerRun: 0 },
    gpmHost: "h",
    deps: baseDeps({
      watchVideo: watchWithHook({ suggestedClicked: true }),
      planInteractions: () => { interacts++; return { like: false, dislike: false, comment: false }; },
    }),
  });
  assert.equal(interacts, 2);
});

test("video gợi ý được xem đủ bằng watchVideo lần hai với suggestedChance 0", async () => {
  const calls = [];
  let interacts = 0;
  const r = await runNurture({
    profiles: [profileWith("a", ["v1"])],
    settings: { ...settings, videosPerRun: 1, maxSuggestedPerRun: 1, watchMinSec: 30, watchMaxSec: 60 },
    gpmHost: "h",
    deps: baseDeps({
      watchVideo: async (page, opts) => { calls.push(opts); if (opts?.onWatched) await opts.onWatched(); return calls.length === 1 ? { suggestedClicked: true } : {}; },
      planInteractions: () => { interacts++; return { like: false, dislike: false, comment: false }; },
    }),
  });
  assert.equal(calls.length, 2);
  assert.equal(calls[1].suggestedChance, 0);
  assert.equal(calls[1].watchMinSec, 30);
  assert.equal(calls[1].watchMaxSec, 60);
  assert.equal(interacts, 2); // video chính + video gợi ý
  assert.equal(r.results[0].watched, 1); // không đếm video gợi ý
});

test("tương tác video chính trước khi chuyển sang video gợi ý, mỗi video đúng một lần", async () => {
  const mainId = "aaaaaaaaaaa";
  const suggestedId = "bbbbbbbbbbb";
  const main = `https://www.youtube.com/watch?v=${mainId}`;
  const suggested = `https://www.youtube.com/watch?v=${suggestedId}`;
  let current = main;
  const page = { url: () => current, setUrl: (u) => { current = u; } };
  const seen = [];
  const events = [];
  const r = await runNurture({
    profiles: [profileWith("a", [mainId])],
    settings: { ...settings, videosPerRun: 1, maxSuggestedPerRun: 1, suggestedChance: 1 },
    gpmHost: "h",
    deps: baseDeps({
      connectProfile: async () => ({ browser: {}, page }),
      watchVideo: async (p, opts) => {
        if (opts?.onWatched) await opts.onWatched();
        if (p.url() === main) { p.setUrl(suggested); return { suggestedClicked: true }; }
        return {};
      },
      planInteractions: () => ({ like: true, dislike: false, comment: false }),
      likeVideo: async (p) => { seen.push(p.url()); return { ok: true }; },
    }),
    onProgress: (e) => events.push(e),
  });
  assert.deepEqual(seen, [main, suggested]);
  assert.equal(r.results[0].liked, 2);
  assert.deepEqual(events.filter((e) => e.status === "liked").map((e) => e.videoId), [mainId, suggestedId]);
});

test("maxSuggestedPerRun = 0: không truyền suggestedChance cho lần xem video chính", async () => {
  const calls = [];
  await runNurture({
    profiles: [profileWith("a", ["v1"])],
    settings: { ...settings, videosPerRun: 1, maxSuggestedPerRun: 0, suggestedChance: 0.9 },
    gpmHost: "h",
    deps: baseDeps({
      watchVideo: async (page, opts) => {
        calls.push(opts);
        if (opts?.onWatched) await opts.onWatched();
        return { suggestedClicked: true };
      },
    }),
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].suggestedChance, 0);
});

test("abort trong lúc xem video chính: không mở/xem tiếp video gợi ý", async () => {
  const ac = new AbortController();
  let calls = 0;
  await runNurture({
    profiles: [profileWith("a", ["v1"])],
    settings: { ...settings, videosPerRun: 1, maxSuggestedPerRun: 1 },
    gpmHost: "h",
    signal: ac.signal,
    deps: baseDeps({
      watchVideo: async (page, opts) => {
        calls++;
        if (opts?.onWatched) await opts.onWatched();
        ac.abort();
        return { suggestedClicked: true };
      },
    }),
  });
  assert.equal(calls, 1);
});

test("keepBrowserOpen: true thì không đóng profile", async () => {
  const closed = [];
  const r = await runNurture({
    profiles: [profile("a")],
    settings: { ...settings, keepBrowserOpen: true },
    gpmHost: "h",
    deps: baseDeps({ closeProfile: async (h, id) => { closed.push(id); } }),
  });
  assert.deepEqual(closed, []);
  assert.equal(r.results[0].ok, true);
});

test("like lỗi được log like-failed kèm videoId và không tính liked", async () => {
  const events = [];
  const r = await runNurture({
    profiles: [profileWith("a", ["v1"])],
    settings: { ...settings, videosPerRun: 1 },
    gpmHost: "h",
    deps: baseDeps({
      planInteractions: () => ({ like: true, dislike: false, comment: false }),
      likeVideo: async () => ({ ok: false, message: "chưa đăng nhập" }),
    }),
    onProgress: (e) => events.push(e),
  });
  assert.equal(r.results[0].liked, 0);
  const ev = events.find((e) => e.status === "like-failed");
  assert.ok(ev, JSON.stringify(events));
  assert.equal(ev.videoId, "v1");
  assert.equal(ev.message, "chưa đăng nhập");
});

test("keepBrowserOpen: false thì đóng profile sau khi chạy", async () => {
  const closed = [];
  await runNurture({
    profiles: [profile("a")],
    settings: { ...settings, keepBrowserOpen: false },
    gpmHost: "h",
    deps: baseDeps({ closeProfile: async (h, id) => { closed.push(id); } }),
  });
  assert.deepEqual(closed, ["a"]);
});

test("afterProfile: báo trạng thái đăng nhập trước khi đóng profile; không kiểm được thì không gọi; lỗi trong đó không làm hỏng lượt nuôi", async () => {
  const run = async (signed, hook) => {
    const calls = [], order = [];
    const r = await runNurture({ profiles: [profile("a")], settings: { ...settings, keepBrowserOpen: false }, gpmHost: "h",
      deps: baseDeps({ collectCandidates: async () => ({ imported: [{ videoId: "v1" }], channelVideos: {}, keywordVideos: {} }),
        ...(signed === undefined ? {} : { checkSignedIn: async () => signed }),
        closeProfile: async () => { order.push("close"); },
        afterProfile: async (x) => { order.push("after"); calls.push([x.gpmProfileId, x.signedIn, !!x.page]); if (hook) hook(); } }) });
    return { r: r.results[0], calls, order };
  };
  const yes = await run(true);
  assert.deepEqual(yes.calls, [["a", true, true]]); assert.deepEqual(yes.order, ["after", "close"]); assert.equal(yes.r.ok, true);
  const no = await run(false);
  assert.deepEqual(no.calls, [["a", false, true]]); assert.equal(no.r.ok, false);
  assert.deepEqual((await run(null)).calls, []);
  assert.deepEqual((await run(undefined)).calls, []);
  assert.equal((await run(true, () => { throw new Error("x"); })).r.ok, true);
});
