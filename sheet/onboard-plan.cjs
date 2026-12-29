// Tạo kênh tự động — phần THUẦN (không đụng file, mạng, trình duyệt), dùng chung cho giao diện và tiến trình chính.
//   - đọc dòng nhập:  email | mật khẩu | mail khôi phục | 2fa | kênh đối thủ | proxy
//   - luật giãn giờ:  mỗi tài khoản cách nhau một khoảng ngẫu nhiên, mỗi ngày tối đa N tài khoản
//   - chọn việc kế tiếp cho bộ lập lịch (ipc/onboard.js)
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.OnboardPlan = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  const DEFAULT_SETTINGS = Object.freeze({
    gapMinMin: 20,          // khoảng cách tối thiểu giữa hai tài khoản (phút)
    gapMaxMin: 40,          // khoảng cách tối đa (phút)
    maxPerDay: 5,           // số tài khoản bắt đầu tối đa mỗi ngày
    nurtureDays: 3,         // số ngày treo nuôi sau khi tạo kênh (mỗi ngày một phiên); 0 = không nuôi
    addToChannels: false,   // nuôi xong thì thêm vào danh sách Kênh và bật đăng hàng ngày
    templateChannelId: "",  // kênh mẫu để sao cấu hình khi thêm vào Kênh
    channelArt: true,       // tự tải ảnh đại diện + banner từ kho ảnh miễn phí rồi gắn lên kênh
    poolProxy: false,       // dòng không ghi proxy thì nhận một proxy chưa dùng trong kho proxy ở Cài đặt chung
    autoBackgrounds: false, // thêm vào Kênh xong thì tự tải video Twitch làm nền cho kênh
    bgDays: 30,             // muốn đủ nền cho bao nhiêu ngày đăng
    bgVideosPer: 10,        // một file nền dùng cho khoảng bao nhiêu video
    bgMaxFiles: 10,         // trần số file nền mỗi kênh (mỗi file ~1 GB ở 720p)
    artSource: "ai",        // tìm ảnh theo: "ai" (từ khóa AI đề xuất) | "title" (tên kênh mới) | "custom" (từ khóa tự nhập)
    artKeyword: "",         // từ khóa tự nhập, dùng khi artSource = "custom"; nhiều từ khóa cách nhau bằng dấu phẩy
  });
  const NURTURE_GAP_HOURS = [20, 28]; // hai phiên nuôi của cùng một kênh cách nhau 20–28 giờ
  const FIRST_NURTURE_HOURS = [2, 6]; // phiên nuôi đầu tiên sau khi tạo kênh 2–6 giờ

  /** Các trạng thái của một tài khoản trong hàng đợi. */
  const STATUS = Object.freeze({ QUEUED: "queued", RUNNING: "running", NURTURING: "nurturing", DONE: "done", ERROR: "error" });
  /** Nhãn từng bước (để ghi log và báo lỗi dừng ở bước nào). */
  const STEP_LABEL = Object.freeze({
    competitor: "tìm kênh đối thủ", profile: "tạo profile GPM", plan: "AI soạn nội dung", login: "đăng nhập Google",
    channel: "tạo kênh YouTube", setup: "cài đặt kênh", art: "thay ảnh đại diện và banner", nurture: "treo nuôi kênh", add: "thêm vào Kênh",
  });

  const int = (v, def, min, max) => {
    const n = Math.floor(Number(v));
    if (!Number.isFinite(n)) return def;
    return Math.min(max, Math.max(min, n));
  };

  function normalizeSettings(raw) {
    const s = raw && typeof raw === "object" ? raw : {};
    const gapMinMin = int(s.gapMinMin, DEFAULT_SETTINGS.gapMinMin, 0, 1440);
    const gapMaxMin = Math.max(gapMinMin, int(s.gapMaxMin, DEFAULT_SETTINGS.gapMaxMin, 0, 1440));
    return {
      gapMinMin, gapMaxMin,
      maxPerDay: int(s.maxPerDay, DEFAULT_SETTINGS.maxPerDay, 1, 100),
      nurtureDays: int(s.nurtureDays, DEFAULT_SETTINGS.nurtureDays, 0, 30),
      addToChannels: !!s.addToChannels,
      templateChannelId: s.templateChannelId == null ? "" : String(s.templateChannelId),
      channelArt: s.channelArt === undefined ? DEFAULT_SETTINGS.channelArt : !!s.channelArt,
      poolProxy: !!s.poolProxy,
      autoBackgrounds: !!s.autoBackgrounds,
      bgDays: int(s.bgDays, DEFAULT_SETTINGS.bgDays, 1, 365),
      bgVideosPer: int(s.bgVideosPer, DEFAULT_SETTINGS.bgVideosPer, 1, 1000),
      bgMaxFiles: int(s.bgMaxFiles, DEFAULT_SETTINGS.bgMaxFiles, 1, 200),
      artSource: ["ai", "title", "custom"].indexOf(s.artSource) >= 0 ? s.artSource : DEFAULT_SETTINGS.artSource,
      artKeyword: String(s.artKeyword == null ? "" : s.artKeyword).replace(/\s+/g, " ").trim().slice(0, 200),
    };
  }

  const EMAIL_RE = /^[^\s@|]+@[^\s@|]+\.[^\s@|]+$/;

  /**
   * Đọc một dòng. Trả { ok, error, warn, data }. data KHÔNG được ghi ra log (có mật khẩu).
   * Cột: email | mật khẩu | mail khôi phục | 2fa | kênh đối thủ | proxy
   */
  function parseLine(line) {
    const parts = String(line == null ? "" : line).split("|").map((x) => x.trim());
    const [email = "", password = "", recoveryEmail = "", twoFactorSecret = "", competitor = "", ...rest] = parts;
    const proxy = rest.join("|").trim();
    const data = { email, password, recoveryEmail, twoFactorSecret: twoFactorSecret.replace(/\s+/g, ""), competitor, proxy };
    if (parts.length < 5) return { ok: false, error: "thiếu cột — cần: email | mật khẩu | mail khôi phục | 2fa | kênh đối thủ | proxy", data };
    if (!EMAIL_RE.test(email)) return { ok: false, error: "email không hợp lệ", data };
    if (!password) return { ok: false, error: "thiếu mật khẩu", data };
    if (!competitor) return { ok: false, error: "thiếu kênh đối thủ", data };
    if (recoveryEmail && !EMAIL_RE.test(recoveryEmail)) return { ok: false, error: "mail khôi phục không hợp lệ", data };
    const warn = [];
    if (!proxy) warn.push("không có proxy — profile sẽ dùng mạng của máy này");
    if (!twoFactorSecret && !recoveryEmail) warn.push("không có 2FA lẫn mail khôi phục — Google đòi xác minh là dừng");
    return { ok: true, error: "", warn: warn.join("; "), data };
  }

  /**
   * Đọc cả ô nhập (mỗi dòng một tài khoản; dòng trống và dòng bắt đầu bằng # bị bỏ qua).
   * @param {string} text
   * @param {string[]} [existingEmails] email đã có trong hàng đợi (không nhận trùng)
   * @returns {{ rows: {lineNo:number, ok:boolean, error:string, warn:string, data:object}[], okCount:number }}
   */
  function parseInput(text, existingEmails) {
    const seen = new Set((existingEmails || []).map((e) => String(e).toLowerCase()));
    const rows = [];
    String(text == null ? "" : text).split(/\r?\n/).forEach((raw, i) => {
      const line = raw.trim();
      if (!line || line.startsWith("#")) return;
      const r = parseLine(line);
      const key = r.data.email.toLowerCase();
      if (r.ok && seen.has(key)) { r.ok = false; r.error = "email này đã có trong hàng đợi"; }
      if (r.ok) seen.add(key);
      rows.push({ lineNo: i + 1, ...r });
    });
    return { rows, okCount: rows.filter((r) => r.ok).length };
  }

  /** Tên profile GPM cho một email: phần trước @, bỏ ký tự lạ. */
  /**
   * Các từ khóa tìm ảnh cho một kênh, thử lần lượt tới khi có ảnh. Cái đứng đầu theo lựa chọn của người dùng,
   * phía sau là dự phòng (tên kênh tiếng Nhật chẳng hạn thường không ra ảnh).
   * Từ khóa tự nhập có nhiều cái (cách nhau bằng dấu phẩy) thì mỗi kênh lấy ngẫu nhiên một cái.
   */
  function artQueries(job, settings, rng) {
    var s = normalizeSettings(settings), p = (job && job.plan) || {};
    var ai = String(p.imageQuery || "").trim();
    var title = String(p.title || "").trim();
    var tag = String(p.tags || "").split(",")[0].trim();
    var own = s.artKeyword.split(",").map(function (x) { return x.trim(); }).filter(Boolean);
    var pick = own.length ? own[Math.min(own.length - 1, Math.floor((rng || Math.random)() * own.length))] : "";
    var first = s.artSource === "custom" ? pick : s.artSource === "title" ? title : ai;
    var seen = {}, out = [];
    [first, ai, tag, title, "nature"].forEach(function (q) { var k = q.toLowerCase(); if (q && !seen[k]) { seen[k] = 1; out.push(q); } });
    return out;
  }

  function profileNameOf(email) {
    const local = String(email || "").split("@")[0].replace(/[^A-Za-z0-9._-]/g, "");
    return local || "kenh";
  }

  /** Che email khi cần hiện gọn: abcdef@gmail.com -> abc…@gmail.com */
  function maskProxyText(proxy) {
    const s = String(proxy || "");
    if (!s) return "";
    const at = s.lastIndexOf("@");
    if (at > 0) return "…@" + s.slice(at + 1);          // user:pass@host:port
    const p = s.split(":");
    return p.length >= 4 ? p[0] + ":" + p[1] + ":…" : s; // host:port:user:pass
  }

  const dayKey = (ms) => { const d = new Date(ms); return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); };
  const randBetween = (min, max, rng) => min + (max - min) * (typeof rng === "function" ? rng() : Math.random());

  /** Thời điểm sớm nhất được bắt đầu tài khoản kế tiếp, tính từ `now`. */
  function nextStartAfter(now, settings, rng) {
    const s = normalizeSettings(settings);
    return Math.round(now + randBetween(s.gapMinMin, s.gapMaxMin, rng) * 60000);
  }
  function nextNurtureAfter(now, first, rng) {
    const [a, b] = first ? FIRST_NURTURE_HOURS : NURTURE_GAP_HOURS;
    return Math.round(now + randBetween(a, b, rng) * 3600000);
  }
  /** 00:00 ngày mai theo giờ máy. */
  function startOfTomorrow(now) { const d = new Date(now); d.setHours(24, 0, 0, 0); return d.getTime(); }

  /**
   * Việc kế tiếp cho bộ lập lịch. Mỗi lúc chỉ làm MỘT việc.
   * Ưu tiên phiên nuôi đã tới giờ (ngắn, giữ nhịp hằng ngày) rồi mới tới tài khoản mới.
   * @returns {{ type:"nurture"|"create", job:object } | { type:"wait", until:number, reason:string } | { type:"idle" }}
   */
  function pickNext({ jobs, settings, nextStartAt, now }) {
    const list = Array.isArray(jobs) ? jobs : [];
    const s = normalizeSettings(settings);

    const dueNurture = list.filter((j) => j.status === STATUS.NURTURING && (j.nextNurtureAt || 0) <= now)
      .sort((a, b) => (a.nextNurtureAt || 0) - (b.nextNurtureAt || 0))[0];
    if (dueNurture) return { type: "nurture", job: dueNurture };

    const queued = list.filter((j) => j.status === STATUS.QUEUED);
    const waits = [];
    if (queued.length) {
      const today = dayKey(now);
      const startedToday = list.filter((j) => j.startedAt && dayKey(j.startedAt) === today).length;
      // Tài khoản đang làm dở (đã bắt đầu, bấm Thử lại) không tính thêm vào hạn mức ngày.
      const resumable = queued.find((j) => j.startedAt);
      if (resumable && (nextStartAt || 0) <= now) return { type: "create", job: resumable };
      if (startedToday >= s.maxPerDay && !resumable) waits.push({ until: startOfTomorrow(now), reason: "đã đủ " + s.maxPerDay + " tài khoản hôm nay" });
      else if ((nextStartAt || 0) > now) waits.push({ until: nextStartAt, reason: "giãn cách giữa hai tài khoản" });
      else return { type: "create", job: queued[0] };
    }
    const nextNurture = list.filter((j) => j.status === STATUS.NURTURING).map((j) => j.nextNurtureAt || 0).sort((a, b) => a - b)[0];
    if (nextNurture) waits.push({ until: nextNurture, reason: "chờ tới phiên nuôi kế tiếp" });
    if (!waits.length) return { type: "idle" };
    waits.sort((a, b) => a.until - b.until);
    return { type: "wait", until: waits[0].until, reason: waits[0].reason };
  }

  /** Bản an toàn của một tài khoản để gửi xuống giao diện: không có mật khẩu, 2FA, proxy gốc. */
  function publicJob(job) {
    const j = job || {};
    return {
      id: j.id, email: j.email, competitor: j.competitor, competitorTitle: j.competitorTitle || "", proxyMasked: j.proxyMasked || "",
      status: j.status, step: j.step || "", error: j.error || "", note: j.note || "",
      gpmProfileId: j.gpmProfileId || "", profileName: j.profileName || "",
      title: (j.plan && j.plan.title) || "", handle: j.handle || "", channelId: j.channelId || "",
      nurtureDone: j.nurtureDone || 0, nurtureTotal: j.nurtureTotal || 0, nextNurtureAt: j.nextNurtureAt || 0,
      appChannelName: j.appChannelName || "", addError: j.addError || "", artNote: j.artNote || "", artDone: !!(j.done && j.done.art), bgNote: j.bgNote || "", bgBusy: !!j.bgBusy,
      createdAt: j.createdAt || 0, startedAt: j.startedAt || 0, finishedAt: j.finishedAt || 0,
    };
  }

  return { DEFAULT_SETTINGS, STATUS, STEP_LABEL, normalizeSettings, parseLine, parseInput, profileNameOf, maskProxyText,
    dayKey, nextStartAfter, nextNurtureAfter, startOfTomorrow, pickNext, publicJob, artQueries };
});
