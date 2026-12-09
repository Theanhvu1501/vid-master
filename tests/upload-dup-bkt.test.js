// Lỗi "1 video up 4-5 lần" + bước Kiếm tiền BKT + hạn proxy / lịch tới nhập tay.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import os from "os";
import path from "path";
import { decideAction, ST, isUploadedError } from "../sheet/resume-plan.js";
import { createUploadQueue } from "../sheet/upload-queue.js";
import { clickNextUntil, monetizationState } from "../sheet/studio-wizard.js";
import { createManualStore, applyManualProxy, applyManualSchedule, daysUntil, normDate } from "../sheet/channel-manual.js";

test("decideAction: lỗi SAU khi đã up (bản nháp) -> skip, không tự upload lại", () => {
  const c = `${ST.UPLOADED_ERR} không tới được bước Hiển thị`;
  assert.equal(isUploadedError(c), true);
  assert.equal(decideAction({ statusB: ST.DONE, statusC: c, outputExists: true }), "skip");
  // Lỗi trước khi up vẫn được thử lại như cũ
  assert.equal(decideAction({ statusB: ST.DONE, statusC: "❌ lỗi: Không thấy nút Tạo", outputExists: true }), "upload-only");
});

test("upload-queue: lỗi sau khi đã nạp video -> ghi trạng thái 'đã up', không retry", async () => {
  const writes = [];
  let calls = 0;
  const q = createUploadQueue({
    connect: async () => ({ browser: { isConnected: () => true }, page: { isClosed: () => false } }),
    runUpload: async ({ onUploaded }) => { calls++; onUploaded(); throw new Error("không tới được bước Hiển thị"); },
    setUploadStatus: async (s, r, status) => writes.push(status),
    now: () => new Date(2026, 11, 6, 8, 0),
    listFiles: () => [],
    sleepFn: async () => {},
    idleCloseMs: 0,
  });
  await q.enqueue({ sheetName: "K", gpmHost: "h", profileId: "p", videoPath: "v.mp4", overlaysDir: "o", title: "t", postTimes: "10:00", rowIndex: 2, sourceUrl: "u", monetized: true });
  assert.equal(calls, 1, "chỉ chạy một lần");
  const last = writes.at(-1);
  assert.ok(isUploadedError(last), last);
  assert.equal(decideAction({ statusB: ST.DONE, statusC: last, outputExists: true }), "skip");
});

test("clickNextUntil: gọi beforeNext trước khi kiểm Next (đặt Kiếm tiền = Tắt rồi mới đi tiếp)", async () => {
  let unlocked = false, at = 0;
  const io = {
    visible: async () => true,
    enabled: async () => unlocked || at !== 1, // bước 1 (Kiếm tiền) khoá tới khi đặt Tắt
    click: async () => { at++; },
    wait: async () => {},
    step: async () => ["Chi tiết", "Kiếm tiền", "Yếu tố", "Kiểm tra"][at] || "",
  };
  const r = await clickNextUntil(io, { isTarget: async () => at >= 4, maxSteps: 8, enableTries: 0, beforeNext: async () => { if (at === 1) unlocked = true; } });
  assert.equal(r.reached, true);
});

test("monetizationState: đọc chữ trên ô Kiếm tiền", () => {
  assert.equal(monetizationState("Kiếm tiền\nTắt"), "off");
  assert.equal(monetizationState("Monetization Off"), "off");
  assert.equal(monetizationState("Kiếm tiền\nBật"), "on");
  assert.equal(monetizationState(""), "");
});

test("channel-manual: lưu/xoá ngày, áp lên kênh", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vm-manual-"));
  const store = createManualStore(path.join(dir, "m.json"));
  assert.equal(store.set(7, { proxyExpiresAt: "2026-13-40" }).ok, false);
  assert.equal(store.set(7, { proxyExpiresAt: "2026-12-16", scheduledUntil: "2026-12-20" }).ok, true);
  assert.deepEqual(store.get(7), { proxyExpiresAt: "2026-12-16", scheduledUntil: "2026-12-20" });

  const now = new Date(2026, 11, 6, 15, 0);
  const c = { id: 7, proxy: "", proxyDaysLeft: null, scheduledUntil: "2026-12-10T10:00:00.000Z" };
  applyManualProxy(c, store.get(7), now);
  applyManualSchedule(c, store.get(7));
  assert.equal(c.proxyDaysLeft, 10);
  assert.equal(c.proxyManual, true);
  assert.equal(c.scheduledManual, true);
  assert.equal(new Date(c.scheduledUntil).getDate(), 20);

  // Web báo xa hơn số nhập tay -> giữ số web
  const c2 = { scheduledUntil: new Date(2027, 0, 5).toISOString() };
  applyManualSchedule(c2, { scheduledUntil: "2026-12-20" });
  assert.equal(c2.scheduledManual, undefined);

  store.set(7, { proxyExpiresAt: "", scheduledUntil: "" });
  assert.deepEqual(store.get(7), {});
  assert.equal(daysUntil("2026-12-05", now), -1);
  assert.equal(normDate(" "), "");
});

