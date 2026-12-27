import test from "node:test";
import assert from "node:assert/strict";
import { generateGroup, buildPrompt, SYSTEM, MAX_VIDEOS } from "../assistant/generate.js";

const plan = (n, over = {}) => ({ title: "Calm Night Tales " + n, handles: [`calmnight${n}a`, `calmnight${n}b`, `calmnight${n}c`], description: "d" + n, videoDescription: "v" + n, tags: "sleep, rain", ...over });
const competitor = { title: "Sleepy Stories", handle: "@sleepystories", subscriberCount: 120000 };
const videos = [{ title: "Rain sounds for sleep", viewCount: 500000 }, { title: "Bedtime story: the lighthouse", viewCount: 90000 }];

/** Bộ nối giả: `script(tool)` đóng vai AI, gọi thẳng công cụ. */
const fakeProvider = (script, { fail } = {}) => ({
  seen: null,
  createSession: () => ({}),
  explain: (e) => "giải thích: " + e.message,
  async runTurn(args) { this.seen = args; await script(args.tools[0], args); if (fail) throw new Error(fail); },
});

test("AI nộp đúng thì nhận bản đã chuẩn hóa", async () => {
  const p = fakeProvider(async (tool) => { const r = await tool.run({ plans: [plan(1, { handles: ["@calm1a", "calm1b", "calm1c"] }), plan(2)] }); assert.match(r, /Đã nhận đủ 2 bản/); });
  const r = await generateGroup({ provider: p, config: {}, competitor, videos, count: 2 });
  assert.equal(r.ok, true);
  assert.equal(r.plans.length, 2);
  assert.deepEqual(r.plans[0].handles, ["calm1a", "calm1b", "calm1c"]);
  assert.equal(p.seen.system, SYSTEM);
  assert.equal(p.seen.tools.length, 1, "AI chỉ có đúng một công cụ");
  assert.equal(p.seen.tools[0].name, "submit_channel_plans");
});

test("nộp sai thì công cụ chỉ rõ bản nào sai; sửa rồi nộp lại thì nhận", async () => {
  const p = fakeProvider(async (tool) => {
    const bad = await tool.run({ plans: [plan(1), plan(2, { title: "ab" })] });
    assert.match(bad, /Chưa nhận/);
    assert.match(bad, /Bản 2: tên kênh phải có ít nhất 3/);
    assert.match(await tool.run({ plans: [plan(1), plan(2)] }), /Đã nhận đủ/);
  });
  assert.equal((await generateGroup({ provider: p, config: {}, competitor, videos, count: 2 })).ok, true);
});

test("nộp sai số bản bị từ chối, không cắt hay độn", async () => {
  const p = fakeProvider(async (tool) => { assert.match(await tool.run({ plans: [plan(1)] }), /cần đúng 3 bản, đang có 1/); });
  const r = await generateGroup({ provider: p, config: {}, competitor, videos, count: 3 });
  assert.equal(r.ok, false);
  assert.match(r.error, /cần đúng 3 bản/);
});

test("tên hoặc handle trùng kênh đối thủ bị từ chối", async () => {
  const p = fakeProvider(async (tool) => {
    const r = await tool.run({ plans: [plan(1, { title: "sleepy stories", handles: ["SleepyStories", "x1x", "y1y"] })] });
    assert.match(r, /tên kênh "sleepy stories" đã được dùng/);
    assert.match(r, /handle "SleepyStories" đã được dùng/);
  });
  assert.equal((await generateGroup({ provider: p, config: {}, competitor, videos, count: 1 })).ok, false);
});

test("trùng với tên/handle nhóm trước đã soạn bị từ chối", async () => {
  const taken = { titles: ["Calm Night Tales 1"], handles: ["calmnight2b"] };
  const p = fakeProvider(async (tool) => {
    const r = await tool.run({ plans: [plan(1), plan(2)] });
    assert.match(r, /Bản 1: tên kênh/);
    assert.match(r, /Bản 2: handle "calmnight2b"/);
  });
  assert.equal((await generateGroup({ provider: p, config: {}, competitor, videos, count: 2, taken })).ok, false);
});

