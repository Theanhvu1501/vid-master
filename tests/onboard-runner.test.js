// Tạo kênh tự động: chạy một tài khoản qua các bước với deps giả (sheet/onboard-runner.js) + kho mã hóa (sheet/onboard-store.js).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runCreate, runNurtureSession, RetryLater } from "../sheet/onboard-runner.js";
import * as store from "../sheet/onboard-store.js";

const box = { available: () => true, encrypt: (t) => Buffer.from(t).toString("base64"), decrypt: (t) => Buffer.from(t, "base64").toString() };
const DATA = { email: "a@gmail.com", password: "pw-bi-mat", recoveryEmail: "r@x.com", twoFactorSecret: "ABCD", competitor: "@doithu", proxy: "1.2.3.4:80:user:proxypass" };
const PLAN = { title: "Kênh Mới", handles: ["kenhmoi", "kenhmoi2", "kenhmoi3"], description: "d", videoDescription: "v", tags: "a,b" };

/** deps giả: ghi lại thứ tự gọi; `failAt` làm một bước ném lỗi. */
function fakeDeps(calls, { failAt, busyAi } = {}) {
  const hit = (name, ret) => async (...args) => { calls.push(name); if (failAt === name) throw new Error("hỏng ở " + name); return typeof ret === "function" ? ret(...args) : ret; };
  return {
    ensureCompetitor: hit("competitor", { channelId: "UCx", title: "Đối Thủ", handle: "@doithu" }),
    createProfile: hit("profile", { id: "gpm-1", name: "a" }),
    takenNames: async () => ({ titles: [], handles: [] }),
    generatePlan: async () => { calls.push("plan"); if (busyAi) throw new RetryLater("AI đang bận"); if (failAt === "plan") throw new Error("hỏng ở plan"); return PLAN; },
    withBrowser: async (p, fn) => { calls.push("open"); try { return await fn({}, () => {}); } finally { calls.push("close"); } },
    login: hit("login"),
    ensureChannel: hit("channel"),
    setupChannel: hit("setup", { channelId: "UCnew", handle: "kenhmoi" }),
    registerNurture: hit("nurtureReg"),
    nurtureOnce: hit("nurture", { ok: true, watched: 3 }),
    addToChannels: hit("add", { name: "Kênh Mới" }),
    prepareArt: hit("artPrep", { avatar: "a.jpg", banner: "b.jpg" }),
    uploadArt: hit("artUp", { done: ["banner", "avatar"], failed: [] }),
  };
}
const ctxFor = (job, deps, settings, logs = []) => ({ secret: store.openSecret(box, job.secret), settings, deps, log: (m) => logs.push(m), save: () => {}, now: () => 1000, rng: () => 0 });

test("newJob: mật khẩu, 2FA, proxy gốc chỉ nằm trong secret đã mã hóa", () => {
  const job = store.newJob(box, DATA, 5);
  const { secret, ...rest } = job;
  const plain = JSON.stringify(rest);
  for (const s of ["pw-bi-mat", "ABCD", "proxypass", "r@x.com"]) assert.equal(plain.includes(s), false, s);
  assert.equal(job.proxyMasked, "1.2.3.4:80:…");
  assert.equal(job.profileName, "a");
  assert.deepEqual(store.openSecret(box, secret), { password: "pw-bi-mat", recoveryEmail: "r@x.com", twoFactorSecret: "ABCD", proxy: "1.2.3.4:80:user:proxypass" });
});

test("sealSecret: máy không mã hóa được thì từ chối, không ghi mật khẩu thô", () => {
  assert.throws(() => store.sealSecret({ available: () => false }, { password: "x" }), /không mã hóa được/);
  assert.throws(() => store.openSecret(box, "pw-tho"), /Không đọc được/);
});

