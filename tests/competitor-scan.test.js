import test from "node:test";
import assert from "node:assert/strict";
import { scanCompetitorChannels, estimateScanUnits } from "../sheet/competitor-scan.js";

const NOW = Date.parse("2026-12-02T00:00:00Z");
const up = (id, daysAgo, views, likes = 0, comments = 0) => ({
  videoId: id,
  title: "T " + id,
  thumbnail: "",
  publishedAt: new Date(NOW - daysAgo * 86400000).toISOString(),
  views,
  likes,
  comments,
});

test("estimateScanUnits = 2/kênh + 1/50 video", () => {
  assert.equal(estimateScanUnits(10), 20);
});

test("quét tính baseline, outlier, score và lọc", async () => {
  const olds = Array.from({ length: 8 }, (_, i) => up("old" + i, 20 + i, 2000));
  const r = await scanCompetitorChannels({
    apiKey: "k",
    channels: [{ channelId: "UC1", title: "A" }],
    settings: { recentDays: 30, maxVideos: 20, minViews: 1000, minOutlier: 1.5, minEngagementRate: 0.01 },
    deps: { getChannelRecentUploads: async () => [up("hot", 5, 20000, 400, 200), ...olds], now: NOW },
  });
  assert.equal(r.found, 1);
  assert.equal(r.videos[0].videoId, "hot");
  assert.ok(r.videos[0].outlierRatio >= 9);
});

test("hết quota giữa chừng thì dừng và giữ kết quả", async () => {
  const quota = Object.assign(new Error("quota"), { response: { data: { error: { errors: [{ reason: "quotaExceeded" }] } } } });
  const r = await scanCompetitorChannels({
    apiKey: "k",
    channels: [{ channelId: "UC1" }, { channelId: "UC2" }],
    settings: { recentDays: 30, maxVideos: 20, minViews: 1, minOutlier: 1, minEngagementRate: 0 },
    deps: { getChannelRecentUploads: async (k, id) => { if (id === "UC2") throw quota; return []; } },
  });
  assert.equal(r.stoppedByQuota, true);
  assert.equal(r.scanned, 1);
});

test("lỗi một kênh không làm hỏng kênh khác", async () => {
  const r = await scanCompetitorChannels({
    apiKey: "k",
    channels: [{ channelId: "UC1" }, { channelId: "UC2" }],
    settings: { recentDays: 30, maxVideos: 20, minViews: 1, minOutlier: 1, minEngagementRate: 0 },
    deps: { getChannelRecentUploads: async (k, id) => { if (id === "UC1") throw new Error("lỗi mạng"); return []; } },
  });
  assert.equal(r.scanned, 1);
  assert.equal(r.errors.length, 1);
});

test("signal.aborted dừng trước kênh kế tiếp", async () => {
  const ac = new AbortController();
  let calls = 0;
  const r = await scanCompetitorChannels({
    apiKey: "k",
    channels: [{ channelId: "UC1" }, { channelId: "UC2" }, { channelId: "UC3" }],
    settings: { recentDays: 30, maxVideos: 20, minViews: 1, minOutlier: 1, minEngagementRate: 0 },
    deps: {
      getChannelRecentUploads: async () => {
        calls++;
        if (calls === 1) ac.abort();
        return [];
      },
    },
    signal: ac.signal,
  });
  assert.equal(calls, 1);
  assert.equal(r.scanned, 1);
});

test("scannedAt được gắn cho mỗi video", async () => {
  const r = await scanCompetitorChannels({
    apiKey: "k",
    channels: [{ channelId: "UC1" }],
    settings: { recentDays: 30, maxVideos: 20, minViews: 1, minOutlier: 1, minEngagementRate: 0 },
    deps: { getChannelRecentUploads: async () => [up("v1", 2, 100, 5, 1)], now: NOW },
  });
  assert.ok(r.videos[0].scannedAt);
});
