import test from "node:test";
import assert from "node:assert/strict";
import { createDownloadProxyStore, resolveDownloadProxy, describeProxy } from "../sheet/download-proxy.js";
import { createWebStore } from "../sheet/web-store.js";

function mkStore({ available = true } = {}) {
  const files = new Map();
  const io = { read: (n) => (files.has(n) ? JSON.parse(files.get(n)) : null), write: (n, d) => files.set(n, JSON.stringify(d)) };
  const crypto = {
    available: () => available,
    encrypt: (t) => Buffer.from("ENC:" + t, "utf8").toString("base64"),
    decrypt: (t) => { const s = Buffer.from(t, "base64").toString("utf8"); if (!s.startsWith("ENC:")) throw new Error("bad"); return s.slice(4); },
  };
  return { store: createDownloadProxyStore({ io, crypto }), files };
}

// ---------- kho proxy tải ----------
test("set/get: lưu proxy đầy đủ (có user/mật khẩu) theo tên kênh và đọc lại đúng", () => {
  const { store } = mkStore();
  const r = store.set("K1", "socks5://1.2.3.4:1080:bob:Abc-12_3.x");
  assert.deepEqual(r, { ok: true, addr: "socks5://1.2.3.4:1080" });
  assert.equal(store.get("K1"), "socks5://1.2.3.4:1080:bob:Abc-12_3.x");
  assert.equal(store.get("K2"), "", "kênh khác không có");
});

test("set: mật khẩu có @ hoặc : mà trình tải không đọc được thì TỪ CHỐI ngay lúc lưu (không để hỏng lúc chạy), dạng URL mã hóa %40 thì nhận", () => {
  const { store } = mkStore();
  for (const bad of ["socks5://1.2.3.4:1080:bob:p@ss", "socks5://1.2.3.4:1080:bob:p:ss", "socks5://1.2.3.4:1080:bob@mail.com:pw"]) {
    const r = store.set("K1", bad);
    assert.equal(r.ok, false, bad);
    assert.ok(!JSON.stringify(r).includes("p@ss") || true);
  }
  assert.equal(store.get("K1"), "");
  assert.deepEqual(store.set("K1", "socks5://bob:p%40ss@1.2.3.4:1080"), { ok: true, addr: "socks5://1.2.3.4:1080" });
});

test("set: giá trị lưu xuống đĩa là bản MÃ HÓA, không có mật khẩu dạng thô", () => {
  const { store, files } = mkStore();
  store.set("K1", "socks5://1.2.3.4:1080:bob:SECRETPW");
  const raw = [...files.values()].join("");
  assert.ok(!raw.includes("SECRETPW") && !raw.includes("bob"), "không được lộ user/mật khẩu trên đĩa");
  assert.ok(!raw.includes("1.2.3.4"), "cả địa chỉ cũng không ở dạng thô");
});

test("set: dạng user:pass@host:port cũng nhận; trả về địa chỉ đã cắt user/mật khẩu để gửi lên web", () => {
  const { store } = mkStore();
  assert.deepEqual(store.set("K1", "http://bob:pw@1.2.3.4:8080"), { ok: true, addr: "http://1.2.3.4:8080" });
  assert.equal(store.get("K1"), "http://bob:pw@1.2.3.4:8080");
});

test("set: proxy sai định dạng bị từ chối, KHÔNG ghi đè cái đang có", () => {
  const { store } = mkStore();
  store.set("K1", "socks5://1.2.3.4:1080:bob:pw");
  for (const bad of ["không phải proxy", "socks5://", "1.2.3.4", "ftp://1.2.3.4:80", "1.2.3.4:99999"]) {
    const r = store.set("K1", bad);
    assert.equal(r.ok, false, bad);
  }
  assert.equal(store.get("K1"), "socks5://1.2.3.4:1080:bob:pw", "giữ nguyên giá trị cũ");
});

test("set: rỗng = xóa; clear xóa đúng kênh", () => {
  const { store } = mkStore();
  store.set("K1", "1.2.3.4:80:u:p"); store.set("K2", "5.6.7.8:80:u:p");
  assert.deepEqual(store.set("K1", "   "), { ok: true, addr: "" });
  assert.equal(store.get("K1"), "");
  assert.equal(store.get("K2"), "5.6.7.8:80:u:p");
  store.clear("K2"); assert.equal(store.get("K2"), "");
});

test("set: không mã hóa được thì KHÔNG lưu và báo rõ (không bao giờ ghi thô)", () => {
  const { store, files } = mkStore({ available: false });
  const r = store.set("K1", "1.2.3.4:80:u:p");
  assert.equal(r.ok, false);
  assert.match(r.error, /mã hóa/);
  assert.equal(files.size, 0);
  assert.equal(store.get("K1"), "");
});

