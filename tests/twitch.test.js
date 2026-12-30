// Tab Twitch: tìm link YouTube trong About, quét live, chọn video để tải, tham số tải + cắt.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { youtubeChannelUrl, findYoutubeLinks, listLive, channelInfo, findCategory, listVideoChannels } from "../sheet/twitch-api.js";
import { normalizeSettings, pickVods, passesYoutubeFilter, mergeScanLists, DEFAULT_SETTINGS } from "../sheet/twitch-store.js";
import { ytdlpArgs, ffmpegArgs, parseProgress, baseName, downloadVod, vodUrl } from "../sheet/twitch-download.js";

/** fetch giả cho cổng dữ liệu Twitch: `answer(query, variables)` trả phần `data`. */
const fakeGql = (answer, calls = []) => async (_url, opts) => {
  const body = JSON.parse(opts.body); calls.push({ ...body, clientId: opts.headers["Client-ID"] });
  return { ok: true, status: 200, json: async () => ({ data: answer(body.query, body.variables) }) };
};
const edge = (login, viewers, language = "EN") => ({ cursor: "c-" + login, node: { id: login, title: "t", viewersCount: viewers, language, broadcaster: { login, displayName: login.toUpperCase() }, game: { name: "G", slug: "g" } } });

test("youtubeChannelUrl: nhận link kênh mọi kiểu, bỏ link video / playlist / trang khác", () => {
  assert.equal(youtubeChannelUrl("https://www.youtube.com/@MoreCaseOh?sub_confirmation=1"), "https://www.youtube.com/@MoreCaseOh");
  assert.equal(youtubeChannelUrl("youtube.com/channel/UC63anZxfVGHUEmfBAf5w7pw/videos"), "https://www.youtube.com/channel/UC63anZxfVGHUEmfBAf5w7pw");
  assert.equal(youtubeChannelUrl("http://m.youtube.com/c/Abc"), "https://www.youtube.com/c/Abc");
  assert.equal(youtubeChannelUrl("https://youtube.com/shroud"), "https://www.youtube.com/shroud");
  for (const bad of ["https://www.youtube.com/watch?v=abc", "https://youtube.com/playlist?list=x", "https://youtube.com/", "https://youtu.be/abc", "https://notyoutube.org/@a", "https://www.youtube.com/channel/"]) assert.equal(youtubeChannelUrl(bad), "", bad);
});

test("findYoutubeLinks: gom từ nhiều ô, kể cả link nằm giữa câu, không lặp, bỏ qua null", () => {
  assert.deepEqual(findYoutubeLinks([null, "Xem thêm ở https://www.youtube.com/@Abc, cảm ơn!", "https://discord.gg/x", "HTTPS://YOUTUBE.COM/@abc", "(youtube.com/user/Old)", "https://www.youtube.com/watch?v=1"]),
    ["https://www.youtube.com/@Abc", "https://www.youtube.com/user/Old"]);
});

test("listLive: lọc ngôn ngữ và người xem, bỏ kênh trùng, dừng khi gặp kênh dưới mức tối thiểu, gửi đúng mã ứng dụng web", async () => {
  const calls = [];
  const pages = { null: [edge("a", 900), edge("b", 800, "JA"), edge("a", 900)], "c-a": [edge("c", 700), edge("d", 40)], "c-d": [edge("e", 30)] };
  const fetchFn = fakeGql((_q, v) => ({ streams: { pageInfo: { hasNextPage: true }, edges: pages[String(v.after)] || [] } }), calls);
  const out = await listLive({ language: "en", minViewers: 100, limit: 10 }, { fetchFn });
  assert.deepEqual(out.map((s) => [s.login, s.viewers, s.language]), [["a", 900, "en"], ["c", 700, "en"]]);
  assert.equal(calls.length, 2);                       // trang 3 (toàn kênh nhỏ) không được gọi
  assert.equal(calls[0].clientId.length > 10, true);
  const few = await listLive({ limit: 1 }, { fetchFn });
  assert.equal(few.length, 1);
});

