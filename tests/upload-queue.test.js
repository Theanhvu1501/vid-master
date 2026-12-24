import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { prepareJob, createUploadQueue } from "../sheet/upload-queue.js";
import { ST } from "../sheet/resume-plan.js";

const NOW = new Date(2026, 6, 8, 15, 0, 0); // 2026-07-08 15:00

test("prepareJob: lấy thumb trong overlays theo title + cấp slot ngày mai", () => {
  const r = prepareJob({
    videoPath: "/ch/output/Câu Chuyện.mp4",
    overlaysDir: "/ch/overlays",
    postTimes: "8:00, 18:00",
    usedSlots: [],
    now: NOW,
    listFiles: () => ["Câu Chuyện.mp4", "Câu Chuyện.jpg", "Khác.jpg"],
  });
  // path.join chứ không hardcode "/": prepareJob dựng đường dẫn bằng path.join nên trên
  // Windows nó trả "\\". Test cũ hardcode "/" nên đỏ trên Windows dù code đúng.
  assert.equal(r.thumbnailPath, path.join("/ch/overlays", "Câu Chuyện.jpg"));
  assert.equal(r.scheduleISO, "2026-07-09T08:00:00");
});

test("prepareJob: không có thumb khớp -> thumbnailPath null", () => {
  const r = prepareJob({
    videoPath: "/ch/output/A.mp4",
    overlaysDir: "/ch/overlays",
    postTimes: "8:00",
    usedSlots: [],
    now: NOW,
    listFiles: () => ["B.jpg"],
  });
  assert.equal(r.thumbnailPath, null);
  assert.equal(r.scheduleISO, "2026-07-09T08:00:00");
});

test("prepareJob: hết slot -> scheduleISO null", () => {
  const r = prepareJob({
    videoPath: "/ch/output/A.mp4",
    overlaysDir: "/ch/overlays",
    postTimes: "8:00",
    usedSlots: ["2026-07-09T08:00:00"],
    now: NOW,
    listFiles: () => ["A.jpg"],
  });
  assert.equal(r.scheduleISO, null);
});

const emptyUploads = async () => ({ scheduledUrls: new Set(), usedSlots: [] });

test("queue: chạy tuần tự, 2 video cùng kênh vào 2 slot khác nhau (cache tích luỹ)", async () => {
  const calls = [];
  const q = createUploadQueue({
    readChannelUploads: emptyUploads,
    connect: async () => ({ page: {} }),
    runUpload: async ({ title, scheduleISO }) => { calls.push({ title, scheduleISO }); },
    now: () => NOW,
    listFiles: () => ["v1.jpg", "v2.jpg"],
  });

  q.enqueue({ sheetName: "K", gpmHost: "h", profileId: "p", videoPath: "/o/v1.mp4", overlaysDir: "/ov", title: "v1", postTimes: "8:00, 18:00", sourceUrl: "http://u/1" });
  q.enqueue({ sheetName: "K", gpmHost: "h", profileId: "p", videoPath: "/o/v2.mp4", overlaysDir: "/ov", title: "v2", postTimes: "8:00, 18:00", sourceUrl: "http://u/2" });
  await q.drain();

  assert.deepEqual(calls, [
    { title: "v1", scheduleISO: "2026-07-09T08:00:00" },
    { title: "v2", scheduleISO: "2026-07-09T18:00:00" },
  ]);
});

test("queue: giờ lặp -> 3 video cùng kênh vào CÙNG một giờ", async () => {
  const calls = [];
  const q = createUploadQueue({
    readChannelUploads: emptyUploads,
    connect: async () => ({ page: {} }),
    runUpload: async ({ title, scheduleISO }) => { calls.push({ title, scheduleISO }); },
    now: () => NOW,
    listFiles: () => [],
  });

  for (const n of [1, 2, 3]) {
    q.enqueue({
      sheetName: "K", gpmHost: "h", profileId: "p", videoPath: `/o/v${n}.mp4`,
      overlaysDir: "/ov", title: `v${n}`, postTimes: "8:00, 8:00, 8:00", sourceUrl: `http://u/${n}`,
    });
  }
  await q.drain();

  assert.deepEqual(calls, [
    { title: "v1", scheduleISO: "2026-07-09T08:00:00" },
    { title: "v2", scheduleISO: "2026-07-09T08:00:00" },
    { title: "v3", scheduleISO: "2026-07-09T08:00:00" },
  ]);
});

test("queue: giờ lặp — video thứ 4 vượt số lượt khai báo thì chờ", async () => {
  const statuses = [];
  const q = createUploadQueue({
    readChannelUploads: async () => ({
      scheduledUrls: new Set(),
      usedSlots: ["2026-07-09T08:00:00", "2026-07-09T08:00:00", "2026-07-09T08:00:00"],
    }),
    connect: async () => ({ page: {} }),
    runUpload: async () => {},
    now: () => NOW, listFiles: () => [], flushMs: 5000,
    setUploadStatus: async (ch, row, st) => { statuses.push(st); },
  });
  await q.enqueue({
    sheetName: "K", gpmHost: "h", profileId: "p", videoPath: "/o/v4.mp4",
    overlaysDir: "/ov", title: "v4", postTimes: "8:00, 8:00, 8:00", rowIndex: 5, sourceUrl: "http://u/4",
  });
  await q.drain();
  assert.equal(statuses.at(-1), `${ST.WAIT_UPLOAD} hết slot ngày mai`);
});