import { formatUploadedError, parseUploadedError, canResumeDraft } from "../sheet/resume-plan.js";
import { videoIdFromUrl } from "../sheet/yt-upload.js";

test("trạng thái 'đã up' ghi rõ ID + bước và đọc ngược lại được", () => {
  const s = formatUploadedError({ videoId: "AbCdEfGh_12", step: "b4", msg: "không thấy ô giờ" });
  assert.match(s, /^❌ đã up \(bản nháp\) id=AbCdEfGh_12, lỗi ở bước lên lịch \[b4\]: không thấy ô giờ$/);
  assert.deepEqual(parseUploadedError(s), { videoId: "AbCdEfGh_12", step: "b4" });
  assert.equal(canResumeDraft(s), true);
  assert.equal(canResumeDraft(formatUploadedError({ videoId: "AbCdEfGh_12", step: "b2", msg: "x" })), false, "b2 = file chưa lên đủ");
  assert.equal(canResumeDraft(formatUploadedError({ step: "b4", msg: "x" })), false, "thiếu ID");
  // Có ID + lỗi ở bước lên lịch -> tự làm tiếp bản nháp (không up lại file), tối đa 3 lượt
  assert.equal(decideAction({ statusB: ST.DONE, statusC: s, outputExists: true }), "upload-resume");
  assert.equal(decideAction({ statusB: ST.DONE, statusC: s, outputExists: true, resumeAttempts: 3 }), "skip", "hết 3 lượt -> chờ người dùng");
  assert.equal(decideAction({ statusB: ST.DONE, statusC: formatUploadedError({ step: "b4", msg: "x" }), outputExists: true }), "skip", "thiếu ID -> không tự chạy");
  assert.equal(decideAction({ statusB: ST.DONE, statusC: formatUploadedError({ videoId: "AbCdEfGh_12", step: "b2", msg: "x" }), outputExists: true }), "skip", "b2 -> không tự chạy");
  assert.equal(videoIdFromUrl("https://youtu.be/AbCdEfGh_12"), "AbCdEfGh_12");
});

test("upload-queue: lỗi sau khi up ghi ID + bước; job làm tiếp gọi runResume, không up lại", async () => {
  const writes = [];
  const calls = { up: 0, resume: [] };
  const mk = () => createUploadQueue({
    connect: async () => ({ browser: { isConnected: () => true }, page: { isClosed: () => false } }),
    runUpload: async ({ onUploaded }) => { calls.up++; onUploaded(); const e = new Error("không tới được bước Hiển thị"); e.step = "b4"; e.videoId = "AbCdEfGh_12"; throw e; },
    runResume: async (a) => { calls.resume.push(a); },
    setUploadStatus: async (s, r, status) => writes.push(status),
    now: () => new Date(2026, 11, 6, 8, 0), listFiles: () => [], sleepFn: async () => {}, idleCloseMs: 0,
  });
  const job = { sheetName: "K", gpmHost: "h", profileId: "p", videoPath: "v.mp4", overlaysDir: "o", title: "t", postTimes: "10:00", rowIndex: 2, sourceUrl: "u" };
  await mk().enqueue(job);
  const st = writes.at(-1);
  assert.deepEqual(parseUploadedError(st), { videoId: "AbCdEfGh_12", step: "b4" });

  await mk().enqueue({ ...job, resume: parseUploadedError(st) });
  assert.equal(calls.up, 1, "không nạp lại file");
  assert.equal(calls.resume.length, 1);
  assert.equal(calls.resume[0].videoId, "AbCdEfGh_12");
  assert.equal(calls.resume[0].fromStep, "b4");
  assert.match(writes.at(-1), /^✅ lên lịch/);
});

