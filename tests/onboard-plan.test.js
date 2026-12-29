// Tạo kênh tự động: đọc dòng nhập, luật giãn giờ, chọn việc kế tiếp (sheet/onboard-plan.cjs).
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
const P = createRequire(import.meta.url)("../sheet/onboard-plan.cjs");

const LINE = "a@gmail.com | pw 1 | r@x.com | ABCD EFGH | https://youtube.com/@abc | 1.2.3.4:80:u:p";
const T0 = new Date(2026, 11, 28, 10, 0, 0).getTime();

test("parseLine: đủ 6 cột, bỏ khoảng trắng trong 2fa, giữ khoảng trắng trong mật khẩu", () => {
  const r = P.parseLine(LINE);
  assert.equal(r.ok, true);
  assert.deepEqual(r.data, { email: "a@gmail.com", password: "pw 1", recoveryEmail: "r@x.com", twoFactorSecret: "ABCDEFGH", competitor: "https://youtube.com/@abc", proxy: "1.2.3.4:80:u:p" });
  assert.equal(r.warn, "");
});

test("parseLine: thiếu cột, email sai, thiếu mật khẩu, thiếu đối thủ đều bị từ chối kèm lý do", () => {
  assert.match(P.parseLine("a@gmail.com|pw").error, /thiếu cột/);
  assert.match(P.parseLine("khong-phai-email|pw|||@abc|").error, /email không hợp lệ/);
  assert.match(P.parseLine("a@gmail.com||||@abc|").error, /thiếu mật khẩu/);
  assert.match(P.parseLine("a@gmail.com|pw||||1.2.3.4:80").error, /thiếu kênh đối thủ/);
  assert.match(P.parseLine("a@gmail.com|pw|sai-mail||@abc|").error, /mail khôi phục/);
});

test("parseLine: không proxy và không có cách xác minh thì vẫn nhận nhưng cảnh báo", () => {
  const r = P.parseLine("a@gmail.com|pw|||@abc|");
  assert.equal(r.ok, true);
  assert.match(r.warn, /không có proxy/);
  assert.match(r.warn, /2FA/);
});

test("parseInput: bỏ dòng trống và dòng #, chặn email trùng trong ô nhập và trùng hàng đợi", () => {
  const r = P.parseInput(`${LINE}\n\n# ghi chú\nA@GMAIL.com|pw|||@abc|p\nb@gmail.com|pw|||@abc|p`, ["B@gmail.com"]);
  assert.deepEqual(r.rows.map((x) => [x.lineNo, x.ok]), [[1, true], [4, false], [5, false]]);
  assert.equal(r.okCount, 1);
  assert.match(r.rows[1].error, /đã có trong hàng đợi/);
});

test("normalizeSettings: kẹp về khoảng hợp lệ, max không nhỏ hơn min", () => {
  const s = P.normalizeSettings({ gapMinMin: 50, gapMaxMin: 10, maxPerDay: 0, nurtureDays: 99, addToChannels: 1, templateChannelId: 7 });
  assert.deepEqual(s, { gapMinMin: 50, gapMaxMin: 50, maxPerDay: 1, nurtureDays: 30, addToChannels: true, templateChannelId: "7", channelArt: true, poolProxy: false, autoBackgrounds: false, bgDays: 30, bgVideosPer: 10, bgMaxFiles: 10, artSource: "ai", artKeyword: "" });
  assert.deepEqual([P.normalizeSettings({ artSource: "x" }).artSource, P.normalizeSettings({ artSource: "custom", artKeyword: "  cute   cat " }).artKeyword], ["ai", "cute cat"]);
  assert.equal(P.normalizeSettings({ channelArt: false }).channelArt, false);
  assert.deepEqual(P.normalizeSettings(null), { ...P.DEFAULT_SETTINGS });
});

test("nextStartAfter nằm trong khoảng giãn cách đã đặt", () => {
  const s = { gapMinMin: 20, gapMaxMin: 40 };
  assert.equal(P.nextStartAfter(T0, s, () => 0), T0 + 20 * 60000);
  assert.equal(P.nextStartAfter(T0, s, () => 1), T0 + 40 * 60000);
});

test("maskProxyText không để lộ user/mật khẩu proxy", () => {
  assert.equal(P.maskProxyText("1.2.3.4:80:user:secret"), "1.2.3.4:80:…");
  assert.equal(P.maskProxyText("user:secret@1.2.3.4:80"), "…@1.2.3.4:80");
  assert.equal(P.maskProxyText(""), "");
});

const job = (o) => ({ id: o.id || "j", email: "a@x.com", status: "queued", ...o });