test("queue: URL đã lên lịch trên Sheet thì bỏ qua (tránh trùng)", async () => {
  let ran = false;
  const q = createUploadQueue({
    readChannelUploads: async () => ({ scheduledUrls: new Set(["http://u/1"]), usedSlots: ["2026-07-09T08:00:00"] }),
    connect: async () => ({ page: {} }),
    runUpload: async () => { ran = true; },
    now: () => NOW,
    listFiles: () => [],
  });
  await q.enqueue({ sheetName: "K", gpmHost: "h", profileId: "p", videoPath: "/o/v1.mp4", overlaysDir: "/ov", title: "v1", postTimes: "8:00", sourceUrl: "http://u/1" });
  assert.equal(ran, false);
});

test("queue: retry khi lỗi TRƯỚC upload rồi thành công", async () => {
  const statuses = [];
  let attempts = 0;
  const q = createUploadQueue({
    readChannelUploads: emptyUploads,
    connect: async () => ({ page: {} }),
    runUpload: async ({ onUploaded }) => {
      attempts++;
      if (attempts === 1) throw new Error("lỗi tạm");
      onUploaded();
    },
    now: () => NOW, listFiles: () => ["v1.jpg"],
    retries: 3, retryDelayMs: 1, sleepFn: () => Promise.resolve(),
    setUploadStatus: async (ch, row, st) => { statuses.push(st); },
  });
  await q.enqueue({ sheetName: "K", gpmHost: "h", profileId: "p", videoPath: "/o/v1.mp4", overlaysDir: "/ov", title: "v1", postTimes: "8:00", rowIndex: 2, sourceUrl: "http://u/1" });
  await q.drain();
  assert.equal(attempts, 2);
  assert.ok(statuses.some((s) => /lên lịch/.test(s)));
});

test("queue: KHÔNG retry sau khi đã bắt đầu upload (tránh trùng)", async () => {
  const statuses = [];
  let attempts = 0;
  const q = createUploadQueue({
    readChannelUploads: emptyUploads,
    connect: async () => ({ page: {} }),
    runUpload: async ({ onUploaded }) => { attempts++; onUploaded(); throw new Error("lỗi sau upload"); },
    now: () => NOW, listFiles: () => [], retries: 3, sleepFn: () => Promise.resolve(),
    setUploadStatus: async (ch, row, st) => { statuses.push(st); },
  });
  await q.enqueue({ sheetName: "K", gpmHost: "h", profileId: "p", videoPath: "/o/v1.mp4", overlaysDir: "/ov", title: "v1", postTimes: "8:00", rowIndex: 2, sourceUrl: "http://u/1" });
  await q.drain();
  assert.equal(attempts, 1);
  assert.ok(statuses.some((s) => s.startsWith("❌")));
  assert.ok(!statuses.some((s) => /lên lịch/.test(s)));
});

// ---- Lỗi TRƯỚC khi upload bắt đầu: phải ghi ⏸ vào cột C để lượt sau làm lại ----

// Hàng đợi tối giản chỉ để soi cột C được ghi gì.
function statusQueue(over = {}) {
  const statuses = [];
  const logs = [];
  const q = createUploadQueue({
    readChannelUploads: emptyUploads,
    connect: async () => ({ page: {} }),
    runUpload: async () => {},
    now: () => NOW, listFiles: () => ["v1.jpg"],
    retries: 1, sleepFn: () => Promise.resolve(), flushMs: 5000,
    setUploadStatus: async (ch, row, st) => { statuses.push(st); },
    log: (m) => logs.push(m),
    ...over,
  });
  const run = () => q.enqueue({
    sheetName: "K", gpmHost: "h", profileId: "p", videoPath: "/o/v1.mp4",
    overlaysDir: "/ov", title: "v1", postTimes: "8:00", rowIndex: 2, sourceUrl: "http://u/1",
  });
  return { q, run, statuses, logs };
}

test("chưa mở GPM (connect ném lỗi) -> cột C thành ⏸, không kẹt ở ⏳", async () => {
  const { q, run, statuses, logs } = statusQueue({
    connect: async () => { throw new Error("fetch failed"); },
  });
  await run();
  await q.drain();

  assert.equal(statuses.at(-1), `${ST.WAIT_UPLOAD} fetch failed`);
  assert.ok(!statuses.at(-1).startsWith("⏳"), "không được để cột C kẹt ở '⏳ đang upload'");
  assert.ok(logs.some((m) => /fetch failed/.test(m)));
});

test("đọc Sheet lỗi trước cả khi chuẩn bị job -> cột C thành ⏸", async () => {
  const { q, run, statuses } = statusQueue({
    readChannelUploads: async () => { throw new Error("Sheets 503"); },
  });
  await run();
  await q.drain();
  assert.equal(statuses.at(-1), `${ST.WAIT_UPLOAD} Sheets 503`);
});

