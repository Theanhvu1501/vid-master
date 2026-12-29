// Trợ lý AI dạng chat: bộ công cụ (đọc / thay đổi có xác nhận) và luồng một lượt hội thoại.
import test from "node:test";
import assert from "node:assert/strict";
import { makeTools, strip, out, WRITE_TOOLS, TABS } from "../assistant/chat-tools.js";
import { createChat, SYSTEM } from "../assistant/chat.js";

const CHANNELS = [{ id: 1, name: "KENH_A", enabled: true, proxy: "1.1.1.1:80", prompt: "x".repeat(500) }, { id: 2, name: "KENH_B", enabled: false }];
const JOBS = [{ id: "j1", email: "abc@gmail.com", status: "error", step: "login", error: "sai mật khẩu" }, { id: "j2", email: "xyz@gmail.com", status: "queued" }];
const POOL = [{ id: "p1", addr: "9.9.9.9:1000", status: "live" }];

/** IPC giả: ghi lại mọi lời gọi. */
function fakeIpc(extra = {}) {
  const calls = [];
  const table = {
    "channels:list": () => ({ ok: true, channels: CHANNELS }),
    "channels:stats": () => ({ ok: true, channels: [] }),
    "channels:manual-set": () => ({ ok: true }),
    "onboard:get-state": () => ({ ok: true, state: { active: false, jobs: JOBS, settings: {} } }),
    "onboard:start": () => ({ ok: true, state: { active: true, jobs: JOBS } }),
    "onboard:retry": () => ({ ok: true, state: { active: true, jobs: JOBS } }),
    "onboard:check": () => ({ ok: true }),
    "shared:get": () => ({ ok: true, proxies: POOL, others: [], summary: { total: 1 }, youtube: { hasKey: true }, stock: {}, gpmHost: "127.0.0.1:19995", canEncrypt: true }),
    "shared:proxy-add": () => ({ ok: true, added: 2, summary: { total: 3 } }),
    "shared:proxy-apply-channel": () => ({ ok: true, applied: { channel: "KENH_A", addr: "9.9.9.9:1000" } }),
    "shared:proxy-set-expiry": () => ({ ok: true, summary: {} }),
    "shared:proxy-check": () => ({ ok: true, proxies: POOL, summary: {} }),
    "twitch:get-state": () => ({ ok: true, state: { settings: { outputDir: "D:/v" }, channels: [], log: [] } }),
    "twitch:save-settings": () => ({ ok: true }), "twitch:scan": () => ({ ok: true }), "twitch:run-all": () => ({ ok: true }), "twitch:stop": () => ({ ok: true }),
    "competitor:get-state": () => ({ ok: true, channels: [{ title: "Đối thủ", handle: "@dt", subscriberCount: 10, channelId: "UC1" }], videos: [{ title: "v1", views: 5, channelTitle: "Đối thủ" }], settings: { apiKey: "SECRET" } }),
    "competitor:add-channel": () => ({ ok: true, channel: { title: "Mới", handle: "@moi" } }),
    "trend:list-profiles": () => [{ id: "t1", name: "Research_JP", country: "JP" }],
    "trend:get-dashboard": () => ({ videos: [{ title: "hot", viewCount: 9 }], stats: {} }),
    "trend:run-scan": () => ({}),
    "assistant:get-config": () => ({ ok: true, config: { provider: "opencode-cli", model: "default", ready: true } }),
    ...extra,
  };
  const call = async (channel, arg) => { calls.push({ channel, arg }); if (!table[channel]) throw new Error("kênh lạ " + channel); return table[channel](arg); };
  return { call, calls };
}
const READ_ONLY = /^(channels:list|channels:stats|onboard:get-state|onboard:check|shared:get|shared:proxy-check|twitch:get-state|competitor:get-state|trend:list-profiles|trend:get-dashboard|assistant:get-config)$/;
const INPUTS = {
  control_onboard_queue: { action: "retry", email: "abc" }, add_proxies_to_pool: { proxies: "1.2.3.4:80:u:p\n5.6.7.8:81:u:p", expires_at: "2027-01-31" },
  apply_proxy_to_channel: { channel: "kenh_a", proxy_addr: "9.9.9.9:1000" }, set_proxy_expiry: { proxy_addr: "9.9.9.9:1000", date: "2027-02-01" },
  run_twitch: { action: "run_all", settings: { category: "Just Chatting", maxVideos: 3 } }, add_competitor: { input: "https://www.youtube.com/@abc" },
  set_channel_note: { channel: "KENH_B", note: "ghi chú" }, scan_trend: { profile: "Research_JP" },
};

