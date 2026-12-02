import test from "node:test";
import assert from "node:assert/strict";
import { runNurture } from "../sheet/nurture-runner.js";
import { normalizeChannelRef, collectCandidates } from "../sheet/nurture-collect.js";

const settings = { concurrency: 2, videosPerRun: 1, keepBrowserOpen: true, commentAdapter: { enabled: false } };
const profile = (id) => ({ id, gpmProfileId: id, source: { type: "mixed", channels: [], keywords: [], videos: ["v1"] } });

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