test("listLive theo danh mục + findCategory: tìm theo slug hoặc tên", async () => {
  const calls = [];
  const fetchFn = fakeGql((q, v) => (q.includes("bySlug") ? { bySlug: null, byName: { name: "Just Chatting", slug: "just-chatting" } } : { game: { streams: { pageInfo: { hasNextPage: false }, edges: [edge("x", 5)] } } }), calls);
  assert.deepEqual(await findCategory(" Just Chatting ", { fetchFn }), { name: "Just Chatting", slug: "just-chatting" });
  assert.deepEqual(calls[0].variables, { slug: "just-chatting", name: "Just Chatting" });
  assert.equal(await findCategory("", { fetchFn }), null);
  const out = await listLive({ categorySlug: "just-chatting" }, { fetchFn });
  assert.equal(out[0].login, "x"); assert.equal(calls.at(-1).variables.slug, "just-chatting");
});

test("channelInfo: lấy YouTube từ mạng xã hội + ô About + mô tả, bỏ buổi đang ghi; kênh không còn -> null", async () => {
  const user = { login: "Abc", displayName: "ABC", description: "yt: youtube.com/@fromdesc",
    channel: { socialMedias: [{ title: "YouTube", url: "https://www.youtube.com/@Main" }, { title: "X", url: "https://x.com/a" }] },
    panels: [{ __typename: "DefaultPanel", title: "YT", description: null, linkURL: "https://www.youtube.com/@Main" }, { __typename: "ExtensionPanel" }],
    videos: { edges: [{ node: { id: "9", title: "live", lengthSeconds: 100, publishedAt: "2026-12-27T00:00:00Z", status: "RECORDING" } }, { node: { id: "8", title: "cũ", lengthSeconds: 7200, publishedAt: "2026-12-26T03:00:00Z", status: "RECORDED" } }] } };
  const info = await channelInfo("abc", { fetchFn: fakeGql(() => ({ user })) });
  assert.deepEqual(info.youtube, ["https://www.youtube.com/@fromdesc", "https://www.youtube.com/@Main"]);
  assert.deepEqual(info.vods, [{ id: "8", title: "cũ", lengthSeconds: 7200, publishedAt: "2026-12-26T03:00:00Z" }]);
  assert.equal(info.login, "abc");
  assert.equal(await channelInfo("gone", { fetchFn: fakeGql(() => ({ user: null })) }), null);
});

test("cổng Twitch lỗi thì báo rõ sau khi thử lại", async () => {
  let n = 0;
  await assert.rejects(findCategory("x", { fetchFn: async () => { n++; return { ok: false, status: 503, json: async () => ({}) }; } }), /Twitch trả HTTP 503/);
  assert.equal(n, 3);
});

test("normalizeSettings: mặc định 720p, bỏ tiếng, cắt 60 phút, mỗi kênh 1 video; kẹp giá trị sai", () => {
  const d = normalizeSettings({}); assert.equal(d.proxySource, "pool");
  assert.deepEqual([d.height, d.noAudio, d.segmentMinutes, d.vodsPerChannel, d.maxVideos, d.youtubeFilter], [720, true, 60, 1, 0, "none"]);
  assert.deepEqual(d, { ...DEFAULT_SETTINGS });
  const s = normalizeSettings({ height: 999, vodsPerChannel: "3", maxVideos: -5, scanLimit: 99999, youtubeFilter: "x", language: " EN ", noAudio: false, segmentMinutes: "0" });
  assert.deepEqual([s.height, s.vodsPerChannel, s.maxVideos, s.scanLimit, s.youtubeFilter, s.language, s.noAudio, s.segmentMinutes], [720, 3, 0, 500, "none", "en", false, 0]);
});

