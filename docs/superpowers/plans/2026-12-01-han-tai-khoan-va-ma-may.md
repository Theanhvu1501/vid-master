# Hạn tài khoản + mã máy trong header — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Header hiện hạn dùng còn lại bằng chấm màu + chữ, và menu tài khoản có mã máy kèm nút copy.

**Architecture:** Một module thuần `account-badge.js` lo định dạng hạn và rút gọn mã máy; `renderer.js` chỉ đọc dữ liệu từ `account:get` rồi gán vào DOM. Mã máy lấy từ `getMachineId()` ở main, copy qua IPC mới để không phụ thuộc quyền clipboard của trang `file://`.

**Tech Stack:** Electron 28, Node ESM, script thường gắn `window`, `node:test` + `vm`.

**Spec:** `docs/superpowers/specs/2026-12-01-han-tai-khoan-va-ma-may-design.md`

## Global Constraints

- Không sửa server; không đổi logic đăng nhập, phiên, xác minh.
- Không chặn app khi hết hạn — server đã quyết định việc đó.
- Không hiện mã máy ở header; không hiện token ở bất kỳ đâu.
- Không thêm tab/trang "Tài khoản" mới.
- Mọi chuỗi đến từ server gán bằng `textContent`, không dùng `innerHTML`.
- `account-badge.js` là script thường gắn `window.AccountBadge`, nạp trước `renderer.js`.
- Lệnh test nhanh: `node --test tests/account-badge.test.js tests/no-undefined-names.test.js`.
- Toàn bộ test: `node --test tests`. Trên Windows, `npm test` hỏng vì script dùng dấu nháy đơn; 2 file `channel-dashboard.test.js` và `url-list.test.js` đang fail sẵn (`ERR_REQUIRE_ESM`), không liên quan thay đổi này.

## Review Focus

- **`getMachineId()` lỗi → trả chuỗi `"ERROR"`:** dòng "Mã máy" phải ẩn và không copy chuỗi rác; `shortMachineId("ERROR")` trả `""`.
- **`expiresAt` không phải `YYYY-MM-DD` (chuỗi rác):** không được hiện "Không giới hạn" như thể vô hạn; trả `title` rỗng để chip ẩn.
- **`expiresAt` là hôm nay nhưng thiếu `daysLeft`:** phải là "còn 1 ngày" (tính cả ngày hạn), không phải "đã hết hạn".
- **Mã máy ngắn (≤ 14 ký tự):** giữ nguyên, không thêm dấu "…".
- **`daysLeft` lẻ (2.4) do server trả số thực:** phải làm tròn lên "còn 3 ngày" và xếp mức `warn`, không hiện số lẻ.

---

### Task 1: Hàm thuần `account-badge.js`

**Files:**
- Create: `account-badge.js`
- Create: `tests/account-badge.test.js`

**Interfaces:**
- Produces:
  - `window.AccountBadge.formatExpiry({ expiresAt, daysLeft, now }) -> { text: string, level: "ok"|"warn"|"expired"|"none", title: string }`
  - `window.AccountBadge.shortMachineId(machineId) -> string` (rỗng khi không dùng được)

- [ ] **Step 1: Viết test thất bại**

