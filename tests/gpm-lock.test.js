import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { withGpmProfileLock, acquireGpmProfile, isGpmProfileBusy, gpmProfileOwner } from "../sheet/gpm-lock.js";

describe("gpm-lock: upload giữ profile", () => {
  it("đang upload thì việc khác (thay thumb/lên lịch/quét) bị từ chối, báo rõ đang upload", async () => {
    const release = await acquireGpmProfile("u1", "đang upload video của kênh A");
    assert.equal(gpmProfileOwner("u1"), "đang upload video của kênh A");
    await assert.rejects(withGpmProfileLock("u1", async () => 1), /đang upload video của kênh A/);
    release();
    release(); // gọi lại không nhả thêm lần nữa
    assert.equal(isGpmProfileBusy("u1"), false);
    assert.equal(await withGpmProfileLock("u1", async () => 2), 2);
  });

  it("upload ĐỢI tới lượt khi profile đang bận, không cắt ngang", async () => {
    const order = [];
    let waitedFor = "";
    let finishScan;
    const scan = withGpmProfileLock("u2", () => new Promise((r) => { finishScan = () => { order.push("scan xong"); r(); }; }), "quét trend");
    const up = acquireGpmProfile("u2", "upload", { onWait: (o) => { waitedFor = o; } }).then((rel) => { order.push("upload bắt đầu"); rel(); });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(waitedFor, "quét trend");
    assert.deepEqual(order, []);
    finishScan();
    await Promise.all([scan, up]);
    assert.deepEqual(order, ["scan xong", "upload bắt đầu"]);
    assert.equal(isGpmProfileBusy("u2"), false);
  });

  it("nhiều upload cùng profile chạy lần lượt", async () => {
    const r1 = await acquireGpmProfile("u3", "a");
    let second = false;
    const p2 = acquireGpmProfile("u3", "b").then((rel) => { second = true; return rel; });
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(second, false);
    r1();
    const r2 = await p2;
    assert.equal(gpmProfileOwner("u3"), "b");
    r2();
    assert.equal(isGpmProfileBusy("u3"), false);
  });
});
