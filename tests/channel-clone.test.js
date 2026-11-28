import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const { cloneName, buildCloneBody, CORE_KEYS } = require("../sheet/channel-clone.cjs");
const SCHEMA = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "license-server", "public", "js", "channel-schema.js");

// ---------- tên bản sao ----------
test("cloneName: thêm hậu tố _clone", () => {
  assert.equal(cloneName("Kenh1", []), "Kenh1_clone");
  assert.equal(cloneName("  Kenh1  ", []), "Kenh1_clone", "bỏ khoảng trắng thừa");
});

test("cloneName: trùng thì đánh số _clone2, _clone3 (không phân biệt hoa thường như server)", () => {
  assert.equal(cloneName("Kenh1", ["kenh1_CLONE"]), "Kenh1_clone2");
  assert.equal(cloneName("Kenh1", ["Kenh1_clone", "Kenh1_clone2"]), "Kenh1_clone3");
  assert.equal(cloneName("Kenh1", new Set(["Kenh1_clone"])), "Kenh1_clone2", "nhận cả Set");
});

test("cloneName: clone của bản clone cũng ra tên hợp lệ, không cắt nhầm", () => {
  assert.equal(cloneName("Kenh1_clone", ["Kenh1_clone"]), "Kenh1_clone_clone");
});

test("cloneName: tên gốc dài thì cắt phần gốc, kết quả luôn ≤ 60 ký tự và vẫn giữ hậu tố", () => {
  const long = "a".repeat(60);
  const n = cloneName(long, []);
  assert.ok(n.length <= 60, "dài " + n.length);
  assert.ok(n.endsWith("_clone"));
  const n2 = cloneName(long, [n]);
  assert.ok(n2.length <= 60 && n2.endsWith("_clone2") && n2 !== n);
});

test("cloneName: không sửa mảng đầu vào; đầu vào rỗng/null vẫn ra tên dùng được", () => {
  const taken = ["x"]; cloneName("a", taken); assert.deepEqual(taken, ["x"]);
  assert.equal(cloneName("", []), "kenh_clone");
  assert.equal(cloneName(null, undefined), "kenh_clone");
});

// ---------- nội dung bản sao ----------
const SRC = {
  id: 7, version: 4, name: "Nguon", enabled: true, uploadEnabled: false, videosPerDay: 3, renderMode: "dualFrame", videoSource: "local",
  sourceHandle: "@kenh", channelUrl: "https://www.youtube.com/channel/UC_X", postTimes: "06:00, 18:00",
  gpmProfileId: "GPM-AAAAAA-1", proxy: "socks5://203.0.113.9:1080", monetized: true, presetName: "preset1",
  params: { opacity: 0.8, keepColors: ["FBFF02", "22BDD6"], dualFrameMainX: 10, aiTitle: true, aiThumbSamples: ["data:image/jpeg;base64,AAAA"] },
  concatCount: 4, concatUseThumbs: true, concatThumbDuration: 5,
};

test("buildCloneBody: giữ mọi cấu hình, đặt tên mới", () => {
  const b = buildCloneBody(SRC, "Nguon_clone");
  assert.equal(b.name, "Nguon_clone");
  for (const k of CORE_KEYS) assert.deepEqual(b[k], SRC[k], k);
  assert.equal(b.opacity, 0.8);
  assert.deepEqual(b.keepColors, ["FBFF02", "22BDD6"]);
  assert.equal(b.dualFrameMainX, 10);
  assert.equal(b.aiTitle, true);
  assert.deepEqual(b.aiThumbSamples, SRC.params.aiThumbSamples);
  assert.equal(b.concatCount, 4);
});

test("buildCloneBody: KHÔNG mang theo GPM profile, proxy, link kênh, id, version", () => {
  const b = buildCloneBody(SRC, "x");
  for (const k of ["gpmProfileId", "proxy", "channelUrl", "id", "version"]) assert.ok(!(k in b), "không được có " + k);
});

test("buildCloneBody: sao chép SÂU — sửa bản sao không đụng kênh gốc", () => {
  const b = buildCloneBody(SRC, "x");
  b.keepColors.push("000000"); b.aiThumbSamples.length = 0;
  assert.deepEqual(SRC.params.keepColors, ["FBFF02", "22BDD6"]);
  assert.equal(SRC.params.aiThumbSamples.length, 1);
});

test("buildCloneBody: giữ số 0 và false (videosPerDay=0, enabled=false), bỏ qua trường thiếu/null", () => {
  const b = buildCloneBody({ name: "a", enabled: false, videosPerDay: 0, renderMode: "topTransparent", sourceHandle: null, params: null }, "a_clone");
  assert.equal(b.enabled, false);
  assert.equal(b.videosPerDay, 0);
  assert.ok(!("sourceHandle" in b));
  assert.deepEqual(Object.keys(buildCloneBody(null, "n")), ["name"]);
});

test("buildCloneBody: server nhận bản sao và lưu Y HỆT kênh gốc (so qua schema thật của license-server)", { skip: !fs.existsSync(SCHEMA) }, () => {
  const S = require(SCHEMA);
  const src = S.buildRecord(null, S.normalizeInput({
    name: "Nguon", enabled: true, uploadEnabled: false, videosPerDay: 3, renderMode: "dualFrame", videoSource: "local",
    sourceHandle: "@kenh", channelUrl: "https://www.youtube.com/channel/UC_X", postTimes: "06:00, 18:00",
    gpmProfileId: "GPM-AAAAAA-1", proxy: "socks5://203.0.113.9:1080", monetized: true, presetName: "preset1",
    opacity: 0.8, chromaColor: "D4F9D7", keepColors: "FBFF02, 22BDD6", cropHeight: 300, dualFrameMainX: 10, dualFrameMainWidth: 1280,
    dualFrameSmallRadius: 12, bgBlur: 20, effectBlend: "screen", personPos: "left",
    aiTitle: true, aiTitleRule: "viết ngắn", aiThumbRule: "nền sáng", aiThumbSamples: ["data:image/jpeg;base64,AAAA"],
  }, { requireName: true }).value);

  const body = buildCloneBody({ ...src, id: 1 }, "Nguon_clone");
  const n = S.normalizeInput(body, { requireName: true });
  assert.deepEqual(n.errors, []);
  const dst = S.buildRecord(null, n.value);

  for (const k of CORE_KEYS) assert.deepEqual(dst[k], src[k], "lõi " + k);
  assert.deepEqual(dst.params, src.params, "toàn bộ tham số render/AI");
  assert.equal(dst.name, "Nguon_clone");
  assert.equal(dst.gpmProfileId, "");
  assert.equal(dst.proxy, "");
  assert.equal(dst.channelUrl, "");
});
