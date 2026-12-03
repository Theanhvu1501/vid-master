import test from "node:test";
import assert from "node:assert/strict";
import { planInteractions, trySuggestionComment, likeVideo } from "../sheet/interactions.js";

test("không bao giờ like và dislike cùng lúc", () => {
  for (let i = 0; i < 100; i++) {
    const p = planInteractions({ likeRate: 1, dislikeRate: 1, commentRate: 0, maxLikes: 9, maxComments: 9, state: {} }, () => 0.5);
    assert.equal(p.like !== p.dislike, true);
  }
});

test("tôn trọng maxLikes/maxComments", () => {
  const p = planInteractions({ likeRate: 1, dislikeRate: 0, commentRate: 1, maxLikes: 1, maxComments: 1, state: { likes: 1, comments: 1 } }, () => 0);
  assert.deepEqual(p, { like: false, dislike: false, comment: false });
});

test("tôn trọng ngân sách ngày còn lại", () => {
  const p = planInteractions({ likeRate: 1, dislikeRate: 0, commentRate: 1, maxLikes: 9, maxComments: 9, remainingLikesToday: 0, remainingCommentsToday: 0, state: {} }, () => 0);
  assert.deepEqual(p, { like: false, dislike: false, comment: false });
});

test("adapter comment tắt thì bỏ qua an toàn", async () => {
  const r = await trySuggestionComment({}, { enabled: false }, () => 0);
  assert.equal(r.ok, false);
  assert.match(r.message, /tắt/i);
});

function fakeButton(pressed, nextPressed = pressed) {
  let p = pressed;
  return {
    clicks: 0,
    async getAttribute(name) { return name === "aria-pressed" ? String(p) : null; },
    async click() { this.clicks++; p = nextPressed; },
  };
}
const fakePage = (btn) => ({ async $() { return btn; } });
const noSleep = async () => {};

test("likeVideo: đã like sẵn thì không click, trả already", async () => {
  const btn = fakeButton(true);
  const r = await likeVideo(fakePage(btn), () => 0, noSleep);
  assert.equal(r.ok, true); assert.equal(r.already, true); assert.equal(btn.clicks, 0);
});

test("likeVideo: click thành công, aria-pressed bật true", async () => {
  const btn = fakeButton(false, true);
  const r = await likeVideo(fakePage(btn), () => 0, noSleep);
  assert.equal(r.ok, true); assert.equal(btn.clicks, 1);
});

test("likeVideo: click nhưng aria-pressed vẫn false -> lỗi rõ lý do", async () => {
  const btn = fakeButton(false, false);
  const r = await likeVideo(fakePage(btn), () => 0, noSleep);
  assert.equal(r.ok, false); assert.match(r.message, /không bật/); assert.equal(btn.clicks, 1);
});

test("likeVideo: không tìm thấy nút -> lỗi, không ném", async () => {
  const r = await likeVideo(fakePage(null), () => 0, noSleep);
  assert.equal(r.ok, false); assert.match(r.message, /không tìm thấy/);
});

test("likeVideo: tìm lại nút mới sau khi YouTube render lại", async () => {
  let pressed = false, clicks = 0, queries = 0;
  const oldBtn = {
    async getAttribute() { return "false"; },
    async click() { clicks++; pressed = true; },
  };
  const newBtn = {
    async getAttribute() { return pressed ? "true" : "false"; },
    async click() {},
  };
  const page = { async $() { queries++; return queries === 1 ? oldBtn : newBtn; } };
  const r = await likeVideo(page, () => 0, noSleep);
  assert.equal(r.ok, true);
  assert.equal(clicks, 1);
  assert.ok(queries >= 2, "phải query lại nút sau click");
});
