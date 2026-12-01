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
  assert.equal(r.dateLabel, "");
});

test("formatExpiry: thiếu daysLeft thì tự tính theo ngày máy, tính cả ngày hạn", () => {
  const now = new Date(2026, 11, 27, 10, 0, 0).getTime(); // 27/12/2026 10:00 giờ máy
  const r = formatExpiry({ expiresAt: "2026-12-27", daysLeft: null, now });
  assert.equal(r.level, "warn");
  assert.equal(r.text, "còn 1 ngày");
  const past = formatExpiry({ expiresAt: "2026-12-26", daysLeft: null, now });
  assert.equal(past.level, "expired", "hạn hôm qua thì đã hết");
});

test("formatExpiry: tooltip và dateLabel đúng dd/mm/yyyy", () => {
  assert.equal(formatExpiry({ expiresAt: "2026-12-27", daysLeft: 12 }).title, "Hạn dùng: 27/12/2026 (còn 12 ngày)");
  assert.equal(formatExpiry({ expiresAt: "2026-12-27", daysLeft: 0 }).title, "Hạn dùng: 27/12/2026 (đã hết hạn)");
  assert.equal(formatExpiry({ expiresAt: "2026-12-27", daysLeft: 12 }).dateLabel, "27/12/2026");
});

test("formatExpiry: expiresAt rác thì không báo bừa Không giới hạn", () => {
  const r = formatExpiry({ expiresAt: "rác", daysLeft: 5 });
  assert.equal(r.text, "");
  assert.equal(r.level, "none");
  assert.equal(r.title, "");
  assert.equal(r.dateLabel, "");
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
