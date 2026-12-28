/**
 * Ảnh đại diện và banner cho kênh mới: tìm ảnh MIỄN PHÍ BẢN QUYỀN trên Pexels / Pixabay theo từ khóa (do AI đề xuất),
 * tải về, rồi cắt đúng cỡ YouTube bằng ffmpeg:
 *   - ảnh đại diện 800x800 (YouTube hiển thị tròn, cần tối thiểu 98x98)
 *   - banner 2560x1440 (YouTube cần tối thiểu 2048x1152, dưới 6 MB)
 *
 * Chỉ dùng API chính thức của hai kho ảnh này (giấy phép cho dùng lại tự do), KHÔNG cào ảnh từ Google hay trang khác:
 * ảnh có bản quyền gắn lên kênh là một lý do kênh bị gậy.
 * Mọi thứ chạm ra ngoài (mạng, ffmpeg) đi qua tham số để test được.
 */

import fs from "fs";
import path from "path";
import { spawn } from "child_process";

export const AVATAR = Object.freeze({ w: 800, h: 800 });
export const BANNER = Object.freeze({ w: 2560, h: 1440 });
const PER_PAGE = 30;

const cleanQuery = (q) => String(q || "").replace(/[^\p{L}\p{N} ,.-]/gu, " ").replace(/\s+/g, " ").trim().slice(0, 80);

async function getJson(fetchFn, url, headers) {
  const res = await fetchFn(url, { headers: headers || {} });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

/** Pexels: ảnh gốc độ phân giải cao. orientation: "square" | "landscape". */
async function searchPexels(fetchFn, key, query, orientation) {
  const u = new URL("https://api.pexels.com/v1/search");
  u.searchParams.set("query", query); u.searchParams.set("per_page", String(PER_PAGE)); u.searchParams.set("orientation", orientation);
  const data = await getJson(fetchFn, u, { Authorization: key });
  return (data.photos || []).map((p) => ({
    id: "pexels:" + p.id, url: (p.src && (p.src.original || p.src.large2x)) || "", w: Number(p.width) || 0, h: Number(p.height) || 0,
    credit: `Ảnh của ${p.photographer || "?"} trên Pexels`,
  })).filter((p) => p.url);
}

/** Pixabay: API thường chỉ cho ảnh rộng tối đa 1280px, nên chỉ là nguồn dự phòng (banner sẽ bị phóng to). */
async function searchPixabay(fetchFn, key, query, orientation) {
  const u = new URL("https://pixabay.com/api/");
  u.searchParams.set("key", key); u.searchParams.set("q", query); u.searchParams.set("image_type", "photo"); u.searchParams.set("safesearch", "true");
  u.searchParams.set("per_page", String(PER_PAGE)); u.searchParams.set("orientation", orientation === "landscape" ? "horizontal" : "all");
  const data = await getJson(fetchFn, u);
  // largeImageURL rộng tối đa 1280px dù ảnh gốc lớn hơn: ghi đúng cỡ sẽ tải được, để pickPhoto không tưởng nó đủ lớn cho banner.
  return (data.hits || []).map((p) => {
    const ow = Number(p.imageWidth) || 0, oh = Number(p.imageHeight) || 0;
    const w = Math.min(ow, 1280);
    return { id: "pixabay:" + p.id, url: p.largeImageURL || p.webformatURL || "", w, h: ow ? Math.round(w * oh / ow) : 0, credit: `Ảnh của ${p.user || "?"} trên Pixabay` };
  }).filter((p) => p.url);
}

/**
 * Tìm ảnh ở mọi kho có khóa. Kho nào lỗi thì bỏ qua kho đó (ghi vào `errors`), không làm hỏng cả lượt.
 * @returns {Promise<{ photos: {id,url,w,h,credit}[], errors: string[] }>}
 */
export async function searchPhotos({ query, orientation, keys, fetchFn = globalThis.fetch }) {
  const q = cleanQuery(query);
  if (!q) return { photos: [], errors: ["thiếu từ khóa tìm ảnh"] };
  const photos = [], errors = [];
  if (keys && keys.pexels) { try { photos.push(...await searchPexels(fetchFn, keys.pexels, q, orientation)); } catch (e) { errors.push("Pexels: " + String(e.message || e)); } }
  if (keys && keys.pixabay) { try { photos.push(...await searchPixabay(fetchFn, keys.pixabay, q, orientation)); } catch (e) { errors.push("Pixabay: " + String(e.message || e)); } }
  return { photos, errors };
}

/**
 * Chọn ngẫu nhiên một ảnh chưa dùng. Ưu tiên ảnh đủ lớn cho cỡ cần cắt; không có thì nhận ảnh nhỏ hơn (sẽ bị phóng to).
 * `used` = id ảnh đã gắn cho kênh khác, để hai kênh không trùng ảnh.
 */
export function pickPhoto(photos, { minW, minH, used, rng = Math.random } = {}) {
  const taken = new Set(used || []);
  const free = (photos || []).filter((p) => p && p.url && !taken.has(p.id));
  if (!free.length) return null;
  const big = free.filter((p) => p.w >= minW && p.h >= minH);
  const pool = big.length ? big : free;
  return pool[Math.min(pool.length - 1, Math.floor(rng() * pool.length))];
}

/** Tải một ảnh về file. Từ chối thứ không phải ảnh và file quá lớn (>40 MB). */
export async function downloadPhoto(url, file, fetchFn = globalThis.fetch) {
  const res = await fetchFn(url);
  if (!res.ok) throw new Error(`tải ảnh HTTP ${res.status}`);
  const type = String(res.headers?.get?.("content-type") || "");
  if (type && !type.startsWith("image/")) throw new Error(`máy chủ không trả về ảnh (${type})`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (!buf.length) throw new Error("ảnh tải về rỗng");
  if (buf.length > 40 * 1024 * 1024) throw new Error("ảnh quá lớn");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, buf);
  return file;
}

/** Tham số ffmpeg: phóng/thu cho phủ kín khung rồi cắt giữa, xuất một ảnh JPEG. */
export function cropArgs(src, out, { w, h }) {
  return ["-y", "-loglevel", "error", "-i", src, "-vf", `scale=${w}:${h}:force_original_aspect_ratio=increase,crop=${w}:${h}`, "-frames:v", "1", "-q:v", "3", out];
}

function runFfmpeg(ffmpegPath, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpegPath, args, { stdio: ["ignore", "ignore", "pipe"], windowsHide: true });
    let err = "";
    child.stderr.on("data", (d) => { err = (err + d).slice(-500); });
    child.on("error", reject);
    child.on("close", (code) => (code === 0 ? resolve() : reject(new Error("ffmpeg lỗi: " + (err.trim().split("\n").pop() || "mã " + code)))));
  });
}