test("passesYoutubeFilter + pickVods: mỗi kênh N video mới nhất, bỏ video đã tải và video quá ngắn, không vượt tổng", () => {
  assert.deepEqual([passesYoutubeFilter(["u"], "has"), passesYoutubeFilter([], "has"), passesYoutubeFilter([], "none"), passesYoutubeFilter(["u"], "none"), passesYoutubeFilter([], "any")], [true, false, true, false, true]);
  const v = (id, min) => ({ id, lengthSeconds: min * 60 });
  const chans = [{ login: "a", vods: [v("a1", 300), v("a2", 5), v("a3", 200), v("a4", 100)] }, { login: "b", vods: [v("b1", 90)] }, { login: "c", vods: [] }];
  const ids = (r) => r.map((x) => x.login + ":" + x.vod.id);
  assert.deepEqual(ids(pickVods(chans, { vodsPerChannel: 1 }, {})), ["a:a1", "b:b1"]);
  assert.deepEqual(ids(pickVods(chans, { vodsPerChannel: 2, minVodMinutes: 30 }, { a1: {} })), ["a:a3", "a:a4", "b:b1"]);
  assert.deepEqual(ids(pickVods(chans, { vodsPerChannel: 5, maxVideos: 2 }, {})), ["a:a1", "a:a2"]);
  assert.deepEqual(pickVods(null, {}, null), []);
});

test("tham số tải + cắt: mp4 không quá 720p, bỏ tiếng, cắt mỗi 3600 giây; 0 phút thì một file; giữ tiếng thì không có -an", () => {
  const y = ytdlpArgs({ vodId: "v123", height: 720, outFile: "o.tmp.mp4", ffmpegPath: path.join("bin", "ffmpeg.exe") });
  assert.equal(y[y.indexOf("-f") + 1], "b[height<=720]/b");
  assert.equal(y.at(-1), "https://www.twitch.tv/videos/123");
  assert.equal(y.includes("--download-sections"), false);
  assert.equal(vodUrl("12; rm"), "https://www.twitch.tv/videos/12");
  const f = ffmpegArgs({ input: "in.mp4", outDir: "D", base: "b", segmentMinutes: 60, noAudio: true });
  assert.equal(f.includes("-an"), true); assert.equal(f[f.indexOf("-segment_time") + 1], "3600");
  assert.equal(f[f.indexOf("-c") + 1], "copy"); assert.equal(f.at(-1), path.join("D", "b_part%02d.mp4"));
  const one = ffmpegArgs({ input: "in.mp4", outDir: "D", base: "b", segmentMinutes: 0, noAudio: false });
  assert.equal(one.includes("-an"), false); assert.equal(one.includes("segment"), false); assert.equal(one.at(-1), path.join("D", "b.mp4"));
  assert.deepEqual([parseProgress("[download]  12.3% of ~5GiB"), parseProgress("[download] 100% of 1MiB"), parseProgress("[hlsnative] x")], [12.3, 100, null]);
  assert.equal(baseName({ id: "v99", publishedAt: "2026-12-26T03:00:00Z" }), "2026-12-26_99");
});