```js
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

// account-badge.js là script thường (gắn vào window). Nạp vào "window" giả để lấy hàm thuần.
function load() {
  const window = {};
  const ctx = vm.createContext({ window, console });
  vm.runInContext(fs.readFileSync(new URL("../account-badge.js", import.meta.url), "utf8"), ctx);
  return window.AccountBadge;
}

const { formatExpiry, shortMachineId } = load();

test("formatExpiry: mức và chữ theo số ngày còn lại", () => {
  const at = (daysLeft) => formatExpiry({ expiresAt: "2026-12-27", daysLeft });
  assert.equal(at(12).level, "ok");
  assert.equal(at(12).text, "còn 12 ngày");
  assert.equal(at(4).level, "ok");
  assert.equal(at(3).level, "warn");
  assert.equal(at(1).level, "warn");
  assert.equal(at(1).text, "còn 1 ngày");
  assert.equal(at(0).level, "expired");
  assert.equal(at(0).text, "đã hết hạn");
  assert.equal(at(-2).level, "expired");
});

test("formatExpiry: không có hạn thì chỉ chấm xanh, tooltip Không giới hạn", () => {
  const r = formatExpiry({ expiresAt: null, daysLeft: null });
  assert.equal(r.text, "");
  assert.equal(r.level, "none");
  assert.equal(r.title, "Không giới hạn");
});

test("formatExpiry: thiếu daysLeft thì tự tính theo ngày máy, tính cả ngày hạn", () => {
  const now = new Date(2026, 11, 27, 10, 0, 0).getTime(); // 27/12/2026 10:00 giờ máy
  const r = formatExpiry({ expiresAt: "2026-12-27", daysLeft: null, now });
  assert.equal(r.level, "warn");
  assert.equal(r.text, "còn 1 ngày");
  const past = formatExpiry({ expiresAt: "2026-12-26", daysLeft: null, now });
  assert.equal(past.level, "expired", "hạn hôm qua thì đã hết");
});

test("formatExpiry: tooltip đúng dd/mm/yyyy", () => {
  assert.equal(formatExpiry({ expiresAt: "2026-12-27", daysLeft: 12 }).title, "Hạn dùng: 27/12/2026 (còn 12 ngày)");
  assert.equal(formatExpiry({ expiresAt: "2026-12-27", daysLeft: 0 }).title, "Hạn dùng: 27/12/2026 (đã hết hạn)");
});

test("formatExpiry: expiresAt rác thì không báo bừa Không giới hạn", () => {
  const r = formatExpiry({ expiresAt: "rác", daysLeft: 5 });
  assert.equal(r.text, "");
  assert.equal(r.level, "none");
  assert.equal(r.title, "");
});

test("formatExpiry: daysLeft lẻ được làm tròn lên", () => {
  const r = formatExpiry({ expiresAt: "2026-12-27", daysLeft: 2.4 });
  assert.equal(r.text, "còn 3 ngày");
  assert.equal(r.level, "warn");
});

test("shortMachineId: 8 đầu … 6 cuối; máy ngắn giữ nguyên; ERROR/rỗng là rỗng", () => {
  assert.equal(shortMachineId("abcdefgh1234567890uvwxyz"), "abcdefgh…uvwxyz");
  assert.equal(shortMachineId("ABC123"), "ABC123");
  for (const bad of ["", null, undefined, "ERROR"]) assert.equal(shortMachineId(bad), "");
});
```

- [ ] **Step 2: Chạy test để chắc chắn nó fail**

Run: `node --test tests/account-badge.test.js`
Expected: FAIL — `ENOENT` vì `account-badge.js` chưa tồn tại.

- [ ] **Step 3: Viết `account-badge.js`**

`formatExpiry` phải: trả `none` + "Không giới hạn" khi `expiresAt` rỗng/null; trả `none` + title rỗng khi `expiresAt` không khớp `^\d{4}-\d{2}-\d{2}$` hoặc ngày không có thật; dùng `daysLeft` khi là số hữu hạn, nếu không thì tự tính `Math.ceil((cuối ngày hạn - now) / 86400000)`; làm tròn lên số ngày hiển thị; `<= 0` là `expired`, `<= 3` là `warn`, còn lại `ok`.

```js
/* Hạn tài khoản + mã máy: hàm thuần cho header. */
(function () {
  "use strict";
  const DAY = 86400000;

  function parseExpiry(s) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || ""));
    if (!m) return null;
    const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
    const t = new Date(y, mo - 1, d);
    if (t.getFullYear() !== y || t.getMonth() !== mo - 1 || t.getDate() !== d) return null;
    return { y, m: mo, d, end: new Date(y, mo - 1, d + 1).getTime() };
  }

  function formatExpiry({ expiresAt, daysLeft, now } = {}) {
    const date = parseExpiry(expiresAt);
    if (!date) {
      return expiresAt
        ? { text: "", level: "none", title: "" }
        : { text: "", level: "none", title: "Không giới hạn" };
    }
    const left = Number.isFinite(daysLeft)
      ? daysLeft
      : Math.ceil((date.end - (Number.isFinite(now) ? now : Date.now())) / DAY);
    const days = Math.ceil(left);
    const expired = days <= 0;
    const dd = String(date.d).padStart(2, "0");
    const mm = String(date.m).padStart(2, "0");
    return {
      text: expired ? "đã hết hạn" : "còn " + days + " ngày",
      level: expired ? "expired" : days <= 3 ? "warn" : "ok",
      title: "Hạn dùng: " + dd + "/" + mm + "/" + date.y + (expired ? " (đã hết hạn)" : " (còn " + days + " ngày)"),
    };
  }

  function shortMachineId(machineId) {
    const id = String(machineId || "").trim();
    if (!id || id === "ERROR") return "";
    return id.length > 14 ? id.slice(0, 8) + "…" + id.slice(-6) : id;
  }

  window.AccountBadge = { formatExpiry, shortMachineId };
})();
```

