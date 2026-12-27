// Cổng MCP nội bộ (HTTP, chỉ 127.0.0.1, cổng ngẫu nhiên, mã bí mật ngẫu nhiên mỗi lần chạy app).
// Dùng để Claude CLI / OpenCode CLI trên máy gọi được ĐÚNG bộ công cụ app đưa cho. Không mở ra mạng ngoài.
// Chỉ hiện thực phần MCP cần: initialize, ping, tools/list, tools/call (trả JSON thường, không SSE).
// Chuyển thể từ OmniSeller (src/main/assistant/mcp-local.js).

import http from "node:http";
import crypto from "node:crypto";

let state = null; // { server, port, token, tools, onCall }

const rpc = (id, result) => ({ jsonrpc: "2.0", id, result });
const rpcErr = (id, code, message) => ({ jsonrpc: "2.0", id, error: { code, message } });

async function handle(msg) {
  const { id, method, params } = msg || {};
  if (id === undefined || id === null) return null; // thông báo (notifications/*) -> không trả lời
  if (method === "initialize") {
    return rpc(id, { protocolVersion: params?.protocolVersion || "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: "vidmaster", version: "1.0.0" } });
  }
  if (method === "ping") return rpc(id, {});
  if (method === "tools/list") {
    return rpc(id, { tools: state.tools.map((t) => ({ name: t.name, description: t.description, inputSchema: t.schema })) });
  }
  if (method === "tools/call") {
    const t = state.tools.find((x) => x.name === params?.name);
    if (!t) return rpc(id, { content: [{ type: "text", text: "Không có công cụ tên " + params?.name }], isError: true });
    const input = params?.arguments || {};
    const hook = state.onCall;
    let text, isError = false;
    try { hook?.({ type: "tool", label: t.label(input) }); } catch { /* giao diện lỗi không được làm hỏng công cụ */ }
    try { text = String(await t.run(input)); } catch (e) { text = "Lỗi khi chạy công cụ: " + String(e?.message || e); isError = true; }
    try { hook?.({ type: "tool_done", ok: !isError }); } catch { /* như trên */ }
    return rpc(id, { content: [{ type: "text", text }], isError });
  }
  return rpcErr(id, -32601, "Method not found: " + method);
}

/** Khởi động (một lần) và trả { url, token }. Gọi lại thì chỉ thay bộ công cụ. */
export function ensure(tools) {
  if (state) { state.tools = tools; return Promise.resolve({ url: `http://127.0.0.1:${state.port}/mcp`, token: state.token }); }
  return new Promise((resolve, reject) => {
    const token = crypto.randomBytes(24).toString("hex");
    const server = http.createServer((req, res) => {
      const send = (code, body) => { res.writeHead(code, { "Content-Type": "application/json" }); res.end(body == null ? "" : JSON.stringify(body)); };
      if (req.headers.authorization !== "Bearer " + token) return send(401, { error: "unauthorized" });
      if (req.method !== "POST") { res.writeHead(405, { Allow: "POST" }); return res.end(); }
      let buf = "";
      req.on("data", (c) => { buf += c; if (buf.length > 4e6) req.destroy(); });
      req.on("end", async () => {
        let msg; try { msg = JSON.parse(buf); } catch { return send(400, rpcErr(null, -32700, "Parse error")); }
        try {
          if (Array.isArray(msg)) {
            const out = (await Promise.all(msg.map(handle))).filter(Boolean);
            if (out.length) return send(200, out);
            res.writeHead(202); return res.end();
          }
          const out = await handle(msg);
          if (!out) { res.writeHead(202); return res.end(); }
          send(200, out);
        } catch (e) { send(200, rpcErr(msg?.id, -32603, String(e?.message || e))); }
      });
    });
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      state = { server, port: server.address().port, token, tools, onCall: null };
      resolve({ url: `http://127.0.0.1:${state.port}/mcp`, token });
    });
  });
}

/** Hàm nhận sự kiện { type: "tool" | "tool_done" } mỗi khi CLI gọi công cụ (để giao diện hiện tiến độ). */
export function setOnCall(fn) { if (state) state.onCall = fn; }

/** Đóng cổng (khi thoát app và trong test). */
export function close() {
  if (!state) return Promise.resolve();
  const s = state; state = null;
  return new Promise((resolve) => s.server.close(() => resolve()));
}
