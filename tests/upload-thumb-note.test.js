// Lên lịch được nhưng thiếu thumbnail: vẫn ✅ (không up lại), nhưng trạng thái + Telegram phải ghi rõ để thay tay.
import { test } from "node:test";
import assert from "node:assert/strict";
import { decideAction, ST } from "../sheet/resume-plan.js";
import { parseScheduledISO } from "../sheet/schedule-slots.js";
import { createUploadQueue } from "../sheet/upload-queue.js";
import { buildDigest } from "../sheet/telegram-notify.js";

function run(thumb, listFiles = () => []) {
  const writes = [];
  let digest = null;
  const q = createUploadQueue({
    connect: async () => ({ browser: { isConnected: () => true }, page: { isClosed: () => false } }),
    runUpload: async ({ onUploaded }) => { onUploaded(); return { ok: true, thumb }; },
    setUploadStatus: async (s, r, status) => writes.push(status),
    notifyDigest: async (b) => { digest = b; },
    now: () => new Date(2026, 11, 6, 8, 0),
    listFiles, sleepFn: async () => {}, idleCloseMs: 0, flushMs: 0,
  });
  return q.enqueue({ sheetName: "K", gpmHost: "h", profileId: "p", videoPath: "v.mp4", overlaysDir: "o", title: "t", postTimes: "10:00", rowIndex: 2, sourceUrl: "u" })
    .then(() => new Promise((r) => setTimeout(r, 20))).then(() => ({ last: writes.at(-1), digest }));
}

test("thumbnail lỗi -> ✅ kèm cảnh báo, vẫn tính là xong và vẫn đọc được giờ lịch", async () => {
  const { last, digest } = await run("failed");
  assert.match(last, /^✅ lên lịch 07\/12\/2026 10:00 · ⚠ chưa thay được thumbnail$/);
  assert.equal(parseScheduledISO(last), "2026-12-07T10:00:00");
  assert.equal(decideAction({ statusB: ST.DONE, statusC: last, outputExists: true }), "skip");
  assert.match(buildDigest(digest), /⚠ 1 thiếu thumbnail/);
});

test("không có file thumbnail -> ghi rõ", async () => {
  assert.match((await run("none")).last, /⚠ không có file thumbnail$/);
});

test("thumbnail ok / runUpload cũ không trả gì -> trạng thái như trước", async () => {
  assert.equal((await run("ok")).last, "✅ lên lịch 07/12/2026 10:00");
  assert.equal((await run(undefined)).last, "✅ lên lịch 07/12/2026 10:00");
});
