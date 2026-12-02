import test from "node:test";
import assert from "node:assert/strict";
import { mapRecentUploadItems } from "../sheet/trend-api.js";

test("mapRecentUploadItems giữ like/comment/duration", () => {
  const out = mapRecentUploadItems([{
    id: "abc123",
    snippet: { title: "T", thumbnails: { medium: { url: "u" } }, publishedAt: "2026-12-01T00:00:00Z" },
    statistics: { viewCount: "1000", likeCount: "50", commentCount: "10" },
    contentDetails: { duration: "PT1M30S" },
  }]);
  assert.deepEqual(out[0], { videoId: "abc123", title: "T", thumbnail: "u", publishedAt: "2026-12-01T00:00:00Z", views: 1000, likes: 50, comments: 10, durationSec: 90 });
});
