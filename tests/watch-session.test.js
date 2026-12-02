import test from "node:test";
import assert from "node:assert/strict";
import {
  normalizeWatchOptions,
  clampWatchDuration,
  planWatchSegments,
  interruptibleSleep,
  pickWatchSeconds,
  readVideoDuration,
  watchVideo,
} from "../sheet/watch-session.js";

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

// ---- thời lượng video & thời gian xem ----

test("readVideoDuration đọc được duration và trả 0 khi không có/lỗi", async () => {
  assert.equal(await readVideoDuration({ evaluate: async () => 42.5 }), 42.5);
  assert.equal(await readVideoDuration({ evaluate: async () => 0 }), 0);
  assert.equal(await readVideoDuration({ evaluate: async () => NaN }), 0);
  assert.equal(await readVideoDuration({ evaluate: async () => { throw new Error("hỏng"); } }), 0);
});

test("pickWatchSeconds: ngẫu nhiên trong [min, max] khi không biết thời lượng", () => {
  assert.equal(pickWatchSeconds(0, 10, 20, () => 0), 10);
  assert.equal(pickWatchSeconds(0, 10, 20, () => 0.999999), 20);
  assert.equal(pickWatchSeconds(NaN, 10, 20, () => 0), 10);
});

test("pickWatchSeconds: không vượt 90% thời lượng video", () => {
  // Video 60s -> tối đa 54s (nhưng vẫn nằm trong [min, max]).
  assert.equal(pickWatchSeconds(60, 10, 120, () => 0.999999), 54);
  // Video 600s -> không bị giới hạn, lấy max.
  assert.equal(pickWatchSeconds(600, 10, 120, () => 0.999999), 120);
  // Video quá ngắn -> xem tối thiểu (watchMinSec).
  assert.equal(pickWatchSeconds(5, 10, 120, () => 0.999999), 10);
});

// ---- watchVideo với trang giả lập (không cần Playwright thật) ----

/**
 * Trang giả lập tối giản cho watchVideo.
 * - `duration`: giá trị trả về cho `page.evaluate` (0 = không biết thời lượng).
 * - `links`: số "video gợi ý" (bấm được thì url đổi → openSuggestedVideo trả true).
 */
function stubPage({ duration = 0, links = 0 } = {}) {
  let currentUrl = "https://www.youtube.com/watch?v=stub";
  const state = { clicks: 0, goto: [] };

  const locator = () => {
    const node = {
      first: () => node,
      nth: () => node,
      waitFor: async () => {},
      count: async () => links,
      isVisible: async () => false,
      boundingBox: async () => null,
      scrollIntoViewIfNeeded: async () => {},
      click: async () => { state.clicks++; currentUrl = "https://www.youtube.com/watch?v=next"; },
    };
    return node;
  };

  return {
    state,
    goto: async (u) => { state.goto.push(u); currentUrl = u; },
    waitForSelector: async () => {},
    waitForLoadState: async () => {},
    evaluate: async () => duration,
    locator,
    mouse: { move: async () => {}, click: async () => {} },
    keyboard: { press: async () => {} },
    url: () => currentUrl,
  };
}

test("watchVideo: thời gian xem bị giới hạn theo thời lượng video", async () => {
  const sleeps = [];
  const sleep = async (ms) => { sleeps.push(ms); };
  const page = stubPage({ duration: 10 });

  const res = await watchVideo(page, {
    watchMinSec: 1,
    watchMaxSec: 30,
    skipAds: false,
    seekChance: 0,
    suggestedChance: 0,
    sleep,
  }, () => 0.999999);

  assert.deepEqual(res, { suggestedClicked: false });
  // Thứ tự lần ngủ trong watchVideo: chờ trang → chờ video chạy → di chuyển chuột →
  // đọc mô tả → xem bình luận → cuộn lên → [các đoạn xem] → cuộn lại.
  const segs = sleeps.slice(6, 10);
  assert.equal(sleeps.length, 11);
  assert.equal(segs.reduce((a, b) => a + b, 0), 9000); // 90% của 10s
});

test("watchVideo: không biết thời lượng thì xem trong khoảng [min, max]", async () => {
  const sleeps = [];
  const sleep = async (ms) => { sleeps.push(ms); };
  const page = stubPage({ duration: 0 });

  await watchVideo(page, {
    watchMinSec: 1,
    watchMaxSec: 30,
    skipAds: false,
    seekChance: 0,
    suggestedChance: 0,
    sleep,
  }, () => 0.999999);

  const segs = sleeps.slice(6, 10);
  assert.equal(sleeps.length, 11);
  assert.equal(segs.reduce((a, b) => a + b, 0), 30000); // không bị giới hạn
});

test("watchVideo: bấm được video gợi ý thì trả suggestedClicked = true", async () => {
  const sleeps = [];
  const sleep = async (ms) => { sleeps.push(ms); };
  const page = stubPage({ duration: 0, links: 1 });

  const res = await watchVideo(page, {
    watchMinSec: 1,
    watchMaxSec: 30,
    skipAds: false,
    seekChance: 0,
    suggestedChance: 1,
    sleep,
  }, () => 0.999999);

  assert.deepEqual(res, { suggestedClicked: true });
  assert.ok(page.state.clicks >= 1);
});
