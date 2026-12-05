import { test } from "node:test";
import assert from "node:assert/strict";
import { waitUploadComplete } from "../sheet/yt-upload.js";

// Page giả: mỗi lần đọc progress label trả lần lượt text trong `texts`,
// hết thì lặp lại cái cuối. null = không có element progress label.
function fakePage(texts) {
  let i = 0;
  return {
    $: async () => {
      const t = texts[Math.min(i++, texts.length - 1)];
      return t === null ? null : { innerText: async () => t };
    },
  };
}

// `timeoutMs` không còn trong thiết kế mới; các test dưới truyền nó để chắc chắn
// code cũ (trần 60 phút) sẽ đỏ thay vì treo, còn code mới bỏ qua nó.

test("upload chậm vẫn chạy tới 100% dù quá trần cũ", async () => {
  const texts = Array.from({ length: 25 }, (_, k) => `${Math.min(100, (k + 1) * 5)}%`);
  await waitUploadComplete(fakePage(texts), {
    intervalMs: 1,
    stallMs: 1000,
    startTimeoutMs: 1000,
    timeoutMs: 5,
  });
});

test("đứng % quá stallMs thì báo lỗi kèm số %", async () => {
  await assert.rejects(
    waitUploadComplete(fakePage(["50%"]), {
      intervalMs: 1,
      stallMs: 20,
      startTimeoutMs: 1000,
      timeoutMs: 5,
    }),
    /đứng ở 50%/,
  );
});

test("không từng thấy % nào quá startTimeoutMs thì báo lỗi", async () => {
  await assert.rejects(
    waitUploadComplete(fakePage(["Đang tải lên"]), {
      intervalMs: 1,
      stallMs: 1000,
      startTimeoutMs: 20,
      timeoutMs: 5,
    }),
    /Không thấy tiến độ upload/,
  );
});

test("đạt 100% thì xong", async () => {
  await waitUploadComplete(fakePage(["10%", "100%"]), {
    intervalMs: 1,
    stallMs: 1000,
    startTimeoutMs: 1000,
  });
});

test("label còn nhưng không còn % sau khi từng thấy % thì coi như xong", async () => {
  await waitUploadComplete(fakePage(["10%", "Đang xử lý"]), {
    intervalMs: 1,
    stallMs: 1000,
    startTimeoutMs: 1000,
  });
});
