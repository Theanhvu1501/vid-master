// Các nhóm tính năng nạp trễ (ipc/): bộ nạp phải đúng, và danh sách kênh phải khớp với mã thật.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { IPC_GROUPS, createLazyIpc } from "../ipc/lazy-groups.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");
// Kênh đăng ký trong mã: ipcMain.handle("x", ...) và guardedHandler("x", ...) (nhóm tự động hoá).
const channelsIn = (code) => [...code.matchAll(/(?:ipcMain\.handle|guardedHandler)\(\s*"([^"]+)"/g)].map((m) => m[1]);

function fakeIpc() {
  const handlers = new Map();
  return { handlers, handle(ch, fn) { if (handlers.has(ch)) throw new Error("trùng " + ch); handlers.set(ch, fn); }, invoke: (ch, ...a) => handlers.get(ch)({ sender: "ui" }, ...a) };
}
const quiet = { error() {} };

for (const g of IPC_GROUPS) {
  test(`nhóm ${g.name}: danh sách kênh trong IPC_GROUPS khớp đúng với ipc/${g.name}.js`, () => {
    const inFile = channelsIn(read(path.join("ipc", g.file))).sort();
    assert.deepEqual([...g.channels].sort(), inFile);
    assert.equal(new Set(g.channels).size, g.channels.length, "kênh bị lặp");
  });
}

test("không kênh nào vừa nằm trong nhóm nạp trễ vừa đăng ký thẳng trong electron-main.js (Electron sẽ ném lỗi lúc mở app)", () => {
  const core = new Set(channelsIn(read("electron-main.js")));
  const lazy = IPC_GROUPS.flatMap((g) => g.channels);
  assert.deepEqual(lazy.filter((c) => core.has(c)), []);
  assert.equal(new Set(lazy).size, lazy.length, "một kênh nằm ở hai nhóm");
});

test("electron-main.js cấp đủ mọi thứ các nhóm lấy từ ctx", () => {
  const main = read("electron-main.js");
  const block = main.slice(main.indexOf("const buildIpcContext = () => ({"), main.indexOf("registerLazyIpcGroups({"));
  assert.ok(block.length > 50, "không tìm thấy buildIpcContext trong electron-main.js");
  const provided = new Set(block.match(/[A-Za-z_$][\w$]*/g));
  for (const g of IPC_GROUPS) {
    const code = read(path.join("ipc", g.file));
    const m = code.match(/const \{([^}]*)\} = ctx;/);
    assert.ok(m, `${g.name}: không thấy dòng "const { ... } = ctx;"`);
    const wanted = m[1].split(",").map((x) => x.trim()).filter((x) => x && x !== "ipcMain");
    for (const x of code.matchAll(/\bctx\.([A-Za-z_$][\w$]*)/g)) wanted.push(x[1]);
    assert.deepEqual(wanted.filter((n) => !provided.has(n)), [], `${g.name} cần những tên này mà buildIpcContext không cấp`);
  }
});

test("chưa gọi thì chưa nạp; gọi kênh đầu tiên mới nạp, và chỉ nạp MỘT lần dù gọi dồn dập", async () => {
  const ipc = fakeIpc(); let loads = 0;
  const groups = [{ name: "a", file: "./a.js", channels: ["a:one", "a:two"] }, { name: "b", file: "./b.js", channels: ["b:one"] }];
  const load = async (file) => { loads++; await new Promise((r) => setTimeout(r, 5)); return { register({ ipcMain, tag }) {
    ipcMain.handle(file === "./a.js" ? "a:one" : "b:one", (e, x) => `${tag}:${file}:${e.sender}:${x}`);
    if (file === "./a.js") ipcMain.handle("a:two", () => "two");
  } }; };
  const lazy = createLazyIpc({ ipcMain: ipc, groups, load, makeCtx: () => ({ tag: "T" }), log: quiet });
  assert.deepEqual([...ipc.handlers.keys()].sort(), ["a:one", "a:two", "b:one"], "mọi kênh phải có handler giữ chỗ ngay từ đầu");
  assert.equal(loads, 0);
  assert.equal(lazy.isLoaded("a"), false);
  const r = await Promise.all([ipc.invoke("a:one", 1), ipc.invoke("a:two"), ipc.invoke("a:one", 2)]);
  assert.deepEqual(r, ["T:./a.js:ui:1", "two", "T:./a.js:ui:2"]);
  assert.equal(loads, 1, "nhóm a chỉ được nạp một lần");
  assert.equal(lazy.isLoaded("b"), false, "nhóm b chưa ai gọi thì chưa nạp");
  assert.equal(await ipc.invoke("b:one", 9), "T:./b.js:ui:9");
  assert.equal(loads, 2);
});

