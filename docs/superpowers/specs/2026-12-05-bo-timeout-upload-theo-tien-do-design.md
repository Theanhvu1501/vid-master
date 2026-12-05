# Bỏ trần thời gian upload, chỉ dừng khi đứng tiến độ

Ngày: 2026-12-05
Phạm vi: `sheet/yt-upload.js` (`waitUploadComplete`, `uploadAndSchedule`)

## Vấn đề

`waitUploadComplete()` đang có trần cứng **60 phút** cho toàn bộ bước b2. Upload chậm
nhưng vẫn đang chạy sẽ bị cắt ngang, job báo lỗi, và sau đó `upload-queue` đóng trình
duyệt GPM (10 phút rảnh) trong khi phiên upload còn dở → YouTube hiện
"Upload interrupted" / "Processing abandoned".

## Mục tiêu

- Upload chậm vẫn được chạy tới khi xong, **không còn trần tổng 60 phút**.
- Chỉ dừng khi có bằng chứng upload **đứng thật** (không nhích % quá lâu), để hàng đợi
  không bị treo vô hạn và kênh không bị chặn các video sau.
- Giữ nguyên hành vi cũ khi upload xong bình thường.

## Không nằm trong phạm vi

- Không đổi b1 (nạp file), b3 (thumbnail), b4 (lên lịch), `upload-queue`.
- Không thêm cấu hình UI / Sheet cho các mốc thời gian mới.
- Không thêm retry sau khi đã bắt đầu upload (giữ nguyên chống tạo bản nháp trùng).
- Không xử lý việc đóng browser khi YouTube còn đang "Checks" sau khi job xong.

## Anti-goals

- Không được treo vô hạn khi mạng đứng mà page còn sống.
- Không được coi là "xong" khi chưa từng thấy tiến độ nào (tránh đặt thumb/lịch lên
  một bản nháp chưa có video).

## Ràng buộc kỹ thuật

- Progress vẫn đọc từ `SEL.uploadProgressLabel` mỗi `intervalMs = 2000`.
- `page.$` trên page/browser đã đóng vẫn ném lỗi như cũ → job fail ngay, không treo.
- Hàm `waitUploadComplete` không export; chỉ `uploadAndSchedule` gọi nó.

## Thiết kế

Thay trần tổng bằng hai mốc "đứng tiến độ":

| Hằng số | Giá trị | Ý nghĩa |
|---|---|---|
| `stallMs` | 20 phút | Đã từng thấy % nhưng % không đổi quá lâu → lỗi |
| `startTimeoutMs` | 10 phút | Chưa từng thấy % nào → lỗi (upload không khởi động được) |

Thuật toán:

1. Mỗi 2 giây đọc `%` từ progress label.
2. Thấy `% >= 100` → xong.
3. Đã từng thấy `%`, giờ label vẫn còn nhưng không còn `%` (vd "Đang xử lý") → xong
   (đã sang bước xử lý). Giữ nguyên hành vi hiện tại. Nếu element biến mất hẳn thì vẫn
   chờ như cũ — và mốc `stallMs` bên dưới sẽ bắt nếu đứng quá lâu.
4. Có `%` nhưng không đổi quá `stallMs` → ném lỗi:
   `Upload đứng ở <X>% quá 20 phút — dừng để queue chạy tiếp (kiểm tra mạng/proxy GPM).`
5. Chưa từng thấy `%`, quá `startTimeoutMs` → ném lỗi:
   `Không thấy tiến độ upload sau 10 phút — kiểm tra dialog Studio / file / mạng.`
6. Ngoài hai trường hợp trên: chờ tiếp, không giới hạn tổng thời gian.

Mỗi lần `%` đổi thì reset mốc `stallMs`. Upload chậm mà vẫn nhích đều thì chạy bao lâu
cũng được.

Lỗi ném ra đi theo đường cũ: `upload-queue` ghi `❌ lỗi: ...` vào cột C, không retry vì
đã upload, browser đóng sau 10 phút rảnh.

## Kiểm thử

- Unit test cho logic chờ (`waitUploadComplete` được export để test):
  - % tăng dần chậm qua mốc 60 phút → vẫn xong khi đạt 100%.
  - % đứng 21 phút → ném lỗi có số %.
  - không bao giờ thấy % → ném lỗi sau 10 phút.
  - % biến mất sau khi từng thấy % → trả về xong.
- Chạy `npm test`.

## Rủi ro

- Ngưỡng 20 phút có thể cắt nhầm upload đang kẹt ở 99% do YouTube xử lý; chấp nhận vì
  khi đó label thường đã chuyển sang "Processing" (không còn %) và rule 3 đã cho xong.
- Chưa từng thấy % trong 10 phút có thể do Studio đổi UI; khi đó lỗi rõ ràng để người
  dùng biết, thay vì treo 60 phút như hiện tại.