test("downloadVod: xuất các phần vào thư mục kênh và xóa file tạm; hỏng giữa chừng thì không để lại gì", async () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), "twi-"));
  try {
    const vod = { id: "77", publishedAt: "2026-12-26T03:00:00Z" }, settings = normalizeSettings({ outputDir: out }), paths = { ytdlpPath: "yt", ffmpegPath: path.join("bin", "ff") };
    const seen = [];
    const okRun = async (cmd, args, o) => {
      if (cmd === "yt") { fs.writeFileSync(args[args.indexOf("-o") + 1], "raw"); o.onLine("[download]  50.0% of x"); o.onLine("[download] 100% of x"); }
      else for (const n of ["01", "02"]) fs.writeFileSync(args.at(-1).replace("%02d", n), "part");
    };
    const files = await downloadVod({ vod, login: "Some/One", settings, paths, onProgress: (p) => seen.push(p), runFn: okRun });
    assert.deepEqual(files.map((f) => path.relative(out, f)), [path.join("SomeOne", "2026-12-26_77_part01.mp4"), path.join("SomeOne", "2026-12-26_77_part02.mp4")]);
    assert.deepEqual(seen, [50, 100]);
    assert.deepEqual(fs.readdirSync(path.join(out, "SomeOne")).length, 2);

    const badRun = async (cmd, args) => { if (cmd === "yt") fs.writeFileSync(args[args.indexOf("-o") + 1], "raw"); else { fs.writeFileSync(args.at(-1).replace("%02d", "01"), "part"); throw new Error("ffmpeg hỏng"); } };
    await assert.rejects(downloadVod({ vod: { id: "78" }, login: "x", settings, paths, runFn: badRun }), /ffmpeg hỏng/);
    assert.deepEqual(fs.readdirSync(path.join(out, "x")), []);
  } finally { fs.rmSync(out, { recursive: true, force: true }); }
});

// ------------------------------------------------------------------ proxy + nền cho kênh
import { parseProxyList, maskProxy, createProxyRotor, loadProxies, saveProxies } from "../sheet/twitch-store.js";
import { downloadVodRotating } from "../sheet/twitch-download.js";
import { backgroundsNeeded, fillBackgrounds, countBackgrounds } from "../sheet/twitch-backgrounds.js";

test("parseProxyList: nhận nhiều dạng, bỏ dòng trống và dòng trùng, báo dòng sai; maskProxy không lộ mật khẩu", () => {
  const r = parseProxyList("1.2.3.4:8000:user:pass\n\n http://u:p@5.6.7.8:9000 \n1.2.3.4:8000:user:pass\nsocks5://9.9.9.9:1080");
  assert.deepEqual(r, { proxies: ["http://user:pass@1.2.3.4:8000", "http://u:p@5.6.7.8:9000", "socks5://9.9.9.9:1080"], errors: [] });
  assert.match(parseProxyList("ok\nrác rưởi").errors.join(), /Dòng 1|Dòng 2/);
  assert.equal(maskProxy("http://user:pass@1.2.3.4:8000"), "1.2.3.4:8000");
  assert.equal(maskProxy("x"), "proxy");
});

test("proxy lưu trên đĩa luôn mã hóa; không mã hóa được thì từ chối; rotor xoay vòng", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "twp-")), old = process.env.TWITCH_DATA_DIR;
  process.env.TWITCH_DATA_DIR = dir;
  try {
    const box = { available: () => true, encrypt: (t) => Buffer.from(t).toString("hex"), decrypt: (t) => Buffer.from(t, "hex").toString() };
    saveProxies(box, ["http://user:secret@1.2.3.4:8000"]);
    assert.equal(fs.readFileSync(path.join(dir, "proxies.json"), "utf8").includes("secret"), false);
    assert.deepEqual(loadProxies(box), ["http://user:secret@1.2.3.4:8000"]);
    assert.throws(() => saveProxies({ available: () => false }, ["http://a:b@1.1.1.1:1"]), /không hỗ trợ mã hóa/);
    saveProxies(box, []);
    assert.deepEqual(loadProxies(box), []);
    const next = createProxyRotor(() => ["a", "b"]);
    assert.deepEqual([next(), next(), next()], ["a", "b", "a"]);
    assert.equal(createProxyRotor(() => [])(), "");
  } finally { if (old === undefined) delete process.env.TWITCH_DATA_DIR; else process.env.TWITCH_DATA_DIR = old; fs.rmSync(dir, { recursive: true, force: true }); }
});