test("ctx giữ được getter: nhóm đọc ra giá trị HIỆN TẠI của biến có thể bị gán lại (mainWindow)", async () => {
  const ipc = fakeIpc(); let win = "cũ";
  const groups = [{ name: "a", file: "./a.js", channels: ["a:win"] }];
  const load = async () => ({ register(ctx) { ctx.ipcMain.handle("a:win", () => ctx.mainWindow); } });
  createLazyIpc({ ipcMain: ipc, groups, load, makeCtx: () => ({ get mainWindow() { return win; } }), log: quiet });
  assert.equal(await ipc.invoke("a:win"), "cũ");
  win = "mới";
  assert.equal(await ipc.invoke("a:win"), "mới");
});

test("nạp hỏng thì lần gọi sau thử lại, không kẹt ở lỗi cũ; lỗi được trả về cho giao diện", async () => {
  const ipc = fakeIpc(); let n = 0;
  const groups = [{ name: "a", file: "./a.js", channels: ["a:one"] }];
  const load = async () => { if (++n === 1) throw new Error("đọc file lỗi"); return { register({ ipcMain }) { ipcMain.handle("a:one", () => "ok"); } }; };
  createLazyIpc({ ipcMain: ipc, groups, load, makeCtx: () => ({}), log: quiet });
  await assert.rejects(() => ipc.invoke("a:one"), /đọc file lỗi/);
  assert.equal(await ipc.invoke("a:one"), "ok");
});

test("kênh khai trong danh sách nhưng file nhóm không đăng ký -> báo lỗi rõ ràng thay vì treo", async () => {
  const ipc = fakeIpc();
  const groups = [{ name: "a", file: "./a.js", channels: ["a:one", "a:missing"] }];
  const load = async () => ({ register({ ipcMain }) { ipcMain.handle("a:one", () => 1); } });
  createLazyIpc({ ipcMain: ipc, groups, load, makeCtx: () => ({}), log: quiet });
  await assert.rejects(() => ipc.invoke("a:missing"), /không có handler cho kênh "a:missing"/);
});

test("file nhóm đăng ký kênh chưa khai trong danh sách -> ghi lỗi ra log để lộ ngay khi chạy", async () => {
  const ipc = fakeIpc(); const errs = [];
  const groups = [{ name: "a", file: "./a.js", channels: ["a:one"] }];
  const load = async () => ({ register({ ipcMain }) { ipcMain.handle("a:one", () => 1); ipcMain.handle("a:extra", () => 2); } });
  createLazyIpc({ ipcMain: ipc, groups, load, makeCtx: () => ({}), log: { error: (m) => errs.push(m) } });
  await ipc.invoke("a:one");
  assert.equal(errs.length, 1);
  assert.match(errs[0], /a:extra/);
});

test("mọi import tương đối trong ipc/ (tĩnh lẫn import() động) trỏ tới file có thật", () => {
  const dir = path.join(ROOT, "ipc");
  const bad = [];
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith(".js"))) {
    const code = fs.readFileSync(path.join(dir, f), "utf8");
    for (const m of code.matchAll(/(?:from\s*|import\(\s*)["'](\.{1,2}\/[^"']+)["']/g)) {
      if (!fs.existsSync(path.resolve(dir, m[1]))) bad.push(`ipc/${f} -> ${m[1]}`);
    }
  }
  assert.deepEqual(bad, []);
});
