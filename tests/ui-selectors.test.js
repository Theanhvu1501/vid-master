import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import os from "os";
import path from "path";
import { createRequire } from "module";
import { fileURLToPath } from "url";
import { DEFAULTS, mergeSelectors, sel, selectorInfo, configureSelectors, refreshSelectors, findVisible, findAny } from "../sheet/ui-selectors.js";

const tmpCache = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), "vm-uisel-")), "ui-selectors.json");
const res = (status, body, etag = "") => ({ status, ok: status >= 200 && status < 300, headers: { get: (h) => (h.toLowerCase() === "etag" ? etag : null) }, json: async () => body });

test("mặc định giữ đúng selector app đang dùng", () => {
  assert.deepEqual(DEFAULTS.addThumbnail, ["ytcp-thumbnail-editor #add-photo-icon"]);
  assert.deepEqual(DEFAULTS.createIcon, ["ytcp-button.ytcpAppHeaderCreateIcon"]);
  assert.deepEqual(DEFAULTS.doneButton, ["#done-button"]);
  assert.deepEqual(DEFAULTS.thumbnailFileInput, []);
});

test("DEFAULTS của app khớp bộ mặc định trên license-server (nếu có repo cạnh bên)", (t) => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const f = path.resolve(here, "../../license-server/public/js/ui-selectors-schema.js");
  if (!fs.existsSync(f)) return t.skip("không có repo license-server cạnh bên");
  const S = createRequire(import.meta.url)(f);
  assert.deepEqual({ ...DEFAULTS }, S.defaults());
});

test("mergeSelectors: khóa sai/thiếu giữ mặc định, khóa đúng được thay, khóa lạ bị bỏ", () => {
  const { selectors, bad } = mergeSelectors({
    addThumbnail: [" #new ", "#new", "ytcp-thumbnail-editor #add-photo-icon"],
    doneButton: [],               // bắt buộc mà rỗng -> sai
    nextButton: "#next",          // không phải mảng -> sai
    thumbnailFileInput: [],       // tùy chọn được rỗng
    unknownKey: ["#x"],
  });
  assert.deepEqual(selectors.addThumbnail, ["#new", "ytcp-thumbnail-editor #add-photo-icon"]);
  assert.deepEqual(selectors.doneButton, DEFAULTS.doneButton);
  assert.deepEqual(selectors.nextButton, DEFAULTS.nextButton);
  assert.deepEqual(selectors.thumbnailFileInput, []);
  assert.equal(selectors.unknownKey, undefined);
  assert.deepEqual(bad.sort(), ["doneButton", "nextButton"]);
  assert.deepEqual(mergeSelectors(null).selectors, mergeSelectors({}).selectors);
});

test("refresh: lấy từ server, lưu cache; server chết thì dùng cache; không có cache thì mặc định", async () => {
  const cacheFile = tmpCache();
  const calls = [];
  configureSelectors({ getBase: () => "http://s/", getToken: () => "T", cacheFile, fetchImpl: async (u, o) => { calls.push({ u, o }); return res(200, { version: 7, selectors: { addThumbnail: ["#a", "#b"] } }, '"uisel-7"'); } });
  assert.equal(selectorInfo().source, "default");
  const info = await refreshSelectors({ force: true });
  assert.deepEqual(info, { source: "server", version: 7 });
  assert.equal(calls[0].u, "http://s/api/app/ui-selectors");
  assert.equal(calls[0].o.headers.Authorization, "Bearer T");
  assert.deepEqual(sel("addThumbnail"), ["#a", "#b"]);
  assert.deepEqual(sel("doneButton"), DEFAULTS.doneButton, "khóa không gửi -> mặc định");
  assert.ok(fs.existsSync(cacheFile));

  // Khởi động lại app, server chết -> dùng bản đã lưu
  configureSelectors({ getBase: () => "http://s", getToken: () => "T", cacheFile, fetchImpl: async () => { throw new Error("ECONNREFUSED"); } });
  assert.deepEqual(selectorInfo(), { source: "cache", version: 7 });
  await refreshSelectors({ force: true });
  assert.deepEqual(sel("addThumbnail"), ["#a", "#b"]);

  // Server trả 500 -> vẫn giữ bản đã lưu
  configureSelectors({ getBase: () => "http://s", getToken: () => "T", cacheFile, fetchImpl: async () => res(500, {}) });
  await refreshSelectors({ force: true });
  assert.deepEqual(sel("addThumbnail"), ["#a", "#b"]);

  // Không có cache + chưa đăng nhập -> mặc định, không gọi mạng
  let n = 0;
  configureSelectors({ getBase: () => "http://s", getToken: () => "", cacheFile: tmpCache(), fetchImpl: async () => { n++; return res(200, {}); } });
  await refreshSelectors({ force: true });
  assert.equal(n, 0);
  assert.deepEqual(selectorInfo(), { source: "default", version: 0 });
  assert.deepEqual(sel("addThumbnail"), DEFAULTS.addThumbnail);
});

test("refresh: gửi If-None-Match theo bản đã lưu; 304 giữ nguyên; gọi dồn dập chỉ hỏi 1 lần", async () => {
  const cacheFile = tmpCache();
  fs.writeFileSync(cacheFile, JSON.stringify({ version: 3, selectors: { doneButton: ["#d"] } }));
  const seen = [];
  configureSelectors({ getBase: () => "http://s", getToken: () => "T", cacheFile, fetchImpl: async (u, o) => { seen.push(o.headers["If-None-Match"]); return res(304, null); } });
  await refreshSelectors({ force: true });
  assert.equal(seen[0], '"uisel-3"');
  assert.deepEqual(selectorInfo(), { source: "server", version: 3 });
  assert.deepEqual(sel("doneButton"), ["#d"]);
  await refreshSelectors();
  await refreshSelectors();
  assert.equal(seen.length, 1, "trong 1 phút không hỏi lại");
});

// Trang giả: mỗi selector -> danh sách phần tử { visible }
function fakePage(map) {
  const mk = (sel, i, v) => ({ id: `${sel}#${i}`, isVisible: async () => v });
  return {
    $$: async (s) => (map[s] || []).map((v, i) => mk(s, i, v)),
    $: async (s) => ((map[s] || []).length ? mk(s, 0, map[s][0]) : null),
  };
}

test("findVisible: bỏ qua bản trùng đang ẩn, thử selector dự phòng theo thứ tự", async () => {
  const page = fakePage({ "#a": [false, false], "#b": [false, true], "#c": [true] });
  const r = await findVisible(page, ["#a", "#b", "#c"]);
  assert.equal(r.el.id, "#b#1");
  assert.equal(r.index, 1);
  assert.equal(r.matched, 4);
  const none = await findVisible(page, ["#a", "#zzz"]);
  assert.equal(none.el, null);
  assert.equal(none.matched, 2, "báo được là có phần tử nhưng đều ẩn");
  assert.equal((await findVisible(page, "#c")).el.id, "#c#0", "nhận cả 1 selector dạng chuỗi");
  assert.equal((await findVisible(page, [])).el, null);
  assert.equal((await findAny(page, ["#zzz", "#a"])).selector, "#a");
});
