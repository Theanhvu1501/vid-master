import test from "node:test";
import assert from "node:assert/strict";
import { planInteractions, trySuggestionComment } from "../sheet/interactions.js";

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