import { describeFailure } from "../sheet/upload-queue.js";
import { createFileLog, eventLine } from "../sheet/file-log.js";
import { buildDigest, buildChannelReport } from "../sheet/telegram-notify.js";

test("describeFailure: log lỗi ghi rõ bước, video, việc app sẽ làm", () => {
  const a = describeFailure({ sheetName: "K", title: "T", msg: "page.click: Timeout", onYoutube: true, videoId: "AbCdEfGh_12", step: "b4" });
  assert.match(a, /Bước : lên lịch \(b4\)/);
  assert.match(a, /ĐÃ lên YouTube \(bản nháp AbCdEfGh_12\)/);
  assert.match(a, /tự làm tiếp bản nháp/);
  const b = describeFailure({ sheetName: "K", title: "T", msg: "Không thấy nút Tạo", onYoutube: false });
  assert.match(b, /CHƯA lên YouTube/);
  assert.match(b, /tự upload lại/);
  assert.match(describeFailure({ sheetName: "K", title: "T", msg: "x", onYoutube: true, videoId: "AbCdEfGh_12", step: "b2" }), /xoá bản nháp/);
});

test("file-log: ghi theo ngày, nhiều dòng thụt lề, xoá file cũ", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vm-log-"));
  fs.writeFileSync(path.join(dir, "vidmaster-2026-11-01.log"), "cũ");
  const L = createFileLog(dir, { keepDays: 14, now: () => new Date(2026, 11, 6, 9, 5, 7) });
  L.write("dòng 1\ndòng 2");
  L.event({ type: "upload-status", channel: "K", title: "T", status: "✅ lên lịch" });
  const txt = fs.readFileSync(path.join(dir, "vidmaster-2026-12-06.log"), "utf-8");
  assert.match(txt, /^09:05:07 dòng 1\n {9}dòng 2\n09:05:07 \[K\] T → ✅ lên lịch\n$/);
  assert.equal(fs.existsSync(path.join(dir, "vidmaster-2026-11-01.log")), false);
  assert.equal(eventLine({ type: "channel-status" }), null);
});

test("Telegram: đếm riêng 'đã up chưa xong'", () => {
  const rs = [{ sheetName: "K", ok: true }, { sheetName: "K", ok: false, draft: true }, { sheetName: "K", ok: false }];
  assert.match(buildDigest(rs), /✅ 1 lên lịch, 🟡 1 đã up chưa xong, ❌ 1 lỗi/);
  assert.match(buildChannelReport("K", rs), /✅ 1 lên lịch, 🟡 1 đã up chưa xong, ❌ 1 lỗi/);
});

test("upload-queue: làm tiếp bản nháp lỗi -> KHÔNG tự thử lại trong hàng đợi (không nhân 3×3 lần); vẫn giữ ID + bước", async () => {
  const writes = [];
  let resumeCalls = 0, upCalls = 0;
  const q = createUploadQueue({
    connect: async () => ({ browser: { isConnected: () => true }, page: { isClosed: () => false } }),
    runUpload: async () => { upCalls++; throw new Error("Không thấy nút Tạo"); }, // lỗi TRƯỚC khi nạp file
    runResume: async () => { resumeCalls++; const e = new Error("elementHandle.click: Timeout 30000ms exceeded."); e.step = "b3"; throw e; },
    setUploadStatus: async (s, r, status) => writes.push(status),
    now: () => new Date(2026, 11, 6, 8, 0), listFiles: () => [], sleepFn: async () => {}, idleCloseMs: 0,
  });
  const job = { sheetName: "K", gpmHost: "h", profileId: "p", videoPath: "v.mp4", overlaysDir: "o", title: "t", postTimes: "10:00", rowIndex: 2, sourceUrl: "u" };
  await q.enqueue({ ...job, resume: { videoId: "AbCdEfGh_12", step: "b3" } });
  assert.equal(resumeCalls, 1, "làm tiếp bản nháp chỉ chạy 1 lần mỗi lượt");
  assert.deepEqual(parseUploadedError(writes.at(-1)), { videoId: "AbCdEfGh_12", step: "b3" }, "lượt quét sau vẫn làm tiếp được (tối đa 3 lượt)");

  await q.enqueue({ ...job, sourceUrl: "u2", rowIndex: 3 });
  assert.equal(upCalls, 3, "upload thường lỗi TRƯỚC khi nạp file vẫn tự thử lại 3 lần như cũ");
});
