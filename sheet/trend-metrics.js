/**
 * Số đo THUẦN cho nghiên cứu trend (không mạng, không đĩa) để test được.
 *  - median: trung vị, bỏ giá trị không phải số.
 *  - outlierRatio: video đang cao gấp mấy lần mức view THƯỜNG NGÀY của chính kênh (sub không nói lên sức của kênh, mức thường ngày thì có).
 *  - computeVelocity: tốc độ tăng view (view/giờ) từ lịch sử các lần đo.
 */

export function median(nums) {
  const a = (nums || []).filter((n) => typeof n === "number" && Number.isFinite(n)).sort((x, y) => x - y);
  if (!a.length) return null;
  const m = Math.floor(a.length / 2);
  return a.length % 2 ? a[m] : Math.round((a[m - 1] + a[m]) / 2);
}

// Mức thường ngày quá nhỏ (kênh mới, video ít view) thì tỉ lệ phóng đại vô nghĩa, nên chặn dưới.
export const BASELINE_FLOOR = 100;

/** views / mức thường ngày của kênh, làm tròn 1 chữ số. Không có mức thường ngày thì trả null (không bịa). */
export function outlierRatio(views, baselineMedian) {
  const v = Number(views), b = Number(baselineMedian);
  if (!Number.isFinite(v) || !Number.isFinite(b) || b <= 0) return null;
  return Math.round((v / Math.max(b, BASELINE_FLOOR)) * 10) / 10;
}

/**
 * Mức view thường ngày của một kênh = trung vị view của các video gần đây của chính kênh đó.
 * uploads: [{ publishedAt, views }] mới nhất trước. Bỏ video đăng chưa quá 3 ngày (chưa kịp có view, sẽ kéo mức thường ngày xuống và làm tỉ lệ đột biến bị phóng đại),
 * lấy tối đa 10 video còn lại; dưới 3 video thì không đủ căn cứ -> null.
 */
export function baselineFromUploads(uploads, now = Date.now()) {
  const old = (Array.isArray(uploads) ? uploads : []).filter((u) => {
    const t = new Date(u && u.publishedAt).getTime();
    return Number.isFinite(t) && now - t >= 3 * 24 * 3600 * 1000 && Number.isFinite(Number(u.views));
  }).slice(0, 10);
  if (old.length < 3) return null;
  return { median: median(old.map((u) => Number(u.views))), n: old.length };
}

const MIN_GAP_MS = 30 * 60 * 1000;
const WINDOW_MS = 72 * 60 * 60 * 1000;

/**
 * Tốc độ tăng view (view/giờ). history: [{ at: ISO, views }] theo thứ tự thời gian.
 * So điểm đo mới nhất với điểm sớm nhất trong 72 giờ trước đó (cách ít nhất 30 phút, để hai lần quét sát nhau không ra số nhiễu).
 * Không đủ dữ liệu -> null. View không bao giờ giảm thật, nên số âm (YouTube lọc view) được kẹp về 0.
 */
export function computeVelocity(history) {
  const h = (Array.isArray(history) ? history : [])
    .map((p) => ({ t: new Date(p && p.at).getTime(), v: Number(p && p.views) }))
    .filter((p) => Number.isFinite(p.t) && Number.isFinite(p.v))
    .sort((a, b) => a.t - b.t);
  if (h.length < 2) return null;
  const last = h[h.length - 1];
  const first = h.find((p) => last.t - p.t >= MIN_GAP_MS && last.t - p.t <= WINDOW_MS);
  if (!first) return null;
  const hours = (last.t - first.t) / 3600000;
  return Math.max(0, Math.round((last.v - first.v) / hours));
}
