import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { sanitizeFilePart, buildCompetitorOutputTemplate, srtToText, buildAudioArgs, downloadCompetitorVideo } from "../sheet/competitor-download.js";

test("srtToText bỏ số thứ tự và timestamp", () => {
  assert.equal(srtToText("1\n00:00:01,000 --> 00:00:03,000\nXin chào\n\n2\n00:00:04,000 --> 00:00:05,000\nTạm biệt\n"), "Xin chào\nTạm biệt");
});

test("sanitizeFilePart bỏ ký tự Windows cấm", () => {
  assert.equal(sanitizeFilePart('a<b>c:d"e/f\\g|h?i*j'), "a b c d e f g h i j");
});

test("output template có thư mục kênh và mã video", () => {
  assert.match(buildCompetitorOutputTemplate("C:\\out", "Kênh A"), /Kênh A/);
  assert.match(buildCompetitorOutputTemplate("C:\\out", "Kênh A"), /%\(id\)s/);
});

test("buildAudioArgs tách audio mp3", () => {
  assert.deepEqual(buildAudioArgs("v.mp4", "a.mp3"), ["-y", "-i", "v.mp4", "-vn", "-acodec", "libmp3lame", "-q:a", "2", "a.mp3"]);
});

test("downloadCompetitorVideo truyền cờ phụ đề và trả file thực tế", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "comp-dl-"));
  const seen = [];
  const ytdlFactory = () => async (url, options) => {
    seen.push(options);
    const base = path.join(dir, "Kênh A", "T [abc123]");
    fs.mkdirSync(path.dirname(base), { recursive: true });
    fs.writeFileSync(base + ".mp4", "v");
    fs.writeFileSync(base + ".jpg", "i");
    fs.writeFileSync(base + ".description", "d");
    fs.writeFileSync(base + ".vi.srt", "1\n00:00:01,000 --> 00:00:02,000\nHi\n");
  };
  const r = await downloadCompetitorVideo({
    video: { videoId: "abc123", title: "T", channelTitle: "Kênh A" },
    settings: { download: { folder: dir, video: true, thumbnail: true, description: true, transcript: true, audio: false, concurrency: 1 } },
    paths: { ytdlpPath: "yt-dlp.exe", ffmpegPath: "ffmpeg.exe" },
    deps: { ytdlFactory, spawnFn: () => { throw new Error("không gọi audio"); } },
  });
  assert.equal(seen[0].writeSubs, true);
  assert.equal(seen[0].writeAutoSubs, true);
  assert.equal(seen[0].subLangs, "vi.*,en.*");
  assert.equal(r.ok, true);
  assert.ok(r.files.some((f) => f.endsWith(".txt")));
});

test("video=false thì bỏ qua toàn bộ, không gọi yt-dlp", async () => {
  let called = 0;
  const r = await downloadCompetitorVideo({
    video: { videoId: "abc123", title: "T", channelTitle: "Kênh A" },
    settings: { download: { folder: "C:\\out", video: false, thumbnail: true, description: true, transcript: true, audio: true, concurrency: 1 } },
    paths: { ytdlpPath: "yt-dlp.exe", ffmpegPath: "ffmpeg.exe" },
    deps: { ytdlFactory: () => async () => { called++; } },
  });
  assert.equal(called, 0);
  assert.equal(r.skipped, true);
});

test("không có phụ đề thì vẫn tải xong, không tạo file transcript rỗng", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "comp-dl-nosub-"));
  const ytdlFactory = () => async () => {
    const base = path.join(dir, "Kênh A", "T [abc123]");
    fs.mkdirSync(path.dirname(base), { recursive: true });
    fs.writeFileSync(base + ".mp4", "v");
  };
  const r = await downloadCompetitorVideo({
    video: { videoId: "abc123", title: "T", channelTitle: "Kênh A" },
    settings: { download: { folder: dir, video: true, thumbnail: false, description: false, transcript: true, audio: false, concurrency: 1 } },
    paths: { ytdlpPath: "yt-dlp.exe", ffmpegPath: "ffmpeg.exe" },
    deps: { ytdlFactory },
  });
  assert.equal(r.ok, true);
  assert.equal(r.files.some((f) => f.endsWith(".txt")), false);
  assert.equal(r.files.some((f) => f.endsWith(".mp4")), true);
});
