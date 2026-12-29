import test from "node:test";
import assert from "node:assert/strict";
import * as claude from "../assistant/provider-cli.js";
import * as opencode from "../assistant/provider-opencode.js";
import * as openai from "../assistant/provider-openai.js";

// ---------- Claude CLI ----------
test("Claude CLI: tắt mọi công cụ sẵn có, chỉ cho máy chủ MCP của app", () => {
  const args = claude.buildArgs({ system: "SYS", cfgFile: "C:/x/mcp.json", model: "default", sessionId: "" });
  assert.equal(args[0], "-p");
  assert.equal(args[args.indexOf("--tools") + 1], "", "--tools rỗng = không công cụ sẵn có nào");
  assert.ok(args.includes("--strict-mcp-config"), "bỏ qua MCP người dùng tự cấu hình");
  assert.equal(args[args.indexOf("--allowedTools") + 1], "mcp__vidmaster");
  assert.equal(args[args.indexOf("--mcp-config") + 1], "C:/x/mcp.json");
  assert.equal(args[args.indexOf("--system-prompt") + 1], "SYS");
  assert.equal(args.includes("--model"), false, "mô hình mặc định thì không truyền --model");
  assert.equal(args.includes("--resume"), false);
  assert.equal(args.some((a) => /dangerously|bypass/i.test(a)), false);
});

test("Claude CLI: truyền mô hình và nối lại phiên khi có", () => {
  const args = claude.buildArgs({ system: "S", cfgFile: "f", model: "sonnet", sessionId: "abc" });
  assert.equal(args[args.indexOf("--model") + 1], "sonnet");
  assert.equal(args[args.indexOf("--resume") + 1], "abc");
});

test("Claude CLI: file MCP chỉ có máy chủ vidmaster kèm mã bí mật", () => {
  const c = claude.mcpConfig({ url: "http://127.0.0.1:5/mcp", token: "T" });
  assert.deepEqual(Object.keys(c.mcpServers), ["vidmaster"]);
  assert.equal(c.mcpServers.vidmaster.headers.Authorization, "Bearer T");
});

test("Claude CLI: gỡ biến môi trường khiến CLI tưởng đang chạy lồng", () => {
  const env = claude.childEnv({ PATH: "p", CLAUDECODE: "1", CLAUDE_CODE_ENTRYPOINT: "cli", ELECTRON_RUN_AS_NODE: "1", ANTHROPIC_API_KEY: "giu" });
  assert.deepEqual(Object.keys(env).sort(), ["ANTHROPIC_API_KEY", "PATH"]);
});

test("Claude CLI: lỗi đổi thành câu làm theo được", () => {
  assert.match(claude.explain(Object.assign(new Error("cli-missing"), { code: "ENOENT" })), /Không tìm thấy Claude CLI/);
  assert.match(claude.explain(new Error("Invalid API key · Please run /login")), /chưa đăng nhập/);
  assert.match(claude.explain(new Error("usage limit reached")), /giới hạn/);
  assert.match(claude.explain(new Error("gì đó lạ")), /Claude CLI báo lỗi: gì đó lạ/);
});

// ---------- OpenCode CLI ----------
test("OpenCode: từ chối mọi quyền, chỉ cho công cụ của máy chủ vidmaster", () => {
  const c = opencode.opencodeConfig({ url: "http://127.0.0.1:5/mcp", token: "T", system: "SYS" });
  assert.equal(c.permission["*"], "deny");
  assert.equal(c.permission["vidmaster*"], "allow");
  assert.deepEqual(Object.keys(c.mcp), ["vidmaster"]);
  assert.equal(c.mcp.vidmaster.headers.Authorization, "Bearer T");
  const agent = c.agent.vidmaster;
  assert.equal(agent.prompt, "SYS");
  for (const k of ["bash", "edit", "write", "read", "webfetch", "websearch", "task"]) assert.equal(agent.tools[k], false, k + " phải tắt");
});

