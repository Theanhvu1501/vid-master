import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const G = require("../sheet/channel-grid-core.cjs");

const F = (key, label, type, o = {}) => ({ key, label, type, section: "mode", ...o });
const schema = {
  modes: [{ id: "topTransparent" }, { id: "keepColor" }, { id: "composer" }],
  fields: [
    F("name", "Tên kênh", "name", { section: "core" }),
    F("enabled", "Bật", "bool", { section: "core" }),
    F("uploadEnabled", "Upload", "bool", { section: "core" }),
    F("videosPerDay", "Video mỗi ngày", "int", { section: "core", min: 0, max: 100 }),
    F("postTimes", "Giờ đăng", "times", { section: "core" }),
    F("monetized", "Kênh BKT", "bool", { section: "core" }),
    F("gpmProfileId", "GPM Profile ID", "gpm", { section: "core" }),
    F("renderMode", "Kiểu render", "enum", { section: "core", options: ["topTransparent", "keepColor", "composer"] }),
    F("presetName", "Preset", "text", { section: "core", modes: ["composer"] }),
    F("proxy", "Proxy tải", "proxy", { section: "core" }),
    F("opacity", "Độ mờ", "num", { modes: ["topTransparent"], min: 0, max: 1 }),
    F("keepColors", "Màu giữ lại", "hexlist", { modes: ["keepColor"] }),
    F("aiTitle", "AI", "bool", { modes: ["topTransparent", "keepColor", "composer"] }),
    F("aiThumbSamples", "Hình mẫu", "thumbSamples", { modes: ["topTransparent", "keepColor", "composer"] }),
  ],
};
const fd = (k) => schema.fields.find((f) => f.key === k);
const ch = (o) => ({ id: 1, name: "A", version: 3, enabled: true, renderMode: "topTransparent", params: {}, ...o });

test("columnsFor: chỉ hiện tham số của kiểu render có mặt, không có proxy/tên/hình mẫu", () => {
  const cols = G.columnsFor(schema, { groups: ["basic", "render"], channels: [ch({ renderMode: "keepColor" })] }).map((c) => c.key);
  assert.ok(cols.includes("keepColors"));
  assert.ok(!cols.includes("opacity"));
  assert.ok(!cols.includes("presetName"));
  for (const k of ["proxy", "name", "aiThumbSamples", "aiTitle"]) assert.ok(!cols.includes(k), k);
  const withAi = G.columnsFor(schema, { groups: ["ai"], channels: [ch({})] }).map((c) => c.key);
  assert.deepEqual(withAi, ["aiTitle"]);
});

test("applies: tham số render chỉ áp cho kiểu của kênh; AI áp mọi kiểu", () => {
  assert.equal(G.applies(fd("keepColors"), ch({ renderMode: "keepColor" })), true);
  assert.equal(G.applies(fd("keepColors"), ch({ renderMode: "topTransparent" })), false);
  assert.equal(G.applies(fd("presetName"), ch({ renderMode: "composer" })), true);
  assert.equal(G.applies(fd("presetName"), ch({})), false);
  assert.equal(G.applies(fd("aiTitle"), ch({})), true);
  assert.equal(G.applies(fd("enabled"), ch({})), true);
});

test("parseCell: mã màu bỏ #, chữ hoa, bỏ trùng, chấp nhận dấu cách", () => {
  assert.deepEqual(G.parseCell(fd("keepColors"), "ffffff, #000000,EEFB00  967a9d, FFFFFF"), { value: ["FFFFFF", "000000", "EEFB00", "967A9D"] });
  assert.match(G.parseCell(fd("keepColors"), "FFFFF").error, /6 ký tự/);
  assert.deepEqual(G.parseCell(fd("keepColors"), ""), { value: null });
});

