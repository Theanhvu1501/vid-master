# Hạn tài khoản + mã máy trong header

Ngày: 2026-12-01

## Ý định

Người dùng mở app là biết ngay tài khoản còn bao nhiêu ngày, và tìm được mã máy
của máy này để gửi quản trị viên khi cần gán lại máy. Hiện hạn dùng chỉ nằm kín
trong menu tài khoản, còn mã máy không hiện ở đâu cả.

## Mục tiêu

- Cạnh tên tài khoản trên header, nằm BÊN TRÁI tên: một chấm tròn phát sáng + "còn N ngày".
- Màu chấm theo mức: xanh (> 3 ngày), vàng (1–3 ngày), đỏ (đã hết hạn).
- Rê chuột lên phần hạn: hiện hạn đầy đủ dạng "Hạn dùng: 27/12/2026 (còn 12 ngày)".
- Trong dropdown tài khoản: dòng "Mã máy" + nút copy, bấm là copy full mã.
- Tài khoản không giới hạn hạn: chỉ chấm xanh, không có chữ, tooltip "Không giới hạn".

## Không làm

- Không sửa server, không đổi logic đăng nhập/phiên.
- Không chặn app khi hết hạn (server đã quyết định việc đó).
- Không hiện mã máy ở header, không hiện token ở bất kỳ đâu.
- Không thêm tab/trang "Tài khoản" mới.

## Cách đã chọn

So với hai cách còn lại (hiện ngày tuyệt đối trên header; hoặc để tất cả trong
dropdown), cách này đặt đúng thứ người dùng cần thấy thường xuyên (hạn) ở chỗ
thường xuyên nhìn (header), còn thứ ít dùng (mã máy) trong menu — nơi người ta
mở ra khi cần báo admin.

## Thiết kế

### 1. Hàm thuần `account-badge.js`

Script thường, gắn `window.AccountBadge` (cùng kiểu `batch-ui.js`), nạp trước
`renderer.js`.

```
formatExpiry({ expiresAt, daysLeft, now }) -> { text, level, title }
```

- `expiresAt`: "YYYY-MM-DD" hoặc null; `daysLeft`: số hoặc null.
- `level`: `"ok"` | `"warn"` | `"expired"` | `"none"`.
- `text`: "còn 12 ngày" | "còn 2 ngày" | "đã hết hạn" | "" (khi `none`).
- `title`: "Hạn dùng: 27/12/2026 (còn 12 ngày)" hoặc "Không giới hạn".
- Thiếu `daysLeft` nhưng có `expiresAt`: tự tính từ `expiresAt` theo ngày máy.
- `daysLeft <= 0` → `expired`; `<= 3` → `warn`; còn lại `ok`.

### 2. Header (`renderer.html`)

Chip thành: `● còn 12 ngày  [AV] tên`.

- Thứ tự cố định: chấm + hạn ở bên trái, avatar + tên vẫn ở bên phải như hiện nay.
- `#user-dot`: chấm 7px, `box-shadow` phát sáng, nhấp nháy nhẹ (`@keyframes`),
  lớp `.ok` xanh, `.warn` vàng, `.expired` đỏ.
- `#user-expiry`: chữ 11px, cùng màu chấm, tối đa 110px rồi rút gọn.
- Chấm + chữ ẩn khi chưa đăng nhập.

### 3. Dropdown (`renderer.html`)

Thêm dưới phần tên/vai trò:

```
Mã máy
3f2a1b7c…9c1b        [Copy]
```

- Rút gọn `8 ký tự đầu … 6 ký tự cuối`; nút Copy copy full 64 ký tự.
- Copy xong hiện toast "Đã copy mã máy" và đổi nút thành "Đã copy" 2 giây.

### 4. Dữ liệu

- `account:get` trả thêm `machineId` (từ `getMachineId()`).
- Thêm IPC `account:copy-machine-id`: ghi clipboard ở main, trả `{ ok }` —
  không phụ thuộc quyền clipboard của trang `file://`.
- `preload.cjs` mở thêm `copyMachineId()`.
- `renderer.js` nạp lại thông tin tài khoản mỗi 60 phút để số ngày không bị cũ.

## Kiểm thử

`tests/account-badge.test.js` (nạp script bằng `vm` như `batch-ui.test.js`):

- 12 ngày → `ok`, "còn 12 ngày".
- 3 ngày và 1 ngày → `warn`.
- 0 và -2 → `expired`, "đã hết hạn".
- `expiresAt` null → `none`, không chữ, tooltip "Không giới hạn".
- `daysLeft` null + `expiresAt` có → tự tính đúng số ngày.
- `expiresAt` hiện đúng dd/mm/yyyy trong tooltip.

## Phần để người làm quyết

- Tốc độ nhấp nháy của chấm (gợi ý 2,4 giây, rất nhẹ).
- Có cần rút gọn "còn 12 ngày" thành "12 ngày" nếu chip quá rộng.
