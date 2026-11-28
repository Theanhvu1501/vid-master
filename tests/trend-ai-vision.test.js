import test from "node:test";
import assert from "node:assert/strict";
import { fetchThumbImages, analyzeVideos, buildDigestPrompt } from "../sheet/trend-ai-analysis.js";
import { buildDigest } from "../sheet/trend-digest.js";

const IMG = (n) => Buffer.alloc(n, 1);
const okFetch = (map) => async (url) => {
  const e = map[url];
  if (!e) return { ok: false, status: 404, headers: { get: () => null }, arrayBuffer: async () => new ArrayBuffer(0) };
  return { ok: true, status: 200, headers: { get: (h) => (h.toLowerCase() === "content-type" ? e.type ?? "image/jpeg" : null) }, arrayBuffer: async () => e.body };
};
const U = (id) => `https://i.ytimg.com/vi/${id}/hqdefault.jpg`;

test("fetchThumbImages: chỉ tải ảnh từ i.ytimg.com (https), bỏ mọi host khác, đúng thứ tự, gắn nhãn", async () => {
  const items = [
    { label: "W1", url: U("a") },
    { label: "X", url: "https://evil.example.com/a.jpg" },
    { label: "Y", url: "http://i.ytimg.com/vi/a/hqdefault.jpg" },
    { label: "R1", url: U("b") },
  ];
  const got = await fetchThumbImages(items, { fetchImpl: okFetch({ [U("a")]: { body: IMG(100) }, [U("b")]: { body: IMG(200) } }) });
  assert.deepEqual(got.map((g) => g.label), ["W1", "R1"]);
  assert.equal(got[0].mime, "image/jpeg");
  assert.equal(Buffer.from(got[0].data, "base64").length, 100);
});

test("fetchThumbImages: bỏ ảnh lỗi, không phải ảnh, quá lớn, hết thời gian; không ném lỗi", async () => {
  const items = ["ok", "404", "html", "big", "boom"].map((k) => ({ label: k, url: U(k) }));
  const fetchImpl = async (url) => {
    if (url === U("boom")) throw new Error("network");
    return okFetch({ [U("ok")]: { body: IMG(10) }, [U("html")]: { body: IMG(10), type: "text/html" }, [U("big")]: { body: IMG(2_000_000) } })(url);
  };
  const got = await fetchThumbImages(items, { fetchImpl, maxBytes: 500_000 });
  assert.deepEqual(got.map((g) => g.label), ["ok"]);
});

test("fetchThumbImages: danh sách rỗng/null -> mảng rỗng", async () => {
  assert.deepEqual(await fetchThumbImages([], { fetchImpl: okFetch({}) }), []);
  assert.deepEqual(await fetchThumbImages(null, { fetchImpl: okFetch({}) }), []);
});

test("analyzeVideos: gửi kèm ảnh dạng inline_data sau mỗi nhãn; không có ảnh thì chỉ có text", async () => {
  let sent;
  const fetchImpl = async (url, init) => { sent = JSON.parse(init.body); return { ok: true, status: 200, json: async () => ({ candidates: [{ content: { parts: [{ text: "kết quả" }] } }] }) }; };
  const r = await analyzeVideos([], { apiKey: "AIzaFAKEKEYFAKEKEYFAKEKEY", prompt: "P", fetchImpl, images: [{ label: "W1", mime: "image/jpeg", data: "QUJD" }] });
  assert.equal(r.ok, true);
  const parts = sent.contents[0].parts;
  assert.equal(parts[0].text, "P");
  assert.equal(parts[1].text, "W1");
  assert.deepEqual(parts[2].inline_data, { mime_type: "image/jpeg", data: "QUJD" });
  await analyzeVideos([], { apiKey: "AIzaFAKEKEYFAKEKEYFAKEKEY", prompt: "P", fetchImpl });
  assert.equal(sent.contents[0].parts.length, 1);
});

const mk = (i, o = {}) => ({ videoId: "v" + i, title: "Billionaire story " + i, channelId: "UC" + i, channelTitle: "Ch" + i, sourceType: "homepage", subscriberCount: 5000, outlierRatio: 20, baselineViews: 2000, seenCount: 1, ageInDays: 3, duration: "PT10M", tags: [], publishedAt: "2026-11-26T09:00:00Z", thumbnail: U("t" + i), ...o });

test("buildDigestPrompt: có từ tiêu đề, giờ đăng và thừa nhận KHÔNG có số CTR; nêu danh sách ảnh khi có ảnh", () => {
  const vs = [1, 2, 3, 4, 5, 6].map((i) => mk(i, { outlierRatio: i < 4 ? 20 : 1 }));
  const d = buildDigest(vs, { tz: "Asia/Tokyo" });
  const text = buildDigestPrompt(d, { images: [{ label: "W1", title: "t", outlier: 20, subs: 5000, group: "nổi bật" }, { label: "R1", title: "t", outlier: 1, subs: 5000, group: "đối chứng" }] });
  assert.match(text, /KHÔNG có số CTR/);
  assert.match(text, /Giờ đăng/);
  assert.match(text, /billionaire/);
  assert.match(text, /W1/);
  assert.match(text, /thumbnail/i);
  const noImg = buildDigestPrompt(d);
  assert.doesNotMatch(noImg, /Ảnh đính kèm/);
});

test("buildDigestPrompt: cảnh báo mẫu giờ đăng ít khi lowSample", () => {
  const vs = [1, 2, 3, 4, 5, 6].map((i) => mk(i, { outlierRatio: i < 4 ? 20 : 1 }));
  assert.match(buildDigestPrompt(buildDigest(vs, { tz: "UTC" })), /ít video nên giờ đăng chỉ mang tính tham khảo/);
});