test("hết slot ngày mai -> cột C thành ⏸ để lượt sau lấy slot mới", async () => {
  const { q, run, statuses } = statusQueue({
    readChannelUploads: async () => ({ scheduledUrls: new Set(), usedSlots: ["2026-07-09T08:00:00"] }),
  });
  await run();
  await q.drain();
  assert.equal(statuses.at(-1), `${ST.WAIT_UPLOAD} hết slot ngày mai`);
});

test("lỗi SAU khi upload đã bắt đầu vẫn là ❌ (tính lượt, không thử lại vô hạn)", async () => {
  const { q, run, statuses } = statusQueue({
    runUpload: async ({ onUploaded }) => { onUploaded(); throw new Error("YouTube đơ"); },
  });
  await run();
  await q.drain();
  assert.ok(statuses.at(-1).startsWith("❌"), `cột C = ${statuses.at(-1)}`);
});

test("lỗi trước upload vẫn vào digest và không làm sập hàng đợi", async () => {
  let digest = null;
  const { q, run } = statusQueue({
    connect: async () => { throw new Error("GPM chưa chạy"); },
    flushMs: 5, notifyDigest: async (batch) => { digest = batch; },
  });
  await run();
  await q.drain();
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(digest?.length, 1);
  assert.equal(digest[0].ok, false);
});

// ---- Đóng trình duyệt GPM khi hàng đợi rảnh ----

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const job = (n) => ({
  sheetName: "K", gpmHost: "h", profileId: "p", videoPath: `/o/v${n}.mp4`,
  overlaysDir: "/ov", title: `v${n}`, postTimes: "8:00, 18:00", sourceUrl: `http://u/${n}`,
});

// Hàng đợi với connect/closeConn ghi sự kiện; idleCloseMs nhỏ để test nhanh.
function idleQueue(over = {}) {
  const events = [];
  const logs = [];
  const q = createUploadQueue({
    readChannelUploads: emptyUploads,
    connect: async () => { events.push("connect"); return { page: {}, browser: {} }; },
    closeConn: async (gpmHost, profileId) => { events.push(`close ${gpmHost}/${profileId}`); },
    runUpload: async () => {},
    now: () => NOW, listFiles: () => [],
    idleCloseMs: 5, flushMs: 1000, sleepFn: () => Promise.resolve(),
    log: (m) => logs.push(m),
    ...over,
  });
  return { q, events, logs };
}

test("idle close: rảnh quá hạn -> đóng trình duyệt, job sau mở lại", async () => {
  const { q, events } = idleQueue();
  await q.enqueue(job(1));
  await q.drain();
  await sleep(40);
  assert.deepEqual(events, ["connect", "close h/p"]);

  await q.enqueue(job(2));
  await q.drain();
  assert.deepEqual(events, ["connect", "close h/p", "connect"]); // conns đã xoá -> mở lại được
});

test("idle close: job mới trước hạn -> tái dùng trình duyệt, chỉ đóng sau khi xong hết", async () => {
  const { q, events } = idleQueue({ idleCloseMs: 60 });
  await q.enqueue(job(1));
  await q.drain();
  await sleep(5); // ngắn hơn idleCloseMs -> hẹn giờ bị huỷ
  await q.enqueue(job(2));
  await q.drain();
  assert.deepEqual(events, ["connect"]); // chưa đóng, và KHÔNG connect lần hai

  await sleep(120);
  assert.deepEqual(events, ["connect", "close h/p"]);
});

test("idle close: lượt chạy đang diễn ra (runActive) thì không đóng", async () => {
  const { q, events } = idleQueue();
  q.beginRun();
  await q.enqueue(job(1));
  await q.drain();
  await sleep(40);
  assert.deepEqual(events, ["connect"]); // pending=0 nhưng runActive -> giữ nguyên

  q.endRun();
  await sleep(40);
  assert.deepEqual(events, ["connect", "close h/p"]);
});

test("idle close: idleCloseMs=0 -> không bao giờ đóng", async () => {
  const { q, events } = idleQueue({ idleCloseMs: 0 });
  await q.enqueue(job(1));
  await q.drain();
  await sleep(40);
  assert.deepEqual(events, ["connect"]);
});

test("idle close: closeConn ném lỗi -> ghi log, hàng đợi vẫn sống", async () => {
  const { q, events, logs } = idleQueue({
    closeConn: async () => { events.push("close"); throw new Error("GPM tắt rồi"); },
  });
  await q.enqueue(job(1));
  await q.drain();
  await sleep(40);
  assert.ok(logs.some((m) => /Đóng profile p thất bại: GPM tắt rồi/.test(m)));

  await q.enqueue(job(2)); // vẫn kết nối lại được
  await q.drain();
  assert.deepEqual(events, ["connect", "close", "connect"]);
});

