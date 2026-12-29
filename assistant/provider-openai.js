// Bộ nối cho mọi dịch vụ có API kiểu OpenAI (/chat/completions, gọi hàm, trả lời dạng dòng SSE):
// Gemini (cổng tương thích), DeepSeek, OpenAI, OpenRouter, hoặc địa chỉ người dùng tự nhập. Dùng khóa API của chính người dùng,
// gọi thẳng từ máy họ tới dịch vụ, không qua máy chủ trung gian. Vòng gọi công cụ chạy trong app.
// Chuyển thể từ OmniSeller (src/main/assistant/provider-openai.js).

export const id = "openai-compat";
const MAX_STEPS = 12;

class ApiError extends Error { constructor(status, message) { super(message); this.status = status; } }

const headers = (config) => ({ "Content-Type": "application/json", Authorization: "Bearer " + config.apiKey });
const toTools = (tools) => tools.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.schema } }));
export function createSession() { return { history: [] }; }

async function failure(res) {
  let msg = "";
  try { const j = await res.json(); msg = j?.error?.message || j?.error?.code || j?.message || ""; if (typeof msg !== "string") msg = JSON.stringify(msg); } catch { /* thân trả về không phải JSON */ }
  return new ApiError(res.status, String(msg || res.statusText || "").slice(0, 400));
}

