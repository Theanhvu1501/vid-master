// Kho proxy dùng chung (sheet/proxy-pool.js): thêm, xóa, giao riêng cho tài khoản, kiểm tra, không lộ mật khẩu.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createProxyPool } from "../sheet/proxy-pool.js";
import { proxiesFor } from "../sheet/twitch-store.js";

const box = { available: () => true, encrypt: (t) => Buffer.from(t).toString("hex"), decrypt: (t) => Buffer.from(t, "hex").toString() };
function withDir(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pool-")), old = process.env.SHARED_SETTINGS_DIR;
  process.env.SHARED_SETTINGS_DIR = dir;
  try { return fn(dir); } finally { if (old === undefined) delete process.env.SHARED_SETTINGS_DIR; else process.env.SHARED_SETTINGS_DIR = old; fs.rmSync(dir, { recursive: true, force: true }); }
}

test("thêm: nhận nhiều dạng, bỏ trùng, dòng sai không chặn dòng đúng; file trên đĩa và danh sách công khai không có mật khẩu", () => withDir((dir) => {
  const pool = createProxyPool(box);
  assert.deepEqual(pool.add("1.1.1.1:8000:user:s3cret\nrác\nhttp://user:s3cret@1.1.1.1:8000\nsocks5://2.2.2.2:1080"), { added: 2, duplicates: 1, errors: ["Dòng 2 không đọc được"] });
  assert.equal(fs.readFileSync(path.join(dir, "proxy-pool.json"), "utf8").includes("s3cret"), false);
  const list = pool.publicList();
  assert.deepEqual(list.map((p) => [p.addr, p.scheme, p.hasAuth, p.assignedTo]), [["1.1.1.1:8000", "http", true, ""], ["2.2.2.2:1080", "socks5", false, ""]]);
  assert.equal(JSON.stringify(list).includes("s3cret"), false);
  assert.deepEqual(pool.urls(), ["http://user:s3cret@1.1.1.1:8000", "socks5://2.2.2.2:1080"]);
  assert.deepEqual(pool.add("1.1.1.1:8000:user:s3cret"), { added: 0, duplicates: 1, errors: [] });
  assert.equal(pool.remove(list[0].id), true); assert.equal(pool.remove("không-có"), false);
  assert.deepEqual(pool.stats(), { total: 1, free: 1 });
  pool.remove(list[1].id);
  assert.equal(fs.existsSync(path.join(dir, "proxy-pool.json")), false);
}));

test("giao proxy: mỗi tài khoản một cái, gọi lại trả đúng cái cũ, hết thì rỗng, trả lại kho thì dùng lại được", () => withDir(() => {
  const pool = createProxyPool(box);
  pool.add("1.1.1.1:1\n2.2.2.2:2");
  const a = pool.assign("A@x.com"), b = pool.assign("b@x.com");
  assert.notEqual(a, b); assert.equal(pool.assign("a@x.com"), a);
  assert.equal(pool.assign("c@x.com"), ""); assert.equal(pool.assign(""), "");
  assert.deepEqual(pool.stats(), { total: 2, free: 0 });
  assert.equal(pool.publicList().find((p) => p.assignedTo === "a@x.com").addr, new URL(a).host);
  assert.equal(pool.release("a@x.com"), 1);
  assert.equal(pool.assign("c@x.com"), a);
}));

test("kiểm tra: proxy chết không được giao, proxy đã kiểm tra là sống được ưu tiên", () => withDir(() => {
  const pool = createProxyPool(box);
  pool.add("1.1.1.1:1\n2.2.2.2:2\n3.3.3.3:3");
  const [p1, p2, p3] = pool.publicList();
  pool.setCheck(p1.id, { ok: false, error: "quá thời gian chờ" }); pool.setCheck(p3.id, { ok: true, ip: "9.9.9.9", ms: 120 });
  assert.deepEqual(pool.publicList().map((p) => p.check && p.check.ok), [false, null, true]);
  assert.deepEqual(pool.stats(), { total: 3, free: 2 });
  assert.deepEqual(pool.urls(), [pool.urlOf(p2.id), pool.urlOf(p3.id)]);   // proxy chết không vào vòng xoay khi tải
  assert.equal(pool.assign("a@x.com"), pool.urlOf(p3.id));
  assert.equal(pool.assign("b@x.com"), pool.urlOf(p2.id));
  assert.equal(pool.assign("c@x.com"), "");
}));