test("idle close: job tới giữa lúc đang đóng -> chờ đóng xong rồi mới mở lại", async () => {
  let resolveClose;
  const { q, events } = idleQueue({
    closeConn: async () => {
      events.push("close-start");
      await new Promise((r) => { resolveClose = r; });
      events.push("close-end");
    },
  });
  await q.enqueue(job(1));
  await q.drain();
  await sleep(30);
  assert.deepEqual(events, ["connect", "close-start"]); // đang kẹt trong closeConn

  const p = q.enqueue(job(2));
  await sleep(30);
  assert.deepEqual(events, ["connect", "close-start"]); // KHÔNG được mở lại giữa chừng

  resolveClose();
  await p;
  await q.drain();
  assert.deepEqual(events, ["connect", "close-start", "close-end", "connect"]);
});

test("queue: gửi digest khi rảnh + ghi trạng thái vào Sheet", async () => {
  const statuses = [];
  let digest = null;
  const q = createUploadQueue({
    readChannelUploads: emptyUploads,
    connect: async () => ({ page: {} }),
    runUpload: async ({ onStep }) => { await onStep("b2: upload xong"); },
    now: () => NOW, listFiles: () => ["v1.jpg"],
    flushMs: 5, sleepFn: () => Promise.resolve(),
    setUploadStatus: async (ch, row, st) => { statuses.push([ch, row, st]); },
    notifyDigest: async (batch) => { digest = batch; },
  });
  await q.enqueue({ sheetName: "K", gpmHost: "h", profileId: "p", videoPath: "/o/v1.mp4", overlaysDir: "/ov", title: "v1", postTimes: "8:00", rowIndex: 5, sourceUrl: "http://u/1" });
  await q.drain();
  await new Promise((r) => setTimeout(r, 40)); // đợi flush timer
  assert.ok(digest && digest.length === 1 && digest[0].ok === true);
  assert.ok(statuses.some((s) => s[2] === "⏳ đang upload"));
  assert.ok(statuses.some((s) => /lên lịch/.test(s[2])));
  assert.ok(statuses.every((s) => s[1] === 5));
});

// ─── Tin báo theo từng kênh (ảnh + kết quả trong cùng một tin) ────────────────

// Helper: hàng đợi tối giản có bật khâu chụp ảnh + báo theo kênh.
function reportQueue(over = {}) {
  const logs = [];
  const sent = [];      // [{ sheetName, results, image }]
  const captured = [];  // page đã được chụp
  const closed = [];
  let connects = 0;
  const q = createUploadQueue({
    readChannelUploads: emptyUploads,
    connect: async () => { connects++; return { page: {} }; },
    closeConn: async (host, id) => { closed.push(id); },
    runUpload: async () => {},
    now: () => NOW,
    listFiles: () => ["v1.jpg", "v2.jpg"],
    log: (m) => logs.push(m),
    notifyDigest: async () => {},
    notifyChannel: async (sheetName, results, image) => { sent.push({ sheetName, results, image }); },
    capture: async (page) => { captured.push(page); return Buffer.from("PNG"); },
    flushMs: 1,
    ...over,
  });
  return { q, logs, sent, captured, closed, connects: () => connects };
}

const jobOf = (sheetName, profileId, n) => ({
  sheetName, gpmHost: "h", profileId,
  videoPath: `/o/v${n}.mp4`, overlaysDir: "/ov", title: `v${n}`,
  postTimes: "8:00, 18:00", sourceUrl: `http://u/${sheetName}/${n}`,
});

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test("report: mỗi kênh xong -> 1 tin, mang đúng kết quả của kênh đó", async () => {
  const { q, sent } = reportQueue();
  q.enqueue(jobOf("KenhA", "p1", 1));
  q.enqueue(jobOf("KenhA", "p1", 2));
  q.endChannel("KenhA");
  q.enqueue(jobOf("KenhB", "p2", 1));
  q.endChannel("KenhB");
  await q.drain();

  assert.equal(sent.length, 2, "2 kênh -> 2 tin");
  const a = sent.find((s) => s.sheetName === "KenhA");
  const b = sent.find((s) => s.sheetName === "KenhB");
  assert.equal(a.results.length, 2);
  assert.ok(a.results.every((r) => r.sheetName === "KenhA"), "không lẫn kết quả kênh khác");
  assert.equal(b.results.length, 1);
  assert.equal(a.image.toString(), "PNG");
});

test("report: kênh không có video mới -> không gửi tin, không chụp", async () => {
  const { q, sent, captured } = reportQueue({
    readChannelUploads: async () => ({ scheduledUrls: new Set(["http://u/KenhA/1"]), usedSlots: [] }),
  });
  q.enqueue(jobOf("KenhA", "p1", 1)); // Sheet báo đã lên lịch -> bỏ qua, không có kết quả
  q.endChannel("KenhA");
  await q.drain();

  assert.deepEqual(sent, []);
  assert.deepEqual(captured, [], "không tốn ~20s chụp cho kênh chẳng có gì báo");
});