test("saveState/loadState: giữ hàng đợi qua lần mở lại, file hỏng thì về rỗng", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "onb-"));
  process.env.ONBOARD_DATA_DIR = dir;
  try {
    assert.deepEqual(store.loadState().jobs, []);
    const job = store.newJob(box, DATA, 5);
    store.saveState({ settings: { maxPerDay: 3 }, active: true, nextStartAt: 9, jobs: [job] });
    const back = store.loadState();
    assert.equal(back.active, true); assert.equal(back.nextStartAt, 9); assert.equal(back.settings.maxPerDay, 3); assert.equal(back.jobs[0].email, "a@gmail.com");
    assert.equal(fs.readFileSync(path.join(dir, "state.json"), "utf8").includes("pw-bi-mat"), false);
    fs.writeFileSync(path.join(dir, "state.json"), "{hỏng");
    assert.deepEqual(store.loadState().jobs, []);
  } finally { delete process.env.ONBOARD_DATA_DIR; fs.rmSync(dir, { recursive: true, force: true }); }
});

test("runCreate: đủ các bước theo thứ tự, luôn đóng profile, rồi chuyển sang nuôi", async () => {
  const job = store.newJob(box, DATA), calls = [];
  const r = await runCreate(job, ctxFor(job, fakeDeps(calls), { nurtureDays: 3 }));
  assert.equal(r, "nurturing");
  assert.deepEqual(calls, ["competitor", "profile", "plan", "artPrep", "open", "login", "channel", "setup", "artUp", "close", "nurtureReg"]);
  assert.equal(job.done.art, true); assert.equal(job.artNote, "");
  assert.equal(job.status, "nurturing");
  assert.equal(job.gpmProfileId, "gpm-1"); assert.equal(job.channelId, "UCnew"); assert.equal(job.handle, "kenhmoi");
  assert.equal(job.nurtureTotal, 3); assert.equal(job.nextNurtureAt, 1000 + 2 * 3600000);
  assert.equal(job.startedAt, 1000);
});

test("runCreate: không nuôi thì xong ngay và thêm vào Kênh khi đã tick", async () => {
  const job = store.newJob(box, DATA), calls = [];
  const r = await runCreate(job, ctxFor(job, fakeDeps(calls), { nurtureDays: 0, addToChannels: true, templateChannelId: "9" }));
  assert.equal(r, "done");
  assert.equal(calls.includes("nurtureReg"), false);
  assert.equal(calls.at(-1), "add");
  assert.equal(job.status, "done"); assert.equal(job.appChannelName, "Kênh Mới");
});

test("runCreate: hỏng lúc đăng nhập thì báo lỗi đúng bước, vẫn đóng profile; Thử lại làm tiếp, không tạo profile lần hai", async () => {
  const job = store.newJob(box, DATA), calls = [], logs = [];
  const r = await runCreate(job, ctxFor(job, fakeDeps(calls, { failAt: "login" }), { nurtureDays: 0 }, logs));
  assert.equal(r, "error");
  assert.equal(job.status, "error");
  assert.match(job.error, /^đăng nhập Google: hỏng ở login/);
  assert.deepEqual(calls, ["competitor", "profile", "plan", "artPrep", "open", "login", "close"]);
  assert.equal(logs.join("\n").includes("pw-bi-mat"), false);

  const again = [];
  job.status = "queued";
  assert.equal(await runCreate(job, ctxFor(job, fakeDeps(again), { nurtureDays: 0 })), "done");
  assert.deepEqual(again, ["artPrep", "open", "login", "channel", "setup", "artUp", "close"]);
});

test("runCreate: tắt ảnh kênh thì không tìm, không tải ảnh", async () => {
  const job = store.newJob(box, DATA), calls = [];
  await runCreate(job, ctxFor(job, fakeDeps(calls), { nurtureDays: 0, channelArt: false }));
  assert.equal(calls.some((c) => c.startsWith("art")), false);
  assert.equal(job.status, "done");
});

