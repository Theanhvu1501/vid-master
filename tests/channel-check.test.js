// Kiểm "profile đã có kênh YouTube chưa": phân loại theo địa chỉ Studio, chạy lần lượt, lưu kết quả.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { classifyStudioUrl, checkChannelOnPage, runChannelCheck } from "../sheet/channel-check.js";

test("classifyStudioUrl: có kênh, chưa có kênh, đã đăng xuất, không rõ", () => {
  assert.deepEqual(classifyStudioUrl("https://studio.youtube.com/channel/UCabcdefghij1234567890ab/editing"), { status: "has", channelId: "UCabcdefghij1234567890ab" });
  assert.equal(classifyStudioUrl("https://accounts.google.com/v3/signin/identifier?continue=https%3A%2F%2Fstudio.youtube.com%2Fchannel%2FUCabcdefghij1234567890ab").status, "loggedout");
  assert.equal(classifyStudioUrl("https://studio.youtube.com/").status, "none");
  assert.equal(classifyStudioUrl("https://www.youtube.com/create_channel").status, "none");
  assert.equal(classifyStudioUrl("chrome-error://chromewebdata/").status, "unknown");
  assert.equal(classifyStudioUrl("").status, "unknown");
  assert.equal(classifyStudioUrl("https://evil.example/channel/UCabcdefghij1234567890ab").status, "unknown");
});

const fakePage = (urls, name = "") => { let i = -1; return { goto: async () => {}, url: () => urls[Math.min(++i, urls.length - 1)], evaluate: async () => name }; };
const quick = { sleep: async () => {}, settleMs: 1, maxWaitMs: 10 };

test("checkChannelOnPage: chờ Studio chuyển hướng xong mới kết luận, đọc tên kênh", async () => {
  const has = await checkChannelOnPage(fakePage(["https://studio.youtube.com/", "https://studio.youtube.com/channel/UCabcdefghij1234567890ab"], " Kênh A "), quick);
  assert.deepEqual(has, { status: "has", channelId: "UCabcdefghij1234567890ab", channelName: "Kênh A" });
  assert.equal((await checkChannelOnPage(fakePage(["https://studio.youtube.com/", "https://accounts.google.com/signin"]), quick)).status, "loggedout");
  assert.equal((await checkChannelOnPage(fakePage(["https://www.youtube.com/create_channel"]), quick)).status, "none");
  assert.equal((await checkChannelOnPage(fakePage(["chrome-error://chromewebdata/"]), quick)).status, "unknown");
});

test("runChannelCheck: lưu kết quả từng profile, profile bận không ghi đè kết quả cũ, luôn đóng trình duyệt, dừng được giữa chừng", async () => {
  const saved = {}, closed = [], events = [];
  const pages = { a: "https://studio.youtube.com/channel/UCabcdefghij1234567890ab", c: "https://accounts.google.com/signin" };
  const deps = {
    withProfileLock: async (id, fn) => { if (id === "b") throw new Error("GPM profile này đang chạy một tác vụ khác (nuôi kênh)."); return fn(); },
    connectProfile: async (_h, id) => ({ browser: "br-" + id, page: fakePage([pages[id]]) }),
    closeProfile: async (_h, id, conn) => { closed.push(id + ":" + conn.browser); },
    save: (id, rec) => { saved[id] = rec; }, now: () => 5,
    checkOnPage: (page) => checkChannelOnPage(page, quick),
  };
  const out = await runChannelCheck({ profiles: [{ id: "a", name: "A" }, { id: "b" }, { id: "c" }], gpmHost: "h", deps, onProgress: (e) => events.push(e.type + ":" + e.profileId) });
  assert.equal(out.stopped, false);
  assert.deepEqual(out.results.map((r) => [r.profileId, r.status]), [["a", "has"], ["b", "error"], ["c", "loggedout"]]);
  assert.deepEqual(Object.keys(saved), ["a", "c"]);
  assert.deepEqual(closed, ["a:br-a", "c:br-c"]);
  assert.deepEqual(events, ["checking:a", "checked:a", "checking:b", "checked:b", "checking:c", "checked:c"]);
  const ac = new AbortController(); ac.abort();
  assert.deepEqual(await runChannelCheck({ profiles: [{ id: "a" }], gpmHost: "h", deps, signal: ac.signal }), { results: [], stopped: true });
});

test("kho kết quả: lưu rồi đọc lại, bỏ bản ghi hỏng", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "chk-")), old = process.env.NURTURE_DATA_DIR;
  process.env.NURTURE_DATA_DIR = dir;
  try {
    const store = await import("../sheet/channel-check-store.js");
    assert.deepEqual(store.loadChannelChecks(), {});
    store.saveChannelCheck("p1", { status: "has", channelId: "UCx", channelName: "K", checkedAt: 9 });
    store.saveChannelCheck("p2", { status: "error" });
    assert.deepEqual(store.loadChannelChecks(), { p1: { status: "has", channelId: "UCx", channelName: "K", checkedAt: 9 } });
  } finally { if (old === undefined) delete process.env.NURTURE_DATA_DIR; else process.env.NURTURE_DATA_DIR = old; fs.rmSync(dir, { recursive: true, force: true }); }
});