test("report: gửi đúng 1 lần dù endChannel tới trước hay sau khi job xong", async () => {
  const early = reportQueue();
  early.q.enqueue(jobOf("KenhA", "p1", 1));
  early.q.endChannel("KenhA"); // job chưa chạy xong
  await early.q.drain();
  assert.equal(early.sent.length, 1);

  const late = reportQueue();
  await late.q.enqueue(jobOf("KenhA", "p1", 1));
  await late.q.drain();
  late.q.endChannel("KenhA"); // job đã xong hẳn
  await late.q.drain();
  assert.equal(late.sent.length, 1);
});

test("report: digest tổng đi SAU mọi tin từng kênh và nhận đủ kết quả", async () => {
  const order = [];
  const { q } = reportQueue({
    capture: async () => { await wait(30); return Buffer.from("PNG"); },
    notifyChannel: async (sheetName) => { order.push(`ch:${sheetName}`); },
    notifyDigest: async (batch) => { order.push(`digest:${batch.length}`); },
  });
  q.enqueue(jobOf("KenhA", "p1", 1));
  q.endChannel("KenhA");
  q.enqueue(jobOf("KenhB", "p2", 1));
  q.endChannel("KenhB");
  await q.drain();
  await wait(120);

  assert.equal(order.at(-1), "digest:2", "digest phải là tin cuối và đủ 2 kết quả");
  assert.deepEqual(order.slice(0, 2).sort(), ["ch:KenhA", "ch:KenhB"]);
});

test("report: chụp lỗi -> vẫn gửi tin, image null", async () => {
  const { q, sent, logs } = reportQueue({
    capture: async () => { throw new Error("page chết"); },
  });
  q.enqueue(jobOf("KenhA", "p1", 1));
  q.endChannel("KenhA");
  await q.drain();

  assert.equal(sent.length, 1);
  assert.equal(sent[0].image, null, "mất ảnh không được làm mất kết quả");
  assert.ok(logs.some((m) => /chụp trang Nội dung lỗi: page chết/.test(m)));
});

// Đường phòng thủ: tới lúc báo mà `conns` không còn entry của profile (lượt đóng
// đang bay đã xoá conns, hoặc trình duyệt đã bị đóng). flushMs lớn để digest chưa
// kịp splice `results` — đúng như khi chạy thật, lúc đó runActive vẫn đang bật.
test("report: trình duyệt đã đóng -> gửi tin không ảnh, KHÔNG mở lại profile", async () => {
  const { q, sent, logs, connects } = reportQueue({ idleCloseMs: 1, flushMs: 5000 });
  await q.enqueue(jobOf("KenhA", "p1", 1));
  await q.drain();
  await wait(40);          // hết hạn rảnh -> đóng trình duyệt
  q.endChannel("KenhA");
  await q.drain();

  assert.equal(sent.length, 1);
  assert.equal(sent[0].image, null);
  assert.equal(connects(), 1, "KHÔNG được mở lại profile GPM chỉ để chụp");
  assert.ok(logs.some((m) => /trình duyệt GPM đã đóng/.test(m)));
});

test("report: tắt công tắc ảnh (notifyChannel null) -> không chụp, digest vẫn gửi", async () => {
  let digests = 0;
  const { q, captured } = reportQueue({
    notifyChannel: null,
    notifyDigest: async () => { digests++; },
  });
  q.enqueue(jobOf("KenhA", "p1", 1));
  q.endChannel("KenhA");
  await q.drain();
  await wait(40);

  assert.deepEqual(captured, []);
  assert.equal(digests, 1);
});

test("report: notifyChannel ném lỗi thì hàng đợi không sập", async () => {
  const { q, logs } = reportQueue({
    notifyChannel: async () => { throw new Error("mạng die"); },
  });
  q.enqueue(jobOf("KenhA", "p1", 1));
  q.endChannel("KenhA");
  await q.drain();

  assert.ok(logs.some((m) => /lỗi gửi Telegram: mạng die/.test(m)));
  await q.enqueue(jobOf("KenhA", "p1", 2)); // vẫn nhận job mới bình thường
});

test("report: hẹn giờ đóng trình duyệt bị huỷ trong lúc đang chụp", async () => {
  let release;
  const held = new Promise((r) => { release = r; });
  const { q, closed } = reportQueue({
    idleCloseMs: 5,
    capture: async () => { await held; return Buffer.from("PNG"); },
  });
  q.enqueue(jobOf("KenhA", "p1", 1));
  q.endChannel("KenhA");
  await wait(60);

  assert.deepEqual(closed, [], "đang chụp thì tuyệt đối không được đóng trình duyệt");
  release();
  await q.drain();
  await wait(60);
  assert.deepEqual(closed, ["p1"], "chụp xong mới hẹn lại giờ đóng");
});

// ─── hasPending: biết URL nào đang trong hàng đợi (chặn enqueue trùng khi đăng lại) ──

test("queue: hasPending đúng theo kênh + url, tắt sau khi job xong", async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const { q } = idleQueue({ runUpload: async () => { await gate; } });

  q.enqueue(job(1));
  assert.equal(q.hasPending("K", "http://u/1"), true);
  assert.equal(q.hasPending("K", "http://u/2"), false);
  assert.equal(q.hasPending("Kênh khác", "http://u/1"), false);

  release();
  await q.drain();
  assert.equal(q.hasPending("K", "http://u/1"), false);
});

