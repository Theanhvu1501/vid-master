// Thư mục kênh tạo ngay khi thêm kênh (sheet/channel-folders.js) + ghi chú kênh lưu trên máy (sheet/channel-manual.js).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ensureChannelFolders, CHANNEL_SUBDIRS } from "../sheet/channel-folders.js";
import { createManualStore, normNote, NOTE_MAX } from "../sheet/channel-manual.js";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "chf-"));

test("ensureChannelFolders: tạo đủ 4 thư mục, gọi lại không tạo thêm và không đụng file có sẵn", () => {
  const root = tmp();
  try {
    const r = ensureChannelFolders(root, "Kênh Mới");
    assert.equal(r.ok, true);
    assert.deepEqual(r.created, CHANNEL_SUBDIRS);
    for (const s of CHANNEL_SUBDIRS) assert.equal(fs.statSync(path.join(root, "Kênh Mới", s)).isDirectory(), true);
    fs.writeFileSync(path.join(root, "Kênh Mới", "backgrounds", "a.mp4"), "x");
    assert.deepEqual(ensureChannelFolders(root, "Kênh Mới").created, []);
    assert.equal(fs.readFileSync(path.join(root, "Kênh Mới", "backgrounds", "a.mp4"), "utf8"), "x");
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("ensureChannelFolders: chưa đặt thư mục gốc hoặc tên có ký tự cấm thì từ chối, không tạo gì", () => {
  const root = tmp();
  try {
    assert.match(ensureChannelFolders("", "A").error, /chưa đặt thư mục gốc/);
    for (const bad of ["", "a/b", "..\\x", "..", "a:b", "a?"]) assert.equal(ensureChannelFolders(root, bad).ok, false, bad);
    assert.deepEqual(fs.readdirSync(root), []);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("ghi chú kênh: lưu, gộp khoảng trắng, cắt độ dài, xóa bằng chuỗi rỗng, không đụng ngày nhập tay", () => {
  const dir = tmp();
  try {
    const store = createManualStore(path.join(dir, "m.json"));
    assert.equal(store.set(7, { proxyExpiresAt: "2027-01-05", note: "  truyện \n audio  " }).ok, true);
    assert.deepEqual(store.get(7), { proxyExpiresAt: "2027-01-05", note: "truyện audio" });
    store.set(7, { note: "x".repeat(999) });
    assert.equal(store.get(7).note.length, NOTE_MAX);
    store.set(7, { proxyExpiresAt: "2027-02-01" });            // không nhắc tới note -> giữ nguyên
    assert.equal(store.get(7).note.length, NOTE_MAX);
    store.set(7, { note: "" });
    assert.deepEqual(store.get(7), { proxyExpiresAt: "2027-02-01" });
    assert.equal(normNote(null), "");
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
