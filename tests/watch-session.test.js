import test from "node:test";
import assert from "node:assert/strict";
import { normalizeWatchOptions, clampWatchDuration, planWatchSegments, interruptibleSleep } from "../sheet/watch-session.js";

test("normalizeWatchOptions clamp và mặc định", () => {
  const o = normalizeWatchOptions({ watchMinSec: 10, watchMaxSec: 5, seekChance: 2 });
  assert.equal(o.watchMinSec, 10);
  assert.equal(o.watchMaxSec, 10);
  assert.equal(o.seekChance, 1);
});

test("clampWatchDuration không vượt 90% video", () => {
  assert.equal(clampWatchDuration(60, 45, 120), 54);
  assert.equal(clampWatchDuration(600, 45, 120), 120);
});

test("planWatchSegments chia tổng thời gian thành 2..4 đoạn", () => {
  const segs = planWatchSegments(10000, () => 0);
  assert.equal(segs.length, 2);
  assert.equal(segs.reduce((a, b) => a + b, 0), 10000);
});

test("interruptibleSleep dừng khi signal aborted", async () => {
  const ac = new AbortController();
  ac.abort();
  await assert.rejects(() => interruptibleSleep(10000, ac.signal), /Abort/);
});

test("normalizeWatchOptions: suggestedChance: 0 giữ nguyên 0 (không bị default đè)", () => {
  const o = normalizeWatchOptions({ suggestedChance: 0 });
  assert.equal(o.suggestedChance, 0);
});

test("normalizeWatchOptions giữ lại url khi truyền vào", () => {
  const o = normalizeWatchOptions({ url: "https://www.youtube.com/watch?v=abc" });
  assert.equal(o.url, "https://www.youtube.com/watch?v=abc");
});
