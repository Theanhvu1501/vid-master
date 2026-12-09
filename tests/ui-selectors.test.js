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
  assert.deepEqual(DEFAULTS.addThumbnail, ["ytcp-thumbnail-editor #add-photo-icon", "#add-photo-icon"]);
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

// ── Tự động hóa / Mẻ: chỗ trống {x}, XPath, locate ──
import { fillVars, selFor, locate } from "../sheet/ui-selectors.js";

test("mặc định Tự động hóa / Mẻ giữ đúng selector script GPM gốc", () => {
  assert.deepEqual(selFor("thumbVideoTitle", { n: 3 }), ["xpath=(//a[@id='video-title'])[3]"]);
  assert.deepEqual(selFor("schedTimeInput", { timeInput: 5 }), ['xpath=//*[@id="input-5"]/input']);
  assert.deepEqual(selFor("schedScheduleButton", { nth: 2 }), ['xpath=(//button[@aria-label="Schedule"])[2]']);
  assert.deepEqual(DEFAULTS.autoFilterScheduled, ["#checkbox-label-4"]);
  assert.deepEqual(DEFAULTS.autoFilterDraft, ["#checkbox-label-2"]);
  assert.deepEqual(DEFAULTS.thumbCloseAfterDone, ['#close-button[slot="secondary-footer"]']);
});

test("fillVars: điền chỗ trống có giá trị, giữ nguyên chỗ trống thiếu", () => {
  assert.equal(fillVars("(//a)[{n}]/b[{card}]", { n: 2, card: 0 }), "(//a)[2]/b[0]");
  assert.equal(fillVars("#x-{row}", {}), "#x-{row}");
  assert.equal(fillVars("#plain"), "#plain");
});

// Trang giả theo kiểu locator của Playwright: map selector -> danh sách { visible }
function fakeLocPage(map, seen = []) {
  return {
    locator: (s) => {
      seen.push(s);
      const items = map[s] || [];
      const one = (i) => ({ _s: s, _i: i, isVisible: async () => !!items[i]?.visible, count: async () => items.length });
      return { count: async () => items.length, first: () => one(0) };
    },
  };
}

test("locate: thử dự phòng theo thứ tự, ưu tiên cái đang hiện; '(//' tự thêm xpath=", async () => {
  configureSelectors({ cacheFile: tmpCache() });
  const seen = [];
  const page = fakeLocPage({ "xpath=(//a[@id='video-title'])[2]": [{ visible: true }] }, seen);
  const r = await locate(page, "thumbVideoTitle", { n: 2 });
  assert.equal(r.loc._s, "xpath=(//a[@id='video-title'])[2]");
  assert.equal(r.missing, undefined);

  // cấu hình web có selector mới đứng đầu (dạng "(//" không tiền tố) + giữ cái cũ dự phòng
  configureSelectors({ getBase: () => "http://s", getToken: () => "T", cacheFile: tmpCache(), fetchImpl: async () => res(200, { version: 9, selectors: { thumbVideoTitle: ["(//new-title)[{n}]", "xpath=(//a[@id='video-title'])[{n}]"] } }) });
  await refreshSelectors({ force: true });
  const p2 = fakeLocPage({ "xpath=(//new-title)[1]": [{ visible: false }], "xpath=(//a[@id='video-title'])[1]": [{ visible: true }] });
  const r2 = await locate(p2, "thumbVideoTitle", { n: 1 });
  assert.equal(r2.loc._s, "xpath=(//a[@id='video-title'])[1]", "cái đầu đang ẩn -> dùng cái đang hiện");
  assert.equal(r2.index, 1);
});

test("locate: preferVisible=false lấy ngay phần tử ẩn (input file); không có gì thì chờ rồi báo missing", async () => {
  configureSelectors({ cacheFile: tmpCache() });
  const page = fakeLocPage({ "xpath=//input[@type='file']": [{ visible: false }] });
  const t0 = Date.now();
  const r = await locate(page, "thumbFileInput", null, { waitMs: 5000, preferVisible: false });
  assert.ok(Date.now() - t0 < 500, "không được chờ phần tử ẩn hiện ra");
  assert.equal(r.loc._s, "xpath=//input[@type='file']");

  const none = await locate(fakeLocPage({}), "thumbImportFromVideo", null, { waitMs: 50, intervalMs: 10 });
  assert.equal(none.missing, true);
  assert.equal(none.loc._s, "#import-from-video-button");
});