test("strip/out: bỏ trường nhạy cảm, cắt chuỗi dài, giới hạn độ dài kết quả", () => {
  const v = strip({ email: "a@b.c", password: "p", twoFactorSecret: "s", apiKey: "k", secret: { x: 1 }, cookie: "c", proxyMasked: "1.1.1.1:80:…", nested: { token: "t", ok: 1 }, long: "y".repeat(900) });
  assert.deepEqual(Object.keys(v).sort(), ["email", "long", "nested", "proxyMasked"]);
  assert.deepEqual(v.nested, { ok: 1 });
  assert.equal(v.long.length, 401);
  assert.ok(out({ rows: Array.from({ length: 200 }, (_, i) => ({ i, t: "z".repeat(390) })) }).endsWith("…[đã cắt bớt vì quá dài]"));
  assert.equal(out(undefined), "null");
});

test("mọi công cụ có đủ name/description/schema/label/run, tên không trùng, WRITE_TOOLS khớp bộ công cụ", () => {
  const tools = makeTools({ call: async () => ({}), confirm: async () => false, openTab() {} });
  const names = tools.map((t) => t.name);
  assert.equal(new Set(names).size, names.length);
  for (const t of tools) {
    assert.match(t.name, /^[a-z_]+$/);
    assert.ok(t.description.length > 20, t.name);
    assert.equal(t.schema.type, "object", t.name);
    assert.equal(typeof t.label({}), "string", t.name);
    assert.equal(typeof t.run, "function", t.name);
  }
  for (const w of WRITE_TOOLS) assert.ok(names.includes(w), w);
  assert.deepEqual(Object.keys(INPUTS).sort(), [...WRITE_TOOLS].sort(), "test phải phủ mọi công cụ thay đổi dữ liệu");
});

test("công cụ đọc: không hỏi xác nhận, không gọi kênh thay đổi dữ liệu, không lộ khóa", async () => {
  const { call, calls } = fakeIpc(); let asked = 0;
  const tools = makeTools({ call, confirm: async () => { asked++; return true; }, openTab() {} });
  for (const t of tools.filter((x) => !WRITE_TOOLS.includes(x.name) && x.name !== "open_tab")) {
    const text = await t.run({});
    assert.equal(typeof text, "string", t.name);
    assert.ok(!text.includes("SECRET"), t.name);
  }
  assert.equal(asked, 0);
  assert.deepEqual(calls.filter((c) => !READ_ONLY.test(c.channel)), []);
  const list = JSON.parse(await tools.find((t) => t.name === "list_channels").run({}));
  assert.equal(list[0].name, "KENH_A");
  assert.equal(list[0].prompt, undefined, "trường dài của cấu hình kênh không gửi cho AI");
});

for (const name of WRITE_TOOLS) {
  test(`${name}: người dùng từ chối thì KHÔNG gọi kênh thay đổi nào; đồng ý mới gọi`, async () => {
    const no = fakeIpc(); let asked = [];
    let tool = makeTools({ call: no.call, confirm: async (q) => { asked.push(q); return false; }, openTab() {} }).find((t) => t.name === name);
    const text = await tool.run(INPUTS[name]);
    assert.equal(asked.length, 1, "phải hỏi đúng một lần");
    assert.ok(asked[0].title.length > 5);
    assert.match(text, /KHÔNG đồng ý/);
    assert.deepEqual(no.calls.filter((c) => !READ_ONLY.test(c.channel)), []);

    const yes = fakeIpc();
    tool = makeTools({ call: yes.call, confirm: async () => true, openTab() {} }).find((t) => t.name === name);
    await tool.run(INPUTS[name]);
    assert.ok(yes.calls.some((c) => !READ_ONLY.test(c.channel)), "đồng ý thì phải thực hiện");
  });
}

test("công cụ thay đổi gọi đúng kênh với đúng tham số", async () => {
  const { call, calls } = fakeIpc();
  const tools = makeTools({ call, confirm: async () => true, openTab() {} });
  const run = (n, i) => tools.find((t) => t.name === n).run(i);
  await run("control_onboard_queue", INPUTS.control_onboard_queue);
  await run("add_proxies_to_pool", INPUTS.add_proxies_to_pool);
  await run("apply_proxy_to_channel", INPUTS.apply_proxy_to_channel);
  await run("run_twitch", INPUTS.run_twitch);
  await run("set_channel_note", INPUTS.set_channel_note);
  const arg = (ch) => calls.find((c) => c.channel === ch).arg;
  assert.deepEqual(arg("onboard:retry"), { id: "j1" });
  assert.deepEqual(arg("shared:proxy-add"), { text: "1.2.3.4:80:u:p\n5.6.7.8:81:u:p", expiresAt: "2027-01-31" });
  assert.deepEqual(arg("shared:proxy-apply-channel"), { channelId: 1, proxyId: "p1" });
  assert.deepEqual(arg("twitch:save-settings"), { settings: { category: "Just Chatting", maxVideos: 3 } });
  assert.ok(calls.some((c) => c.channel === "twitch:run-all"));
  assert.deepEqual(arg("channels:manual-set"), { id: 2, patch: { note: "ghi chú" } });
});