test("downloadVodRotating: hỏng thì đổi proxy kế tiếp, tối đa 3 lần; không có proxy thì chỉ thử một lần; --proxy vào đúng lệnh", async () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), "twr-"));
  try {
    const base = { vod: { id: "5" }, login: "a", settings: normalizeSettings({ outputDir: out }), paths: { ytdlpPath: "yt", ffmpegPath: path.join("bin", "ff") } };
    const used = [];
    const runFn = async (cmd, args) => {
      if (cmd !== "yt") { fs.writeFileSync(args.at(-1).replace("%02d", "01"), "p"); return; }
      const proxy = args[args.indexOf("--proxy") + 1]; used.push(proxy);
      if (proxy !== "http://p3") throw new Error("403 Forbidden");
      fs.writeFileSync(args[args.indexOf("-o") + 1], "raw");
    };
    const tries = [];
    const files = await downloadVodRotating({ ...base, runFn, nextProxy: createProxyRotor(() => ["http://p1", "http://p2", "http://p3"]), onTry: (p, n) => tries.push(n) });
    assert.equal(files.length, 1); assert.deepEqual(used, ["http://p1", "http://p2", "http://p3"]); assert.deepEqual(tries, [1, 2, 3]);
    await assert.rejects(downloadVodRotating({ ...base, vod: { id: "6" }, runFn, nextProxy: createProxyRotor(() => ["http://p1"]) }), /403/);
    let direct = 0;
    await assert.rejects(downloadVodRotating({ ...base, vod: { id: "7" }, nextProxy: () => "", runFn: async (cmd, args) => { direct++; assert.equal(args.includes("--proxy"), false); throw new Error("mạng hỏng"); } }), /mạng hỏng/);
    assert.equal(direct, 1);
  } finally { fs.rmSync(out, { recursive: true, force: true }); }
});

test("backgroundsNeeded: (video/ngày × ngày) ÷ video mỗi nền, làm tròn lên, có trần, trừ file đã có", () => {
  assert.deepEqual(backgroundsNeeded({ videosPerDay: 3, days: 30, videosPerBackground: 10, maxFiles: 10, existing: 0 }), { target: 9, missing: 9 });
  assert.deepEqual(backgroundsNeeded({ videosPerDay: 3, days: 30, videosPerBackground: 10, maxFiles: 10, existing: 4 }), { target: 9, missing: 5 });
  assert.deepEqual(backgroundsNeeded({ videosPerDay: 10, days: 30, videosPerBackground: 1, maxFiles: 10, existing: 12 }), { target: 10, missing: 0 });
  assert.deepEqual(backgroundsNeeded({ videosPerDay: 0, days: 1, videosPerBackground: 50, maxFiles: 0 }), { target: 1, missing: 1 });
});

test("fillBackgrounds: bỏ streamer đã dùng và kênh không qua bộ lọc YouTube, chỉ tải số giờ còn thiếu, ghi nhớ để kênh sau không trùng", async () => {
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "twb-")), "Kenh A", "backgrounds");
  try {
    const vod = (id, hours) => ({ id, lengthSeconds: hours * 3600 });
    const infos = { used: { youtube: [], vods: [vod("u1", 5)] }, hasyt: { youtube: ["y"], vods: [vod("h1", 5)] }, novod: { youtube: [], vods: [] }, one: { youtube: [], vods: [vod("o1", 2)] }, two: { youtube: [], vods: [vod("t0", 3), vod("t1", 9)] }, spare: { youtube: [], vods: [vod("s1", 9)] } };
    const api = { findCategory: async () => ({ slug: "g" }), listLive: async () => Object.keys(infos).map((login) => ({ login })), channelInfo: async (l) => infos[l] };
    const state = { usedStreamers: { used: 1 }, downloaded: { t0: {} } }, calls = [];
    let saves = 0;
    const download = async (o) => {
      calls.push([o.login, o.vod.id, o.sections, o.base, o.settings.noAudio]);
      const n = o.sections ? Number(o.sections.split("-")[1]) / 3600 : o.vod.lengthSeconds / 3600;
      return Array.from({ length: n + (o.login === "two" ? 1 : 0) }, (_, i) => { const f = path.join(o.dir, `${o.base}_part0${i + 1}.mp4`); fs.writeFileSync(f, "x"); return f; });   // "two" trả dư một mẩu
    };
    const r = await fillBackgrounds({ dir, missing: 5, settings: normalizeSettings({ category: "G" }), state, save: () => saves++, api, download });
    assert.deepEqual(calls, [["one", "o1", undefined, "twitch_one_o1", true], ["two", "t1", "*0-10800", "twitch_two_t1", true]]);
    assert.deepEqual(r, { added: 5, missing: 0, streamers: ["one", "two"] });
    assert.equal(countBackgrounds(dir), 5);                                  // mẩu dư đã bị bỏ
    assert.deepEqual(Object.keys(state.usedStreamers).sort(), ["one", "two", "used"]);
    assert.equal(state.downloaded.t1.for, "Kenh A"); assert.equal(saves, 2);

    // hết kênh phù hợp -> báo còn thiếu, không ném lỗi; tải hỏng một kênh thì sang kênh kế
    const bad = await fillBackgrounds({ dir, missing: 30, settings: normalizeSettings({}), state, save() {}, api, download: async (o) => { if (o.login === "spare") throw new Error("403"); return []; } });
    assert.deepEqual([bad.added, bad.missing], [0, 30]);
    assert.equal((await fillBackgrounds({ dir, missing: 0, settings: normalizeSettings({}), state, save() {}, api, download })).added, 0);
  } finally { fs.rmSync(path.dirname(path.dirname(dir)), { recursive: true, force: true }); }
});

