# Nuôi kênh: like thật + xem video liên quan

## Intent

Người dùng thấy log `liking` nhưng không thấy video nào được like trên tài khoản YouTube của profile. Đồng thời, sau khi mở một video gợi ý/liên quan, tool chỉ đứng vài giây rồi tương tác chứ chưa xem tiếp video đó.

## Goals

- Like chỉ được tính khi nút Like thực sự chuyển sang `aria-pressed="true"`.
- Log rõ `liked`, `like-skipped`, `like-failed` kèm `videoId` và lý do.
- Sau khi bấm video gợi ý, xem đủ `watchMinSec`/`watchMaxSec` (không lồng gợi ý) rồi mới like/comment trên video đó.
- Giữ nguyên ngân sách like/comment theo run/ngày và giới hạn `maxSuggestedPerRun`.

## Non-goals

- Không đổi cách thu thập video từ kênh/từ khoá.
- Không thêm cấu hình mới.
- Không sửa hành vi dislike/comment ngoài việc dùng chung helper like.
- Không đưa video gợi ý vào queue như video chính.

## Constraints

- `likeVideo` không được ném lỗi; luôn trả `{ ok, already?, message? }`.
- `watchVideo` dùng chung với `trend-train`; không đổi hành vi mặc định.
- Mỗi run tối đa `maxSuggestedPerRun` video gợi ý; không chain gợi ý lồng nhau.
- `result.watched` giữ semantics cũ: chỉ đếm video chính.

## Approach

- Ưu tiên selector `#top-level-buttons-computed like-button-view-model button`; fallback các selector cũ và XPath trong `#top-level-buttons-computed`.
- Trước khi click đọc `aria-pressed`; sau click tìm lại nút và kiểm tra `aria-pressed` trong tối đa ~1.5 giây. Chỉ trả `ok: true` khi nút đã bật.
- Runner truyền `videoId` vào `interact(video)` để log đúng video.
- `watchVideo` nhận hook tuỳ chọn `onWatched`, gọi sau khi xem xong video chính và **trước** khi có thể chuyển sang video gợi ý. Runner dùng hook này để like/comment video chính khi vẫn còn ở đúng trang.
- Khi `watchVideo` báo `suggestedClicked`, runner kiểm tra abort và `maxSuggestedPerRun`, rồi gọi `watchVideo` lần hai với `suggestedChance: 0` và `interact` đúng một lần trên video gợi ý.
- Chỉ truyền `suggestedChance > 0` cho lần xem video chính khi còn ngân sách `maxSuggestedPerRun`.

## Alternatives considered

- **Chỉ thêm selector:** không phát hiện được trường hợp click bị chặn hoặc profile chưa đăng nhập.
- **Đưa video liên quan vào queue:** thay đổi nguồn/thứ tự, cần thu thập thêm và không giống hành vi người thật.
- **Tách hàm watch suggested riêng:** trùng lặp logic watch; dùng lại `watchVideo` với `suggestedChance: 0` gọn hơn.
