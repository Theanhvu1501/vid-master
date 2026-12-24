// Mở app không được nạp sẵn thư viện nặng. Đo thật (bản dev): nạp sẵn thì tiến trình chính ~220 MB và
// cửa sổ hiện sau ~18 giây; nạp khi dùng thì ~120 MB và ~4 giây. Riêng googleapis ~90 MB và ~10 giây.
//
// Test đi theo chuỗi `import ... from "./x.js"` TĨNH bắt đầu từ electron-main.js (đúng những gì Node nạp
// lúc mở app) và cấm bất kỳ file nào trong chuỗi đó import tĩnh một thư viện nặng. Muốn dùng thì nạp
// trễ: createRequire(...)("tên") bên trong hàm, hoặc `await import("tên")`.

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const HEAVY = ["googleapis", "playwright-core", "puppeteer-core", "xlsx", "node-telegram-bot-api", "discord.js"];

// Chỉ bắt import/export TĨNH ở đầu câu lệnh; `await import("x")` và require() trong hàm không khớp.
const STATIC_IMPORT = /^\s*(?:import|export)\b[^;'"]*?from\s*["']([^"']+)["']|^\s*import\s*["']([^"']+)["']/gm;

export function staticImportsOf(code) {
  const out = [];
  for (const m of code.matchAll(STATIC_IMPORT)) out.push(m[1] || m[2]);
  return out;
}

function startupGraph(entry) {
  const seen = new Map(); // file tuyệt đối -> danh sách specifier
  const todo = [path.join(ROOT, entry)];
  while (todo.length) {
    const file = todo.pop();
    if (seen.has(file)) continue;
    const specs = staticImportsOf(fs.readFileSync(file, "utf8"));
    seen.set(file, specs);
    for (const s of specs) {
      if (!s.startsWith(".")) continue;
      const next = path.resolve(path.dirname(file), s);
      if (fs.existsSync(next) && /\.(js|mjs)$/.test(next)) todo.push(next);
    }
  }
  return seen;
}

test("staticImportsOf: bắt import tĩnh, bỏ qua import() động và require trong hàm", () => {
  const code = [
    'import a from "googleapis";',
    'import { b } from "./b.js";',
    'export { c } from "./c.js";',
    'import "./side.js";',
    'const x = await import("xlsx");',
    'const y = () => require("playwright-core");',
    '// import z from "puppeteer-core";',
  ].join("\n");
  assert.deepEqual(staticImportsOf(code), ["googleapis", "./b.js", "./c.js", "./side.js"]);
});

test("mở app không nạp sẵn thư viện nặng (chuỗi import tĩnh từ electron-main.js)", () => {
  const graph = startupGraph("electron-main.js");
  assert.ok(graph.size > 20, `chuỗi import quá ngắn (${graph.size} file) — bộ quét có hỏng không?`);
  const bad = [];
  for (const [file, specs] of graph) {
    for (const s of specs) if (HEAVY.includes(s)) bad.push(`${path.relative(ROOT, file).replace(/\\/g, "/")} -> ${s}`);
  }
  assert.deepEqual(bad, [], "Các file này nạp sẵn thư viện nặng lúc mở app; hãy nạp trễ bên trong hàm");
});
