// Bộ nối "Claude CLI trên máy này".
// Gọi lệnh `claude -p` mà người dùng đã tự cài và tự đăng nhập; app KHÔNG đọc, không giữ thông tin đăng nhập nào của Claude.
// CLI chỉ được dùng bộ công cụ app đưa (qua cổng MCP nội bộ); mọi công cụ có sẵn của CLI (đọc/ghi file, chạy lệnh…) bị tắt.
// Chỉ dành cho máy của chủ phần mềm (xem assistant/config.js), không bật trong bản phát hành cho khách.
// Chuyển thể từ OmniSeller (src/main/assistant/provider-cli.js).

import { spawn, spawnSync } from "node:child_process";
import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import * as mcp from "./mcp-local.js";

export const id = "claude-cli";

export function findCli() {
  const cands = [];
  if (process.platform === "win32") cands.push(path.join(os.homedir(), ".local", "bin", "claude.exe"), path.join(process.env.APPDATA || "", "npm", "claude.cmd"));
  else cands.push(path.join(os.homedir(), ".local", "bin", "claude"), "/usr/local/bin/claude", "/opt/homebrew/bin/claude");
  for (const c of cands) { try { if (c && fs.existsSync(c)) return c; } catch { /* thử cái kế */ } }
  try {
    const r = spawnSync(process.platform === "win32" ? "where" : "which", ["claude"], { encoding: "utf8", windowsHide: true, timeout: 5000 });
    const line = String(r.stdout || "").split(/\r?\n/).map((s) => s.trim()).filter(Boolean)[0];
    if (line && fs.existsSync(line)) return line;
  } catch { /* không có lệnh where/which */ }
  return "";
}

/** Không để CLI tưởng nó đang chạy lồng trong một phiên Claude Code khác (khi app được mở từ terminal có Claude Code). */
export function childEnv(env = process.env) {
  const out = { ...env };
  for (const k of Object.keys(out)) if (/^(CLAUDECODE|CLAUDE_CODE_|ELECTRON_RUN_AS_NODE)/.test(k)) delete out[k];
  return out;
}

/** Nội dung file --mcp-config: chỉ có đúng máy chủ nội bộ của app. */
export function mcpConfig({ url, token }) {
  return { mcpServers: { vidmaster: { type: "http", url, headers: { Authorization: "Bearer " + token } } } };
}

/** Tham số dòng lệnh. `--tools ""` tắt mọi công cụ sẵn có; `--strict-mcp-config` bỏ qua MCP người dùng tự cấu hình. */
export function buildArgs({ system, cfgFile, model, sessionId, images }) {
  const args = ["-p", "--output-format", "stream-json", "--verbose", "--include-partial-messages",
    "--system-prompt", system, "--tools", "", "--mcp-config", cfgFile, "--strict-mcp-config",
    "--allowedTools", "mcp__vidmaster"];
  if (model && model !== "default") args.push("--model", model);
  if (sessionId) args.push("--resume", sessionId);
  if (images && images.length) args.push("--input-format", "stream-json"); // có ảnh: nộp tin nhắn dạng JSON qua stdin
  return args;
}

/** Nội dung ghi vào stdin. Không ảnh: chữ thường. Có ảnh: một dòng JSON kiểu stream-json, ảnh đi kèm dạng base64. */
export function stdinPayload(userText, images) {
  if (!images || !images.length) return userText;
  const content = images.map((im) => ({ type: "image", source: { type: "base64", media_type: im.mediaType, data: im.data } }));
  content.push({ type: "text", text: userText });
  return JSON.stringify({ type: "user", message: { role: "user", content } }) + "\n";
}

export function createSession() { return { sessionId: "" }; }

export async function runTurn({ session, config, system, tools, userText, images, emit, signal, workDir }) {
  const bin = findCli();
  if (!bin) { const e = new Error("cli-missing"); e.code = "ENOENT"; throw e; }
  const { url, token } = await mcp.ensure(tools);
  const dir = path.join(workDir, "assistant-cli");
  fs.mkdirSync(dir, { recursive: true });
  const cfgFile = path.join(dir, "mcp.json");
  fs.writeFileSync(cfgFile, JSON.stringify(mcpConfig({ url, token })), "utf8");
  const args = buildArgs({ system, cfgFile, model: config.model, sessionId: session.sessionId, images });

  mcp.setOnCall(emit);
  await new Promise((resolve, reject) => {
    const isCmd = /\.cmd$/i.test(bin);
    const child = spawn(bin, args, { cwd: dir, env: childEnv(), windowsHide: true, shell: isCmd, stdio: ["pipe", "pipe", "pipe"] });
    let buf = "", errBuf = "", gotText = false, result = null, aborted = false;
    const onAbort = () => {
      aborted = true;
      try { if (process.platform === "win32") spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true }); else child.kill("SIGTERM"); } catch { /* tiến trình đã thoát */ }
    };
    if (signal) { if (signal.aborted) onAbort(); else signal.addEventListener("abort", onAbort, { once: true }); }
    const onLine = (line) => {
      let ev; try { ev = JSON.parse(line); } catch { return; }
      if (ev.type === "stream_event" && ev.event?.type === "content_block_delta" && ev.event.delta?.type === "text_delta") {
        gotText = true; emit({ type: "text", text: ev.event.delta.text });
      } else if (ev.type === "system" && ev.subtype === "init" && ev.session_id) {
        session.sessionId = ev.session_id;
      } else if (ev.type === "result") { result = ev; if (ev.session_id) session.sessionId = ev.session_id; }
    };
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (c) => { buf += c; let i; while ((i = buf.indexOf("\n")) >= 0) { const l = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (l) onLine(l); } });
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (c) => { errBuf = (errBuf + c).slice(-4000); });
    child.on("error", (e) => { mcp.setOnCall(null); reject(e); });
    child.on("close", (code) => {
      mcp.setOnCall(null);
      if (signal) signal.removeEventListener("abort", onAbort);
      if (buf.trim()) onLine(buf.trim());
      if (aborted) { emit({ type: "notice", text: "Đã dừng." }); return resolve(); }
      if (result && !result.is_error) {
        if (!gotText && result.result) emit({ type: "text", text: String(result.result) });
        const u = result.usage || {};
        emit({ type: "usage", input: (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.cache_read_input_tokens || 0), output: u.output_tokens || 0, cacheRead: u.cache_read_input_tokens || 0, model: "Claude CLI" });
        return resolve();
      }
      const detail = (result && (result.result || (result.errors || []).join("; ") || result.subtype)) || errBuf.trim() || ("mã thoát " + code);
      const e = new Error(String(detail).slice(0, 600)); e.cli = true; reject(e);
    });
    child.stdin.on("error", () => { /* CLI thoát sớm: lỗi thật được báo ở sự kiện close */ });
    child.stdin.end(stdinPayload(userText, images), "utf8");
  });
}

export function explain(e) {
  const m = String(e?.message || e);
  if (e?.code === "ENOENT" || /cli-missing/.test(m)) return "Không tìm thấy Claude CLI trên máy này. Cài Claude Code rồi mở lại app.";
  if (/\/login|not logged in|invalid api key|authentication|oauth|401/i.test(m)) return 'Claude CLI chưa đăng nhập. Mở cửa sổ dòng lệnh, chạy "claude", đăng nhập xong rồi thử lại.';
  if (/limit|quota|rate/i.test(m)) return "Gói Claude của bạn đang chạm giới hạn sử dụng. Chờ tới lúc hạn mức được đặt lại rồi thử tiếp. (" + m.slice(0, 160) + ")";
  return "Claude CLI báo lỗi: " + m;
}