test("OpenCode: tham số dòng lệnh, không dùng --auto", () => {
  const args = opencode.buildArgs({ model: "a/b", sessionId: "s1", userText: "hỏi" });
  assert.deepEqual(args.slice(0, 6), ["run", "--standalone", "--format", "json", "--agent", "vidmaster"]);
  assert.equal(args[args.indexOf("--model") + 1], "a/b");
  assert.equal(args[args.indexOf("--session") + 1], "s1");
  assert.equal(args.at(-1), "hỏi");
  assert.equal(args.includes("--auto"), false);
  assert.equal(opencode.buildArgs({ model: "default", userText: "x" }).includes("--model"), false);
});

test("OpenCode: gỡ biến môi trường OPENCODE_* và ELECTRON_RUN_AS_NODE", () => {
  assert.deepEqual(Object.keys(opencode.childEnv({ PATH: "p", OPENCODE_CONFIG: "x", ELECTRON_RUN_AS_NODE: "1" })), ["PATH"]);
});

test("OpenCode: lỗi đổi thành câu làm theo được", () => {
  assert.match(opencode.explain(Object.assign(new Error("cli-missing"), { code: "ENOENT" })), /Không tìm thấy OpenCode CLI/);
  assert.match(opencode.explain(new Error("ProviderModelNotFoundError")), /không có mô hình/);
  assert.match(opencode.explain(new Error("401 Unauthorized")), /chưa đăng nhập/);
});

// ---------- Dịch vụ kiểu OpenAI ----------
const sse = (events) => {
  const body = events.map((e) => "data: " + (typeof e === "string" ? e : JSON.stringify(e)) + "\n\n").join("");
  return { ok: true, status: 200, body: (async function* () { yield new TextEncoder().encode(body); })() };
};
const cfg = { baseUrl: "https://ai.test/v1", apiKey: "k", model: "m", compat: "openai" };

test("OpenAI-compat: gọi công cụ rồi trả lời, gửi đúng khóa và công cụ", async () => {
  const sent = [];
  const replies = [
    sse([
      { choices: [{ delta: { tool_calls: [{ index: 0, id: "c1", function: { name: "ghi", arguments: '{"x":' } }] } }] },
      { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: "1}" } }] }, finish_reason: "tool_calls" }] },
      "[DONE]",
    ]),
    sse([{ choices: [{ delta: { content: "xong" }, finish_reason: "stop" }], usage: { prompt_tokens: 5, completion_tokens: 2 } }, "[DONE]"]),
  ];
  const fetchFn = async (url, init) => { sent.push({ url, init, body: JSON.parse(init.body) }); return replies.shift(); };
  const got = [], events = [];
  const tools = [{ name: "ghi", description: "d", schema: { type: "object" }, label: () => "đang ghi", run: async (i) => { got.push(i); return "ok"; } }];
  const session = openai.createSession();
  await openai.runTurn({ session, config: cfg, system: "SYS", tools, userText: "hỏi", emit: (e) => events.push(e), fetchFn });

  assert.deepEqual(got, [{ x: 1 }]);
  assert.equal(sent[0].url, "https://ai.test/v1/chat/completions");
  assert.equal(sent[0].init.headers.Authorization, "Bearer k");
  assert.equal(sent[0].body.tools[0].function.name, "ghi");
  assert.deepEqual(sent[0].body.messages[0], { role: "system", content: "SYS" });
  assert.equal(sent[1].body.messages.at(-1).role, "tool");
  assert.equal(sent[1].body.messages.at(-1).content, "ok");
  assert.deepEqual(events.map((e) => e.type), ["tool", "tool_done", "text", "usage"]);
});

test("OpenAI-compat: shouldStop dừng ngay sau công cụ, không gọi mô hình thêm lượt nữa", async () => {
  let calls = 0;
  const fetchFn = async () => { calls++; return sse([{ choices: [{ delta: { tool_calls: [{ index: 0, id: "c1", function: { name: "ghi", arguments: "{}" } }] }, finish_reason: "tool_calls" }] }, "[DONE]"]); };
  const tools = [{ name: "ghi", description: "d", schema: { type: "object" }, label: () => "", run: async () => "ok" }];
  await openai.runTurn({ session: openai.createSession(), config: cfg, system: "S", tools, userText: "x", emit: () => {}, fetchFn, shouldStop: () => true });
  assert.equal(calls, 1);
});