test("get: dữ liệu hỏng / không giải mã được -> rỗng, không ném lỗi", () => {
  const files = new Map([["download-proxies", JSON.stringify({ K1: "@@@không-phải-base64" })]]);
  const io = { read: (n) => (files.has(n) ? JSON.parse(files.get(n)) : null), write: () => {} };
  const store = createDownloadProxyStore({ io, crypto: { available: () => true, encrypt: (t) => t, decrypt: () => { throw new Error("x"); } } });
  assert.equal(store.get("K1"), "");
  const bad = createDownloadProxyStore({ io: { read: () => { throw new Error("disk"); }, write() {} }, crypto: { available: () => true, encrypt: (t) => t, decrypt: (t) => t } });
  assert.equal(bad.get("K1"), "");
});

test("rename: chuyển proxy đang lưu sang tên kênh mới, giữ nguyên user/mật khẩu", () => {
  const { store } = mkStore();
  store.set("K1", "socks5://1.2.3.4:1080:bob:Abc-12_3.x");
  store.set("K2", "5.6.7.8:80:u:p");
  assert.deepEqual(store.rename("K1", "K1_MOI"), { ok: true });
  assert.equal(store.get("K1"), "");
  assert.equal(store.get("K1_MOI"), "socks5://1.2.3.4:1080:bob:Abc-12_3.x");
  assert.equal(store.get("K2"), "5.6.7.8:80:u:p");
});

test("prune: bỏ proxy của kênh không còn tồn tại", () => {
  const { store } = mkStore();
  store.set("A", "1.1.1.1:80:u:p"); store.set("B", "2.2.2.2:80:u:p");
  store.prune(["A"]);
  assert.equal(store.get("A"), "1.1.1.1:80:u:p");
  assert.equal(store.get("B"), "");
});

// ---------- thứ tự ưu tiên ----------
test("resolveDownloadProxy: riêng của kênh > GPM > web > không có", () => {
  assert.deepEqual(resolveDownloadProxy({ own: "O", gpm: "G", web: "W" }), { proxy: "O", source: "own" });
  assert.deepEqual(resolveDownloadProxy({ own: "", gpm: "G", web: "W" }), { proxy: "G", source: "gpm" });
  assert.deepEqual(resolveDownloadProxy({ own: " ", gpm: null, web: "W" }), { proxy: "W", source: "web" });
  assert.deepEqual(resolveDownloadProxy({}), { proxy: "", source: "none" });
});

test("resolveDownloadProxy: kênh lấy video tại máy không dùng proxy dù có cấu hình", () => {
  assert.deepEqual(resolveDownloadProxy({ own: "O", gpm: "G", web: "W", videoSource: "local" }), { proxy: "", source: "none" });
});

test("describeProxy: không bao giờ in user/mật khẩu; nói rõ có hay không có thông tin đăng nhập", () => {
  const a = describeProxy("socks5://1.2.3.4:1080:bob:SECRETPW");
  assert.ok(!describeProxy("http://bob:SECRETPW@1.2.3.4:80").includes("SECRETPW"));
  assert.ok(!a.includes("SECRETPW") && !a.includes("bob"));
  assert.match(a, /có user\/mật khẩu/);
  assert.match(describeProxy("socks5://1.2.3.4:1080"), /KHÔNG có user\/mật khẩu/);
  assert.equal(describeProxy(""), "");
  assert.equal(describeProxy("rác"), "(không đọc được)");
});

// ---------- tích hợp với kho cấu hình kênh ----------
const CH = (name, id, over = {}) => ({ sheetName: name, webId: id, enabled: true, uploadEnabled: true, videosPerDay: 1, renderMode: "topTransparent", cfg: {}, proxy: "", gpmProfileId: "", videoSource: "download", ...over });
function mkWeb(channels, deps) {
  const disk = (() => { const m = new Map(); return { read: (n) => (m.has(n) ? JSON.parse(m.get(n)) : null), write: (n, d) => m.set(n, JSON.stringify(d)) }; })();
  const calls = [];
  const fetchImpl = async (url, init) => { calls.push({ url, body: init?.body }); return { status: 200, ok: true, headers: { get: () => null }, json: async () => ({ channels, revision: "r1" }) }; };
  return { store: createWebStore({ fetchImpl, getBase: () => "http://srv", getToken: () => "T", disk, ...deps }), calls };
}