/** Tải danh sách mô hình của dịch vụ (GET /models). Trả mảng id, hoặc [] nếu dịch vụ không hỗ trợ. */
export async function listModels(config, fetchFn = fetch) {
  if (!config.apiKey || !config.baseUrl) return [];
  try {
    const res = await fetchFn(config.baseUrl + "/models", { headers: headers(config), signal: AbortSignal.timeout(12000) });
    if (!res.ok) return [];
    const j = await res.json();
    const arr = Array.isArray(j) ? j : j?.data || j?.models || [];
    return arr.map((m) => String(m?.id || m?.name || "").replace(/^models\//, "")).filter(Boolean).sort();
  } catch { return []; }
}

/** Một lượt gọi mô hình, đọc SSE, gom chữ + lời gọi hàm. */
async function streamOnce({ config, messages, tools, emit, signal, fetchFn }) {
  const body = { model: config.model, messages, stream: true, stream_options: { include_usage: true } };
  if (tools.length) body.tools = toTools(tools); // nhiều dịch vụ từ chối mảng tools rỗng
  let res = await fetchFn(config.baseUrl + "/chat/completions", { method: "POST", headers: headers(config), body: JSON.stringify(body), signal });
  if (res.status === 400) { // vài dịch vụ không nhận stream_options -> thử lại không có nó
    const first = await failure(res);
    delete body.stream_options;
    res = await fetchFn(config.baseUrl + "/chat/completions", { method: "POST", headers: headers(config), body: JSON.stringify(body), signal });
    if (!res.ok) throw (res.status === 400 ? first : await failure(res));
  } else if (!res.ok) throw await failure(res);

  const msg = { role: "assistant", content: "" }, calls = [];
  let reasoning = "", finish = "", usage = null, buf = "";
  const dec = new TextDecoder();
  const onData = (data) => {
    if (data === "[DONE]") return;
    let j; try { j = JSON.parse(data); } catch { return; }
    if (j.error) throw new ApiError(0, String(j.error.message || JSON.stringify(j.error)).slice(0, 400));
    if (j.usage) usage = j.usage;
    const ch = j.choices?.[0]; if (!ch) return;
    if (ch.finish_reason) finish = ch.finish_reason;
    const d = ch.delta || {};
    if (typeof d.reasoning_content === "string") reasoning += d.reasoning_content;
    if (typeof d.content === "string" && d.content) { msg.content += d.content; emit({ type: "text", text: d.content }); }
    for (const tc of d.tool_calls || []) {
      const i = tc.index == null ? calls.length - (tc.id ? 0 : 1) : tc.index;
      const c = calls[i] || (calls[i] = { id: "", type: "function", function: { name: "", arguments: "" } });
      if (tc.id) c.id = tc.id;
      if (tc.function?.name) c.function.name += tc.function.name;
      if (typeof tc.function?.arguments === "string") c.function.arguments += tc.function.arguments;
    }
  };
  for await (const chunk of res.body) {
    buf += dec.decode(chunk, { stream: true });
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
      if (line.startsWith("data:")) onData(line.slice(5).trim());
    }
  }
  if (buf.trim().startsWith("data:")) onData(buf.trim().slice(5).trim());
  const list = calls.filter(Boolean).map((c, n) => { if (!c.id) c.id = "call_" + Date.now() + "_" + n; return c; });
  if (list.length) msg.tool_calls = list;
  // DeepSeek (mô hình có suy luận): phải gửi lại reasoning_content trong vòng gọi công cụ. Dịch vụ khác không nhận trường này.
  if (reasoning && config.compat === "deepseek" && list.length) msg.reasoning_content = reasoning;
  return { msg, finish, usage };
}

/**
 * `shouldStop()` (tùy chọn): trả true thì dừng vòng lặp ngay sau khi chạy xong các công cụ của lượt này
 * (bên soạn nội dung dùng khi bản nộp đã hợp lệ, khỏi tốn thêm một lượt gọi mô hình).
 */
export async function runTurn({ session, config, system, tools, userText, images, emit, signal, shouldStop, fetchFn = fetch }) {
  if (!config.baseUrl) throw new ApiError(-1, "no-base-url");
  if (!config.apiKey) throw new ApiError(401, "no-key");
  if (!config.model) throw new ApiError(-2, "no-model");
  const byName = new Map(tools.map((t) => [t.name, t]));
  const history = session.history, mark = history.length;
  // Có ảnh: nội dung dạng mảng (chữ + image_url data URL) — mô hình phải hỗ trợ ảnh, không thì máy chủ sẽ báo lỗi.
  const content = images && images.length
    ? [{ type: "text", text: userText }].concat(images.map((im) => ({ type: "image_url", image_url: { url: "data:" + im.mediaType + ";base64," + im.data } })))
    : userText;
  history.push({ role: "user", content });
  const usage = { input: 0, output: 0, cacheRead: 0 };
  try {
    for (let step = 0; step < MAX_STEPS; step++) {
      const r = await streamOnce({ config, messages: [{ role: "system", content: system }].concat(history), tools, emit, signal, fetchFn });
      const u = r.usage || {};
      usage.input += u.prompt_tokens || 0; usage.output += u.completion_tokens || 0;
      usage.cacheRead += u.prompt_cache_hit_tokens || u.prompt_tokens_details?.cached_tokens || 0;
      history.push(r.msg);
      const calls = r.msg.tool_calls || [];
      if (!calls.length) {
        if (r.finish === "length") emit({ type: "notice", text: "Câu trả lời bị cắt vì quá dài." });
        if (r.finish === "content_filter") emit({ type: "notice", text: "Mô hình từ chối yêu cầu này." });
        break;
      }
      for (const c of calls) {
        const tool = byName.get(c.function.name);
        let content;
        if (signal?.aborted) content = "Đã dừng theo yêu cầu người dùng.";
        else if (!tool) content = "Không có công cụ tên " + c.function.name;
        else {
          let input = null;
          try { input = c.function.arguments ? JSON.parse(c.function.arguments) : {}; } catch { /* báo lỗi bên dưới */ }
          if (!input || typeof input !== "object" || Array.isArray(input)) content = "Tham số sai: không phải JSON hợp lệ.";
          else {
            emit({ type: "tool", label: tool.label(input) });
            let ok = true;
            try { content = String(await tool.run(input)); } catch (e) { content = "Lỗi khi chạy công cụ: " + String(e?.message || e); ok = false; }
            emit({ type: "tool_done", ok });
          }
        }
        history.push({ role: "tool", tool_call_id: c.id, content });
      }
      if (signal?.aborted) { emit({ type: "notice", text: "Đã dừng." }); break; }
      if (shouldStop?.()) break;
    }
    emit({ type: "usage", input: usage.input, output: usage.output, cacheRead: usage.cacheRead, model: config.model });
  } catch (e) {
    history.length = mark; // lượt dở: bỏ khỏi lịch sử
    if (e?.name === "AbortError" || signal?.aborted) { emit({ type: "notice", text: "Đã dừng." }); return; }
    throw e;
  }
}

export function explain(e) {
  const s = e?.status, m = String(e?.message || e);
  if (m === "no-base-url") return "Chưa nhập địa chỉ dịch vụ. Nhập ở phần Nguồn AI.";
  if (m === "no-model") return "Chưa chọn mô hình. Chọn hoặc gõ tên mô hình ở phần Nguồn AI.";
  if (m === "no-key") return "Chưa có khóa API. Nhập khóa ở phần Nguồn AI.";
  if (s === 401 || s === 403) return "Khóa API không đúng hoặc không có quyền dùng mô hình này. Kiểm tra lại ở phần Nguồn AI. (" + m.slice(0, 140) + ")";
  if (s === 402) return "Tài khoản của khóa này đã hết tiền. Nạp thêm ở trang của nhà cung cấp rồi thử lại.";
  if (s === 404) return "Dịch vụ không có mô hình hoặc địa chỉ này. Kiểm tra tên mô hình và địa chỉ ở phần Nguồn AI. (" + m.slice(0, 140) + ")";
  if (s === 429) return "Đang vượt giới hạn của tài khoản. Chờ một lát rồi thử lại. (" + m.slice(0, 140) + ")";
  if (s === 400) return "Dịch vụ từ chối yêu cầu: " + m + ". Mô hình này có thể không hỗ trợ gọi công cụ; thử mô hình khác.";
  if (s >= 500) return "Máy chủ của nhà cung cấp đang lỗi (" + s + "). Thử lại sau ít phút.";
  if (/fetch failed|ENOTFOUND|ECONNREFUSED|network|timeout/i.test(m)) return "Không kết nối được tới dịch vụ AI. Kiểm tra mạng và địa chỉ dịch vụ.";
  return "Lỗi: " + m;
}