test("không mã hóa được thì từ chối lưu và coi như kho rỗng", () => withDir(() => {
  const off = createProxyPool({ available: () => false });
  assert.throws(() => off.add("1.1.1.1:1"), /không hỗ trợ mã hóa/);
  assert.deepEqual(off.urls(), []); assert.equal(off.canEncrypt(), false);
}));

test("proxiesFor: kho chung / danh sách riêng / không dùng", () => {
  const pool = { urls: () => ["p1", "p2"] };
  assert.deepEqual([proxiesFor("pool", { pool, own: ["o"] }), proxiesFor("own", { pool, own: ["o"] }), proxiesFor("none", { pool, own: ["o"] }), proxiesFor("pool", { own: ["o"] })], [["p1", "p2"], ["o"], [], []]);
});

// ------------------------------------------------------------------ hạn + tình trạng + bảng tổng hợp
import { statusOf, daysLeft, buildOverview } from "../sheet/proxy-pool.js";

const NOW = new Date(2026, 11, 28, 15, 0, 0);   // 28/12/2026

test("daysLeft + statusOf: hết hạn > chết > sắp hết hạn (≤ 7 ngày) > live > chưa rõ", () => {
  assert.deepEqual([daysLeft("2026-12-28", NOW), daysLeft("2026-12-27", NOW), daysLeft("2027-01-04", NOW), daysLeft("", NOW), daysLeft("rác", NOW)], [0, -1, 7, null, null]);
  assert.equal(daysLeft(new Date(2026, 11, 30, 23, 59).toISOString(), NOW), 2);
  const k = (p) => statusOf(p, NOW).key;
  assert.equal(k({ check: { ok: true }, expiresAt: "2026-12-27" }), "expired");
  assert.equal(k({ check: { ok: false }, expiresAt: "2027-06-01" }), "dead");
  assert.equal(k({ check: { ok: true }, expiresAt: "2027-01-04" }), "soon");
  assert.equal(k({ check: { ok: true }, expiresAt: "2026-12-28" }), "soon");        // hết hạn hôm nay vẫn còn dùng được tới hết ngày
  assert.equal(k({ check: { ok: true }, expiresAt: "2027-01-05" }), "live");
  assert.equal(k({ check: { ok: true } }), "live");
  assert.equal(k({ expiresAt: "2027-06-01" }), "unknown");
  assert.equal(k({}), "unknown");
});

test("hạn nhập tay: đặt lúc thêm hoặc sửa sau; proxy hết hạn không được giao và không vào vòng xoay", () => withDir(() => {
  const pool = createProxyPool(box);
  pool.add("1.1.1.1:1\n2.2.2.2:2", Date.now(), "2020-01-01");
  pool.add("3.3.3.3:3", Date.now(), "không phải ngày");
  const [a, b, c] = pool.publicList();
  assert.deepEqual([a.expiresAt, b.expiresAt, c.expiresAt], ["2020-01-01", "2020-01-01", ""]);
  assert.deepEqual(pool.urls(), [pool.urlOf(c.id)]);
  assert.deepEqual(pool.stats(), { total: 3, free: 1 });
  assert.equal(pool.setExpiry([a.id], "2099-01-01"), 1);
  assert.equal(pool.setExpiry([b.id], ""), 1);
  assert.throws(() => pool.setExpiry([a.id], "31/12/2026"), /Ngày không hợp lệ/);
  assert.deepEqual(pool.publicList().map((p) => p.expiresAt), ["2099-01-01", "", ""]);
  assert.equal(pool.urls().length, 3);
}));