// ---------------- tổng kết từng kênh (channel-summary) ----------------
function summaryQueue(over = {}) {
  const events = [];
  const failNow = new Set(over.failTitles || []);
  const q = createUploadQueue({
    readChannelUploads: emptyUploads,
    connect: async () => ({ page: {} }),
    closeConn: async () => {},
    runUpload: async (o) => { o.onUploaded?.(); if (failNow.has(o.title)) throw new Error("YouTube đơ"); }, // ném SAU onUploaded = lỗi upload thật (không thử lại)
    now: () => NOW, listFiles: () => ["v1.jpg"], log: () => {}, retries: 1, retryDelayMs: 0,
    emit: (e) => events.push(e), notifyDigest: async () => {}, notifyChannel: null,
    capture: async () => Buffer.from("PNG"), flushMs: 1, ...over,
  });
  return { q, events, summaries: () => events.filter((e) => e.type === "channel-summary") };
}

test("channel-summary: mỗi kênh đúng MỘT sự kiện, đếm đúng thành công / lỗi upload, kể cả khi tắt tin Telegram có ảnh", async () => {
  const { q, summaries } = summaryQueue({ failTitles: ["v3"] });
  const three = (n) => ({ ...jobOf("KenhA", "p1", n), postTimes: "8:00, 12:00, 18:00" }); // đủ 3 slot: video thứ 3 phải tới bước upload rồi mới lỗi
  q.enqueue(three(1));
  q.enqueue(three(2));
  q.enqueue(three(3)); // lỗi upload
  q.endChannel("KenhA");
  q.enqueue(jobOf("KenhB", "p2", 1));
  q.endChannel("KenhB");
  await q.drain();

  const s = summaries();
  assert.equal(s.length, 2, "hai kênh -> hai sự kiện, không phải ba video");
  const a = s.find((x) => x.channel === "KenhA"), b = s.find((x) => x.channel === "KenhB");
  // v3 lỗi SAU khi đã nạp file -> bản nháp đã có trên YouTube: đếm riêng "đã up, chưa xong", không vào lỗi upload
  assert.deepEqual([a.ok, a.uploadErr, a.draft, a.waiting, a.failed], [2, 0, 1, 0, 0]);
  assert.deepEqual([b.ok, b.uploadErr, b.draft, b.waiting, b.failed], [1, 0, 0, 0, 0]);
});

test("channel-summary: chỉ phát SAU khi video cuối của kênh upload xong (endChannel tới trước hay sau đều đúng một lần)", async () => {
  const early = summaryQueue();
  early.q.enqueue(jobOf("KenhA", "p1", 1));
  early.q.endChannel("KenhA"); // job chưa chạy xong
  assert.equal(early.summaries().length, 0, "còn video đang upload thì chưa tổng kết");
  await early.q.drain();
  assert.equal(early.summaries().length, 1);

  const late = summaryQueue();
  await late.q.enqueue(jobOf("KenhA", "p1", 1));
  late.q.endChannel("KenhA"); // job đã xong hẳn
  late.q.endChannel("KenhA"); // gọi lặp không được báo lần hai
  await late.q.drain();
  assert.equal(late.summaries().length, 1);
});

test("channel-summary: lỗi tải/render do runner báo qua endChannel được đếm riêng; kênh chỉ có lỗi vẫn được báo", async () => {
  const { q, summaries } = summaryQueue();
  q.endChannel("KenhA", { failed: 3 }); // không video nào tới được bước upload
  await q.drain();
  const s = summaries();
  assert.equal(s.length, 1);
  assert.deepEqual([s[0].ok, s[0].uploadErr, s[0].failed], [0, 0, 3]);

  const mixed = summaryQueue();
  mixed.q.enqueue(jobOf("KenhB", "p2", 1));
  mixed.q.endChannel("KenhB", { failed: 1 });
  await mixed.q.drain();
  assert.deepEqual([mixed.summaries()[0].ok, mixed.summaries()[0].failed], [1, 1]);
});

test("channel-summary: kênh không làm gì lượt này (không video, không lỗi) -> im lặng; lượt sau báo lại bình thường", async () => {
  const { q, summaries } = summaryQueue();
  q.endChannel("KenhA");
  await q.drain();
  assert.deepEqual(summaries(), [], "không có gì để báo thì không phát sự kiện");

  q.beginRun(); // lượt mới: trạng thái "đã báo" được xóa
  q.enqueue(jobOf("KenhA", "p1", 1));
  q.endChannel("KenhA");
  await q.drain();
  assert.equal(summaries().length, 1);
  q.beginRun();
  q.enqueue(jobOf("KenhA", "p1", 2));
  q.endChannel("KenhA", { failed: 0 });
  await q.drain();
  assert.equal(summaries().length, 2, "mỗi lượt chạy báo một lần cho kênh");
});

