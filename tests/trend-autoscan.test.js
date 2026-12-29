import { describe, it, beforeEach, after } from "node:test";
import assert from "node:assert";
import fs from "fs";
import path from "path";
import os from "os";

const testDir = path.join(os.tmpdir(), `trend-autoscan-test-${Date.now()}`);
process.env.TREND_DATA_DIR = testDir;

const store = await import("../sheet/trend-store.js");
const research = await import("../sheet/trend-research.js");
const sched = await import("../sheet/trend-scheduler.js");
const sc = await import("../sheet/trend-schedule.js");
const { withGpmProfileLock, isGpmProfileBusy } = await import("../sheet/gpm-lock.js");

const clean = () => { if (fs.existsSync(testDir)) for (const f of fs.readdirSync(testDir)) fs.unlinkSync(path.join(testDir, f)); };
const mkProfile = (o = {}) => store.addProfile({ id: "p1", name: "P", country: "US", apiKey: "k", gpmProfileId: "gpm-1", scansPerDay: 4, autoScan: true, ...o });

// Dựng bộ giả cho runAutoScan: ghi lại thứ tự gọi
function fakeDeps(over = {}) {
  const calls = [];
  const deps = {
    getHomepageVideos: async (o) => { calls.push(["deep", o.rounds, o.gpmHost]); o.onSuggested?.([{ videoId: "s1" }, { videoId: "s1" }]); return { ok: true, videos: [{ videoId: "h1" }, { videoId: "h2" }] }; },
    saveRecommendedVideos: async (_id, vids, opt) => { calls.push(["save", opt.source, vids.length]); return { saved: vids.length, hotNew: 1 }; },
    scan: async (_id, opt) => { calls.push(["scan", opt.skipHomepage, opt.alreadyLocked]); return { totalVideos: 5, hotNew: 2, bySource: {} }; },
    refreshStoredVideos: async () => { calls.push(["refresh"]); return { refreshed: 7, hotNew: 3 }; },
    ...over,
  };
  return { deps, calls };
}

describe("schedule config: autoScan / autoDeepRounds", () => {
  it("mặc định TẮT (chỉ chạy khi người dùng bật), 2 vòng; giá trị lạ được kẹp về khoảng hợp lệ", () => {
    assert.equal(sc.autoScanEnabled({}), false);
    assert.equal(sc.autoScanEnabled(null), false);
    assert.equal(sc.autoScanEnabled({ autoScan: true }), true);
    assert.equal(sc.autoScanEnabled({ autoScan: false }), false);
    assert.equal(sc.autoDeepRounds({}), 2);
    assert.equal(sc.autoDeepRounds({ autoDeepRounds: 0 }), 0);
    assert.equal(sc.autoDeepRounds({ autoDeepRounds: "4" }), 4);
    assert.equal(sc.autoDeepRounds({ autoDeepRounds: 99 }), 6);
    assert.equal(sc.autoDeepRounds({ autoDeepRounds: -3 }), 0);
    assert.equal(sc.autoDeepRounds({ autoDeepRounds: "abc" }), 2);
    assert.equal(sc.autoDeepRounds({ autoDeepRounds: null }), 2);
  });
  it("normalizeScheduleFields chuẩn hóa autoScan/autoDeepRounds khi có mặt, bỏ qua khi không", () => {
    assert.equal(sc.normalizeScheduleFields({ autoScan: false }).autoScan, false);
    // Chỉ đúng true mới bật. Giá trị lạ (1, "true", rỗng, null) KHÔNG được vô tình bật tự quét
    assert.equal(sc.normalizeScheduleFields({ autoScan: true }).autoScan, true);
    for (const v of [0, "", null, "false", "true", undefined, 1]) assert.equal(sc.normalizeScheduleFields({ autoScan: v }).autoScan, false, JSON.stringify(v));
    assert.equal(sc.normalizeScheduleFields({ autoDeepRounds: 50 }).autoDeepRounds, 6);
    assert.equal("autoScan" in sc.normalizeScheduleFields({ name: "x" }), false);
  });
});

