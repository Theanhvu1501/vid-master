import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseRenderConcurrency, resolveRenderConcurrency, createRenderLimitStore, MAX_RENDER_CONCURRENCY } from "../sheet/render-concurrency.js";

test("parseRenderConcurrency: trống/sai -> null; số hợp lệ -> nguyên trong [1, max]", () => {
  for (const v of [null, undefined, "", "   ", "abc", 0, "0", -3, NaN]) assert.equal(parseRenderConcurrency(v), null, JSON.stringify(v));
  assert.equal(parseRenderConcurrency(1), 1);
  assert.equal(parseRenderConcurrency(" 3 "), 3);
  assert.equal(parseRenderConcurrency(2.9), 2);
  assert.equal(parseRenderConcurrency(999), MAX_RENDER_CONCURRENCY);
});

test("resolveRenderConcurrency: số riêng của kênh > số chung > mặc định 2", () => {
  assert.equal(resolveRenderConcurrency(1, 4), 1);
  assert.equal(resolveRenderConcurrency(null, 4), 4);
  assert.equal(resolveRenderConcurrency("", ""), 2);
  assert.equal(resolveRenderConcurrency(undefined, undefined), 2);
  assert.equal(resolveRenderConcurrency("rác", 0), 2);
});

function tmpStore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vm-rl-"));
  const file = path.join(dir, "channel-render-limits.json");
  return { file, store: createRenderLimitStore({ file }) };
}

test("kho số riêng: đặt, đọc lại bằng kho khác (đã ghi xuống đĩa), bỏ trống = xoá", () => {
  const { file, store } = tmpStore();
  assert.equal(store.get("K1"), null, "chưa có file vẫn đọc được");
  assert.deepEqual(store.set("K1", "3"), { ok: true, value: 3 });
  assert.deepEqual(store.set(" K2 ", 1), { ok: true, value: 1 });
  const again = createRenderLimitStore({ file });
  assert.equal(again.get("K1"), 3);
  assert.equal(again.get("K2"), 1);
  assert.deepEqual(store.set("K1", ""), { ok: true, value: null });
  assert.equal(again.get("K1"), null);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf-8")), { K2: 1 });
  assert.equal(store.set("", 2).ok, false);
});

test("kho số riêng: đổi tên kênh mang theo số; xoá kênh thì dọn; file hỏng không làm sập", () => {
  const { file, store } = tmpStore();
  store.set("Cũ", 4);
  assert.deepEqual(store.rename("Cũ", "Mới"), { ok: true });
  assert.equal(store.get("Cũ"), null);
  assert.equal(store.get("Mới"), 4);
  assert.deepEqual(store.rename("Không có", "X"), { ok: true });
  assert.deepEqual(store.clear("Mới"), { ok: true });
  assert.equal(store.get("Mới"), null);
  fs.writeFileSync(file, "{ hỏng", "utf-8");
  assert.equal(store.get("Mới"), null);
  assert.deepEqual(store.set("Mới", 2), { ok: true, value: 2 });
});

test("kho số riêng: ghi đĩa lỗi thì trả { ok:false } chứ không ném", () => {
  const store = createRenderLimitStore({ file: "x.json", fsImpl: { readFileSync: () => "{}", writeFileSync: () => { throw new Error("đĩa đầy"); } } });
  const r = store.set("K", 2);
  assert.equal(r.ok, false);
  assert.match(r.error, /đĩa đầy/);
});