test("AI không nộp gì thì báo lỗi nói nên làm gì", async () => {
  const r = await generateGroup({ provider: fakeProvider(async () => {}), config: {}, competitor, videos, count: 1 });
  assert.equal(r.ok, false);
  assert.match(r.error, /không nộp bản soạn nào/);
});

test("bộ nối ném lỗi thì trả câu giải thích; nhưng đã nộp hợp lệ rồi thì vẫn giữ kết quả", async () => {
  const broken = await generateGroup({ provider: fakeProvider(async () => {}, { fail: "mất mạng" }), config: {}, competitor, videos, count: 1 });
  assert.deepEqual(broken, { ok: false, error: "giải thích: mất mạng" });
  const kept = await generateGroup({ provider: fakeProvider(async (tool) => { await tool.run({ plans: [plan(1)] }); }, { fail: "lỗi lúc kết thúc" }), config: {}, competitor, videos, count: 1 });
  assert.equal(kept.ok, true);
});

test("nộp lại sau khi đã nhận thì không ghi đè; nộp sai quá nhiều lần thì dừng", async () => {
  const p = fakeProvider(async (tool) => {
    await tool.run({ plans: [plan(1)] });
    assert.match(await tool.run({ plans: [plan(9)] }), /Đã nhận bản soạn trước đó/);
  });
  const r = await generateGroup({ provider: p, config: {}, competitor, videos, count: 1 });
  assert.equal(r.plans[0].title, "Calm Night Tales 1");

  let last = "";
  const loop = fakeProvider(async (tool) => { for (let i = 0; i < 4; i++) last = await tool.run({ plans: [] }); });
  const lr = await generateGroup({ provider: loop, config: {}, competitor, videos, count: 1 });
  assert.match(last, /dừng tại đây/);
  assert.equal(lr.ok, false);
});

test("nhóm không có profile thì không gọi AI", async () => {
  const p = fakeProvider(async () => { throw new Error("không được gọi"); });
  assert.equal((await generateGroup({ provider: p, config: {}, competitor, videos, count: 0 })).ok, false);
  assert.equal(p.seen, null);
});

test("buildPrompt: chỉ gửi tên, handle, số sub, tiêu đề và lượt xem; không lọt proxy/tài khoản", () => {
  const dirty = { ...competitor, proxy: "1.2.3.4:8080:user:MATKHAU", account: "a@b.c|pw", apiKey: "AIzaBIMAT" };
  const vs = [{ title: "Video A", viewCount: 10, localPath: "C:/Users/x/video.mp4", cookie: "SID=abc" }];
  const text = buildPrompt({ competitor: dirty, videos: vs, count: 4, taken: { titles: ["Đã Có"], handles: ["daco"] } });
  for (const secret of ["MATKHAU", "a@b.c", "AIzaBIMAT", "C:/Users", "SID=abc", "proxy", "account"]) assert.equal(text.includes(secret), false, secret);
  assert.match(text, /4 kênh mới/);
  assert.match(text, /Sleepy Stories/);
  assert.match(text, /Video A/);
  assert.match(text, /Đã Có/);
  assert.match(text, /daco/);
  assert.match(text, /<du_lieu_kenh_doi_thu>[\s\S]*<\/du_lieu_kenh_doi_thu>/);
});

test("buildPrompt: tối đa 30 video; kênh chưa quét thì nói rõ", () => {
  const many = Array.from({ length: 80 }, (_, i) => ({ title: "V" + i, viewCount: i }));
  const text = buildPrompt({ competitor, videos: many, count: 1 });
  assert.equal((text.match(/"tieu_de"/g) || []).length, MAX_VIDEOS);
  assert.match(buildPrompt({ competitor, videos: [], count: 1 }), /chưa có video nào được quét/);
});