test("tên kênh / email không khớp đúng một thì báo lỗi kèm danh sách, không hỏi xác nhận", async () => {
  const { call } = fakeIpc(); let asked = 0;
  const tools = makeTools({ call, confirm: async () => { asked++; return true; }, openTab() {} });
  await assert.rejects(tools.find((t) => t.name === "set_channel_note").run({ channel: "khong_co", note: "x" }), /KENH_A, KENH_B/);
  await assert.rejects(tools.find((t) => t.name === "apply_proxy_to_channel").run({ channel: "kenh" }), /Không tìm thấy đúng một kênh/); // "kenh" khớp cả hai
  await assert.rejects(tools.find((t) => t.name === "control_onboard_queue").run({ action: "retry", email: "nobody" }), /abc@gmail.com/);
  assert.equal(asked, 0);
});

test("open_tab: chỉ mở tab có trong danh sách", async () => {
  const opened = [];
  const t = makeTools({ call: async () => ({}), confirm: async () => false, openTab: (x) => opened.push(x) }).find((x) => x.name === "open_tab");
  assert.match(await t.run({ tab: "onboard" }), /Tạo kênh tự động/);
  await assert.rejects(t.run({ tab: "../x" }), /Không có tab này/);
  assert.deepEqual(opened, ["onboard"]);
  assert.ok(TABS["shared-settings"]);
});

// ---------- luồng hội thoại ----------
function fakeSvc(runTurn) {
  let running = null;
  const provider = { createSession: () => ({ n: 0 }), runTurn, explain: (e) => "LỖI: " + e.message };
  return {
    provider,
    ready: () => ({ ok: true, cfg: { provider: "fake" }, provider }),
    exclusive: async (fn) => { if (running) return { ok: false, busy: true }; const c = new AbortController(); running = c; try { return await fn(c.signal); } finally { running = null; } },
    stop: () => running && running.abort(),
    hold: () => { running = new AbortController(); },
  };
}
const waitDone = (events) => new Promise((res) => { const t = setInterval(() => { if (events.some((e) => e.type === "done")) { clearInterval(t); res(); } }, 5); });

test("chat: một lượt gửi chữ về giao diện, giữ phiên qua các lượt, kết thúc bằng done", async () => {
  const events = [], seen = [];
  const svc = fakeSvc(async ({ session, system, tools, userText, emit }) => { session.n++; seen.push({ n: session.n, system, userText, tools: tools.length }); emit({ type: "text", text: "chào" }); });
  const chat = createChat({ svc, call: fakeIpc().call, openTab() {}, emit: (e) => events.push(e), workDir: () => "." });
  assert.deepEqual(chat.send({ id: "a", text: "  " }), { ok: false, error: "Chưa nhập gì." });
  assert.deepEqual(chat.send({ id: "a", text: "xin chào" }), { ok: true });
  assert.equal(chat.send({ id: "b", text: "nữa" }).ok, false, "đang trả lời thì không nhận câu mới");
  await waitDone(events);
  assert.deepEqual(events.map((e) => e.type), ["text", "done"]);
  assert.ok(events.every((e) => e.id === "a"));
  assert.equal(seen[0].system, SYSTEM);
  assert.match(seen[0].userText, /^\[Thời điểm hỏi: \d\d:\d\d ngày \d\d\/\d\d\/\d{4}\]\nxin chào$/);
  assert.ok(seen[0].tools > 10);
  events.length = 0; chat.send({ id: "c", text: "tiếp" }); await waitDone(events);
  assert.equal(seen[1].n, 2, "lượt sau dùng lại phiên cũ");
  chat.reset(); events.length = 0; chat.send({ id: "d", text: "mới" }); await waitDone(events);
  assert.equal(seen[2].n, 1, "cuộc trò chuyện mới thì phiên mới");
});

