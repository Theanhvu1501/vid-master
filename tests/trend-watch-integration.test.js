import { describe, it, beforeEach, after } from "node:test";
import assert from "node:assert";
import fs from "fs";
import path from "path";
import os from "os";

const testDir = path.join(os.tmpdir(), `trend-watch-int-${Date.now()}`);
process.env.TREND_DATA_DIR = testDir;

const store = await import("../sheet/trend-store.js");
const research = await import("../sheet/trend-research.js");
const api = await import("../sheet/trend-api.js");
const { createQuotaTracker } = await import("../sheet/yt-quota.js");

const UC1 = "UCX6OQ3DkcsbYNE6H8uQQuVA", UC2 = "UCqmrZH6yaHPKVTtypSFE5hw";
const DAY = 86400000;
const clean = () => { if (fs.existsSync(testDir)) for (const f of fs.readdirSync(testDir)) fs.unlinkSync(path.join(testDir, f)); };
const mk = () => store.addProfile({ id: "p1", name: "P", country: "US", apiKey: "AIzaKEYKEYKEYKEYKEYKEYKEYKEYKEY1" });
const memIO = () => { let d = {}; return { read: () => d, write: (x) => { d = JSON.parse(JSON.stringify(x)); } }; };

const up = (id, daysAgo, views) => ({ videoId: id, title: "T " + id, thumbnail: "", publishedAt: new Date(Date.now() - daysAgo * DAY).toISOString(), views });
const olds = Array.from({ length: 8 }, (_, i) => up("old" + i, 20 + i * 2, 2000));

describe("kho: danh sách theo dõi", () => {
  beforeEach(clean);
  after(() => { try { fs.rmSync(testDir, { recursive: true }); } catch { /* bỏ qua */ } });

  it("lưu và đọc lại; chưa có thì rỗng; file hỏng thì rỗng", () => {
    assert.deepEqual(store.loadWatch("p1"), []);
    store.saveWatch("p1", [{ channelId: UC1 }]);
    assert.deepEqual(store.loadWatch("p1"), [{ channelId: UC1 }]);
    fs.writeFileSync(path.join(testDir, "watch-p2.json"), "{hỏng");
    assert.deepEqual(store.loadWatch("p2"), []);
  });
  it("id profile có ký tự đường dẫn bị từ chối", () => {
    assert.throws(() => store.saveWatch("../../evil", []), /không hợp lệ/);
    assert.deepEqual(store.loadWatch("../../evil"), []);
  });
  it("xóa profile thì xóa luôn danh sách theo dõi", () => {
    mk(); store.saveWatch("p1", [{ channelId: UC1 }]);
    store.deleteProfile("p1");
    assert.equal(fs.existsSync(path.join(testDir, "watch-p1.json")), false);
  });
  it("quotaFilePath nằm trong thư mục dữ liệu", () => {
    assert.equal(path.dirname(store.quotaFilePath()), testDir);
  });
});