test("runCreate: không tìm được ảnh hoặc Studio không nhận ảnh thì kênh vẫn xong, chỉ ghi chú lại", async () => {
  const a = store.newJob(box, DATA), callsA = [];
  assert.equal(await runCreate(a, ctxFor(a, fakeDeps(callsA, { failAt: "artPrep" }), { nurtureDays: 0 })), "done");
  assert.match(a.artNote, /chưa có ảnh kênh: hỏng ở artPrep/);
  assert.equal(callsA.includes("artUp"), false);
  assert.equal(a.done.setup, true);

  const b = store.newJob(box, DATA), callsB = [];
  assert.equal(await runCreate(b, ctxFor(b, fakeDeps(callsB, { failAt: "artUp" }), { nurtureDays: 0 })), "done");
  assert.match(b.artNote, /chưa thay được ảnh kênh: hỏng ở artUp/);
  assert.equal(b.done.art, undefined); assert.equal(b.channelId, "UCnew");
});

test("runCreate: AI đang bận thì quay lại hàng đợi, không tính là lỗi và không mở trình duyệt", async () => {
  const job = store.newJob(box, DATA), calls = [];
  const r = await runCreate(job, ctxFor(job, fakeDeps(calls, { busyAi: true }), {}));
  assert.equal(r, "retry");
  assert.equal(job.status, "queued"); assert.equal(job.error, "");
  assert.equal(calls.includes("open"), false);
  assert.equal(job.done.profile, true);
});

test("runCreate: thêm vào Kênh hỏng không làm mất kênh đã tạo", async () => {
  const job = store.newJob(box, DATA), calls = [];
  await runCreate(job, ctxFor(job, fakeDeps(calls, { failAt: "add" }), { nurtureDays: 0, addToChannels: true }));
  assert.equal(job.status, "done");
  assert.match(job.addError, /hỏng ở add/);
  assert.equal(job.appChannelName, undefined);
});

test("runNurtureSession: đếm phiên, hẹn phiên sau 20–28 giờ, phiên cuối thì xong", async () => {
  const job = store.newJob(box, DATA), calls = [];
  Object.assign(job, { status: "nurturing", gpmProfileId: "gpm-1", nurtureTotal: 2, nurtureDone: 0, plan: PLAN });
  const ctx = ctxFor(job, fakeDeps(calls), { addToChannels: false });
  assert.equal(await runNurtureSession(job, ctx), "nurturing");
  assert.equal(job.nurtureDone, 1); assert.equal(job.nextNurtureAt, 1000 + 20 * 3600000);
  assert.equal(await runNurtureSession(job, ctx), "done");
  assert.equal(job.status, "done"); assert.equal(job.finishedAt, 1000);
});

test("runNurtureSession: phiên hỏng vẫn tính một phiên, ghi chú lỗi, không biến tài khoản thành lỗi", async () => {
  const job = store.newJob(box, DATA), calls = [];
  Object.assign(job, { status: "nurturing", gpmProfileId: "gpm-1", nurtureTotal: 3, nurtureDone: 0 });
  assert.equal(await runNurtureSession(job, ctxFor(job, fakeDeps(calls, { failAt: "nurture" }), {})), "nurturing");
  assert.equal(job.status, "nurturing"); assert.equal(job.nurtureDone, 1);
  assert.match(job.note, /phiên nuôi lỗi: hỏng ở nurture/);
});

test("runNurtureSession: bị dừng giữa chừng thì không tính phiên, hẹn chạy lại sau 10 phút", async () => {
  const job = store.newJob(box, DATA);
  Object.assign(job, { status: "nurturing", gpmProfileId: "gpm-1", nurtureTotal: 3, nurtureDone: 1 });
  const deps = { ...fakeDeps([]), nurtureOnce: async () => ({ ok: false, stopped: true }) };
  assert.equal(await runNurtureSession(job, ctxFor(job, deps, {})), "stopped");
  assert.equal(job.nurtureDone, 1); assert.equal(job.nextNurtureAt, 1000 + 600000);
});
