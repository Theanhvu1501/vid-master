/**
 * Khóa dùng chung cho GPM profile. connectProfile ĐÓNG phiên đang mở của profile rồi mở lại, nên hai việc cùng dùng một profile
 * (upload, thay thumb/lên lịch, train, quét sâu, nuôi kênh, quét tự động theo lịch) sẽ cắt ngang nhau — đang upload mà bị mở lại
 * profile thì video trên YouTube thành "Upload interrupted" / "Processing abandoned". Mọi nơi mở GPM profile phải đi qua đây.
 */

const busy = new Map();     // profileId -> nhãn việc đang giữ khóa
const waiters = new Map();  // profileId -> [resolve] (hàng chờ của acquireGpmProfile)

export const isGpmProfileBusy = (id) => busy.has(String(id));
/** Nhãn việc đang giữ profile ("" nếu rảnh). */
export const gpmProfileOwner = (id) => busy.get(String(id)) || "";

function take(key, what) { busy.set(key, what || "một tác vụ khác"); }
function free(key) {
  busy.delete(key);
  const q = waiters.get(key);
  if (q && q.length) { const wake = q.shift(); if (!q.length) waiters.delete(key); wake(); }
}

/** Chạy fn khi giữ khóa của GPM profile. Đang có việc khác dùng profile này thì từ chối ngay (không chờ). */
export async function withGpmProfileLock(id, fn, what = "") {
  const key = String(id);
  if (busy.has(key)) throw new Error(`GPM profile này đang chạy một tác vụ khác (${busy.get(key)}). Đợi xong rồi thử lại.`);
  take(key, what);
  try { return await fn(); } finally { free(key); }
}

/**
 * Giữ khóa profile, CHỜ tới lượt nếu đang có việc khác (dùng cho upload: không được bỏ video, chỉ đợi).
 * onWait(owner) được gọi một lần khi phải chờ. Trả hàm nhả khóa (gọi nhiều lần cũng chỉ nhả một lần).
 */
export async function acquireGpmProfile(id, what = "", { onWait } = {}) {
  const key = String(id);
  let told = false;
  while (busy.has(key)) {
    if (!told) { told = true; try { onWait?.(busy.get(key)); } catch { /* chỉ là log */ } }
    await new Promise((r) => { const q = waiters.get(key) || []; q.push(r); waiters.set(key, q); });
  }
  take(key, what);
  let released = false;
  return () => { if (!released) { released = true; free(key); } };
}
