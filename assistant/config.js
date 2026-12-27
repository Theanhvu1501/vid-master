// Cấu hình nguồn AI, lưu cục bộ (assistant-config.json trong userData).
// Khóa API được mã hóa bằng kho của hệ điều hành (safeStorage) khi có; KHÔNG BAO GIỜ trả khóa về giao diện.
//
// Hai loại nhà cung cấp:
//  - compat (COMPAT): dịch vụ có API kiểu OpenAI (/chat/completions): Gemini, DeepSeek, OpenAI, OpenRouter, hoặc địa chỉ tự nhập.
//  - cli            : Claude CLI / OpenCode CLI đã cài trên máy. Chỉ hiện khi chạy từ mã nguồn hoặc file cấu hình có allowCli: true.
//
// Chuyển thể từ OmniSeller (src/main/assistant/config.js). Mọi thứ phụ thuộc Electron (đường dẫn file, mã hóa, isPackaged,
// cách tìm CLI) được truyền vào createConfig để test được bằng node thường.

import fs from "node:fs";

/** Dịch vụ có API kiểu OpenAI. models = gợi ý ban đầu; danh sách thật được tải từ dịch vụ sau khi nhập khóa. */
export const COMPAT = {
  gemini: { label: "Google Gemini (khóa API)", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", models: [], keyUrl: "aistudio.google.com" },
  deepseek: { label: "DeepSeek (khóa API)", baseUrl: "https://api.deepseek.com", models: ["deepseek-chat", "deepseek-reasoner"], keyUrl: "platform.deepseek.com" },
  openai: { label: "OpenAI (khóa API)", baseUrl: "https://api.openai.com/v1", models: [], keyUrl: "platform.openai.com" },
  openrouter: { label: "OpenRouter (khóa API, nhiều hãng)", baseUrl: "https://openrouter.ai/api/v1", models: [], keyUrl: "openrouter.ai" },
  custom: { label: "Dịch vụ khác tương thích OpenAI", baseUrl: "", models: [], keyUrl: "", customUrl: true },
};
const CLI_MODELS = {
  "claude-cli": [
    { id: "default", label: "Mặc định của Claude CLI" },
    { id: "opus", label: "Opus — thông minh nhất" },
    { id: "sonnet", label: "Sonnet — cân bằng" },
    { id: "haiku", label: "Haiku — nhanh nhất" },
  ],
};
const CLI_LABELS = { "claude-cli": "Claude CLI trên máy này", "opencode-cli": "OpenCode CLI trên máy này" };
const CLI_IDS = Object.keys(CLI_LABELS);
const DEFAULT_PROVIDER = "gemini";

const isCli = (p) => CLI_IDS.includes(p);
const isCompat = (p) => !!COMPAT[p];
const known = (p) => isCli(p) || isCompat(p);
const labelOf = (p) => CLI_LABELS[p] || COMPAT[p].label;

/**
 * - file: đường dẫn assistant-config.json
 * - crypto: { available(), encrypt(text) -> base64, decrypt(base64) -> text }
 * - isPackaged: () => boolean (bản phát hành thì true)
 * - cliProviders: { "claude-cli": { findCli() }, "opencode-cli": { findCli(), listModels() } }
 */
export function createConfig({ file, crypto, isPackaged = () => true, cliProviders = {} }) {
  function readRaw() {
    try { return { keys: {}, ...(JSON.parse(fs.readFileSync(file, "utf8")) || {}) }; }
    catch { return { provider: DEFAULT_PROVIDER, keys: {} }; }
  }
  function writeRaw(o) { try { fs.writeFileSync(file, JSON.stringify(o), "utf8"); } catch { /* không ghi được thì lần sau hỏi lại */ } }

  const cliAllowed = (o) => !isPackaged() || !!o?.allowCli;
  const providerOf = (o) => (!known(o.provider) || (isCli(o.provider) && !cliAllowed(o)) ? DEFAULT_PROVIDER : o.provider);

  function encrypt(text) {
    try { if (crypto?.available?.()) return { enc: crypto.encrypt(text) }; } catch { /* rơi xuống lưu thường */ }
    return { plain: text };
  }
  function decrypt(rec) {
    if (!rec) return "";
    if (rec.plain) return String(rec.plain);
    try { return String(crypto.decrypt(rec.enc) || ""); } catch { return ""; }
  }

  function baseUrlOf(o, p) {
    if (!isCompat(p)) return "";
    return COMPAT[p].customUrl ? String(o.baseUrls?.[p] || "") : COMPAT[p].baseUrl;
  }
  /** Danh sách mô hình: Claude CLI = cố định; OpenCode = hỏi CLI; dịch vụ kiểu OpenAI = danh sách đã tải (hoặc gợi ý ban đầu). */
  function modelsOf(o, p) {
    if (p === "opencode-cli") {
      try { return cliProviders[p]?.listModels?.() || [{ id: "default", label: "Mặc định của OpenCode" }]; }
      catch { return [{ id: "default", label: "Mặc định của OpenCode" }]; }
    }
    if (isCompat(p)) {
      const got = o.fetched?.[p];
      const ids = Array.isArray(got) && got.length ? got : COMPAT[p].models;
      return ids.map((id) => ({ id, label: id }));
    }
    return CLI_MODELS[p] || [];
  }
  function modelOf(o, p) {
    const saved = o.models?.[p];
    if (saved) return saved;
    if (isCli(p)) return "default";
    const list = modelsOf(o, p);
    return list.length ? list[0].id : "";
  }

  /** Dành cho tiến trình chính: có kèm khóa thật. */
  function getPrivate() {
    const o = readRaw(), p = providerOf(o);
    return { provider: p, model: modelOf(o, p), apiKey: decrypt(o.keys?.[p]), baseUrl: baseUrlOf(o, p), compat: isCompat(p) ? p : "" };
  }

  /** Dành cho giao diện: chỉ cho biết đã có khóa hay chưa + 4 ký tự cuối. */
  function getPublic() {
    const o = readRaw(), p = providerOf(o), key = decrypt(o.keys?.[p]);
    const ids = Object.keys(COMPAT).concat(cliAllowed(o) ? CLI_IDS : []);
    const model = modelOf(o, p), models = modelsOf(o, p).slice();
    // Mô hình nhập tay (không có trong danh sách) vẫn phải hiện trong ô chọn.
    if (model && !models.some((m) => m.id === model)) models.unshift({ id: model, label: model });
    const out = {
      provider: p, model, models,
      providers: ids.map((id) => ({ id, label: labelOf(id) })),
      needsKey: !isCli(p), hasKey: !!key, keyHint: key ? "…" + key.slice(-4) : "",
      cli: isCli(p), cliName: p === "opencode-cli" ? "OpenCode" : "Claude",
      compat: isCompat(p), customUrl: isCompat(p) && !!COMPAT[p].customUrl, baseUrl: baseUrlOf(o, p), keyUrl: isCompat(p) ? COMPAT[p].keyUrl : "",
      name: labelOf(p).replace(/ \(.*$/, ""),
    };
    if (isCli(p)) {
      let found = false;
      try { found = !!cliProviders[p]?.findCli?.(); } catch { found = false; }
      out.cliFound = found; out.ready = found;
    } else {
      out.ready = out.hasKey && !!out.baseUrl && !!model;
    }
    return out;
  }

  function set(patch) {
    patch = patch || {};
    const o = readRaw(); o.keys = o.keys || {}; o.models = o.models || {}; o.baseUrls = o.baseUrls || {};
    if (known(patch.provider) && (!isCli(patch.provider) || cliAllowed(o))) o.provider = patch.provider;
    const p = providerOf(o);
    o.provider = p;
    if (isCompat(p) && COMPAT[p].customUrl && typeof patch.baseUrl === "string") {
      const u = patch.baseUrl.trim().replace(/\/+$/, "").replace(/\/chat\/completions$/, "");
      if (!u || /^https?:\/\/[^\s]+$/i.test(u)) { if (o.baseUrls[p] !== u && o.fetched) delete o.fetched[p]; o.baseUrls[p] = u; }
    }
    const typed = typeof patch.modelCustom === "string" ? patch.modelCustom.trim().slice(0, 120) : "";
    if (isCompat(p) && typed) o.models[p] = typed; // dịch vụ kiểu OpenAI: cho nhập tay tên mô hình
    else if (typeof patch.model === "string" && modelsOf(o, p).some((m) => m.id === patch.model)) o.models[p] = patch.model;
    if (typeof patch.apiKey === "string" && !isCli(p)) {
      const k = patch.apiKey.trim();
      if (k) o.keys[p] = encrypt(k); else delete o.keys[p];
    }
    writeRaw(o);
    return getPublic();
  }

  /** Lưu danh sách mô hình vừa tải từ dịch vụ (xem provider-openai.listModels). */
  function setFetched(p, ids) {
    if (!isCompat(p) || !Array.isArray(ids) || !ids.length) return;
    const o = readRaw(); o.fetched = o.fetched || {}; o.fetched[p] = ids.slice(0, 400); writeRaw(o);
  }

  return { getPrivate, getPublic, set, setFetched };
}
