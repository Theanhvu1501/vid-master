// Cổng quyền cho TIẾN TRÌNH CHÍNH: việc chạy ngầm (lịch nuôi kênh, tự kiểm kênh, onboard, quét trend) hỏi ở đây trước khi
// chạy, để tài khoản không được cấp tab thì việc ngầm của tab đó cũng không chạy (giao diện chỉ ẩn tab là chưa đủ).
//
// Cùng luật với giao diện (sheet/app-features.cjs): chưa biết quyền / server cũ / lỗi -> CHO CHẠY (fail open), để mất mạng
// hay server cũ không làm dừng việc của người dùng hợp lệ.
import { createRequire } from "node:module";

const AppFeatures = createRequire(import.meta.url)("./app-features.cjs");
let provider = null;

/** electron-main đặt: hàm trả { enforced, appFeatures, knownKeys } như kênh IPC permissions:get. */
export function setFeatureProvider(fn) { provider = typeof fn === "function" ? fn : null; }

/** Tab (vd "channel-nurture") có được dùng không. */
export function featureAllowed(tabId) {
  try { return provider ? AppFeatures.isTabAllowed(tabId, provider()) : true; }
  catch { return true; }
}