test("channel-summary: hết slot hôm sau (⏸ chờ) đếm là CHỜ ĐĂNG, không đếm là lỗi upload, và không phải lỗi thành công", async () => {
  const { q, summaries } = summaryQueue({ listFiles: () => ["v1.jpg"] });
  q.enqueue({ ...jobOf("KenhA", "p1", 1), postTimes: "" }); // không có giờ đăng -> không cấp được slot -> chờ
  q.endChannel("KenhA");
  await q.drain();
  const s = summaries();
  assert.equal(s.length, 1);
  assert.deepEqual([s[0].ok, s[0].uploadErr, s[0].waiting], [0, 0, 1]);
});

// ---------------------------------------------------------------- AI viết title (tuỳ chọn, không bao giờ chặn upload)
const aiJob = (extra = {}) => ({ sheetName: "K", gpmHost: "h", profileId: "p", videoPath: "/o/v1.mp4", overlaysDir: "/ov", title: "v1", postTimes: "8:00", sourceUrl: "http://u/1", ...extra });

test("queue + AI: có titleProvider thì upload nhận customTitle do nó trả về; provider nhận đúng dữ liệu của job", async () => {
  const calls = [], seen = [];
  const q = createUploadQueue({
    readChannelUploads: emptyUploads, connect: async () => ({ page: {} }), now: () => NOW, listFiles: () => [],
    runUpload: async (a) => { calls.push({ title: a.title, customTitle: a.customTitle }); },
    titleProvider: async (j) => { seen.push({ sheetName: j.sheetName, title: j.title, ai: j.ai }); return { title: "Tiêu đề AI", usedAi: true }; },
  });
  q.enqueue(aiJob({ ai: { aiTitle: true, aiTopic: "t" } }));
  await q.drain();
  assert.deepEqual(calls, [{ title: "v1", customTitle: "Tiêu đề AI" }]);
  assert.deepEqual(seen, [{ sheetName: "K", title: "v1", ai: { aiTitle: true, aiTopic: "t" } }]);
});

test("queue + AI: provider trả title gốc (AI tắt/lỗi) thì KHÔNG gõ đè (customTitle rỗng)", async () => {
  const calls = [];
  const q = createUploadQueue({
    readChannelUploads: emptyUploads, connect: async () => ({ page: {} }), now: () => NOW, listFiles: () => [],
    runUpload: async (a) => { calls.push(a.customTitle); },
    titleProvider: async (j) => ({ title: j.title, usedAi: false }),
  });
  q.enqueue(aiJob()); await q.drain();
  assert.deepEqual(calls, [""]);
});

test("queue + AI: provider ném lỗi hoặc treo quá lâu thì upload VẪN chạy bình thường với title gốc", async () => {
  const calls = [], logs = [];
  const q = createUploadQueue({
    readChannelUploads: emptyUploads, connect: async () => ({ page: {} }), now: () => NOW, listFiles: () => [], log: (m) => logs.push(m),
    runUpload: async (a) => { calls.push({ customTitle: a.customTitle, schedule: a.scheduleISO }); },
    titleProvider: async () => { throw new Error("Gemini sập"); },
  });
  q.enqueue(aiJob()); await q.drain();
  assert.deepEqual(calls, [{ customTitle: "", schedule: "2026-07-09T08:00:00" }]);
  assert.match(logs.join("\n"), /AI/);
  const slow = [];
  const q2 = createUploadQueue({
    readChannelUploads: emptyUploads, connect: async () => ({ page: {} }), now: () => NOW, listFiles: () => [], titleTimeoutMs: 30,
    runUpload: async (a) => { slow.push(a.customTitle); },
    titleProvider: () => new Promise((r) => setTimeout(() => r({ title: "quá muộn", usedAi: true }), 500)),
  });
  q2.enqueue(aiJob()); await q2.drain();
  assert.deepEqual(slow, [""], "quá thời gian chờ thì bỏ AI, không đợi mãi");
});

test("queue + AI: không có titleProvider thì hành vi cũ y nguyên (customTitle rỗng)", async () => {
  const calls = [];
  const q = createUploadQueue({ readChannelUploads: emptyUploads, connect: async () => ({ page: {} }), now: () => NOW, listFiles: () => [], runUpload: async (a) => { calls.push(a.customTitle); } });
  q.enqueue(aiJob()); await q.drain();
  assert.deepEqual(calls, [""]);
});

test("queue + AI: AI chỉ được gọi MỘT lần cho một video dù upload phải thử lại (không tốn hạn mức)", async () => {
  let ai = 0, tries = 0;
  const q = createUploadQueue({
    readChannelUploads: emptyUploads, connect: async () => ({ page: {} }), now: () => NOW, listFiles: () => [], retries: 3, retryDelayMs: 0, sleepFn: async () => {},
    runUpload: async () => { if (++tries < 3) throw new Error("lỗi tạm"); },
    titleProvider: async (j) => { ai++; return { title: "AI", usedAi: true }; },
  });
  q.enqueue(aiJob()); await q.drain();
  assert.equal(tries, 3); assert.equal(ai, 1);
});