/**
 * Chuẩn bị ảnh đại diện + banner cho một kênh.
 * @param {{ query:string, dir:string, keys:{pexels?:string,pixabay?:string}, used?:string[], ffmpegPath:string,
 *           deps?:{ fetchFn?:Function, crop?:(src:string,out:string,size:object)=>Promise<void>, rng?:()=>number } }} o
 * @returns {Promise<{ avatar:string, banner:string, usedIds:string[], credits:string[], query:string }>}
 * Ném lỗi khi không có khóa, không tìm được ảnh nào, hoặc tải/cắt hỏng.
 */
export async function prepareChannelArt({ query, dir, keys, used = [], ffmpegPath, deps = {} }) {
  if (!keys || (!keys.pexels && !keys.pixabay)) throw new Error("chưa có khóa Pexels hoặc Pixabay (nhập ở tab Cài đặt chung)");
  const fetchFn = deps.fetchFn || globalThis.fetch;
  const crop = deps.crop || ((src, out, size) => runFfmpeg(ffmpegPath, cropArgs(src, out, size)));
  const q = cleanQuery(query);
  const taken = [...used];
  const out = { usedIds: [], credits: [], query: q };

  for (const [name, size, orientation] of [["avatar", AVATAR, "square"], ["banner", BANNER, "landscape"]]) {
    const { photos, errors } = await searchPhotos({ query: q, orientation, keys, fetchFn });
    const photo = pickPhoto(photos, { minW: size.w, minH: size.h, used: taken, rng: deps.rng });
    if (!photo) throw new Error(`không tìm được ảnh ${name === "avatar" ? "đại diện" : "banner"} cho "${q}"` + (errors.length ? ` (${errors.join("; ")})` : ""));
    const raw = path.join(dir, `${name}-raw`);
    const file = path.join(dir, `${name}.jpg`);
    await downloadPhoto(photo.url, raw, fetchFn);
    try { await crop(raw, file, size); } finally { try { fs.unlinkSync(raw); } catch { /* đã xóa */ } }
    out[name] = file; out.usedIds.push(photo.id); out.credits.push(photo.credit); taken.push(photo.id);
  }
  return out;
}
