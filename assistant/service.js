// Dịch vụ AI dùng chung cho tiến trình chính: MỘT bản cấu hình, MỘT lượt soạn tại một thời điểm.
// Nhóm IPC assistant (tab Tạo kênh bằng AI) và quy trình Tạo kênh tự động cùng gọi qua đây, nên hai bên
// không bao giờ chạy AI chồng nhau (cổng MCP nội bộ chỉ phục vụ được một lượt).

import { app, safeStorage } from "electron";
import path from "path";
import { createConfig, COMPAT } from "./config.js";
import * as claudeCli from "./provider-cli.js";
import * as opencodeCli from "./provider-opencode.js";
import * as openaiCompat from "./provider-openai.js";
import { generateGroup, MAX_VIDEOS } from "./generate.js";
import * as competitorStore from "../sheet/competitor-store.js";

const PROVIDERS = { "claude-cli": claudeCli, "opencode-cli": opencodeCli };
for (const id of Object.keys(COMPAT)) PROVIDERS[id] = openaiCompat;

let instance = null;

/** @param {{ getConfigDir: () => string }} ctx */
export function getAssistantService(ctx) {
  if (instance) return instance;
  const config = createConfig({
    file: path.join(ctx.getConfigDir(), "assistant-config.json"),
    crypto: {
      available: () => safeStorage.isEncryptionAvailable(),
      encrypt: (t) => safeStorage.encryptString(t).toString("base64"),
      decrypt: (t) => safeStorage.decryptString(Buffer.from(t, "base64")),
    },
    isPackaged: () => app.isPackaged,
    cliProviders: { "claude-cli": claudeCli, "opencode-cli": opencodeCli },
  });
  const workDir = () => app.getPath("userData"); // thư mục làm việc riêng cho CLI, tách khỏi mã nguồn và dữ liệu người dùng
  let running = null; // AbortController của lượt đang chạy

  /** Nguồn AI đã sẵn sàng chưa; chưa thì kèm câu báo cho người dùng. */
  function ready() {
    const pub = config.getPublic();
    if (!pub.ready) return { ok: false, error: pub.cli ? `Không tìm thấy ${pub.cliName} CLI trên máy này.` : "Nguồn AI chưa cấu hình xong (thiếu khóa API hoặc mô hình). Mở tab Cài đặt chung." };
    const cfg = config.getPrivate();
    const provider = PROVIDERS[cfg.provider];
    if (!provider) return { ok: false, error: "Nguồn AI chưa được hỗ trợ." };
    return { ok: true, cfg, provider };
  }

  /**
   * Giữ khóa AI trong lúc chạy `fn(signal)`. Đang có lượt khác thì trả { ok:false, busy:true }.
   * @template T @param {(signal: AbortSignal) => Promise<T>} fn
   */
  async function exclusive(fn) {
    if (running) return { ok: false, busy: true, error: "AI đang soạn một lượt khác. Đợi xong hoặc bấm Dừng." };
    const ctl = new AbortController();
    running = ctl;
    try { return await fn(ctl.signal); } finally { if (running === ctl) running = null; }
  }

  /** Soạn `count` bản cho một kênh đối thủ đã có trong kho. Gọi BÊN TRONG exclusive(). */
  async function generateFor({ cfg, provider, competitorId, count, taken, emit, signal }) {
    const ch = competitorStore.loadChannels().find((c) => String(c.channelId) === String(competitorId));
    if (!ch) return { ok: false, error: "Kênh đối thủ không còn trong danh sách." };
    // Xếp theo lượt xem giảm dần: tiêu đề đang hút khán giả nhất nói rõ nhất về ngách.
    const videos = competitorStore.loadVideos()
      .filter((v) => String(v?.channelId) === String(competitorId))
      .sort((a, b) => (Number(b?.views) || 0) - (Number(a?.views) || 0))
      .slice(0, MAX_VIDEOS).map((v) => ({ title: v.title, viewCount: v.views }));
    const r = await generateGroup({
      provider, config: cfg, count, videos, taken,
      competitor: { title: ch.title, handle: ch.handle, subscriberCount: ch.subscriberCount },
      emit: emit || (() => {}), signal, workDir: workDir(),
    });
    return { ...r, channel: ch, videoCount: videos.length };
  }

  instance = { config, ready, exclusive, generateFor, stop: () => { try { running?.abort(); } catch { /* đã xong */ } }, isBusy: () => !!running, openaiCompat };
  return instance;
}