- [ ] **Step 4: Chạy test để chắc chắn nó pass**

Run: `node --test tests/account-badge.test.js`
Expected: PASS — 7 test, 0 fail.

- [ ] **Step 5: Commit**

```bash
git add account-badge.js tests/account-badge.test.js docs/superpowers/specs/2026-12-01-han-tai-khoan-va-ma-may-design.md docs/superpowers/plans/2026-12-01-han-tai-khoan-va-ma-may.md
git commit -m "feat(account): hàm thuần định dạng hạn dùng và mã máy"
```

---

### Task 2: Chip hạn dùng trên header

**Files:**
- Modify: `renderer.html` (CSS quanh `.user-menu-btn` ~dòng 160-175; markup header ~dòng 2846-2849; thẻ script ~dòng 5466-5470)
- Modify: `renderer.js` (`loadAccountMenu` ~dòng 181-212)

**Interfaces:**
- Consumes: `window.AccountBadge.formatExpiry(...)` từ Task 1.
- Produces: DOM `#user-dot`, `#user-expiry` được cập nhật mỗi lần gọi `loadAccountMenu()`.

- [ ] **Step 1: Thêm CSS cho chấm và chữ hạn**

Chèn ngay sau khối `.user-name` trong `renderer.html`:

```css
.user-dot { width: 7px; height: 7px; border-radius: 50%; flex: none; background: var(--text-muted); }
.user-dot.ok { background: #22c55e; box-shadow: 0 0 6px rgba(34, 197, 94, 0.9); animation: user-dot-pulse 2.4s ease-in-out infinite; }
.user-dot.warn { background: #f59e0b; box-shadow: 0 0 6px rgba(245, 158, 11, 0.9); animation: user-dot-pulse 2.4s ease-in-out infinite; }
.user-dot.expired { background: #ef4444; box-shadow: 0 0 6px rgba(239, 68, 68, 0.9); animation: user-dot-pulse 2.4s ease-in-out infinite; }
.user-expiry { font-size: 11px; line-height: 1; max-width: 110px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--text-muted); }
.user-expiry.ok { color: #22c55e; }
.user-expiry.warn { color: #f59e0b; }
.user-expiry.expired { color: #ef4444; }
.user-dot[hidden], .user-expiry[hidden] { display: none; }
@keyframes user-dot-pulse { 0%, 100% { opacity: 1; } 50% { opacity: 0.45; } }
```

Đổi `.user-menu-btn` từ `padding: 4px 10px 4px 4px;` sang `padding: 4px 10px;` vì avatar không còn là phần tử đầu tiên.

- [ ] **Step 2: Thêm chấm + chữ vào markup header**

Trong `#user-menu-btn`, đặt TRƯỚC `#user-avatar`:

```html
<span class="user-dot" id="user-dot" hidden></span>
<span class="user-expiry" id="user-expiry" hidden></span>
```

- [ ] **Step 3: Nạp `account-badge.js` trước `renderer.js`**

Thêm vào `renderer.html`, ngay trước `<script src="renderer.js"></script>`:

```html
<script src="account-badge.js"></script>
```

- [ ] **Step 4: Cập nhật `loadAccountMenu()` trong `renderer.js`**

Lấy thêm hai phần tử ở đầu hàm:

```js
const dotEl = document.getElementById("user-dot");
const expiryEl = document.getElementById("user-expiry");
```

Sau khối `if (a?.loggedIn) { ... } else { ... }`, thêm:

```js
const badge = window.AccountBadge?.formatExpiry({ expiresAt: a?.expiresAt, daysLeft: a?.daysLeft });
if (a?.loggedIn && badge?.title) {
  if (dotEl) {
    dotEl.hidden = false;
    dotEl.className = "user-dot " + badge.level;
    dotEl.title = badge.title;
  }
  if (expiryEl) {
    expiryEl.hidden = badge.level === "none";
    expiryEl.className = "user-expiry " + badge.level;
    expiryEl.textContent = badge.text;
    expiryEl.title = badge.title;
  }
} else {
  if (dotEl) dotEl.hidden = true;
  if (expiryEl) expiryEl.hidden = true;
}
```

- [ ] **Step 5: Nạp lại mỗi 60 phút**

Ngay dưới `window.addEventListener("DOMContentLoaded", loadAccountMenu);`:

```js
// Hạn dùng đổi theo ngày: nạp lại mỗi 60 phút để chip không bị cũ.
setInterval(loadAccountMenu, 60 * 60 * 1000);
```

- [ ] **Step 6: Kiểm tra cú pháp và test tĩnh**

Run: `node --check renderer.js`
Expected: không in gì, exit 0.

Run: `node --test tests/no-undefined-names.test.js tests/account-badge.test.js`
Expected: PASS toàn bộ.

- [ ] **Step 7: Commit**

```bash
git add renderer.html renderer.js
git commit -m "feat(account): hiện hạn dùng bằng chấm màu trên header"
```

---

### Task 3: Mã máy + nút copy trong menu tài khoản

**Files:**
- Modify: `electron-main.js` (`account:get` ~dòng 2571-2575, thêm IPC ngay sau đó)
- Modify: `preload.cjs` (~dòng 139)
- Modify: `renderer.html` (markup dropdown ~dòng 2850-2854; CSS quanh `.user-dropdown-header`)
- Modify: `renderer.js` (`loadAccountMenu` + hàm `copyMachineId`)

**Interfaces:**
- Consumes: `window.AccountBadge.shortMachineId(...)` từ Task 1; `getMachineId()` đã import sẵn trong `electron-main.js`.
- Produces:
  - `account:get` trả thêm `machineId: string`
  - IPC `account:copy-machine-id` -> `{ ok: boolean }`
  - `window.electronAPI.sheet.accountCopyMachineId() -> Promise<{ ok: boolean }>`
  - Hàm global `copyMachineId()` cho `onclick`

- [ ] **Step 1: `account:get` trả thêm mã máy**

Thêm `machineId: getMachineId(),` vào object trả về của `ipcMain.handle("account:get", ...)`.

- [ ] **Step 2: Thêm IPC copy ở main**

Ngay sau handler `account:get`:

```js
ipcMain.handle("account:copy-machine-id", () => {
  try {
    const id = getMachineId();
    if (!id || id === "ERROR") return { ok: false };
    clipboard.writeText(id);
    return { ok: true };
  } catch {
    return { ok: false };
  }
});
```

- [ ] **Step 3: Mở API ở preload**

Thêm ngay dưới `accountGet` trong `preload.cjs`:

```js
accountCopyMachineId: () => ipcRenderer.invoke("account:copy-machine-id"),
```

- [ ] **Step 4: Thêm markup dòng "Mã máy"**

Trong `#user-dropdown`, ngay sau `</div>` của `.user-dropdown-header` và trước nút "Mở cửa sổ mới":

```html
<div class="user-machine" id="user-machine" hidden>
  <span class="user-machine-label">Mã máy</span>
  <div class="user-machine-row">
    <code class="user-machine-id" id="user-machine-id"></code>
    <button type="button" class="user-machine-copy" id="user-machine-copy" onclick="copyMachineId()">Copy</button>
  </div>
</div>
<div class="settings-divider"></div>
```

- [ ] **Step 5: Thêm CSS cho dòng mã máy**

Chèn ngay sau khối `.user-dropdown-header span`:

```css
.user-machine { padding: 8px 12px 10px; }
.user-machine[hidden] { display: none; }
.user-machine-label { display: block; font-size: 10px; text-transform: uppercase; letter-spacing: 0.4px; color: var(--text-muted); margin-bottom: 4px; }
.user-machine-row { display: flex; align-items: center; gap: 8px; }
.user-machine-id { flex: 1; min-width: 0; font-family: ui-monospace, Consolas, monospace; font-size: 11px; color: var(--text-secondary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.user-machine-copy { flex: none; font-size: 11px; padding: 2px 8px; border-radius: 6px; border: 1px solid var(--border-default); background: var(--bg-tertiary); color: var(--text-primary); cursor: pointer; }
.user-machine-copy:hover { background: var(--bg-hover); }
```

- [ ] **Step 6: Hiện mã máy đã rút gọn trong `loadAccountMenu()`**

Đặt SAU khối if/else đăng nhập (để dòng mã máy vẫn dùng được khi chưa đăng nhập):

```js
const machineEl = document.getElementById("user-machine");
const machineIdEl = document.getElementById("user-machine-id");
const shortId = window.AccountBadge?.shortMachineId?.(a?.machineId) || "";
if (machineEl) machineEl.hidden = !shortId;
if (machineIdEl) machineIdEl.textContent = shortId;
```

- [ ] **Step 7: Thêm hàm copy trong `renderer.js`**

Đặt ngay sau `loadAccountMenu()`:

```js
async function copyMachineId() {
  const btn = document.getElementById("user-machine-copy");
  const toast = (m, kind) => { if (typeof appToast === "function") appToast(m, { kind }); };
  try {
    const r = await window.electronAPI?.sheet?.accountCopyMachineId?.();
    if (!r?.ok) throw new Error("copy failed");
    toast("Đã copy mã máy", "success");
    if (btn) {
      btn.textContent = "Đã copy";
      setTimeout(() => { btn.textContent = "Copy"; }, 2000);
    }
  } catch {
    toast("Không copy được mã máy", "error");
  }
}
```

- [ ] **Step 8: Kiểm tra cú pháp và test tĩnh**

Run: `node --check electron-main.js`
Expected: exit 0.

Run: `node --check preload.cjs`
Expected: exit 0.

Run: `node --test tests/no-undefined-names.test.js tests/account-badge.test.js`
Expected: PASS toàn bộ.

- [ ] **Step 9: Kiểm tra tay đường copy lỗi**

Đọc lại handler trong `electron-main.js`: khi `getMachineId()` trả `"ERROR"` hoặc ném lỗi, handler trả `{ ok:false }`; `copyMachineId()` phải đi vào nhánh `catch`, hiện toast "Không copy được mã máy" và không đổi nhãn nút.

- [ ] **Step 10: Commit**

```bash
git add electron-main.js preload.cjs renderer.html renderer.js
git commit -m "feat(account): mã máy trong menu tài khoản kèm nút copy"
```

---

### Task 4: Kiểm tra toàn bộ

**Files:** không sửa file.

- [ ] **Step 1: Chạy test của thay đổi**

Run: `node --test tests/account-badge.test.js tests/no-undefined-names.test.js`
Expected: PASS toàn bộ.

- [ ] **Step 2: Chạy toàn bộ test (đối chiếu baseline)**

Run: `node --test tests`
Expected: các test mới pass; chỉ còn 2 file fail sẵn từ trước là `channel-dashboard.test.js` và `url-list.test.js` (`ERR_REQUIRE_ESM`) — không có file nào khác fail vì thay đổi này.

- [ ] **Step 3: Kiểm tra tay trên app**

Run: `npm start`
Expected (đăng nhập bằng tài khoản có hạn):
- Chip header có chấm + "còn N ngày" nằm BÊN TRÁI avatar; rê chuột hiện "Hạn dùng: dd/mm/yyyy (còn N ngày)".
- Tài khoản hết hạn: chấm đỏ, chữ "đã hết hạn"; app vẫn mở bình thường.
- Tài khoản không giới hạn: chỉ chấm xanh, không chữ, tooltip "Không giới hạn".
- Menu tài khoản có "Mã máy" + mã rút gọn + nút Copy; bấm Copy hiện toast "Đã copy mã máy", nút đổi "Đã copy" 2 giây; dán ra ngoài thấy đủ mã.
- Chưa đăng nhập: không có chấm/chữ hạn; menu vẫn hiện mã máy nếu lấy được.

- [ ] **Step 4: Không có gì để commit**

Nếu mọi bước pass, báo hoàn thành kèm kết quả test.