test("buildOverview: ghép tên kênh theo địa chỉ, mượn hạn web khi kho chưa có hạn, liệt kê proxy kênh chưa có trong kho, đếm theo nhóm", () => {
  const poolList = [
    { id: "1", addr: "1.1.1.1:1", check: { ok: true }, expiresAt: "" },
    { id: "2", addr: "2.2.2.2:2", check: { ok: true }, expiresAt: "2027-06-01" },
    { id: "3", addr: "3.3.3.3:3", check: { ok: false }, expiresAt: "" },
    { id: "4", addr: "4.4.4.4:4", check: null, expiresAt: "2026-12-01" },
  ];
  const channels = [
    { name: "A", proxy: "http://1.1.1.1:1", proxyExpiresAt: new Date(2026, 11, 31, 23, 59).toISOString(), proxyExpiryProvider: "proxyno1" },
    { name: "B", proxy: "socks5://2.2.2.2:2", proxyExpiresAt: new Date(2026, 11, 29).toISOString() },
    { name: "C", proxy: "9.9.9.9:9", proxyExpiresAt: new Date(2026, 11, 20).toISOString(), proxyExpiryProvider: "nhập tay" },
    { name: "D", proxy: "http://9.9.9.9:9" }, { name: "E", proxy: "" }, { name: "F" },
  ];
  const o = buildOverview(poolList, channels, NOW);
  assert.deepEqual(o.proxies.map((p) => [p.addr, p.status, p.daysLeft, p.expirySource, p.channels.join()]), [
    ["1.1.1.1:1", "soon", 3, "proxyno1", "A"], ["2.2.2.2:2", "live", 155, "nhập tay", "B"], ["3.3.3.3:3", "dead", null, "", ""], ["4.4.4.4:4", "expired", -27, "nhập tay", ""]]);
  assert.deepEqual(o.others.map((p) => [p.addr, p.status, p.daysLeft, p.channels.join()]), [["9.9.9.9:9", "expired", -8, "C,D"]]);
  assert.deepEqual(o.summary, { live: 1, soon: 1, expired: 1, dead: 1, unknown: 0 });
  assert.deepEqual(buildOverview([], null, NOW), { proxies: [], others: [], summary: { live: 0, soon: 0, expired: 0, dead: 0, unknown: 0 } });
});

test("assignTo: nạp đúng proxy được chọn cho kênh, trả proxy cũ của kênh về kho, từ chối proxy đã gắn chỗ khác / hết hạn / chết", () => withDir(() => {
  const pool = createProxyPool(box);
  pool.add("1.1.1.1:1\n2.2.2.2:2\n3.3.3.3:3\n4.4.4.4:4");
  const [a, b, c, d] = pool.publicList();
  assert.equal(pool.assignTo("kênh A", a.id), pool.urlOf(a.id));
  assert.equal(pool.assignTo("kênh B", a.id), "");                      // đã gắn cho kênh A
  assert.equal(pool.assignTo("Kênh A", b.id), pool.urlOf(b.id));        // đổi proxy cho kênh A (không phân biệt hoa thường)
  assert.deepEqual(pool.publicList().map((p) => p.assignedTo), ["", "kênh a", "", ""]);
  pool.setExpiry([c.id], "2020-01-01"); pool.setCheck(d.id, { ok: false, error: "x" });
  assert.equal(pool.assignTo("kênh B", c.id), ""); assert.equal(pool.assignTo("kênh B", d.id), "");
  assert.equal(pool.assignTo("kênh B", ""), pool.urlOf(a.id));          // tự chọn: lấy cái còn trống dùng được
  assert.equal(pool.assignTo("kênh C", ""), ""); assert.equal(pool.assignTo("", a.id), ""); assert.equal(pool.assignTo("kênh C", "không-có"), "");
}));

