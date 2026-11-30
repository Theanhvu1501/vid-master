/**
 * Khóa dùng chung cho GPM profile. connectProfile ĐÓNG phiên đang mở của profile rồi mở lại, nên hai việc cùng dùng một profile
 * (train, quét sâu, mở video, quét tự động theo lịch) sẽ cắt ngang nhau. Mọi nơi mở GPM profile phải đi qua đây.
 */

const busy = new Set();

export const isGpmProfileBusy = (id) => busy.has(String(id));

/** Chạy fn khi giữ khóa của GPM profile. Đang có việc khác dùng profile này thì từ chối ngay (không chờ). */
export async function withGpmProfileLock(id, fn) {
  const key = String(id);
  if (busy.has(key)) throw new Error("GPM profile này đang chạy một tác vụ khác (train/quét). Đợi xong rồi thử lại.");
  busy.add(key);
  try { return await fn(); } finally { busy.delete(key); }
}