describe("autoScan=false: không bao giờ đến hạn", () => {
  beforeEach(clean);
  it("isDue false dù chưa quét lần nào hoặc đã quá hạn; bật lại thì đến hạn", () => {
    const p = { id: "p", apiKey: "k", scansPerDay: 4, autoScan: false };
    assert.equal(sched.isDue(p, null, Date.now()), false);
    assert.equal(sched.isDue(p, new Date(Date.now() - 48 * 3600e3).toISOString(), Date.now()), false);
    assert.equal(sched.isDue({ ...p, autoScan: true }, null, Date.now()), true);
    // Profile cũ chưa từng đặt autoScan: coi như tắt
    assert.equal(sched.isDue({ id: "p", apiKey: "k", scansPerDay: 4 }, null, Date.now()), false);
  });
  it("giờ cố định cũng bị tắt theo; getNextScanTime trả null", () => {
    assert.equal(sched.isDue({ id: "p", apiKey: "k", autoScan: false, scanHours: [8] }, null, Date.now()), false);
    mkProfile({ autoScan: false });
    assert.equal(store.getNextScanTime("p1"), null);
    assert.equal(store.getProfilesDueForScan().length, 0);
  });
});

describe("gpm-lock", () => {
  it("từ chối việc thứ hai trên cùng profile, nhả khóa kể cả khi lỗi", async () => {
    let inner;
    await withGpmProfileLock("g", async () => { inner = await withGpmProfileLock("g", async () => 1).catch((e) => e.message); });
    assert.match(inner, /đang chạy một tác vụ khác/);
    assert.equal(isGpmProfileBusy("g"), false);
    await assert.rejects(withGpmProfileLock("g", async () => { throw new Error("x"); }), /x/);
    assert.equal(isGpmProfileBusy("g"), false);
    assert.equal(await withGpmProfileLock("h", async () => 2), 2);
  });
});