// ---- Báo hạn và bảng profile (trang Kho proxy)
{
  const { alertCounts, buildProfileRows } = await import("../sheet/proxy-pool.js");
  const { test: t2 } = await import("node:test");
  const a2 = (await import("node:assert/strict")).default;
  const ov = {
    proxies: [{ id: "a", addr: "1.1.1.1:80", status: "live", daysLeft: 20, expiresAt: "2027-02-01" }, { id: "b", addr: "2.2.2.2:80", status: "expired", daysLeft: -2, expiresAt: "2026-12-01" }, { id: "c", addr: "3.3.3.3:80", status: "dead" }],
    others: [{ addr: "4.4.4.4:80", status: "soon", daysLeft: 3, expiresAt: "2027-01-01" }, { addr: "5.5.5.5:80", status: "unknown" }],
  };
  t2("alertCounts: đếm sắp hết hạn, hết hạn, chết ở cả kho lẫn proxy của kênh", () => {
    a2.deepEqual(alertCounts(ov), { soon: 1, expired: 1, dead: 1, total: 3 });
    a2.deepEqual(alertCounts(null), { soon: 0, expired: 0, dead: 0, total: 0 });
  });
  t2("buildProfileRows: ghép profile với kho và kênh, profile có vấn đề xếp trước", () => {
    const addr = (raw) => String(raw).split(":").slice(0, 2).join(":");
    const rows = buildProfileRows(
      [{ id: "p1", name: "Zed", rawProxy: "1.1.1.1:80:u:p" }, { id: "p2", name: "Anna", rawProxy: "2.2.2.2:80" }, { id: "p3", name: "Bo", rawProxy: "" }, { id: "p4", name: "Cat", rawProxy: "9.9.9.9:1" }, { id: "p5", name: "Dan", rawProxy: "4.4.4.4:80" }],
      ov, [{ name: "Kênh A", gpmProfileId: "p2" }], addr);
    a2.deepEqual(rows.map((r) => r.name), ["Anna", "Dan", "Cat", "Zed", "Bo"]);
    a2.deepEqual(rows[0], { id: "p2", name: "Anna", addr: "2.2.2.2:80", channel: "Kênh A", poolId: "b", status: "expired", daysLeft: -2, expiresAt: "2026-12-01" });
    a2.equal(rows[1].poolId, ""); a2.equal(rows[1].status, "soon");
    a2.equal(rows[2].status, "unknown"); a2.equal(rows[4].status, "none");
  });
  t2("buildProfileRows: proxy thô đọc không được thì coi như không có proxy, không ném lỗi", () => {
    const rows = buildProfileRows([{ id: "x", name: "X", rawProxy: "???" }], ov, [], () => { throw new Error("sai"); });
    a2.equal(rows[0].status, "none"); a2.equal(rows[0].addr, "");
  });
  t2("buildProfileRows: proxy socks5 của profile vẫn khớp với kho ghi host:port", () => {
    const rows = buildProfileRows([{ id: "s", name: "S", rawProxy: "socks5://2.2.2.2:80" }], ov, [], (raw) => raw);
    a2.equal(rows[0].poolId, "b"); a2.equal(rows[0].status, "expired"); a2.equal(rows[0].addr, "socks5://2.2.2.2:80");
  });
}

// ---- Sửa profile ngay trong GPM (trang Quản lý profile)
{
  const { updateGpmProfile, resetGpmVersionCache } = await import("../sheet/gpm-client.js");
  const { test: t3 } = await import("node:test");
  const a3 = (await import("node:assert/strict")).default;
  // GPM giả bản v3: nhớ profile, nhận POST update; `ignore` = trả success nhưng không đổi gì.
  const fakeGpm = (ignore) => {
    const prof = { id: "p1", name: "Cu", group_id: 1, note: "", raw_proxy: "" }; const calls = [];
    const json = (o) => ({ ok: true, status: 200, json: async () => o });
    const fetch = async (url, opt) => {
      if (opt && opt.method === "POST") { const b = JSON.parse(opt.body); calls.push(b); if (!ignore) { if (b.profile_name) prof.name = b.profile_name; if (b.group_id !== undefined) prof.group_id = b.group_id; if (b.note !== undefined) prof.note = b.note; } return json({ success: true }); }
      if (/\/profiles\/p1$/.test(url)) return json({ success: true, data: prof });
      if (/\/api\/v3\/profiles/.test(url)) return json({ success: true, data: [prof] });
      return { ok: false, status: 404, json: async () => ({}) };
    };
    return { fetch, calls, prof };
  };
  t3("updateGpmProfile: chỉ gửi trường được đổi và đọc lại để xác nhận", async () => {
    resetGpmVersionCache(); const g = fakeGpm(false);
    const after = await updateGpmProfile("h:1", "p1", { name: " Moi ", note: "ghi chu" }, { fetch: g.fetch });
    a3.deepEqual(g.calls, [{ profile_name: "Moi", note: "ghi chu" }]);
    a3.equal(after.name, "Moi"); a3.equal(after.note, "ghi chu");
  });
  t3("updateGpmProfile: GPM báo thành công mà không đổi thì báo lỗi, không coi là xong", async () => {
    resetGpmVersionCache(); const g = fakeGpm(true);
    await a3.rejects(() => updateGpmProfile("h:1", "p1", { name: "Moi", groupId: 2 }, { fetch: g.fetch }), /chưa đổi tên, nhóm/);
  });
  t3("updateGpmProfile: tên trống hoặc không có gì để đổi thì từ chối trước khi gọi GPM", async () => {
    resetGpmVersionCache(); const g = fakeGpm(false);
    await a3.rejects(() => updateGpmProfile("h:1", "p1", { name: "  " }, { fetch: g.fetch }), /để trống/);
    await a3.rejects(() => updateGpmProfile("h:1", "p1", {}, { fetch: g.fetch }), /Không có gì/);
    a3.equal(g.calls.length, 0);
  });
}