test("parseCell: giờ đăng dễ tính, số kiểu Việt, bool tiếng Việt", () => {
  assert.deepEqual(G.parseCell(fd("postTimes"), "18, 6h, 12:30, 8:00 PM"), { value: "06:00, 12:30, 18:00, 20:00" });
  assert.match(G.parseCell(fd("postTimes"), "25:00").error, /không đọc được/);
  assert.deepEqual(G.parseCell(fd("opacity"), "0,7"), { value: 0.7 });
  assert.match(G.parseCell(fd("opacity"), "2").error, /từ 0 đến 1/);
  assert.match(G.parseCell(fd("videosPerDay"), "1.5").error, /nguyên/);
  assert.deepEqual(G.parseCell(fd("enabled"), "Bật"), { value: true });
  assert.deepEqual(G.parseCell(fd("enabled"), "tắt"), { value: false });
  assert.deepEqual(G.parseCell(fd("renderMode"), "KEEPCOLOR"), { value: "keepColor" });
  assert.match(G.parseCell(fd("gpmProfileId"), "ab c").error, /chữ, số/);
});

test("buildUpdates: chỉ gửi ô thật sự đổi, kèm version; ô sửa về giá trị cũ thì bỏ", () => {
  const a = ch({ id: 1, videosPerDay: 2, params: { opacity: 0.7 } });
  const b = ch({ id: 2, name: "B", version: 9, renderMode: "keepColor", params: { keepColors: ["FFFFFF"] } });
  const edits = new Map([
    [1, { videosPerDay: 2, opacity: 0.5 }],
    [2, { keepColors: ["FFFFFF"] }],
  ]);
  assert.deepEqual(G.buildUpdates([a, b], edits, schema), [{ id: 1, name: "A", body: { opacity: 0.5, version: 3 } }]);
});

test("cellValue: ô đã sửa thắng giá trị đang lưu", () => {
  const a = ch({ params: { opacity: 0.7 } });
  assert.equal(G.cellValue(a, fd("opacity"), new Map()), 0.7);
  assert.equal(G.cellValue(a, fd("opacity"), new Map([[1, { opacity: 0.2 }]])), 0.2);
  assert.equal(G.toText(fd("keepColors"), ["A", "B"]), "A, B");
});

test("parseClipboard: TSV từ Excel, ô có xuống dòng trong ngoặc kép, dòng trống cuối", () => {
  assert.deepEqual(G.parseClipboard("1\t2\r\n3\t4\r\n"), [["1", "2"], ["3", "4"]]);
  assert.deepEqual(G.parseClipboard('"a\nb"\tc'), [["a\nb", "c"]]);
  assert.deepEqual(G.parseClipboard("FBFF02"), [["FBFF02"]]);
});

test("filterChannels: tìm theo tên/GPM, lọc kiểu render và trạng thái", () => {
  const list = [ch({ id: 1, name: "Kênh Nhật" }), ch({ id: 2, name: "B", enabled: false, renderMode: "keepColor", gpmProfileId: "abc-123", warnings: [{}] })];
  assert.deepEqual(G.filterChannels(list, { q: "kenh nhat" }).map((c) => c.id), [1]);
  assert.deepEqual(G.filterChannels(list, { q: "abc" }).map((c) => c.id), [2]);
  assert.deepEqual(G.filterChannels(list, { mode: "keepColor" }).map((c) => c.id), [2]);
  assert.deepEqual(G.filterChannels(list, { state: "off" }).map((c) => c.id), [2]);
  assert.deepEqual(G.filterChannels(list, { state: "warn" }).map((c) => c.id), [2]);
});

test("filterChannels: tìm theo tên profile GPM khi có bảng tên", () => {
  const G = require("../sheet/channel-grid-core.cjs");
  const chs = [{ id: 1, name: "A", gpmProfileId: "x1" }, { id: 2, name: "B", gpmProfileId: "x2" }];
  const names = { x1: "Profile Lofi", x2: "Truyen JP" };
  assert.deepEqual(G.filterChannels(chs, { q: "lofi" }, (id) => names[id]).map((c) => c.id), [1]);
  assert.deepEqual(G.filterChannels(chs, { q: "lofi" }).map((c) => c.id), []);
});
