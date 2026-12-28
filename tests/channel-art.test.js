// Ảnh đại diện + banner cho kênh mới: tìm trên Pexels/Pixabay, chọn không trùng, tải, cắt (sheet/channel-art.js).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { searchPhotos, pickPhoto, cropArgs, prepareChannelArt, AVATAR, BANNER } from "../sheet/channel-art.js";

const json = (body, ok = true, status = 200) => ({ ok, status, json: async () => body });
const image = () => ({ ok: true, status: 200, headers: { get: () => "image/jpeg" }, arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer });
const pexPhoto = (id, w = 4000, h = 3000) => ({ id, width: w, height: h, photographer: "An", src: { original: `https://img/pexels/${id}.jpg` } });

/** fetch giả: ghi lại URL đã gọi; Pexels trả danh sách ảnh, link ảnh trả 3 byte. */
function fakeFetch(calls, { pexels = [pexPhoto(1), pexPhoto(2)], pexelsStatus = 200, pixabay = [] } = {}) {
  return async (url, opts) => {
    const u = String(url); calls.push({ u, auth: opts && opts.headers && opts.headers.Authorization });
    if (u.startsWith("https://api.pexels.com/")) return pexelsStatus === 200 ? json({ photos: pexels }) : json({}, false, pexelsStatus);
    if (u.startsWith("https://pixabay.com/api/")) return json({ hits: pixabay });
    return image();
  };
}

test("searchPhotos: gửi khóa Pexels qua header, đúng hướng ảnh, không đưa ký tự lạ vào từ khóa", async () => {
  const calls = [];
  const r = await searchPhotos({ query: 'cute <cat>"', orientation: "square", keys: { pexels: "PEX-KEY" }, fetchFn: fakeFetch(calls) });
  assert.equal(r.photos.length, 2);
  assert.deepEqual(r.photos[0], { id: "pexels:1", url: "https://img/pexels/1.jpg", w: 4000, h: 3000, credit: "Ảnh của An trên Pexels" });
  const u = new URL(calls[0].u);
  assert.equal(u.searchParams.get("query"), "cute cat"); assert.equal(u.searchParams.get("orientation"), "square");
  assert.equal(calls[0].auth, "PEX-KEY");
  assert.equal(calls[0].u.includes("PEX-KEY"), false);
});

test("searchPhotos: một kho lỗi thì vẫn lấy kho kia và báo lỗi kho hỏng", async () => {
  const calls = [];
  const r = await searchPhotos({ query: "cat", orientation: "landscape", keys: { pexels: "bad", pixabay: "PIX" },
    fetchFn: fakeFetch(calls, { pexelsStatus: 401, pixabay: [{ id: 9, largeImageURL: "https://img/pix/9.jpg", imageWidth: 5000, imageHeight: 2500, user: "Bo" }] }) });
  assert.deepEqual(r.errors, ["Pexels: HTTP 401"]);
  assert.deepEqual(r.photos.map((p) => [p.id, p.w, p.h]), [["pixabay:9", 1280, 640]]);
  assert.equal(new URL(calls[1].u).searchParams.get("orientation"), "horizontal");
  assert.deepEqual((await searchPhotos({ query: "  ", keys: { pexels: "k" }, fetchFn: fakeFetch([]) })).photos, []);
});

test("pickPhoto: bỏ ảnh đã dùng, ưu tiên ảnh đủ lớn, hết ảnh lớn thì lấy ảnh nhỏ, hết ảnh thì null", () => {
  const list = [{ id: "a", url: "u", w: 500, h: 500 }, { id: "b", url: "u", w: 3000, h: 2000 }, { id: "c", url: "u", w: 4000, h: 3000 }];
  assert.equal(pickPhoto(list, { minW: 2560, minH: 1440, used: [], rng: () => 0 }).id, "b");
  assert.equal(pickPhoto(list, { minW: 2560, minH: 1440, used: ["b"], rng: () => 0.99 }).id, "c");
  assert.equal(pickPhoto(list, { minW: 2560, minH: 1440, used: ["b", "c"], rng: () => 0 }).id, "a");
  assert.equal(pickPhoto(list, { minW: 1, minH: 1, used: ["a", "b", "c"] }), null);
});

test("cropArgs: phủ kín khung rồi cắt giữa đúng cỡ YouTube", () => {
  assert.deepEqual([AVATAR, BANNER], [{ w: 800, h: 800 }, { w: 2560, h: 1440 }]);
  const a = cropArgs("in", "out.jpg", BANNER);
  assert.equal(a[a.indexOf("-vf") + 1], "scale=2560:1440:force_original_aspect_ratio=increase,crop=2560:1440");
  assert.equal(a.at(-1), "out.jpg");
});

test("prepareChannelArt: ra đủ avatar + banner, hai ảnh khác nhau, không trùng ảnh kênh khác, dọn file tạm", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "art-"));
  try {
    const calls = [], cropped = [];
    const r = await prepareChannelArt({
      query: "cute cat", dir, keys: { pexels: "k" }, used: ["pexels:1"], ffmpegPath: "ffmpeg",
      deps: { fetchFn: fakeFetch(calls, { pexels: [pexPhoto(1), pexPhoto(2), pexPhoto(3)] }), rng: () => 0, crop: async (src, out, size) => { cropped.push([path.basename(out), size.w, size.h, fs.existsSync(src)]); fs.writeFileSync(out, "jpg"); } },
    });
    assert.deepEqual(r.usedIds, ["pexels:2", "pexels:3"]);
    assert.deepEqual(cropped, [["avatar.jpg", 800, 800, true], ["banner.jpg", 2560, 1440, true]]);
    assert.deepEqual(fs.readdirSync(dir).sort(), ["avatar.jpg", "banner.jpg"]);
    assert.equal(r.avatar, path.join(dir, "avatar.jpg")); assert.equal(r.credits.length, 2);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("prepareChannelArt: không có khóa, hoặc không tìm được ảnh, thì báo lỗi rõ và không để lại file", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "art-"));
  try {
    await assert.rejects(prepareChannelArt({ query: "cat", dir, keys: {}, ffmpegPath: "x" }), /chưa có khóa Pexels hoặc Pixabay/);
    await assert.rejects(prepareChannelArt({ query: "cat", dir, keys: { pexels: "k" }, ffmpegPath: "x", deps: { fetchFn: fakeFetch([], { pexels: [] }) } }), /không tìm được ảnh đại diện cho "cat"/);
    assert.deepEqual(fs.readdirSync(dir), []);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