describe("runAutoScan", () => {
  beforeEach(clean);

  it("chạy đúng thứ tự: quét sâu, lưu trang chủ, lưu cột gợi ý, quét nhanh bỏ trang chủ, làm mới", async () => {
    mkProfile({ autoDeepRounds: 3 });
    const { deps, calls } = fakeDeps();
    const r = await research.runAutoScan("p1", { gpmHost: "h:1", log: () => {}, deps });
    assert.deepEqual(calls.map((c) => c[0] + (c[1] !== undefined ? ":" + c[1] : "")), ["deep:3", "save:homepage", "save:suggested", "scan:true", "refresh"]);
    assert.equal(calls[0][2], "h:1", "gpmHost được truyền xuống");
    assert.deepEqual(calls[3], ["scan", true, true]);
    assert.equal(r.deep, true);
    assert.equal(r.deepFound, 2);
    assert.equal(r.refreshed, 7);
    assert.equal(r.hotNew, 2 + 1 + 1 + 3, "cộng hot của quét nhanh + trang chủ + gợi ý + làm mới");
  });

  it("không có GPM profile hoặc autoDeepRounds=0: bỏ quét sâu, quét nhanh vẫn lấy trang chủ", async () => {
    mkProfile({ id: "a", gpmProfileId: undefined });
    mkProfile({ id: "b", autoDeepRounds: 0 });
    for (const id of ["a", "b"]) {
      const { deps, calls } = fakeDeps();
      const r = await research.runAutoScan(id, { log: () => {}, deps });
      assert.deepEqual(calls.map((c) => c[0]), ["scan", "refresh"], id);
      assert.equal(calls[0][1], false, "skipHomepage=false vì chưa quét sâu");
      assert.equal(r.deep, false);
    }
  });

  it("quét sâu lỗi (ném lỗi hoặc ok:false) không làm hỏng cả lượt: vẫn quét nhanh và làm mới", async () => {
    mkProfile();
    for (const bad of [async () => { throw new Error("gpm chết"); }, async () => ({ ok: false, videos: [], error: "không kết nối" })]) {
      const { deps, calls } = fakeDeps({ getHomepageVideos: bad });
      const logs = [];
      const r = await research.runAutoScan("p1", { log: (m) => logs.push(m), deps });
      assert.deepEqual(calls.map((c) => c[0]), ["scan", "refresh"]);
      assert.equal(r.totalVideos, 5);
      assert.ok(logs.some((m) => /Chạy tiếp/.test(m)));
    }
  });

  it("làm mới số liệu lỗi không làm hỏng kết quả; lỗi lưu cột gợi ý cũng vậy", async () => {
    mkProfile();
    const { deps } = fakeDeps({
      refreshStoredVideos: async () => { throw new Error("hết quota"); },
      saveRecommendedVideos: async (_i, v, o) => { if (o.source === "suggested") throw new Error("lỗi"); return { saved: v.length, hotNew: 0 }; },
    });
    const r = await research.runAutoScan("p1", { log: () => {}, deps });
    assert.equal(r.refreshed, 0);
    assert.equal(r.suggestedSaved, 0);
    assert.equal(r.deepSaved, 2);
  });

  it("quét nhanh ném lỗi thì lan lên (để scheduler ghi là đã thử) và khóa profile được nhả", async () => {
    mkProfile();
    const { deps } = fakeDeps({ scan: async () => { throw new Error("API lỗi"); } });
    await assert.rejects(research.runAutoScan("p1", { log: () => {}, deps }), /API lỗi/);
    assert.equal(research.isProfileScanning("p1"), false);
  });

  it("giữ khóa suốt cả lượt: quét tay cùng lúc bị từ chối bằng ProfileAlreadyScanningError", async () => {
    mkProfile();
    let release; const gate = new Promise((r) => { release = r; });
    let mid;
    const { deps } = fakeDeps({ scan: async () => { mid = await research.runScan("p1", { log: () => {} }).catch((e) => e); await gate; return { totalVideos: 0, hotNew: 0 }; } });
    const run = research.runAutoScan("p1", { log: () => {}, deps });
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(research.isProfileScanning("p1"), true);
    release(); await run;
    assert.ok(mid instanceof research.ProfileAlreadyScanningError);
    assert.equal(research.isProfileScanning("p1"), false);
  });

  it("GPM profile đang bận (train/quét tay): ném GpmBusyScanError, không chạy gì, không giữ khóa", async () => {
    mkProfile();
    const { deps, calls } = fakeDeps();
    await withGpmProfileLock("gpm-1", async () => {
      await assert.rejects(research.runAutoScan("p1", { log: () => {}, deps }), research.GpmBusyScanError);
    });
    assert.deepEqual(calls, []);
    assert.equal(research.isProfileScanning("p1"), false);
    assert.ok(new research.GpmBusyScanError("p1") instanceof research.ProfileAlreadyScanningError);
  });

  it("profile không tồn tại -> lỗi rõ ràng", async () => {
    await assert.rejects(research.runAutoScan("khong-co", { log: () => {}, deps: fakeDeps().deps }), /không tồn tại/);
  });
});

describe("scheduler dùng quét tự động", () => {
  beforeEach(() => { clean(); sched.stopScheduler(); });
  after(() => { sched.stopScheduler(); try { fs.rmSync(testDir, { recursive: true }); } catch { /* bỏ qua */ } });

  it("GPM bận thì bỏ qua lượt và KHÔNG ghi là đã thử (5 phút sau thử lại)", async () => {
    mkProfile();
    const runScanFn = async () => { throw new research.GpmBusyScanError("p1"); };
    await sched._runTickForTest({ gpmHost: "h", log: () => {}, onScanComplete: () => {}, mainWindow: null, runScanFn, scanTimeoutMs: 1000 });
    assert.equal(store.loadSchedule().lastRun?.p1, undefined);
  });

  it("profile tắt tự quét thì không được gọi", async () => {
    mkProfile({ autoScan: false });
    let called = 0;
    await sched._runTickForTest({ gpmHost: "h", log: () => {}, onScanComplete: () => {}, mainWindow: null, runScanFn: async () => { called++; return { totalVideos: 0 }; }, scanTimeoutMs: 1000 });
    assert.equal(called, 0);
  });
});
