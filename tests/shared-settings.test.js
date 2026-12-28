// Cài đặt chung: một YouTube API key cho mọi tab, có mượn key cũ để người dùng cũ không phải nhập lại (sheet/shared-settings.js).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "shared-"));
process.env.SHARED_SETTINGS_DIR = path.join(root, "shared");
process.env.COMPETITOR_DATA_DIR = path.join(root, "competitor");
process.env.TREND_DATA_DIR = path.join(root, "trend");
const shared = await import("../sheet/shared-settings.js");
const competitorStore = await import("../sheet/competitor-store.js");
const trendStore = await import("../sheet/trend-store.js");
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

test("chưa có key ở đâu: không có key, giao diện không nhận được gì", () => {
  assert.deepEqual(shared.resolveYoutubeApiKey(), { key: "", source: "", label: "" });
  assert.deepEqual(shared.publicState(), { hasKey: false, source: "", label: "", hint: "" });
});

test("mượn key của profile Trend, rồi key cũ của Video đối thủ được ưu tiên hơn, rồi key chung trên hết", () => {
  const p = trendStore.addProfile({ name: "JP", apiKey: "TREND-KEY-1111" });
  assert.equal(shared.resolveYoutubeApiKey().source, "trend");
  assert.match(shared.resolveYoutubeApiKey().label, /JP/);

  competitorStore.saveSettings({ apiKey: "COMP-KEY-2222" });
  assert.deepEqual([shared.resolveYoutubeApiKey().key, shared.resolveYoutubeApiKey().source], ["COMP-KEY-2222", "competitor"]);

  shared.saveShared({ youtubeApiKey: "  SHARED-KEY-3333 " });
  assert.deepEqual([shared.resolveYoutubeApiKey().key, shared.resolveYoutubeApiKey().source], ["SHARED-KEY-3333", "shared"]);
  assert.deepEqual(shared.publicState(), { hasKey: true, source: "shared", label: "Cài đặt chung", hint: "…3333" });
  assert.equal(JSON.stringify(shared.publicState()).includes("SHARED-KEY"), false);
  trendStore.deleteProfile(p.id);
});

test("profile Trend không có key riêng dùng key chung; có key riêng thì giữ key riêng; đĩa không bị đổi", () => {
  const none = trendStore.addProfile({ name: "Không key" });
  const own = trendStore.addProfile({ name: "Có key", apiKey: "OWN-KEY-4444" });
  assert.equal(trendStore.getProfile(none.id).apiKey, "SHARED-KEY-3333");
  assert.equal(trendStore.getProfile(own.id).apiKey, "OWN-KEY-4444");
  assert.equal(trendStore.loadProfiles().find((x) => x.id === none.id).apiKey || "", "");
  const pubNone = trendStore.toPublicProfile(trendStore.getProfile(none.id));
  assert.deepEqual([pubNone.hasApiKey, pubNone.hasOwnApiKey, pubNone.apiKey, pubNone.usesSharedKey], [true, false, undefined, undefined]);
  assert.equal(trendStore.toPublicProfile(trendStore.loadProfiles().find((x) => x.id === none.id)).hasApiKey, true);
  assert.equal(trendStore.toPublicProfile(trendStore.getProfile(own.id)).hasOwnApiKey, true);
});

test("adoptYoutubeApiKey chép key đang mượn thành key chung", () => {
  shared.saveShared({ youtubeApiKey: "" });
  assert.equal(shared.resolveYoutubeApiKey().source, "competitor");
  assert.equal(shared.adoptYoutubeApiKey().source, "shared");
  assert.equal(shared.loadShared().youtubeApiKey, "COMP-KEY-2222");
});