test("listVideoChannels: gom chủ kênh từ buổi live cũ của danh mục, đánh dấu kênh không live; không có danh mục -> rỗng", async () => {
  const calls = [];
  const vid = (login, live, language = "JA") => ({ node: { id: login + "1", title: "t", language, owner: { login, displayName: login.toUpperCase(), stream: live ? { id: "s" } : null } } });
  const fetchFn = fakeGql(() => ({ game: { name: "Just Chatting", videos: { edges: [vid("a", false), vid("a", false), vid("b", true), vid("c", false, "EN"), { node: { id: "x", owner: null } }, vid("d", false)] } } }), calls);
  const out = await listVideoChannels({ categorySlug: "just-chatting", language: "ja", limit: 10 }, { fetchFn });
  assert.deepEqual(out.map((c) => [c.login, c.offline, c.game]), [["a", true, "Just Chatting"], ["b", false, "Just Chatting"], ["d", true, "Just Chatting"]]);
  assert.deepEqual(calls[0].variables.langs, ["ja"]);
  assert.deepEqual(await listVideoChannels({ language: "ja" }, { fetchFn }), []);
  assert.equal(calls.length, 1);
});

test("mergeScanLists: bỏ kênh trùng và kênh đang live ở danh sách video, kênh không live giữ tối đa nửa số chỗ trừ khi live không đủ lấp", () => {
  const L = (n) => Array.from({ length: n }, (_, i) => ({ login: "l" + i })), O = (n) => Array.from({ length: n }, (_, i) => ({ login: "o" + i, offline: true }));
  const count = (list) => [list.filter((c) => !c.offline).length, list.filter((c) => c.offline).length];
  assert.deepEqual(count(mergeScanLists(L(100), O(40), 10)), [5, 5]);
  assert.deepEqual(count(mergeScanLists(L(2), O(40), 10)), [2, 8]);
  assert.deepEqual(count(mergeScanLists(L(100), O(1), 10)), [9, 1]);
  assert.deepEqual(count(mergeScanLists([], [], 10)), [0, 0]);
  assert.deepEqual(mergeScanLists([{ login: "a" }], [{ login: "a", offline: true }, { login: "b", offline: false }, { login: "c", offline: true }], 10).map((c) => c.login), ["a", "c"]);
  assert.equal(normalizeSettings({}).scanSource, "both");
  assert.equal(normalizeSettings({ scanSource: "x" }).scanSource, "both");
});