describe("checkWatchChannels", () => {
  beforeEach(clean);

  it("báo video đột biến, lưu lại, đếm video mới; lần sau không đếm lại video đã báo", async () => {
    mk(); store.saveWatch("p1", [{ channelId: UC1, title: "A", addedAt: "2026-01-01T00:00:00Z", alerts: [] }]);
    const deps = { tracker: null, getChannelsDetails: async () => ({ [UC1]: { title: "A", subscriberCount: 900 } }), getChannelRecentUploads: async () => [up("hot", 2, 30000), ...olds] };
    const r1 = await research.checkWatchChannels("p1", { deps });
    assert.equal(r1.checked, 1); assert.equal(r1.newAlerts, 1);
    assert.equal(r1.watch[0].alerts[0].videoId, "hot");
    assert.equal(r1.watch[0].subscriberCount, 900);
    assert.deepEqual(store.loadWatch("p1")[0].alerts.map((a) => a.videoId), ["hot"]);
    const r2 = await research.checkWatchChannels("p1", { deps });
    assert.equal(r2.newAlerts, 0, "video đã báo không đếm lại");
  });

  it("một kênh lỗi không làm hỏng kênh khác; lỗi được ghi riêng", async () => {
    mk(); store.saveWatch("p1", [{ channelId: UC1, title: "A", alerts: [] }, { channelId: UC2, title: "B", alerts: [] }]);
    const deps = { tracker: null, getChannelsDetails: async () => ({}), getChannelRecentUploads: async (_k, id) => { if (id === UC1) throw new Error("kênh riêng tư"); return [up("hot", 2, 30000), ...olds]; } };
    const r = await research.checkWatchChannels("p1", { deps });
    assert.equal(r.checked, 1); assert.equal(r.failed, 1);
    assert.equal(r.errors[0].channelId, UC1);
    assert.equal(r.watch.find((c) => c.channelId === UC2).alerts.length, 1);
  });

  it("hết hạn mức giữa chừng thì dừng sớm và báo stoppedByQuota", async () => {
    mk(); store.saveWatch("p1", [{ channelId: UC1, alerts: [] }, { channelId: UC2, alerts: [] }]);
    let calls = 0;
    const deps = { tracker: null, getChannelsDetails: async () => ({}), getChannelRecentUploads: async () => { calls++; const e = new Error("quota"); e.response = { data: { error: { errors: [{ reason: "quotaExceeded" }] } } }; throw e; } };
    const r = await research.checkWatchChannels("p1", { deps });
    assert.equal(r.stoppedByQuota, true);
    assert.equal(calls, 1, "không thử tiếp kênh sau khi hết hạn mức");
  });

  it("chặn TRƯỚC khi gọi nếu hạn mức còn lại không đủ hoặc key đã hết", async () => {
    mk(); store.saveWatch("p1", [{ channelId: UC1, alerts: [] }]);
    const p = store.getProfile("p1");
    let called = 0; const deps = (tracker) => ({ tracker, getChannelsDetails: async () => { called++; return {}; }, getChannelRecentUploads: async () => { called++; return []; } });
    const t1 = createQuotaTracker({ io: memIO() });
    for (let i = 0; i < 99; i++) t1.record(p.apiKey, "search.list"); // 9900 đơn vị -> còn 100, đủ cho 1 kênh
    await research.checkWatchChannels("p1", { deps: deps(t1) });
    assert.ok(called > 0);
    called = 0;
    const t2 = createQuotaTracker({ io: memIO() });
    for (let i = 0; i < 100; i++) t2.record(p.apiKey, "search.list"); // đã dùng hết
    await assert.rejects(research.checkWatchChannels("p1", { deps: deps(t2) }), /không đủ/);
    const t3 = createQuotaTracker({ io: memIO() }); t3.markExhausted(p.apiKey);
    await assert.rejects(research.checkWatchChannels("p1", { deps: deps(t3) }), /hết hạn mức/);
    assert.equal(called, 0, "bị chặn thì không gọi API");
  });

  it("danh sách rỗng hoặc kênh không có trong danh sách: không làm gì, không ném lỗi", async () => {
    mk();
    const r = await research.checkWatchChannels("p1", { deps: { tracker: null } });
    assert.equal(r.checked, 0);
    store.saveWatch("p1", [{ channelId: UC1, alerts: [] }]);
    assert.equal((await research.checkWatchChannels("p1", { onlyChannelId: UC2, deps: { tracker: null } })).checked, 0);
  });

  it("không có API key hoặc profile lạ thì báo lỗi rõ", async () => {
    store.addProfile({ id: "nokey", name: "N", country: "US" });
    await assert.rejects(research.checkWatchChannels("nokey"), /API key/);
    await assert.rejects(research.checkWatchChannels("khong-co"), /không tồn tại/);
  });
});

describe("addWatchChannel / removeWatchChannel", () => {
  beforeEach(clean);
  it("link không nhận ra / /c/ được báo lỗi tiếng Việt trước khi gọi mạng", async () => {
    mk();
    await assert.rejects(research.addWatchChannel("p1", "không phải link"), /Không nhận ra kênh/);
    await assert.rejects(research.addWatchChannel("p1", "https://www.youtube.com/c/Abc"), /@tênkênh/);
  });
  it("xóa kênh khỏi danh sách", () => {
    mk(); store.saveWatch("p1", [{ channelId: UC1 }, { channelId: UC2 }]);
    assert.deepEqual(research.removeWatchChannel("p1", UC1).map((c) => c.channelId), [UC2]);
    assert.deepEqual(store.loadWatch("p1").map((c) => c.channelId), [UC2]);
  });
});

describe("bộ đếm hạn mức gắn vào client API", () => {
  it("lệnh lỗi vì key sai (400) KHÔNG bị tính hạn mức; không có tracker thì không đếm", async () => {
    const io = memIO(); const t = createQuotaTracker({ io });
    api.setQuotaTracker(t);
    try { await api.getVideosDetails("AIzaFAKEFAKEFAKEFAKEFAKEFAKEFAKEFAKE123", ["dQw4w9WgXcQ"]); assert.fail("phải lỗi"); }
    catch (e) { assert.notEqual(e.name, "AssertionError"); }
    assert.equal(t.status("AIzaFAKEFAKEFAKEFAKEFAKEFAKEFAKEFAKE123").used, 0, "400 do key sai không tốn hạn mức");
    api.setQuotaTracker(null);
    assert.equal(api.getQuotaTracker(), null);
  });
});

describe("dashboard có xu hướng và danh sách theo dõi", () => {
  beforeEach(clean);
  it("momentum là null khi dữ liệu chưa trải đủ ngày; watch lấy từ kho", () => {
    mk(); store.saveWatch("p1", [{ channelId: UC1 }]);
    const d = research.getDashboardData("p1", {});
    assert.equal(d.momentum, null);
    assert.deepEqual(d.watch, [{ channelId: UC1 }]);
  });
});