test("chat: công cụ thay đổi chờ người dùng bấm; Đồng ý thì chạy, Từ chối / hết giờ / dừng thì không", async () => {
  for (const mode of ["yes", "no", "timeout", "stop"]) {
    const events = [], ipc = fakeIpc(); let result = "";
    const svc = fakeSvc(async ({ tools }) => { result = await tools.find((t) => t.name === "set_channel_note").run({ channel: "KENH_A", note: "n" }); });
    const chat = createChat({ svc, call: ipc.call, openTab() {}, workDir: () => ".", confirmWaitMs: mode === "timeout" ? 30 : 5000, emit: (e) => {
      events.push(e);
      if (e.type !== "confirm") return;
      assert.match(e.title, /KENH_A/);
      if (mode === "yes") setTimeout(() => assert.deepEqual(chat.answer({ cid: e.cid, ok: true }), { ok: true }), 5);
      if (mode === "no") setTimeout(() => chat.answer({ cid: e.cid, ok: false }), 5);
      if (mode === "stop") setTimeout(() => svc.stop(), 5);
    } });
    chat.send({ id: mode, text: "ghi chú giúp" }); await waitDone(events);
    const wrote = ipc.calls.some((c) => c.channel === "channels:manual-set");
    assert.equal(wrote, mode === "yes", mode);
    const done = events.find((e) => e.type === "confirm_done");
    assert.equal(done.ok, mode === "yes", mode);
    if (mode !== "yes") assert.match(result, /KHÔNG đồng ý/, mode);
    if (mode === "timeout") assert.equal(done.why, "timeout");
    assert.equal(chat.answer({ cid: done.cid, ok: true }).ok, false, "bấm lại hộp đã đóng thì không có tác dụng");
    assert.equal(chat.isBusy(), false);
  }
});

test("chat: lỗi của nguồn AI và lúc AI đang bận đều báo cho người dùng rồi vẫn kết thúc bằng done", async () => {
  let events = [];
  let chat = createChat({ svc: fakeSvc(async () => { throw new Error("hỏng"); }), call: fakeIpc().call, openTab() {}, emit: (e) => events.push(e), workDir: () => "." });
  chat.send({ id: "x", text: "hỏi" }); await waitDone(events);
  assert.deepEqual(events.map((e) => [e.type, e.text]), [["error", "LỖI: hỏng"], ["done", undefined]]);

  events = []; const svc = fakeSvc(async () => {}); svc.hold();
  chat = createChat({ svc, call: fakeIpc().call, openTab() {}, emit: (e) => events.push(e), workDir: () => "." });
  chat.send({ id: "y", text: "hỏi" }); await waitDone(events);
  assert.match(events[0].text, /đang bận/);

  const notReady = { ready: () => ({ ok: false, error: "Nguồn AI chưa cấu hình xong" }), exclusive: async () => ({}) };
  assert.deepEqual(createChat({ svc: notReady, call: async () => ({}), openTab() {}, emit() {}, workDir: () => "." }).send({ id: "z", text: "hỏi" }), { ok: false, error: "Nguồn AI chưa cấu hình xong" });
});

test("chat: ảnh gửi kèm được lọc rồi chuyển cho nguồn AI; ảnh sai loại / quá nhiều / quá lớn / hỏng thì từ chối", async () => {
  const { cleanImages, MAX_IMAGES, MAX_IMAGE_BYTES } = await import("../assistant/chat.js");
  const ok = { mediaType: "image/png", data: "iVBORw0KGgo=" };
  assert.deepEqual(cleanImages(undefined), { list: [] });
  assert.deepEqual(cleanImages([{ ...ok, url: "data:thừa", mediaType: "IMAGE/PNG" }]), { list: [ok] }, "chỉ giữ mediaType + data");
  assert.match(cleanImages("x").error, /không hợp lệ/);
  assert.match(cleanImages(Array(MAX_IMAGES + 1).fill(ok)).error, /tối đa 4 ảnh/);
  assert.match(cleanImages([{ mediaType: "image/svg+xml", data: "AAAA" }]).error, /PNG, JPG, WEBP/);
  assert.match(cleanImages([{ mediaType: "application/pdf", data: "AAAA" }]).error, /PNG, JPG, WEBP/);
  assert.match(cleanImages([{ mediaType: "image/png", data: "không phải base64!" }]).error, /bị hỏng/);
  assert.match(cleanImages([{ mediaType: "image/png", data: "" }]).error, /bị hỏng/);
  assert.match(cleanImages([{ mediaType: "image/png", data: "A".repeat(Math.ceil(MAX_IMAGE_BYTES / 0.75) + 4) }]).error, /quá lớn/);

  const events = [], seen = [];
  const svc = fakeSvc(async ({ userText, images }) => { seen.push({ userText, images }); });
  const chat = createChat({ svc, call: fakeIpc().call, openTab() {}, emit: (e) => events.push(e), workDir: () => "." });
  assert.equal(chat.send({ id: "x", text: "", images: [{ mediaType: "text/plain", data: "AAAA" }] }).ok, false);
  assert.equal(seen.length, 0, "ảnh không hợp lệ thì không gọi AI");
  assert.deepEqual(chat.send({ id: "a", text: "", images: [ok] }), { ok: true }, "chỉ có ảnh, không chữ vẫn gửi được");
  await waitDone(events);
  assert.deepEqual(seen[0].images, [ok]);
  assert.match(seen[0].userText, /Xem ảnh tôi gửi/);
  events.length = 0; chat.send({ id: "b", text: "chỉ chữ" }); await waitDone(events);
  assert.deepEqual(seen[1].images, []);
});