test("queue + AI: video đã lên lịch rồi thì không gọi AI (tránh tốn hạn mức vô ích)", async () => {
  let ai = 0;
  const q = createUploadQueue({
    readChannelUploads: async () => ({ scheduledUrls: new Set(["http://u/1"]), usedSlots: [] }), connect: async () => ({ page: {} }), now: () => NOW, listFiles: () => [],
    runUpload: async () => {}, titleProvider: async () => { ai++; return { title: "AI", usedAi: true }; },
  });
  q.enqueue(aiJob()); await q.drain();
  assert.equal(ai, 0);
});

test("queue: giữ profile GPM suốt lúc upload 1 video, nhả khi xong (kể cả khi lỗi)", async () => {
  const events = [];
  const q = createUploadQueue({
    readChannelUploads: emptyUploads,
    connect: async () => ({ page: {} }),
    holdProfile: async (profileId, job) => { events.push(`giữ ${profileId} ${job.title}`); return () => events.push(`nhả ${profileId}`); },
    runUpload: async ({ title }) => { events.push(`upload ${title}`); if (title === "v2") throw new Error("hỏng"); },
    now: () => NOW,
    listFiles: () => [],
    retries: 1,
  });
  const base = { sheetName: "K", gpmHost: "h", profileId: "P1", overlaysDir: "/o", postTimes: "8:00, 18:00", locale: "vi" };
  q.enqueue({ ...base, videoPath: "/o/v1.mp4", title: "v1" });
  q.enqueue({ ...base, videoPath: "/o/v2.mp4", title: "v2" });
  await q.drain();
  assert.deepEqual(events, ["giữ P1 v1", "upload v1", "nhả P1", "giữ P1 v2", "upload v2", "nhả P1"]);
});

// ---- profile mở hỏng: không bật Chrome lại cho từng video còn chờ của cùng kênh ----

test("profile vừa mở hỏng -> các video còn lại của kênh chuyển thẳng ⏸, KHÔNG mở lại profile; hết thời gian nghỉ mới thử lại", async () => {
  let connects = 0, t = 1_000_000;
  const statuses = [];
  const q = createUploadQueue({
    readChannelUploads: emptyUploads,
    connect: async () => { connects++; throw new Error("GPM error: proxy die"); },
    runUpload: async () => {},
    now: () => NOW, listFiles: () => [], retries: 1, sleepFn: () => Promise.resolve(), flushMs: 5000,
    setUploadStatus: async (ch, row, st) => { statuses.push(`${row}:${st}`); },
    connectCooldownMs: 120_000, clockMs: () => t,
  });
  const job = (n) => q.enqueue({ sheetName: "K", gpmHost: "h", profileId: "p", videoPath: `/o/v${n}.mp4`, overlaysDir: "/ov", title: `v${n}`, postTimes: "8:00, 9:00, 10:00, 11:00", rowIndex: n, sourceUrl: `http://u/${n}` });
  job(1); job(2); job(3);
  await q.drain();
  assert.equal(connects, 1, "ba video cùng kênh chỉ được thử mở profile MỘT lần");
  const last = (row) => statuses.filter((s) => s.startsWith(row + ":")).at(-1);
  assert.match(last(1), /⏸.*proxy die/);
  assert.match(last(2), /⏸.*proxy die.*lượt sau thử lại/);
  assert.match(last(3), /⏸.*proxy die.*lượt sau thử lại/);

  t += 60_000; job(4); await q.drain();
  assert.equal(connects, 1, "còn trong thời gian nghỉ thì chưa mở lại");
  t += 61_000; job(5); await q.drain();
  assert.equal(connects, 2, "hết thời gian nghỉ thì lượt sau thử mở lại");
});

test("profile mở hỏng rồi lần sau mở được -> hết bị chặn; kênh khác (profile khác) không bị vạ lây", async () => {
  let t = 0; const calls = [];
  const q = createUploadQueue({
    readChannelUploads: emptyUploads,
    connect: async (h, id) => { calls.push(id); if (id === "bad" && calls.filter((x) => x === "bad").length === 1) throw new Error("không nối được"); return { page: {}, browser: {} }; },
    runUpload: async () => {},
    now: () => NOW, listFiles: () => [], retries: 1, sleepFn: () => Promise.resolve(), flushMs: 5000,
    connectCooldownMs: 1000, clockMs: () => t, idleCloseMs: 0,
  });
  const job = (ch, id, n) => q.enqueue({ sheetName: ch, gpmHost: "h", profileId: id, videoPath: `/o/${ch}${n}.mp4`, overlaysDir: "/ov", title: `${ch}${n}`, postTimes: "8:00, 9:00, 10:00", rowIndex: n, sourceUrl: `http://u/${ch}/${n}` });
  job("A", "bad", 1); job("B", "good", 1);
  await q.drain();
  assert.deepEqual(calls.sort(), ["bad", "good"]);
  t = 2000; job("A", "bad", 2); await q.drain();
  t = 2001; job("A", "bad", 3); await q.drain();
  assert.equal(calls.filter((x) => x === "bad").length, 2, "mở được rồi thì dùng lại kết nối, không còn bị tính là hỏng");
});