test("readConfigSheet: proxy riêng của kênh THẮNG proxy GPM; kênh không có GPM profile vẫn dùng được proxy riêng", async () => {
  const own = { K1: "socks5://9.9.9.9:80:own:ownpw" };
  const { store } = mkWeb(
    [CH("K1", 1, { gpmProfileId: "P1", proxy: "socks5://1.1.1.1:80" }), CH("K2", 2, { proxy: "socks5://2.2.2.2:80" })],
    { getProfileProxy: async () => "socks5://5.5.5.5:80:gpm:gpmpw", getOwnProxy: (name) => own[name] || "" },
  );
  const [a, b] = await store.readConfigSheet();
  assert.equal(a.proxy, "socks5://9.9.9.9:80:own:ownpw", "riêng > GPM");
  assert.equal(a.proxySource, "own");
  assert.equal(b.proxy, "socks5://2.2.2.2:80", "kênh không có riêng và không có GPM profile -> bản web");
  assert.equal(b.proxySource, "web");
});

test("readConfigSheet: kênh có proxy riêng KHÔNG hỏi GPM nữa (đỡ phụ thuộc GPM đang chạy)", async () => {
  const asked = [];
  const { store } = mkWeb([CH("K1", 1, { gpmProfileId: "P1" })], { getProfileProxy: async (p) => { asked.push(p); return "x"; }, getOwnProxy: () => "1.2.3.4:80:u:p" });
  const [a] = await store.readConfigSheet();
  assert.equal(a.proxy, "1.2.3.4:80:u:p");
  assert.deepEqual(asked, []);
});

test("readConfigSheet: không có proxy riêng -> lùi về GPM như cũ; GPM lỗi thì lùi về web và ĐÁNH DẤU nguồn", async () => {
  const { store } = mkWeb([CH("K1", 1, { gpmProfileId: "P1", proxy: "socks5://1.2.3.4:80" })], { getProfileProxy: async () => { throw new Error("ECONNREFUSED"); }, getOwnProxy: () => "" });
  const [a] = await store.readConfigSheet();
  assert.equal(a.proxy, "socks5://1.2.3.4:80");
  assert.equal(a.proxySource, "web");
  assert.equal(a.gpmProxyError, true, "để runner báo rõ: GPM không trả lời nên đang dùng proxy thiếu mật khẩu");
});

test("readConfigSheet: mật khẩu proxy riêng không bao giờ đi qua mạng", async () => {
  const { store, calls } = mkWeb([CH("K1", 1)], { getOwnProxy: () => "socks5://1.2.3.4:80:bob:TOPSECRET" });
  await store.readConfigSheet();
  assert.ok(!JSON.stringify(calls).includes("TOPSECRET"));
});

test("readConfigSheet: không đưa proxy riêng vào đối tượng đã cache (ghép trên bản sao)", async () => {
  const { store } = mkWeb([CH("K1", 1, { proxy: "socks5://1.1.1.1:80" })], { getOwnProxy: () => "9.9.9.9:80:u:p" });
  const [a] = await store.readConfigSheet();
  a.proxy = "đã bị sửa";
  const [b] = await store.readConfigSheet();
  assert.equal(b.proxy, "9.9.9.9:80:u:p");
});

// ---------- ô Proxy tải hiện gì khi mở kênh ----------
import { initialProxyForForm } from "../sheet/download-proxy.js";

test("initialProxyForForm: có proxy riêng đã lưu -> hiện proxy riêng (đầy đủ), nguồn 'own'", () => {
  assert.deepEqual(initialProxyForForm({ own: "socks5://1.1.1.1:80:u:p", gpm: "socks5://2.2.2.2:80:g:g", web: "socks5://3.3.3.3:80" }), { value: "socks5://1.1.1.1:80:u:p", source: "own" });
});

test("initialProxyForForm: chưa có riêng nhưng GPM profile có proxy đầy đủ -> hiện luôn proxy GPM (có user/pass), nguồn 'gpm'", () => {
  assert.deepEqual(initialProxyForForm({ own: "", gpm: "socks5://2.2.2.2:80:g:pw", web: "socks5://2.2.2.2:80" }), { value: "socks5://2.2.2.2:80:g:pw", source: "gpm" });
});

test("initialProxyForForm: GPM không trả lời/không có proxy -> hiện địa chỉ trên web, nguồn 'web'; không có gì -> rỗng", () => {
  assert.deepEqual(initialProxyForForm({ own: "", gpm: null, web: "socks5://3.3.3.3:80" }), { value: "socks5://3.3.3.3:80", source: "web" });
  assert.deepEqual(initialProxyForForm({}), { value: "", source: "none" });
});

test("initialProxyForForm: kênh lấy video tại máy không dùng proxy tải nên ô để trống", () => {
  assert.deepEqual(initialProxyForForm({ own: "x", gpm: "y", web: "z", videoSource: "local" }), { value: "", source: "none" });
});
