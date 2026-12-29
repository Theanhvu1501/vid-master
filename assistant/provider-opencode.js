// Bộ nối "OpenCode CLI trên máy này".
// Gọi `opencode run` mà người dùng đã tự cài và tự đăng nhập; app KHÔNG đọc, không giữ thông tin đăng nhập nào của OpenCode.
// Thư mục làm việc riêng có opencode.json: chỉ cho phép bộ công cụ app đưa (qua cổng MCP nội bộ),
// mọi quyền khác (ghi file, chạy lệnh, web, tạo tác vụ định kỳ…) đều bị từ chối. Không dùng --auto.
// Chỉ dành cho máy của chủ phần mềm (xem assistant/config.js), không bật trong bản phát hành cho khách.
// Chuyển thể từ OmniSeller (src/main/assistant/provider-opencode.js).

import { spawn, spawnSync } from "node:child_process";
import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import * as mcp from "./mcp-local.js";

export const id = "opencode-cli";
const AGENT = "vidmaster";
let modelCache = null;

export function findCli() {
  const cands = [];
  if (process.platform === "win32") {
    const npm = path.join(process.env.APPDATA || "", "npm");
    cands.push(path.join(npm, "node_modules", "@opencode", "cli", "bin", "opencode.exe"));
    try {
      const r = spawnSync("where", ["opencode"], { encoding: "utf8", windowsHide: true, timeout: 5000 });
      for (const line of String(r.stdout || "").split(/\r?\n/).map((s) => s.trim()).filter(Boolean)) {
        if (/\.exe$/i.test(line)) cands.push(line);
        else cands.push(path.join(path.dirname(line), "node_modules", "@opencode", "cli", "bin", "opencode.exe"));
      }
    } catch { /* không có lệnh where */ }
  } else {
    cands.push(path.join(os.homedir(), ".opencode", "bin", "opencode"), "/usr/local/bin/opencode", "/opt/homebrew/bin/opencode");
    try { const r = spawnSync("which", ["opencode"], { encoding: "utf8", timeout: 5000 }); const l = String(r.stdout || "").trim(); if (l) cands.push(l); } catch { /* không có lệnh which */ }
  }
  for (const c of cands) { try { if (c && fs.existsSync(c)) return c; } catch { /* thử cái kế */ } }
  return "";
}

export function childEnv(env = process.env) {
  const out = { ...env };
  for (const k of Object.keys(out)) if (/^(ELECTRON_RUN_AS_NODE|OPENCODE_)/.test(k)) delete out[k];
  return out;
}

