// Kiểm tra phần logic thuần trong 2 file UI của tab "Video đối thủ" và "Nuôi kênh".
// Hai file là IIFE chạy trong trình duyệt; ở đây chỉ nạp chúng trong `vm` với `window` giả
// để gọi các helper đã tách ra (không cần DOM thật, không cần Electron).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** Nạp một file UI trong `vm` và trả về object nó gắn lên `window`. */
function loadUi(rel, globalName) {
  const code = fs.readFileSync(path.join(ROOT, rel), "utf8").replace(/^﻿/, "");
  const sandbox = { window: {}, console };
  sandbox.window.window = sandbox.window;
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox, { filename: rel });
  const ui = sandbox.window[globalName];
  assert.ok(ui, `${rel} phải gắn window.${globalName}`);
  return ui;
}

const competitor = loadUi("competitor-ui.js", "CompetitorUI");
const nurture = loadUi("nurture-ui.js", "NurtureUI");

// ---- competitor: chọn thư mục ----

test("competitor: đọc thư mục từ kết quả IPC (folder và folderPath)", () => {
  assert.equal(competitor.folderFromChooseResult({ ok: true, folder: "C:\\out" }), "C:\\out");
  assert.equal(competitor.folderFromChooseResult({ ok: true, folderPath: "D:\\out" }), "D:\\out");
});

test("competitor: hủy chọn thư mục thì không có đường dẫn", () => {
  assert.equal(competitor.folderFromChooseResult({ ok: false, canceled: true }), "");
  assert.equal(competitor.folderFromChooseResult(null), "");
  assert.equal(competitor.folderFromChooseResult(undefined), "");
});

// ---- competitor: tiến trình ----

test("competitor: tiến trình quét dùng `done` (backend) và fallback `current`", () => {
  assert.equal(competitor.formatProgress({ type: "scan", channel: "c", done: 2, total: 5 }), "Đang quét 2 / 5…");
  assert.equal(competitor.formatProgress({ type: "scan", done: 0, total: 5 }), "Đang quét 0 / 5…");
  assert.equal(competitor.formatProgress({ type: "scan", current: 3, total: 5 }), "Đang quét 3 / 5…");
  assert.equal(competitor.formatProgress({ type: "scan-start", total: 5 }), "Bắt đầu quét 5 kênh…");
  assert.equal(competitor.formatProgress({ type: "scan-done", found: 3 }), "");
});

test("competitor: tiến trình tải dùng index/total của backend", () => {
  assert.equal(
    competitor.formatProgress({ type: "download-start", index: 0, total: 3, videoId: "abc", title: "Tên" }),
    "Đang tải 1 / 3 · Tên…"
  );
  assert.equal(
    competitor.formatProgress({ type: "download-start", index: 2, total: 3, videoId: "abc" }),
    "Đang tải 3 / 3 · abc…"
  );
  assert.equal(competitor.formatProgress({ type: "download-done", index: 1, total: 3, ok: true }), "Đã tải 2 / 3");
  assert.equal(competitor.formatProgress({ type: "download-done", index: 1, total: 3, ok: false }), "Đã tải 2 / 3 · lỗi");
});

test("competitor: vẫn hiểu progress tải kiểu cũ (current, không có index)", () => {
  assert.equal(competitor.formatProgress({ type: "download", current: 2, total: 4 }), "Đang tải 2 / 4…");
});

// ---- nurture: dòng log ----

test("nurture: dòng log dùng status/message của runner", () => {
  assert.equal(
    nurture.formatNurtureEvent({ type: "nurture", status: "watching", profileId: "p1", videoId: "v1", watched: 2 }),
    "watching · p1 · v1 · xem 2"
  );
  assert.equal(
    nurture.formatNurtureEvent({ type: "nurture", status: "collecting", profileId: "p1", message: 'Kênh "c1": 3 video' }),
    'collecting · p1 · Kênh "c1": 3 video'
  );
  assert.equal(
    nurture.formatNurtureEvent({ type: "nurture", status: "error", profileId: "p1", message: "hỏng" }),
    "error · p1 · hỏng"
  );
});

test("nurture: không phụ thuộc `done`/`finished` (runner không gửi 2 field đó)", () => {
  const ev = { type: "nurture", status: "done", profileId: "p1", done: true, finished: true };
  assert.equal(nurture.formatNurtureEvent(ev), "done · p1");
});

// ---- nurture: cảnh báo thiếu proxy ----

test("nurture: profile có proxy (hasProxy) thì KHÔNG báo thiếu proxy", () => {
  assert.equal(nurture.isMissingProxy({ profileId: "p1", hasProxy: true }), false);
  assert.equal(nurture.isMissingProxy({ profileId: "p1", hasProxy: false }), true);
  assert.equal(nurture.isMissingProxy({ profileId: "p1" }), true);
});
