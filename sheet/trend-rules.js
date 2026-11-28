/**
 * Rule bắt trend sớm (hàm THUẦN, không mạng/đĩa).
 *
 * Một rule là tập điều kiện trên số liệu của video. Ngưỡng null = không kiểm tra điều kiện đó.
 * Ví dụ "kênh ít sub mà view cao tức là YouTube đang đề xuất" = maxSubs 50000 + minOutlier 10.
 *
 * Nguyên tắc: thiếu số liệu thì KHÔNG khớp (không đoán), rule tắt hoặc không có điều kiện nào thì không khớp gì.
 */

const FIELDS = {
  maxSubs: "Kênh có tối đa X sub",
  minOutlier: "Cao gấp ít nhất X lần mức view thường ngày của kênh",
  minBaseline: "Mức view thường ngày của kênh tối thiểu X (tránh kênh quá nhỏ làm tỉ lệ ảo)",
  minSeen: "Được YouTube đề xuất ít nhất X lần",
  maxAgeDays: "Video đăng trong vòng X ngày",
  minVelocity: "Đang tăng ít nhất X view/giờ",
  minViews: "Tối thiểu X view",
};
export const RULE_FIELDS = FIELDS;

const MAX_RULES = 20;
const NAME_MAX = 40;

const toNum = (v) => {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? Math.max(0, n) : null;
};

const newId = () => "r" + Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);

/** Chuẩn hóa 1 rule từ dữ liệu bất kỳ (giao diện/đĩa). Trả null nếu không dùng được (không có tên). */
export function sanitizeRule(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const name = String(raw.name ?? "").trim().slice(0, NAME_MAX);
  if (!name) return null;
  const r = {
    id: typeof raw.id === "string" && /^[\w-]{1,40}$/.test(raw.id) ? raw.id : newId(),
    name,
    enabled: raw.enabled === undefined ? true : !!raw.enabled,
  };
  for (const k of Object.keys(FIELDS)) {
    const n = toNum(raw[k]);
    r[k] = n === null ? null : (k === "maxAgeDays" ? Math.round(n) : n);
  }
  // Bộ chỉnh, không phải điều kiện số: chỉ tính video do YouTube ĐỀ XUẤT cho kênh trắng (trang chủ / cột gợi ý)
  r.onlyRecommended = raw.onlyRecommended === true;
  return r;
}

// Nguồn "YouTube đề xuất cho kênh trắng". Video từ bảng Trending chung hay tìm từ khóa thì không phản ánh việc YouTube đang đẩy cho đúng đối tượng này.
const RECOMMENDED_SOURCES = new Set(["homepage", "suggested"]);

/** Chuẩn hóa danh sách rule: bỏ rule hỏng, tối đa 20, id không trùng. */
export function sanitizeRules(list) {
  if (!Array.isArray(list)) return [];
  const out = [], ids = new Set();
  for (const raw of list) {
    if (out.length >= MAX_RULES) break;
    const r = sanitizeRule(raw);
    if (!r) continue;
    while (ids.has(r.id)) r.id = newId();
    ids.add(r.id);
    out.push(r);
  }
  return out;
}

/** Rule có ít nhất một điều kiện không? */
export const hasConditions = (rule) => !!rule && Object.keys(FIELDS).some((k) => rule[k] !== null && rule[k] !== undefined);

/** Video có khớp rule không. */
export function matchesRule(v, rule) {
  if (!v || !rule || rule.enabled === false || !hasConditions(rule)) return false;
  const has = (k) => rule[k] !== null && rule[k] !== undefined;
  if (rule.onlyRecommended && !RECOMMENDED_SOURCES.has(v.sourceType)) return false;
  if (has("maxSubs")) {
    // sub = 0 là ẩn sub hoặc chưa biết kênh: không đoán là "kênh nhỏ"
    if (v.channelUnknown || !(v.subscriberCount > 0) || v.subscriberCount > rule.maxSubs) return false;
  }
  if (has("minOutlier") && !(typeof v.outlierRatio === "number" && v.outlierRatio >= rule.minOutlier)) return false;
  if (has("minBaseline") && !(typeof v.baselineViews === "number" && v.baselineViews >= rule.minBaseline)) return false;
  if (has("minSeen") && !((v.seenCount || 0) >= rule.minSeen)) return false;
  if (has("maxAgeDays") && !(typeof v.ageInDays === "number" && v.ageInDays <= rule.maxAgeDays)) return false;
  if (has("minVelocity") && !(typeof v.velocity === "number" && v.velocity >= rule.minVelocity)) return false;
  if (has("minViews") && !((v.viewCount || 0) >= rule.minViews)) return false;
  return true;
}

/** Số video khớp từng rule: { [ruleId]: n }. */
export function countMatches(videos, rules) {
  const out = {};
  for (const r of rules || []) out[r.id] = 0;
  for (const v of videos || []) for (const r of rules || []) if (matchesRule(v, r)) out[r.id]++;
  return out;
}

/**
 * Rule MẶC ĐỊNH (tự có sẵn cho mọi profile, sửa/tắt/xóa được trên giao diện). Ý tưởng gốc: kênh ít sub mà view cao
 * tức là YouTube đang đề xuất dạng video đó, bắt sớm để làm trend.
 *
 * Ngưỡng chọn theo số liệu thật đã quét: độ đột biến trung vị khoảng 10x nên "đột biến >= 10x" một mình chưa đủ lọc, cần thêm
 * kênh nhỏ + mức thường ngày tối thiểu (tránh kênh gần như chưa có view làm tỉ lệ ảo) + còn mới. Tất cả chỉ tính video do YouTube đề xuất.
 */
export const DEFAULT_RULES = [
  { name: "Kênh nhỏ view cao", maxSubs: 50000, minOutlier: 10, minBaseline: 500, maxAgeDays: 14, onlyRecommended: true },
  { name: "Kênh siêu nhỏ bùng nổ", maxSubs: 5000, minOutlier: 30, minBaseline: 200, maxAgeDays: 30, onlyRecommended: true },
  { name: "Được đề xuất lặp lại", maxSubs: 100000, minOutlier: 5, minSeen: 2, minBaseline: 500, onlyRecommended: true },
  { name: "Đang tăng nóng", maxSubs: 100000, minVelocity: 300, maxAgeDays: 7, onlyRecommended: true },
];
export const PRESET_RULES = DEFAULT_RULES; // tên cũ, giao diện dùng để thêm nhanh khi profile đã xóa hết rule

/**
 * Rule mẫu mà profile CHƯA có (so theo tên, không phân biệt hoa thường). Giao diện dùng để cho thêm nhanh,
 * và việc thêm luôn là NỐI VÀO danh sách chứ không thay thế các rule đang có.
 */
export function missingPresets(rules, presets = DEFAULT_RULES) {
  const have = new Set((rules || []).map((r) => String((r && r.name) || "").trim().toLowerCase()));
  return presets.filter((p) => !have.has(String(p.name).trim().toLowerCase()));
}

/** Bản sao rule mặc định, đã chuẩn hóa và có id riêng (mỗi profile một bộ). */
export const defaultRules = () => sanitizeRules(DEFAULT_RULES);
