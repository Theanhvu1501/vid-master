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

test("planAutoCheck: mỗi ngày một lượt trong khung giờ, chỉ profile chưa ghi có kênh và chưa kiểm gần đây", async () => {
  const { planAutoCheck, localDay } = await import("../sheet/channel-check.js");
  const at = (h, m = 0) => new Date(2026, 11, 31, h, m).getTime();
  const profiles = [{ id: "has" }, { id: "out" }, { id: "new" }, { id: "fresh" }];
  const checks = { has: { status: "has", checkedAt: 1 }, out: { status: "loggedout", checkedAt: at(4) - 30 * 3600000 }, fresh: { status: "none", checkedAt: at(4) - 3600000 } };
  assert.deepEqual(planAutoCheck({ profiles, checks, now: at(4, 10), hour: 4 }), { run: true, day: "2026-12-31", due: ["out", "new"] });
  assert.equal(planAutoCheck({ profiles, checks, now: at(3, 59), hour: 4 }).run, false);
  assert.equal(planAutoCheck({ profiles, checks, now: at(7, 1), hour: 4 }).run, false);                       // quá khung 3 tiếng: bỏ hôm nay
  assert.equal(planAutoCheck({ profiles, checks, now: at(6, 59), hour: 4 }).run, true);
  assert.equal(planAutoCheck({ profiles, checks, now: at(4, 10), hour: 4, lastDay: "2026-12-31" }).run, false);
  assert.equal(planAutoCheck({ profiles, checks, now: at(1), hour: 23 }).run, true);                           // khung vắt qua nửa đêm
  assert.equal(localDay(at(0, 1)), "2026-12-31");
});

test("buildProfileChannel: sao kênh mẫu, gắn profile và link kênh, mặc định chưa bật; từ chối khi chưa kiểm, trùng profile hoặc trùng kênh", async () => {
  const { buildProfileChannel } = await import("../sheet/profile-channel.js");
  const channels = [{ id: 1, name: "Mau", gpmProfileId: "p0", videosPerDay: 2, channelUrl: "https://www.youtube.com/channel/UCold" }, { id: 2, name: "Kinfolk Story Circle" }];
  const check = { status: "has", channelId: "UCDPdFpCN1lA65ScfnIupy0Q", channelName: "Kinfolk Story Circle" };
  const r = buildProfileChannel({ channels, templateChannelId: "1", profileId: "p1", check, sourceHandle: "@src" });
  assert.equal(r.ok, true); assert.equal(r.name, "Kinfolk Story Circle 2"); assert.equal(r.template, "Mau");
  assert.equal(r.body.gpmProfileId, "p1"); assert.equal(r.body.channelUrl, "https://www.youtube.com/channel/UCDPdFpCN1lA65ScfnIupy0Q");
  assert.equal(r.body.enabled, false); assert.equal(r.body.uploadEnabled, false); assert.equal(r.body.sourceHandle, "@src");
  assert.equal(buildProfileChannel({ channels, templateChannelId: "1", profileId: "p1", check, enable: true }).body.enabled, true);
  assert.match(buildProfileChannel({ channels, templateChannelId: "1", profileId: "p1", check: { status: "loggedout" } }).error, /Kiểm kênh/);
  assert.match(buildProfileChannel({ channels, templateChannelId: "1", profileId: "p0", check }).error, /đã được gắn/);
  assert.match(buildProfileChannel({ channels, templateChannelId: "9", profileId: "p1", check }).error, /Kênh mẫu/);
  assert.match(buildProfileChannel({ channels, templateChannelId: "", profileId: "p1", check }).error, /kênh mẫu/);
  assert.match(buildProfileChannel({ channels, templateChannelId: "1", profileId: "p1", check: { ...check, channelId: "UCold" } }).error, /đã có trong app/);
});

test("buildProfileChannel không dùng mẫu: cấu hình mặc định, luôn tắt dù có yêu cầu bật", async () => {
  const { buildProfileChannel, NO_TEMPLATE } = await import("../sheet/profile-channel.js");
  const r = buildProfileChannel({ channels: [], templateChannelId: NO_TEMPLATE, profileId: "p1", check: { status: "has", channelId: "UCDPdFpCN1lA65ScfnIupy0Q", channelName: "Kinfolk Story Circle" }, enable: true });
  assert.equal(r.ok, true); assert.equal(r.enabled, false); assert.equal(r.template, "");
  assert.deepEqual(r.body, { name: "Kinfolk Story Circle", gpmProfileId: "p1", channelUrl: "https://www.youtube.com/channel/UCDPdFpCN1lA65ScfnIupy0Q", enabled: false, uploadEnabled: false });
});