/** Danh sách mô hình lấy từ chính OpenCode của người dùng (`opencode models`), nhớ lại cho tới khi tắt app. */
export function listModels() {
  if (modelCache) return modelCache;
  const out = [{ id: "default", label: "Mặc định của OpenCode" }];
  const bin = findCli();
  if (bin) {
    try {
      const r = spawnSync(bin, ["models"], { encoding: "utf8", windowsHide: true, timeout: 20000, env: childEnv() });
      for (const l of String(r.stdout || "").split(/\r?\n/).map((s) => s.trim())) if (/^[\w.-]+\/[\w.:#-]+$/.test(l)) out.push({ id: l, label: l });
    } catch { /* để nguyên mặc định */ }
  }
  if (out.length > 1) modelCache = out;
  return out;
}

/** Nội dung opencode.json: từ chối mọi quyền, chỉ cho công cụ của máy chủ nội bộ; tắt hết công cụ sẵn có của agent. */
export function opencodeConfig({ url, token, system }) {
  const off = { bash: false, edit: false, write: false, read: false, grep: false, glob: false, list: false, webfetch: false, websearch: false, task: false, todowrite: false, patch: false, skill: false, question: false, generate_image: false, generate_video: false, "automation*": false, "opencode*": false };
  return {
    $schema: "https://opencode.ai/config.json",
    mcp: { vidmaster: { type: "remote", url, headers: { Authorization: "Bearer " + token }, enabled: true } },
    permission: { "*": "deny", "vidmaster*": "allow", execute: "allow", search: "allow" },
    agent: { [AGENT]: { mode: "primary", description: "Trợ lý vid-master (chỉ soạn nội dung)", prompt: system, tools: off } },
  };
}

export function buildArgs({ model, sessionId, userText, files }) {
  const args = ["run", "--standalone", "--format", "json", "--agent", AGENT];
  if (model && model !== "default") args.push("--model", model);
  if (sessionId) args.push("--session", sessionId);
  for (const f of files || []) args.push("--file", f); // ảnh đính kèm
  args.push(userText);
  return args;
}

export function createSession() { return { sessionId: "" }; }

export async function runTurn({ session, config, system, tools, userText, images, emit, signal, workDir }) {
  const bin = findCli();
  if (!bin) { const e = new Error("cli-missing"); e.code = "ENOENT"; throw e; }
  const { url, token } = await mcp.ensure(tools);
  const dir = path.join(workDir, "assistant-opencode");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "opencode.json"), JSON.stringify(opencodeConfig({ url, token, system })), "utf8");
  // Ảnh đính kèm: OpenCode nhận theo đường dẫn file, nên ghi tạm ra thư mục làm việc (ghi đè mỗi lượt).
  const files = (images || []).map((im, i) => {
    const f = path.join(dir, "anh-" + (i + 1) + "." + (im.mediaType.split("/")[1] || "png").replace("jpeg", "jpg"));
    fs.writeFileSync(f, Buffer.from(im.data, "base64"));
    return f;
  });
  const args = buildArgs({ model: config.model, sessionId: session.sessionId, userText, files });

  mcp.setOnCall(emit);
  await new Promise((resolve, reject) => {
    const child = spawn(bin, args, { cwd: dir, env: childEnv(), windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    let buf = "", errBuf = "", gotText = false, errMsg = "", aborted = false;
    const usage = { input: 0, output: 0, cacheRead: 0 };
    const onAbort = () => {
      aborted = true;
      try { if (process.platform === "win32") spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true }); else child.kill("SIGTERM"); } catch { /* tiến trình đã thoát */ }
    };
    if (signal) { if (signal.aborted) onAbort(); else signal.addEventListener("abort", onAbort, { once: true }); }
    const onLine = (line) => {
      let ev; try { ev = JSON.parse(line); } catch { return; }
      if (ev.sessionID) session.sessionId = ev.sessionID;
      const p = ev.part || {};
      if (ev.type === "text" && p.text) { emit({ type: "text", text: (gotText ? "\n\n" : "") + p.text }); gotText = true; }
      else if (ev.type === "step_finish" && p.tokens) {
        const t = p.tokens, c = t.cache || {};
        usage.input += (t.input || 0) + (c.read || 0) + (c.write || 0); usage.output += t.output || 0; usage.cacheRead += c.read || 0;
      } else if (ev.type === "error") {
        const er = ev.error || ev;
        errMsg = String(er.data?.message || er.message || er.name || JSON.stringify(er)).slice(0, 600);
      }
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
      // Khác OmniSeller: ở đây kết quả đi qua công cụ nộp bản, nên OpenCode kết thúc không kèm chữ vẫn là bình thường.
      if (!errMsg && code === 0) {
        emit({ type: "usage", input: usage.input, output: usage.output, cacheRead: usage.cacheRead, model: config.model && config.model !== "default" ? config.model : "OpenCode" });
        return resolve();
      }
      reject(new Error(errMsg || errBuf.trim().slice(-600) || ("OpenCode kết thúc bất thường (mã thoát " + code + ")")));
    });
  });
}

export function explain(e) {
  const m = String(e?.message || e);
  if (e?.code === "ENOENT" || /cli-missing/.test(m)) return "Không tìm thấy OpenCode CLI trên máy này. Cài OpenCode rồi mở lại app.";
  if (/unauthor|auth|api key|credential|login|401/i.test(m)) return 'OpenCode chưa đăng nhập nhà cung cấp cho mô hình này. Mở cửa sổ dòng lệnh, chạy "opencode auth login", rồi thử lại. (' + m.slice(0, 160) + ")";
  if (/model.*not found|unknown model|ProviderModelNotFound/i.test(m)) return "OpenCode không có mô hình đã chọn. Chọn mô hình khác ở phần Nguồn AI.";
  if (/limit|quota|rate|429/i.test(m)) return "Tài khoản OpenCode đang chạm giới hạn sử dụng. Chờ một lát rồi thử lại. (" + m.slice(0, 160) + ")";
  return "OpenCode báo lỗi: " + m;
}
