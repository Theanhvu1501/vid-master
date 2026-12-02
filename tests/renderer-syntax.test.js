import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// `node --check renderer.js` không dùng được: package.json có "type": "module" nên Node coi
// file là ESM (strict), trong khi renderer.js chạy như classic script trong trình duyệt và có
// các khai báo function trùng tên hợp lệ ở chế độ sloppy. `new Function` parse đúng chế độ đó,
// và bắt được lỗi cú pháp thật mà test tên-chưa-khai-báo (chỉ lọc diagnostic 2304/2552) bỏ lọt.
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (f) => fs.readFileSync(path.join(ROOT, f), "utf8");

for (const file of ["renderer.js", "account-badge.js", "competitor-ui.js", "nurture-ui.js"]) {
  test(`${file} parse được như classic script`, () => {
    assert.doesNotThrow(() => new Function(read(file)), `${file} có lỗi cú pháp`);
  });
}
