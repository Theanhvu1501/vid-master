/* Bảng kênh (sửa cấu hình kênh như bảng tính) — phần THUẦN: cột, kiểm tra ô, gom thay đổi, đọc dữ liệu dán từ Excel.
 * Không đụng DOM/mạng để test được. Dùng như script thường (window.ChannelGridCore) và require() trong test.
 *
 * Định nghĩa trường lấy từ server (schema.fields, cùng nguồn với web) nên app không giữ bản sao danh sách trường.
 * Kiểm tra ô ở đây chạy TRƯỚC khi gửi để báo lỗi ngay tại ô; server vẫn kiểm lại (nguồn sự thật).
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.ChannelGridCore = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
  const norm = (s) => String(s ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "")
    .replace(/đ/g, "d").replace(/Đ/g, "d").trim().toLowerCase().replace(/\s+/g, " ");

  // ---------------------------------------------------------------- nhóm cột
  // Thứ tự = thứ tự người dùng hay sửa nhất. Tên kênh luôn ghim bên trái và không sửa ở bảng (đổi tên dời cả thư mục: làm ở Chi tiết).
  const GROUPS = [
    { id: "basic", label: "Cơ bản", keys: ["enabled", "uploadEnabled", "videosPerDay", "postTimes", "monetized", "gpmProfileId"] },
    { id: "source", label: "Nguồn video", keys: ["videoSource", "sourceHandle", "channelUrl"] },
    { id: "render", label: "Render", keys: ["renderMode", "presetName"], modeFields: true },
    { id: "ai", label: "AI", keys: ["aiTitle", "aiTitleRule", "aiThumbRule"] },
  ];
  // Không hiện ở bảng: proxy (có user/mật khẩu nằm trên máy, xử lý riêng ở Chi tiết), hình mẫu AI (ảnh), tên kênh (ghim riêng).
  const HIDDEN = new Set(["name", "proxy", "aiThumbSamples", "aiTitle", "aiTitleRule", "aiThumbRule"]);
  const AI_KEYS = new Set(["aiTitle", "aiTitleRule", "aiThumbRule"]);

  const fieldMap = (schema) => new Map(((schema && schema.fields) || []).map((f) => [f.key, f]));

  /** Trường này có áp dụng cho kênh này không (tham số render chỉ áp cho kiểu render của kênh). */
  function applies(field, channel) {
    if (!field) return false;
    if (field.key === "presetName") return (channel && channel.renderMode) === "composer";
    if (field.section !== "mode" || AI_KEYS.has(field.key)) return true;
    return Array.isArray(field.modes) && field.modes.includes(channel && channel.renderMode);
  }

  /**
   * Danh sách cột cần hiện. groups: các nhóm đang bật. channels: các dòng đang hiện (chỉ hiện tham số của kiểu render có mặt).
   * Mỗi cột: { key, label, type, group, field }.
   */
  function columnsFor(schema, { groups = ["basic", "render"], channels = [] } = {}) {
    const fm = fieldMap(schema);
    const cols = [];
    const push = (key, group) => { const f = fm.get(key); if (f && !cols.some((c) => c.key === key)) cols.push({ key, label: f.label, type: f.type, group, field: f }); };
    const modesInView = new Set(channels.map((c) => c && c.renderMode).filter(Boolean));
    for (const g of GROUPS) {
      if (!groups.includes(g.id)) continue;
      for (const k of g.keys) {
        if (k === "presetName" && !modesInView.has("composer")) continue;
        if (HIDDEN.has(k) && !AI_KEYS.has(k)) continue;
        push(k, g.id);
      }
      if (g.modeFields) {
        for (const f of (schema && schema.fields) || []) {
          if (f.section !== "mode" || HIDDEN.has(f.key) || AI_KEYS.has(f.key)) continue;
          if ((f.modes || []).some((m) => modesInView.has(m))) push(f.key, g.id);
        }
      }
    }
    return cols;
  }

  // ---------------------------------------------------------------- giá trị
  /** Giá trị đang lưu của kênh cho một trường (thô, đúng kiểu). */
  function rawValue(channel, field) {
    if (!channel || !field) return undefined;
    return field.section === "core" || field.key === "name" ? channel[field.key] : (channel.params || {})[field.key];
  }

  /** Giá trị -> chữ để hiện/sửa trong ô. */
  function toText(field, v) {
    if (v === undefined || v === null) return "";
    if (Array.isArray(v)) return v.join(", ");
    if (typeof v === "boolean") return v ? "1" : "0";
    return String(v);
  }

  /** Giá trị của ô sau khi áp các thay đổi chưa lưu. edits: Map(channelId -> {key: value}). */
  function cellValue(channel, field, edits) {
    const e = edits && edits.get && edits.get(channel.id);
    if (e && has(e, field.key)) return e[field.key];
    return rawValue(channel, field);
  }

  // ---------------------------------------------------------------- kiểm tra ô (cùng luật với server: channel-schema parseField)
  const TRUE_WORDS = new Set(["true", "1", "yes", "y", "co", "x", "on", "bat", "✓", "✔", "☑"]);
  const FALSE_WORDS = new Set(["false", "0", "no", "n", "khong", "off", "tat", "-"]);
  function parseBool(raw) {
    if (typeof raw === "boolean") return raw;
    const s = norm(raw);
    if (TRUE_WORDS.has(s)) return true;
    if (FALSE_WORDS.has(s)) return false;
    return undefined;
  }
  function parseNumber(raw) {
    if (typeof raw === "number") return Number.isFinite(raw) ? raw : NaN;
    const s = String(raw).trim().replace(/^(-?\d+),(\d+)$/, "$1.$2");
    if (!/^-?\d+(\.\d+)?$/.test(s)) return NaN;
    return Number(s);
  }
  function normalizeTime(t) {
    const m = String(t).trim().match(/^(\d{1,2})(?:[:h.](\d{2})?)?\s*(am|pm|sa|ch)?$/i);
    if (!m) return "";
    let h = Number(m[1]); const mi = m[2] === undefined ? 0 : Number(m[2]);
    const ap = (m[3] || "").toLowerCase();
    if (ap === "pm" || ap === "ch") { if (h < 12) h += 12; } else if ((ap === "am" || ap === "sa") && h === 12) h = 0;
    if (h > 23 || mi > 59) return "";
    return `${String(h).padStart(2, "0")}:${String(mi).padStart(2, "0")}`;
  }
  const isEmpty = (raw) => raw === undefined || raw === null || (typeof raw === "string" && raw.trim() === "") || (Array.isArray(raw) && raw.length === 0);

  /**
   * Kiểm tra + chuẩn hoá một ô. Trả { value } (null = về mặc định) hoặc { error }.
   * Chuẩn hoá giúp người dùng: bỏ dấu #, chữ hoa mã màu, "0,9" -> 0.9, "6h" -> "06:00".
   */
  function parseCell(field, raw) {
    if (!field) return { error: "cột không hợp lệ" };
    if (isEmpty(raw)) return { value: null };
    switch (field.type) {
      case "bool": { const b = parseBool(raw); return b === undefined ? { error: `“${String(raw).slice(0, 20)}” không phải bật/tắt` } : { value: b }; }
      case "int": case "num": {
        const n = parseNumber(raw);
        if (Number.isNaN(n)) return { error: `“${String(raw).slice(0, 20)}” không phải số` };
        if (field.type === "int" && !Number.isInteger(n)) return { error: "phải là số nguyên" };
        if (field.min !== undefined && (n < field.min || n > field.max)) return { error: `phải từ ${field.min} đến ${field.max}` };
        return { value: n };
      }
      case "enum": {
        const v = norm(raw);
        const hit = (field.options || []).find((o) => norm(o) === v);
        return hit ? { value: hit } : { error: `chọn một trong: ${(field.options || []).join(", ")}` };
      }
      case "source": {
        const v = norm(raw);
        return { value: ["tai may", "local", "may", "file", "co san tren may"].includes(v) ? "local" : "download" };
      }
      case "hex": {
        const v = String(raw).trim().replace(/^#/, "").toUpperCase();
        return /^[0-9A-F]{6}$/.test(v) ? { value: v } : { error: `“${String(raw).slice(0, 12)}” không phải mã màu 6 ký tự (vd D4F9D7)` };
      }
      case "hexlist": {
        const items = (Array.isArray(raw) ? raw : String(raw).split(/[,;\s]+/)).map((x) => String(x).trim().replace(/^#/, "").toUpperCase()).filter(Boolean);
        if (items.length > 30) return { error: "tối đa 30 màu" };
        const bad = items.find((x) => !/^[0-9A-F]{6}$/.test(x));
        if (bad) return { error: `“${bad.slice(0, 12)}” không phải mã màu 6 ký tự` };
        return { value: [...new Set(items)] };
      }
      case "times": {
        const tokens = Array.isArray(raw) ? raw.map(String) : String(raw).split(/[,;]/);
        const out = [], bad = [];
        for (const t of tokens.map((x) => x.trim()).filter(Boolean)) { const n = normalizeTime(t); if (n) out.push(n); else bad.push(t); }
        if (bad.length) return { error: `giờ không đọc được: ${bad.slice(0, 3).join(", ")} (dạng 06:00)` };
        if (out.length > 48) return { error: "tối đa 48 khung giờ" };
        return { value: [...new Set(out)].sort().join(", ") };
      }
      case "gpm": {
        const v = String(raw).trim();
        return /^[A-Za-z0-9-]{6,64}$/.test(v) ? { value: v } : { error: "chỉ gồm chữ, số, dấu gạch ngang (6-64 ký tự)" };
      }
      case "path": case "text": {
        const v = String(raw).trim();
        if (/[\u0000-\u001f]/.test(v)) return { error: "chứa ký tự không hợp lệ" };
        const max = field.type === "path" ? 400 : (field.max || 200);
        if (v.length > max) return { error: `tối đa ${max} ký tự` };
        return { value: v };
      }
      default: return { error: "cột này sửa ở Chi tiết" };
    }
  }

  /** Hai giá trị có như nhau không (so sau chuẩn hoá: mảng màu, số, rỗng = mặc định). */
  function same(a, b) {
    const t = (v) => (v === undefined || v === null || v === "" ? "" : Array.isArray(v) ? v.join(",") : String(v));
    return t(a) === t(b);
  }

  /**
   * Gom các ô đã sửa thành lệnh lưu: mỗi kênh một lệnh { id, name, body } với body chỉ gồm khóa đã đổi + version
   * (server cập nhật từng phần và báo 409 nếu kênh vừa bị sửa nơi khác). Ô sửa về đúng giá trị cũ thì bỏ.
   */
  function buildUpdates(channels, edits, schema) {
    const fm = fieldMap(schema);
    const out = [];
    for (const c of channels || []) {
      const e = edits && edits.get && edits.get(c.id);
      if (!e) continue;
      const body = {};
      for (const [k, v] of Object.entries(e)) {
        const f = fm.get(k);
        if (!f || same(v, rawValue(c, f))) continue;
        body[k] = v;
      }
      if (Object.keys(body).length) out.push({ id: c.id, name: c.name, body: { ...body, version: c.version } });
    }
    return out;
  }

  /** Văn bản dán từ Excel/Google Sheet (TSV, có thể có ô trong ngoặc kép) -> mảng 2 chiều. */
  function parseClipboard(text) {
    const s = String(text ?? "").replace(/\r\n?/g, "\n");
    const rows = [];
    let row = [], cell = "", q = false;
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (q) {
        if (ch === '"' && s[i + 1] === '"') { cell += '"'; i++; }
        else if (ch === '"') q = false;
        else cell += ch;
      } else if (ch === '"' && cell === "") q = true;
      else if (ch === "\t") { row.push(cell); cell = ""; }
      else if (ch === "\n") { row.push(cell); rows.push(row); row = []; cell = ""; }
      else cell += ch;
    }
    if (cell !== "" || row.length) { row.push(cell); rows.push(row); }
    return rows;
  }

  /**
   * Lọc dòng: q tìm theo tên/GPM/nguồn; mode: kiểu render; state: "on" | "off" | "warn" | "" (tất cả).
   */
  // gpmName (tuỳ chọn): id -> tên profile GPM, để tìm được kênh theo tên profile chứ không chỉ theo ID.
  function filterChannels(channels, { q = "", mode = "", state = "" } = {}, gpmName = null) {
    const nq = norm(q);
    return (channels || []).filter((c) => {
      if (mode && c.renderMode !== mode) return false;
      if (state === "on" && !c.enabled) return false;
      if (state === "off" && c.enabled) return false;
      if (state === "warn" && !(Array.isArray(c.warnings) && c.warnings.length)) return false;
      if (!nq) return true;
      return [c.name, c.gpmProfileId, c.sourceHandle, gpmName ? gpmName(c.gpmProfileId) : ""].some((x) => norm(x).includes(nq));
    });
  }

  return { GROUPS, applies, columnsFor, rawValue, toText, cellValue, parseCell, same, buildUpdates, parseClipboard, filterChannels, normalizeTime };
});
