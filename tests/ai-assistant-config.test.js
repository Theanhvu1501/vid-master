import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createConfig } from "../assistant/config.js";

const crypto = { available: () => true, encrypt: (t) => Buffer.from("enc:" + t).toString("base64"), decrypt: (b) => Buffer.from(b, "base64").toString().replace(/^enc:/, "") };
const cliProviders = { "claude-cli": { findCli: () => "C:/bin/claude.exe" }, "opencode-cli": { findCli: () => "", listModels: () => [{ id: "default", label: "Mặc định của OpenCode" }, { id: "a/b", label: "a/b" }] } };

function make(t, { packaged = false, seed } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vm-ai-cfg-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "assistant-config.json");
  if (seed) fs.writeFileSync(file, JSON.stringify(seed));
  return { file, cfg: createConfig({ file, crypto, isPackaged: () => packaged, cliProviders }) };
}

test("mặc định là Gemini, chưa sẵn sàng khi chưa có khóa", (t) => {
  const { cfg } = make(t);
  const pub = cfg.getPublic();
  assert.equal(pub.provider, "gemini");
  assert.equal(pub.ready, false);
  assert.equal(pub.hasKey, false);
});

test("khóa API không bao giờ có trong bản trả giao diện, và được mã hóa trên đĩa", (t) => {
  const { cfg, file } = make(t);
  const pub = cfg.set({ provider: "deepseek", apiKey: "sk-BIMAT-1234" });
  assert.equal(pub.hasKey, true);
  assert.equal(pub.keyHint, "…1234");
  assert.equal(JSON.stringify(pub).includes("BIMAT"), false);
  assert.equal(fs.readFileSync(file, "utf8").includes("BIMAT"), false);
  assert.equal(cfg.getPrivate().apiKey, "sk-BIMAT-1234");
  assert.equal(pub.ready, true, "deepseek có sẵn mô hình gợi ý");
});

test("xóa khóa bằng chuỗi rỗng", (t) => {
  const { cfg } = make(t);
  cfg.set({ provider: "deepseek", apiKey: "abc" });
  assert.equal(cfg.set({ apiKey: "" }).hasKey, false);
});

test("mỗi nhà cung cấp giữ khóa riêng", (t) => {
  const { cfg } = make(t);
  cfg.set({ provider: "deepseek", apiKey: "ds-key" });
  cfg.set({ provider: "openai", apiKey: "oa-key" });
  assert.equal(cfg.getPrivate().apiKey, "oa-key");
  cfg.set({ provider: "deepseek" });
  assert.equal(cfg.getPrivate().apiKey, "ds-key");
});

test("chạy từ mã nguồn: thấy và chọn được CLI; CLI không cần khóa", (t) => {
  const { cfg } = make(t, { packaged: false });
  assert.ok(cfg.getPublic().providers.some((p) => p.id === "claude-cli"));
  const pub = cfg.set({ provider: "claude-cli", apiKey: "khong-luu" });
  assert.equal(pub.provider, "claude-cli");
  assert.equal(pub.needsKey, false);
  assert.equal(pub.cliFound, true);
  assert.equal(pub.ready, true);
  assert.equal(cfg.getPrivate().apiKey, "");
  assert.equal(cfg.getPrivate().model, "default");
});

test("OpenCode chưa cài thì báo chưa sẵn sàng, mô hình lấy từ CLI", (t) => {
  const { cfg } = make(t);
  const pub = cfg.set({ provider: "opencode-cli" });
  assert.equal(pub.cliFound, false);
  assert.equal(pub.ready, false);
  assert.equal(cfg.set({ model: "a/b" }).model, "a/b");
});

test("bản phát hành: CLI bị ẩn và không chọn được", (t) => {
  const { cfg } = make(t, { packaged: true });
  assert.equal(cfg.getPublic().providers.some((p) => p.id === "claude-cli"), false);
  assert.equal(cfg.set({ provider: "claude-cli" }).provider, "gemini");
});

test("bản phát hành: file cấu hình cũ đang chọn CLI thì rơi về Gemini", (t) => {
  const { cfg } = make(t, { packaged: true, seed: { provider: "opencode-cli", keys: {} } });
  assert.equal(cfg.getPrivate().provider, "gemini");
});

test("bản phát hành có allowCli: true thì dùng được CLI", (t) => {
  const { cfg } = make(t, { packaged: true, seed: { allowCli: true, keys: {} } });
  assert.equal(cfg.set({ provider: "claude-cli" }).provider, "claude-cli");
});

test("dịch vụ tự nhập: nhận địa chỉ, cắt /chat/completions và dấu / cuối, bỏ qua địa chỉ không phải http", (t) => {
  const { cfg } = make(t);
  assert.equal(cfg.set({ provider: "custom", baseUrl: "https://ai.example.com/v1/chat/completions/" }).baseUrl, "https://ai.example.com/v1");
  assert.equal(cfg.set({ baseUrl: "javascript:alert(1)" }).baseUrl, "https://ai.example.com/v1");
  const pub = cfg.set({ apiKey: "k", modelCustom: "my-model" });
  assert.equal(pub.model, "my-model");
  assert.equal(pub.ready, true);
});

test("danh sách mô hình tải về được dùng thay gợi ý ban đầu", (t) => {
  const { cfg } = make(t);
  cfg.set({ provider: "gemini", apiKey: "k" });
  cfg.setFetched("gemini", ["gemini-a", "gemini-b"]);
  const pub = cfg.getPublic();
  assert.deepEqual(pub.models.map((m) => m.id), ["gemini-a", "gemini-b"]);
  assert.equal(cfg.set({ model: "gemini-b" }).model, "gemini-b");
  assert.equal(cfg.set({ model: "khong-co" }).model, "gemini-b", "mô hình lạ không qua ô chọn thì bỏ qua");
});

test("không có mã hóa của hệ điều hành thì vẫn lưu và đọc lại được khóa", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vm-ai-cfg-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const cfg = createConfig({ file: path.join(dir, "c.json"), crypto: { available: () => false }, isPackaged: () => true });
  cfg.set({ provider: "openai", apiKey: "plain-key" });
  assert.equal(cfg.getPrivate().apiKey, "plain-key");
});
