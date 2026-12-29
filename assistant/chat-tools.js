// Bộ công cụ của Trợ lý (tab Trợ lý AI). Mỗi công cụ: { name, description, schema, label(input), run(input) }.
// Trợ lý KHÔNG có đường riêng vào dữ liệu: mọi công cụ gọi lại đúng kênh IPC mà giao diện đang dùng (`call`),
// nên luật kiểm tra, mã hóa và giới hạn của từng tính năng vẫn giữ nguyên.
// Công cụ ĐỌC chạy thẳng. Công cụ THAY ĐỔI (WRITE) phải qua `confirm`: người dùng bấm Đồng ý trong khung chat mới chạy.
// Không có công cụ nào nhận mật khẩu tài khoản Google, xóa kênh, xóa profile hay bấm đăng video.

const MAX_RESULT_CHARS = 30000;
const SECRET_KEY = /(pass(word)?|secret|token|cookie|api_?key|authorization|twoFactor|recoveryEmail)$/i;

/** Bỏ trường nhạy cảm, cắt chuỗi dài, giới hạn độ sâu: kết quả công cụ đi thẳng tới dịch vụ AI. */
export function strip(v, depth = 0) {
  if (v == null || typeof v === "number" || typeof v === "boolean") return v;
  if (typeof v === "string") return v.length > 400 ? v.slice(0, 400) + "…" : v;
  if (depth > 6) return undefined;
  if (Array.isArray(v)) return v.slice(0, 200).map((x) => strip(x, depth + 1));
  if (typeof v === "object") {
    const o = {};
    for (const k of Object.keys(v)) {
      if (SECRET_KEY.test(k) || k === "secret") continue;
      const x = strip(v[k], depth + 1);
      if (x !== undefined) o[k] = x;
    }
    return o;
  }
  return undefined;
}
export function out(v) {
  let s; try { s = JSON.stringify(strip(v)); } catch { s = String(v); }
  if (s === undefined) s = "null";
  return s.length > MAX_RESULT_CHARS ? s.slice(0, MAX_RESULT_CHARS) + "…[đã cắt bớt vì quá dài]" : s;
}
const str = (v) => (typeof v === "string" ? v.trim() : "");
const int = (v, d) => { const n = Math.floor(Number(v)); return Number.isFinite(n) ? n : d; };
const lower = (s) => String(s || "").trim().toLowerCase();
const NO_ARGS = { type: "object", properties: {}, additionalProperties: false };
const DECLINED = "Người dùng KHÔNG đồng ý (hoặc chưa trả lời). Chưa có gì thay đổi. Đừng tự thử lại; hỏi họ muốn làm gì tiếp.";

// Chỉ giữ thông tin gọn của một cấu hình kênh (cấu hình đầy đủ có prompt, đường dẫn… dài và không cần cho trợ lý).
function channelBrief(c) {
  const o = {};
  for (const k of Object.keys(c || {})) {
    const v = c[k];
    if (SECRET_KEY.test(k)) continue;
    if (v == null || typeof v === "boolean" || typeof v === "number") o[k] = v;
    else if (typeof v === "string" && v.length <= 120) o[k] = v;
  }
  return o;
}

export const TABS = {
  "channel-stats": "Thống kê kênh", "sheet-watch": "Kênh", batches: "Mẻ", "trend-research": "Nghiên cứu Trend", "competitor-video": "Video đối thủ",
  download: "Tải video", twitch: "Twitch", onboard: "Tạo kênh tự động", "ai-channel": "Tạo kênh bằng AI",
  "channel-nurture": "Nuôi kênh", "shared-settings": "Cài đặt chung", "proxy-pool": "Kho proxy", profiles: "Quản lý profile",
};

/**
 * @param {{ call:(channel:string, arg?:any)=>Promise<any>, confirm:(q:{title:string, detail?:string})=>Promise<boolean>, openTab:(tab:string)=>void }} deps
 */