test("pickNext: hàng đợi trống hoặc toàn việc đã xong thì idle", () => {
  assert.deepEqual(P.pickNext({ jobs: [], settings: {}, nextStartAt: 0, now: T0 }), { type: "idle" });
  assert.deepEqual(P.pickNext({ jobs: [job({ status: "done" }), job({ status: "error" })], settings: {}, nextStartAt: 0, now: T0 }), { type: "idle" });
});

test("pickNext: tới giờ thì lấy tài khoản đầu hàng; chưa tới giờ thì chờ đúng mốc", () => {
  const jobs = [job({ id: "1" }), job({ id: "2" })];
  assert.equal(P.pickNext({ jobs, settings: {}, nextStartAt: 0, now: T0 }).job.id, "1");
  const w = P.pickNext({ jobs, settings: {}, nextStartAt: T0 + 5000, now: T0 });
  assert.deepEqual(w, { type: "wait", until: T0 + 5000, reason: "giãn cách giữa hai tài khoản" });
});

test("pickNext: đủ hạn mức trong ngày thì chờ sang 00:00 hôm sau, không tạo thêm", () => {
  const jobs = [job({ id: "1", status: "done", startedAt: T0 - 3600000 }), job({ id: "2", status: "error", startedAt: T0 - 60000 }), job({ id: "3" })];
  const r = P.pickNext({ jobs, settings: { maxPerDay: 2 }, nextStartAt: 0, now: T0 });
  assert.equal(r.type, "wait");
  assert.equal(r.until, new Date(2026, 11, 29, 0, 0, 0).getTime());
  assert.match(r.reason, /đã đủ 2 tài khoản hôm nay/);
  // tài khoản bắt đầu từ hôm qua không tính vào hôm nay
  jobs[0].startedAt = T0 - 26 * 3600000;
  assert.equal(P.pickNext({ jobs, settings: { maxPerDay: 2 }, nextStartAt: 0, now: T0 }).job.id, "3");
});

test("pickNext: tài khoản đang làm dở (bấm Thử lại) được làm tiếp dù đã đủ hạn mức ngày", () => {
  const jobs = [job({ id: "1", status: "done", startedAt: T0 - 1000 }), job({ id: "2", startedAt: T0 - 500 }), job({ id: "3" })];
  const r = P.pickNext({ jobs, settings: { maxPerDay: 2 }, nextStartAt: 0, now: T0 });
  assert.equal(r.type, "create");
  assert.equal(r.job.id, "2");
});

test("pickNext: phiên nuôi tới giờ được ưu tiên trước tài khoản mới; chưa tới giờ thì chờ mốc gần nhất", () => {
  const jobs = [job({ id: "1" }), job({ id: "2", status: "nurturing", nextNurtureAt: T0 - 1 })];
  assert.deepEqual(P.pickNext({ jobs, settings: {}, nextStartAt: 0, now: T0 }).type, "nurture");
  const only = [job({ id: "2", status: "nurturing", nextNurtureAt: T0 + 9000 })];
  assert.deepEqual(P.pickNext({ jobs: only, settings: {}, nextStartAt: 0, now: T0 }), { type: "wait", until: T0 + 9000, reason: "chờ tới phiên nuôi kế tiếp" });
});

test("publicJob không mang theo secret, bản soạn đầy đủ hay các cờ nội bộ", () => {
  const pub = P.publicJob({ id: "1", email: "a@x.com", secret: "enc:xxx", plan: { title: "Kênh A", description: "d" }, done: { login: true }, status: "running", step: "login" });
  assert.equal(pub.title, "Kênh A");
  assert.equal(pub.secret, undefined);
  assert.equal(pub.plan, undefined);
  assert.equal(pub.done, undefined);
  assert.equal(JSON.stringify(pub).includes("enc:"), false);
});

test("artQueries: theo AI, theo tên kênh, hoặc từ khóa tự nhập; luôn có dự phòng và không lặp", () => {
  const job = { plan: { title: "Quiet Rain Stories", imageQuery: "rainy night", tags: "rain, sleep" } };
  assert.deepEqual(P.artQueries(job, {}), ["rainy night", "rain", "Quiet Rain Stories", "nature"]);
  assert.deepEqual(P.artQueries(job, { artSource: "title" }), ["Quiet Rain Stories", "rainy night", "rain", "nature"]);
  assert.deepEqual(P.artQueries(job, { artSource: "custom", artKeyword: "cute cat, puppy" }, () => 0.99), ["puppy", "rainy night", "rain", "Quiet Rain Stories", "nature"]);
  assert.equal(P.artQueries(job, { artSource: "custom", artKeyword: "cute cat, puppy" }, () => 0)[0], "cute cat");
  // chọn tự nhập mà để trống -> dùng từ khóa AI; kênh chưa có nội dung -> vẫn có "nature"
  assert.equal(P.artQueries(job, { artSource: "custom", artKeyword: " , " })[0], "rainy night");
  assert.deepEqual(P.artQueries({}, {}), ["nature"]);
});