test("OpenAI-compat: thiếu khóa / mô hình / địa chỉ báo lỗi rõ, không gọi mạng", async () => {
  const fetchFn = async () => { throw new Error("không được gọi"); };
  const run = (c) => openai.runTurn({ session: openai.createSession(), config: c, system: "", tools: [], userText: "x", emit: () => {}, fetchFn });
  await assert.rejects(run({ ...cfg, apiKey: "" }), (e) => /Chưa có khóa API/.test(openai.explain(e)));
  await assert.rejects(run({ ...cfg, model: "" }), (e) => /Chưa chọn mô hình/.test(openai.explain(e)));
  await assert.rejects(run({ ...cfg, baseUrl: "" }), (e) => /Chưa nhập địa chỉ/.test(openai.explain(e)));
});

test("OpenAI-compat: lỗi 401 và 429 từ dịch vụ, lượt dở bị bỏ khỏi lịch sử", async () => {
  const fail = (status, message) => async () => ({ ok: false, status, statusText: "", json: async () => ({ error: { message } }) });
  const session = openai.createSession();
  await assert.rejects(
    openai.runTurn({ session, config: cfg, system: "", tools: [], userText: "x", emit: () => {}, fetchFn: fail(401, "bad key") }),
    (e) => /Khóa API không đúng/.test(openai.explain(e)));
  assert.equal(session.history.length, 0);
  await assert.rejects(
    openai.runTurn({ session, config: cfg, system: "", tools: [], userText: "x", emit: () => {}, fetchFn: fail(429, "slow down") }),
    (e) => /vượt giới hạn/.test(openai.explain(e)));
});

test("OpenAI-compat: listModels đọc được cả dạng { data } lẫn tiền tố models/", async () => {
  const fetchFn = async () => ({ ok: true, json: async () => ({ data: [{ id: "models/b" }, { id: "a" }] }) });
  assert.deepEqual(await openai.listModels(cfg, fetchFn), ["a", "b"]);
  assert.deepEqual(await openai.listModels({ ...cfg, apiKey: "" }, fetchFn), []);
});

test("gửi ảnh: Claude CLI nộp JSON stream-json qua stdin, OpenCode đính kèm --file, API gửi image_url", async () => {
  const img = { mediaType: "image/jpeg", data: "QUJD" };
  // Claude CLI
  assert.equal(claude.buildArgs({ system: "S", cfgFile: "f", model: "default", sessionId: "" }).includes("--input-format"), false, "không ảnh thì giữ nguyên cách cũ");
  const a = claude.buildArgs({ system: "S", cfgFile: "f", model: "default", sessionId: "", images: [img] });
  assert.equal(a[a.indexOf("--input-format") + 1], "stream-json");
  assert.equal(claude.stdinPayload("hỏi", []), "hỏi");
  const line = claude.stdinPayload("hỏi", [img]);
  assert.ok(line.endsWith("\n") && line.indexOf("\n") === line.length - 1, "đúng một dòng");
  assert.deepEqual(JSON.parse(line), { type: "user", message: { role: "user", content: [
    { type: "image", source: { type: "base64", media_type: "image/jpeg", data: "QUJD" } }, { type: "text", text: "hỏi" }] } });
  // OpenCode
  const o = opencode.buildArgs({ model: "default", userText: "hỏi", files: ["C:/a/anh-1.jpg", "C:/a/anh-2.png"] });
  assert.deepEqual(o.slice(-5), ["--file", "C:/a/anh-1.jpg", "--file", "C:/a/anh-2.png", "hỏi"]);
  // API tương thích OpenAI
  const sent = [];
  const fetchFn = async (url, init) => { sent.push(JSON.parse(init.body)); return sse([{ choices: [{ delta: { content: "ok" }, finish_reason: "stop" }] }, "[DONE]"]); };
  await openai.runTurn({ session: openai.createSession(), config: cfg, system: "S", tools: [], userText: "hỏi", images: [img], emit: () => {}, fetchFn });
  assert.deepEqual(sent[0].messages[1], { role: "user", content: [{ type: "text", text: "hỏi" }, { type: "image_url", image_url: { url: "data:image/jpeg;base64,QUJD" } }] });
  await openai.runTurn({ session: openai.createSession(), config: cfg, system: "S", tools: [], userText: "hỏi", images: [], emit: () => {}, fetchFn });
  assert.equal(sent[1].messages[1].content, "hỏi");
});
