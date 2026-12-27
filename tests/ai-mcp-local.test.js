import test from "node:test";
import assert from "node:assert/strict";
import * as mcp from "../assistant/mcp-local.js";

const tools = [
  { name: "echo", description: "nhắc lại", schema: { type: "object", properties: { text: { type: "string" } } }, label: (i) => "nhắc lại " + i.text, run: async (i) => "bạn nói: " + i.text },
  { name: "boom", description: "luôn lỗi", schema: { type: "object" }, label: () => "nổ", run: async () => { throw new Error("hỏng rồi"); } },
];

const post = (url, token, body, method = "POST") => fetch(url, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: "Bearer " + token } : {}) }, body: method === "POST" ? JSON.stringify(body) : undefined });

test("cổng MCP nội bộ", async (t) => {
  const { url, token } = await mcp.ensure(tools);
  t.after(() => mcp.close());

  await t.test("chỉ nghe trên 127.0.0.1 và có mã bí mật", () => {
    assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/mcp$/);
    assert.equal(token.length, 48);
  });

  await t.test("thiếu hoặc sai mã bí mật trả 401", async () => {
    assert.equal((await post(url, "", { jsonrpc: "2.0", id: 1, method: "ping" })).status, 401);
    assert.equal((await post(url, "sai", { jsonrpc: "2.0", id: 1, method: "ping" })).status, 401);
  });

  await t.test("GET trả 405", async () => {
    assert.equal((await post(url, token, null, "GET")).status, 405);
  });

  await t.test("initialize báo tên máy chủ vidmaster", async () => {
    const j = await (await post(url, token, { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } })).json();
    assert.equal(j.result.serverInfo.name, "vidmaster");
    assert.equal(j.result.protocolVersion, "2025-06-18");
  });

  await t.test("tools/list trả đúng bộ công cụ, không có gì khác", async () => {
    const j = await (await post(url, token, { jsonrpc: "2.0", id: 2, method: "tools/list" })).json();
    assert.deepEqual(j.result.tools.map((x) => x.name), ["echo", "boom"]);
    assert.deepEqual(j.result.tools[0].inputSchema, tools[0].schema);
  });

  await t.test("tools/call chạy công cụ và báo tiến độ ra ngoài", async () => {
    const seen = [];
    mcp.setOnCall((ev) => seen.push(ev));
    const j = await (await post(url, token, { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "echo", arguments: { text: "chào" } } })).json();
    mcp.setOnCall(null);
    assert.equal(j.result.content[0].text, "bạn nói: chào");
    assert.equal(j.result.isError, false);
    assert.deepEqual(seen, [{ type: "tool", label: "nhắc lại chào" }, { type: "tool_done", ok: true }]);
  });

  await t.test("công cụ ném lỗi thì trả isError, không làm đứt kết nối", async () => {
    const j = await (await post(url, token, { jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "boom" } })).json();
    assert.equal(j.result.isError, true);
    assert.match(j.result.content[0].text, /hỏng rồi/);
  });

  await t.test("công cụ không tồn tại", async () => {
    const j = await (await post(url, token, { jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "khong_co" } })).json();
    assert.equal(j.result.isError, true);
  });

  await t.test("phương thức lạ trả -32601; thông báo không có id trả 202", async () => {
    const j = await (await post(url, token, { jsonrpc: "2.0", id: 6, method: "resources/list" })).json();
    assert.equal(j.error.code, -32601);
    assert.equal((await post(url, token, { jsonrpc: "2.0", method: "notifications/initialized" })).status, 202);
  });

  await t.test("gọi ensure lần nữa chỉ thay bộ công cụ, giữ nguyên cổng và mã", async () => {
    const again = await mcp.ensure([tools[0]]);
    assert.equal(again.url, url);
    assert.equal(again.token, token);
    const j = await (await post(url, token, { jsonrpc: "2.0", id: 7, method: "tools/list" })).json();
    assert.equal(j.result.tools.length, 1);
  });
});
