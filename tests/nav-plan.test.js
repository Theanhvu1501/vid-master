// Menu trái gộp theo việc: sơ đồ (sheet/nav-plan.cjs) phải khớp với các nút thật trong renderer.html.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const Nav = require("../sheet/nav-plan.cjs");
const html = fs.readFileSync(path.join(ROOT, "renderer.html"), "utf8");

// Mọi nút menu thật trong trang, dạng "tab" hoặc "tab/sub"
const domKeys = [...html.matchAll(/<button class="tab-button[^"]*" data-tab="([a-z0-9-]+)"(?: data-sub="([a-z0-9-]+)")?/g)].map((m) => Nav.keyOf(m[1], m[2]));
const planKeys = Nav.MENU.flatMap((m) => (m.tab ? [Nav.keyOf(m.tab)] : m.items.map((it) => Nav.keyOf(it.tab, it.sub))));

test("mọi nút menu trong renderer.html đều có chỗ trong sơ đồ (không trang nào bị rơi ra ngoài)", () => {
  assert.ok(domKeys.length >= 20, "đọc được các nút menu từ renderer.html");
  for (const k of domKeys) assert.ok(planKeys.includes(k), "trang chưa có trong sơ đồ menu: " + k);
});

test("sơ đồ không trỏ tới trang không tồn tại và không lặp trang", () => {
  for (const k of planKeys) assert.ok(domKeys.includes(k), "sơ đồ trỏ tới nút không có trong renderer.html: " + k);
  assert.equal(new Set(planKeys).size, planKeys.length, "một trang chỉ thuộc một chỗ trên menu");
});

test("menu gọn: không quá 11 mục ở cấp ngoài cùng, mỗi nhóm có từ 2 trang", () => {
  assert.ok(Nav.MENU.length <= 11, "menu có " + Nav.MENU.length + " mục");
  for (const g of Nav.GROUPS) {
    assert.ok(g.id && g.label, "nhóm phải có id và tên");
    assert.ok(g.items.length >= 2, "nhóm " + g.id + " chỉ có một trang thì không cần gộp");
    for (const it of g.items) assert.ok(it.label, "trang con phải có tên: " + Nav.keyOf(it.tab, it.sub));
  }
  assert.equal(new Set(Nav.GROUPS.map((g) => g.id)).size, Nav.GROUPS.length);
});

test("nhóm Tạo & nuôi kênh: ba cách tạo rồi tới nuôi kênh, trang nào cũng có lời giải thích", () => {
  const g = Nav.GROUPS.find((x) => x.id === "create-channel");
  assert.ok(g);
  assert.deepEqual(g.items.map((it) => Nav.keyOf(it.tab, it.sub)), ["onboard", "ai-channel", "automation/createchannel", "channel-nurture"]);
  assert.deepEqual(g.items.filter((it) => it.section).map((it) => it.tab), ["onboard", "channel-nurture"], "mỗi phần mở đầu bằng một tiêu đề");
});

test("mọi trang con đều có mô tả; nhóm có chia phần thì trang đầu phải mang tiêu đề phần", () => {
  for (const g of Nav.GROUPS) {
    for (const it of g.items) assert.ok(it.desc && it.desc.length > 20, "thiếu mô tả: " + g.id + " / " + it.label);
    if (g.items.some((it) => it.section)) assert.ok(g.items[0].section, "nhóm " + g.id + " có chia phần nhưng trang đầu không thuộc phần nào");
  }
});

test("gom theo việc: profile một chỗ, proxy một chỗ, mọi thứ về video một chỗ", () => {
  assert.equal(Nav.groupOf("profiles").id, "profile");
  assert.equal(Nav.groupOf("proxy-pool").id, "proxy");
  assert.equal(Nav.groupOf("automation", "proxycheck").id, "proxy");
  for (const t of ["download", "twitch", "render", "composer", "trim", "concat"]) assert.equal(Nav.groupOf(t).id, "video", t);
  assert.equal(Nav.groupOf("automation", "thumb").id, "video");
  assert.equal(Nav.groupOf("automation", "schedule").id, "video");
});

test("groupOf / itemOf: tìm đúng nhóm, phân biệt các trang con của Tự động hóa", () => {
  assert.equal(Nav.groupOf("onboard").id, "create-channel");
  assert.equal(Nav.groupOf("automation", "createchannel").id, "create-channel");
  assert.equal(Nav.groupOf("automation", "login").id, "profile");
  assert.equal(Nav.groupOf("automation"), null, "automation không có sub thì không thuộc nhóm nào");
  assert.equal(Nav.groupOf("sheet-watch"), null, "trang đứng riêng");
  assert.equal(Nav.groupOf("khong-co"), null);
  assert.equal(Nav.itemOf("ai-channel").label, "Từ profile đã đăng nhập");
  assert.equal(Nav.itemOf("sheet-watch"), null);
});

test("pickEntry: mở lại trang dùng lần trước nếu còn được phép, không thì trang đầu tiên được phép", () => {
  const g = Nav.GROUPS.find((x) => x.id === "video");
  const all = () => true;
  assert.equal(Nav.pickEntry(g, null, all), "download");
  assert.equal(Nav.pickEntry(g, "twitch", all), "twitch");
  assert.equal(Nav.pickEntry(g, "khong-con", all), "download");
  assert.equal(Nav.pickEntry(g, "twitch", (k) => k !== "twitch"), "download", "trang nhớ đã bị ẩn theo quyền");
  assert.equal(Nav.pickEntry(g, null, (k) => k === "get-url"), "get-url");
  assert.equal(Nav.pickEntry(g, null, () => false), null, "cả nhóm không dùng được");
});

test("renderer.html nạp sơ đồ và nav-groups TRƯỚC renderer.js, có stylesheet", () => {
  const iPlan = html.indexOf('<script src="sheet/nav-plan.cjs"></script>');
  const iNav = html.indexOf('<script src="nav-groups.js"></script>');
  const iRenderer = html.indexOf('<script src="renderer.js"></script>');
  assert.ok(iPlan > 0 && iPlan < iNav && iNav < iRenderer);
  assert.ok(html.includes('<link rel="stylesheet" href="nav-groups.css" />'));
});