export function makeTools({ call, confirm, openTab }) {
  const must = (r, what) => { if (!r || r.ok === false) throw new Error((r && r.error) || `không ${what} được`); return r; };
  const channels = async () => must(await call("channels:list"), "đọc danh sách kênh").channels || [];
  async function findChannel(name) {
    const all = await channels(), n = lower(name);
    const hit = all.find((c) => lower(c.name) === n) || (all.filter((c) => lower(c.name).includes(n)).length === 1 ? all.find((c) => lower(c.name).includes(n)) : null);
    if (!hit) throw new Error(`Không tìm thấy đúng một kênh tên "${name}". Các kênh hiện có: ${all.map((c) => c.name).join(", ") || "(chưa có kênh nào)"}`);
    return hit;
  }
  async function findJob(email) {
    const jobs = must(await call("onboard:get-state"), "đọc hàng đợi").state.jobs || [], n = lower(email);
    const hits = jobs.filter((j) => lower(j.email) === n || lower(j.email).startsWith(n));
    if (hits.length !== 1) throw new Error(`Không tìm thấy đúng một tài khoản khớp "${email}" trong hàng đợi. Các tài khoản: ${jobs.map((j) => j.email).join(", ") || "(hàng đợi trống)"}`);
    return hits[0];
  }
  async function findTrendProfile(name) {
    const all = (await call("trend:list-profiles")) || [], n = lower(name);
    const hit = all.find((p) => lower(p.name) === n || String(p.id) === str(name)) || (all.length === 1 && !n ? all[0] : null);
    if (!hit) throw new Error(`Không tìm thấy profile trend "${name}". Các profile: ${all.map((p) => p.name).join(", ") || "(chưa có)"}`);
    return hit;
  }

  return [
    // ===================== ĐỌC =====================
    {
      name: "list_channels",
      description: "Danh sách kênh YouTube đang quản lý trong tab Kênh: tên, bật/tắt, proxy và hạn proxy, ghi chú, số video mỗi ngày, bật kiếm tiền. Gọi trước khi dùng công cụ cần tên kênh.",
      schema: NO_ARGS, label: () => "Xem danh sách kênh",
      run: async () => out((await channels()).map(channelBrief)),
    },
    {
      name: "get_channel_stats",
      description: "Thống kê theo ngày của các kênh (số video đã đăng, lỗi, đang chờ, lượt xem/sub đã lưu) trong 7, 14 hoặc 30 ngày gần nhất.",
      schema: { type: "object", properties: { days: { type: "integer", enum: [7, 14, 30] } }, additionalProperties: false },
      label: (i) => `Xem thống kê kênh ${int(i?.days, 14)} ngày`,
      run: async (i) => out(must(await call("channels:stats", { days: int(i?.days, 14) }), "đọc thống kê")),
    },
    {
      name: "get_onboard_queue",
      description: "Hàng đợi Tạo kênh tự động: từng tài khoản đang ở bước nào (chờ, tạo profile, đăng nhập, tạo kênh, cài đặt, thay ảnh, treo nuôi, xong, lỗi), lỗi gì, tên kênh AI đặt, proxy (đã che), giờ chạy kế tiếp và các cài đặt nhịp chạy.",
      schema: NO_ARGS, label: () => "Xem hàng đợi tạo kênh",
      run: async () => out(must(await call("onboard:get-state"), "đọc hàng đợi").state),
    },
    {
      name: "get_proxy_overview",
      description: "Kho proxy chung và proxy đang dùng ở các kênh: địa chỉ (không kèm mật khẩu), tình trạng (live, sắp hết hạn, hết hạn, chết, chưa rõ), hạn, đang giao cho ai.",
      schema: NO_ARGS, label: () => "Xem kho proxy",
      run: async () => { const s = must(await call("shared:get"), "đọc kho proxy"); return out({ summary: s.summary, proxies: s.proxies, kenh_dung_proxy_ngoai_kho: s.others }); },
    },
    {
      name: "get_app_status",
      description: "Tình trạng cài đặt chung của app: YouTube API key, kho ảnh Pexels/Pixabay, GPM Login, nguồn AI. Dùng khi người dùng hỏi vì sao một tính năng không chạy.",
      schema: NO_ARGS, label: () => "Xem cài đặt chung",
      run: async () => {
        const s = must(await call("shared:get"), "đọc cài đặt");
        let ai = null; try { ai = (await call("assistant:get-config")).config; } catch { /* không có cũng được */ }
        let gpm = null; try { gpm = (await call("onboard:check")); } catch { /* GPM chưa mở */ }
        return out({ youtube: s.youtube, kho_anh: s.stock, gpmHost: s.gpmHost, ma_hoa_duoc: s.canEncrypt, nguon_ai: ai && { provider: ai.provider, model: ai.model, ready: ai.ready }, kiem_tra_tao_kenh: gpm });
      },
    },
    {
      name: "get_twitch_state",
      description: "Tab Twitch (tải video nền): cài đặt quét/tải hiện tại, đang quét hay đang tải, các kênh Twitch vừa quét được, tiến độ và nhật ký gần nhất.",
      schema: NO_ARGS, label: () => "Xem tab Twitch",
      run: async () => { const s = must(await call("twitch:get-state"), "đọc Twitch").state; return out({ ...s, channels: (s.channels || []).slice(0, 60), log: (s.log || []).slice(-25) }); },
    },
    {
      name: "list_competitors",
      description: "Kênh đối thủ đang theo dõi và các video nổi bật của họ (tiêu đề, lượt xem, ngày đăng). Dùng làm dữ liệu khi người dùng nhờ gợi ý tiêu đề, chủ đề, mô tả theo ngách.",
      schema: { type: "object", properties: { max_videos: { type: "integer", minimum: 1, maximum: 80 } }, additionalProperties: false },
      label: () => "Xem kênh đối thủ",
      run: async (i) => {
        const s = must(await call("competitor:get-state"), "đọc kênh đối thủ");
        const pick = (v) => ({ title: v.title, views: v.views, channel: v.channelTitle, publishedAt: v.publishedAt, duration: v.duration, score: v.score });
        return out({ channels: (s.channels || []).map((c) => ({ title: c.title, handle: c.handle, subscribers: c.subscriberCount, channelId: c.channelId })), videos: (s.videos || []).slice(0, Math.min(80, Math.max(1, int(i?.max_videos, 40)))).map(pick) });
      },
    },
    {
      name: "list_trend_profiles",
      description: "Các profile Nghiên cứu Trend: tên, quốc gia, lịch quét, đang bật tự quét hay không, lần quét cuối.",
      schema: NO_ARGS, label: () => "Xem profile trend",
      run: async () => out(((await call("trend:list-profiles")) || []).map(channelBrief)),
    },
    {
      name: "get_trend_videos",
      description: "Video đang nổi mà app đã quét được cho một profile trend (tiêu đề, kênh, lượt xem, tốc độ tăng). Dùng khi người dùng hỏi đang có trend gì.",
      schema: { type: "object", properties: { profile: { type: "string", description: "Tên profile trend; bỏ trống nếu chỉ có một profile" }, limit: { type: "integer", minimum: 1, maximum: 60 } }, additionalProperties: false },
      label: (i) => "Xem video trend" + (str(i?.profile) ? " của " + str(i.profile) : ""),
      run: async (i) => {
        const p = await findTrendProfile(str(i?.profile));
        const d = (await call("trend:get-dashboard", { profileId: p.id, filters: {} })) || {};
        const pick = (v) => ({ title: v.title, channel: v.channelTitle, views: v.viewCount ?? v.views, publishedAt: v.publishedAt, viewsPerHour: v.viewsPerHour ?? v.velocity, hot: v.isHot, category: v.category, source: v.source });
        return out({ profile: p.name, stats: d.stats, videos: (d.videos || []).slice(0, Math.min(60, Math.max(1, int(i?.limit, 30)))).map(pick), topics: (d.topics || []).slice(0, 15), niches: (d.niches || []).slice(0, 15) });
      },
    },
    {
      name: "open_tab",
      description: "Chuyển màn hình app sang một tab để người dùng tự xem hoặc tự thao tác. Dùng khi việc người dùng nhờ không nằm trong các công cụ của bạn.",
      schema: { type: "object", properties: { tab: { type: "string", enum: Object.keys(TABS) } }, required: ["tab"], additionalProperties: false },
      label: (i) => "Mở tab " + (TABS[str(i?.tab)] || str(i?.tab)),
      run: async (i) => { const t = str(i?.tab); if (!TABS[t]) throw new Error("Không có tab này. Các tab: " + Object.keys(TABS).join(", ")); openTab(t); return `Đã mở tab ${TABS[t]}.`; },
    },
    {
      name: "check_proxies",
      description: "Kiểm tra sống/chết toàn bộ proxy trong kho chung (mất khoảng nửa phút) rồi trả tình trạng mới. Không thay đổi gì ngoài việc cập nhật tình trạng.",
      schema: NO_ARGS, label: () => "Kiểm tra proxy trong kho",
      run: async () => { const s = must(await call("shared:proxy-check", {}), "kiểm tra proxy"); return out({ summary: s.summary, proxies: s.proxies }); },
    },

    // ===================== THAY ĐỔI (hỏi xác nhận) =====================
    {
      name: "control_onboard_queue",
      description: "Điều khiển hàng đợi Tạo kênh tự động. action: start (bắt đầu/chạy tiếp), pause (tạm dừng), skip_wait (bỏ thời gian chờ giữa hai tài khoản, chạy tài khoản kế ngay), retry (thử lại MỘT tài khoản đang lỗi, cần email), fill_backgrounds (tải video Twitch làm nền cho kênh của MỘT tài khoản đã thêm vào Kênh, cần email). Người dùng sẽ được hỏi xác nhận.",
      schema: { type: "object", properties: { action: { type: "string", enum: ["start", "pause", "skip_wait", "retry", "fill_backgrounds"] }, email: { type: "string", description: "Email (hoặc phần đầu email) của tài khoản, cho retry và fill_backgrounds" } }, required: ["action"], additionalProperties: false },
      label: (i) => "Điều khiển hàng đợi tạo kênh: " + str(i?.action),
      run: async (i) => {
        const a = str(i?.action);
        const title = { start: "Bắt đầu chạy hàng đợi tạo kênh", pause: "Tạm dừng hàng đợi tạo kênh", skip_wait: "Bỏ thời gian chờ, chạy tài khoản kế tiếp ngay", retry: "Thử lại tài khoản đang lỗi", fill_backgrounds: "Tải video Twitch làm nền cho kênh" }[a];
        if (!title) throw new Error("action không hợp lệ");
        let job = null;
        if (a === "retry" || a === "fill_backgrounds") job = await findJob(str(i?.email));
        const detail = job ? `Tài khoản: ${job.email}` : a === "start" ? "App sẽ đăng nhập các tài khoản Google trong hàng đợi và tạo kênh, cách nhau theo nhịp đã đặt." : "";
        if (!(await confirm({ title, detail }))) return DECLINED;
        const ch = { start: "onboard:start", pause: "onboard:pause", skip_wait: "onboard:skip-wait", retry: "onboard:retry", fill_backgrounds: "onboard:fill-backgrounds" }[a];
        const r = must(await call(ch, job ? { id: job.id } : undefined), "thực hiện");
        return out({ ok: true, da_lam: title, hang_doi: r.state ? { active: r.state.active, jobs: (r.state.jobs || []).map((j) => ({ email: j.email, status: j.status, step: j.step, error: j.error })) } : undefined });
      },
    },
    {
      name: "add_proxies_to_pool",
      description: "Thêm proxy vào kho proxy chung. Mỗi dòng một proxy dạng host:port:user:pass, user:pass@host:port hoặc socks5://host:port:user:pass. Có thể kèm ngày hết hạn chung cho cả lô. Người dùng sẽ được hỏi xác nhận.",
      schema: { type: "object", properties: { proxies: { type: "string", description: "Danh sách proxy, mỗi dòng một cái" }, expires_at: { type: "string", description: "Ngày hết hạn dạng YYYY-MM-DD (tùy chọn)" } }, required: ["proxies"], additionalProperties: false },
      label: (i) => `Thêm ${str(i?.proxies).split(/\r?\n/).filter((x) => x.trim()).length} proxy vào kho`,
      run: async (i) => {
        const lines = str(i?.proxies).split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
        if (!lines.length) throw new Error("Chưa có proxy nào.");
        const exp = /^\d{4}-\d{2}-\d{2}$/.test(str(i?.expires_at)) ? str(i.expires_at) : "";
        if (!(await confirm({ title: `Thêm ${lines.length} proxy vào kho proxy chung`, detail: exp ? `Hạn của lô này: ${exp}` : "Chưa đặt hạn (đặt sau trong Cài đặt chung được)." }))) return DECLINED;
        const s = must(await call("shared:proxy-add", { text: lines.join("\n"), expiresAt: exp }), "thêm proxy");
        return out({ ok: true, added: s.added, skipped: s.skipped, errors: s.errors, summary: s.summary });
      },
    },
    {
      name: "apply_proxy_to_channel",
      description: "Nạp một proxy trong kho chung vào một kênh: đổi proxy trong GPM profile của kênh, đặt làm proxy tải của kênh và cập nhật địa chỉ trên web. Proxy cũ của kênh bị thay. Bỏ trống proxy_addr thì app tự chọn một proxy còn trống (ưu tiên proxy live). Người dùng sẽ được hỏi xác nhận.",
      schema: { type: "object", properties: { channel: { type: "string", description: "Tên kênh như list_channels trả về" }, proxy_addr: { type: "string", description: "host:port của proxy trong kho (tùy chọn)" } }, required: ["channel"], additionalProperties: false },
      label: (i) => "Nạp proxy vào kênh " + str(i?.channel),
      run: async (i) => {
        const ch = await findChannel(str(i?.channel));
        let proxyId = "";
        const addr = str(i?.proxy_addr);
        if (addr) {
          const s = must(await call("shared:get"), "đọc kho proxy");
          const p = (s.proxies || []).find((x) => lower(x.addr) === lower(addr) || lower(x.addr).endsWith(lower(addr)));
          if (!p) throw new Error(`Kho không có proxy ${addr}.`);
          proxyId = p.id;
        }
        if (!(await confirm({ title: `Nạp proxy ${addr || "(app tự chọn một proxy còn trống)"} vào kênh ${ch.name}`, detail: "Đổi proxy trong GPM profile của kênh, proxy tải của kênh và địa chỉ trên web. Proxy cũ của kênh bị thay." }))) return DECLINED;
        const r = must(await call("shared:proxy-apply-channel", { channelId: ch.id, proxyId }), "nạp proxy");
        return out({ ok: true, applied: r.applied });
      },
    },
    {
      name: "set_proxy_expiry",
      description: "Đặt (hoặc xóa, để trống date) ngày hết hạn cho một proxy trong kho chung. Người dùng sẽ được hỏi xác nhận.",
      schema: { type: "object", properties: { proxy_addr: { type: "string", description: "host:port của proxy" }, date: { type: "string", description: "YYYY-MM-DD, để trống là xóa hạn" } }, required: ["proxy_addr"], additionalProperties: false },
      label: (i) => "Đặt hạn cho proxy " + str(i?.proxy_addr),
      run: async (i) => {
        const s = must(await call("shared:get"), "đọc kho proxy"), addr = str(i?.proxy_addr);
        const p = (s.proxies || []).find((x) => lower(x.addr) === lower(addr));
        if (!p) throw new Error(`Kho không có proxy ${addr}.`);
        const date = /^\d{4}-\d{2}-\d{2}$/.test(str(i?.date)) ? str(i.date) : "";
        if (!(await confirm({ title: date ? `Đặt hạn ${date} cho proxy ${p.addr}` : `Xóa hạn của proxy ${p.addr}` }))) return DECLINED;
        const r = must(await call("shared:proxy-set-expiry", { ids: [p.id], date }), "đặt hạn");
        return out({ ok: true, summary: r.summary });
      },
    },
    {
      name: "run_twitch",
      description: "Điều khiển tab Twitch. action: scan (quét kênh đang live theo cài đặt), run_all (quét rồi tải video luôn), stop (dừng). Có thể kèm settings để đổi cài đặt trước khi chạy: category (tên hoặc slug danh mục Twitch, vd \"Just Chatting\"), language (mã 2 chữ, vd en), youtubeFilter (none = kênh không có YouTube, has = có YouTube, any), maxVideos (tổng số video tối đa, 0 = không giới hạn), vodsPerChannel, minViewers, maxViewers, scanLimit, segmentMinutes. Việc quét/tải chạy nền: công cụ trả về ngay, xem tiến độ bằng get_twitch_state. Người dùng sẽ được hỏi xác nhận (trừ stop).",
      schema: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["scan", "run_all", "stop"] },
          settings: { type: "object", properties: { category: { type: "string" }, language: { type: "string" }, youtubeFilter: { type: "string", enum: ["none", "has", "any"] }, maxVideos: { type: "integer", minimum: 0 }, vodsPerChannel: { type: "integer", minimum: 1 }, minViewers: { type: "integer", minimum: 0 }, maxViewers: { type: "integer", minimum: 0 }, scanLimit: { type: "integer", minimum: 1 }, segmentMinutes: { type: "integer", minimum: 1 } }, additionalProperties: false },
        },
        required: ["action"], additionalProperties: false,
      },
      label: (i) => ({ scan: "Quét kênh Twitch đang live", run_all: "Quét Twitch rồi tải video", stop: "Dừng Twitch" }[str(i?.action)] || "Twitch"),
      run: async (i) => {
        const a = str(i?.action);
        if (a === "stop") { must(await call("twitch:stop"), "dừng"); return "Đã gửi lệnh dừng."; }
        if (a !== "scan" && a !== "run_all") throw new Error("action không hợp lệ");
        const allowed = ["category", "language", "youtubeFilter", "maxVideos", "vodsPerChannel", "minViewers", "maxViewers", "scanLimit", "segmentMinutes"];
        const patch = {}; for (const k of allowed) if (i?.settings && i.settings[k] !== undefined && i.settings[k] !== null) patch[k] = i.settings[k];
        const changes = Object.keys(patch).map((k) => `${k} = ${patch[k]}`).join(", ");
        const cur = must(await call("twitch:get-state"), "đọc Twitch").state;
        const title = a === "scan" ? "Quét kênh Twitch đang live" : "Quét Twitch rồi tải video về máy";
        const detail = [changes ? "Đổi cài đặt: " + changes : "", a === "run_all" ? "Lưu vào: " + ((cur.settings && cur.settings.outputDir) || "(chưa chọn thư mục)") : ""].filter(Boolean).join("\n");
        if (!(await confirm({ title, detail }))) return DECLINED;
        if (changes) must(await call("twitch:save-settings", { settings: patch }), "lưu cài đặt");
        must(await call(a === "scan" ? "twitch:scan" : "twitch:run-all"), "bắt đầu");
        return "Đã bắt đầu, đang chạy nền. Gọi get_twitch_state sau một lúc để xem kết quả; đừng gọi liên tục.";
      },
    },
    {
      name: "add_competitor",
      description: "Thêm một kênh đối thủ vào danh sách theo dõi. input là link youtube.com/@tên-kênh, mã UC..., hoặc link một video của kênh. Người dùng sẽ được hỏi xác nhận.",
      schema: { type: "object", properties: { input: { type: "string" } }, required: ["input"], additionalProperties: false },
      label: (i) => "Thêm kênh đối thủ " + str(i?.input).slice(0, 60),
      run: async (i) => {
        if (!str(i?.input)) throw new Error("Thiếu link kênh.");
        if (!(await confirm({ title: "Thêm kênh đối thủ", detail: str(i.input) }))) return DECLINED;
        const r = must(await call("competitor:add-channel", { input: str(i.input) }), "thêm kênh đối thủ");
        return out({ ok: true, channel: r.channel && { title: r.channel.title, handle: r.channel.handle, subscribers: r.channel.subscriberCount } });
      },
    },
    {
      name: "set_channel_note",
      description: "Ghi chú cho một kênh trong tab Kênh (tối đa 300 ký tự, chỉ lưu trên máy này). Ghi đè ghi chú cũ. Người dùng sẽ được hỏi xác nhận.",
      schema: { type: "object", properties: { channel: { type: "string" }, note: { type: "string" } }, required: ["channel", "note"], additionalProperties: false },
      label: (i) => "Ghi chú cho kênh " + str(i?.channel),
      run: async (i) => {
        const ch = await findChannel(str(i?.channel)), note = str(i?.note).slice(0, 300);
        if (!(await confirm({ title: `Ghi chú cho kênh ${ch.name}`, detail: note || "(xóa ghi chú)" }))) return DECLINED;
        must(await call("channels:manual-set", { id: ch.id, patch: { note } }), "lưu ghi chú");
        return "Đã lưu ghi chú.";
      },
    },
    {
      name: "scan_trend",
      description: "Quét trend ngay cho một profile Nghiên cứu Trend (tốn quota YouTube API, mất vài phút, chạy nền). Người dùng sẽ được hỏi xác nhận.",
      schema: { type: "object", properties: { profile: { type: "string", description: "Tên profile; bỏ trống nếu chỉ có một" } }, additionalProperties: false },
      label: (i) => "Quét trend" + (str(i?.profile) ? " cho " + str(i.profile) : ""),
      run: async (i) => {
        const p = await findTrendProfile(str(i?.profile));
        if (!(await confirm({ title: `Quét trend cho profile ${p.name}`, detail: "Tốn quota YouTube API và mất vài phút." }))) return DECLINED;
        Promise.resolve(call("trend:run-scan", p.id)).catch(() => { /* lỗi hiện ở tab Nghiên cứu Trend */ });
        return "Đã bắt đầu quét, đang chạy nền. Vài phút sau gọi get_trend_videos để xem kết quả.";
      },
    },
  ];
}

/** Tên các công cụ có thay đổi dữ liệu (để test và giao diện biết). */
export const WRITE_TOOLS = ["control_onboard_queue", "add_proxies_to_pool", "apply_proxy_to_channel", "set_proxy_expiry", "run_twitch", "add_competitor", "set_channel_note", "scan_trend"];
