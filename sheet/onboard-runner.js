/**
 * Tạo kênh tự động — chạy MỘT tài khoản qua các bước, mọi thứ chạm ra ngoài (GPM, YouTube, AI, kho) đi qua `deps`
 * để test được không cần trình duyệt. Phần thật của deps nằm ở ipc/onboard.js.
 *
 * Thứ tự: tìm kênh đối thủ -> tạo profile GPM -> AI soạn nội dung -> [một phiên trình duyệt: đăng nhập ->
 * tạo kênh YouTube nếu chưa có -> cài đặt kênh] -> đăng ký nuôi -> (các phiên nuôi theo ngày) -> thêm vào Kênh.
 *
 * Chạy lại an toàn: bước nào xong được đánh dấu trong job.done và lưu NGAY (ID profile, bản soạn, ID kênh),
 * nên bấm Thử lại là làm tiếp từ bước hỏng, không tạo profile thứ hai hay soạn lại.
 */

import { createRequire } from "module";
const Plan = createRequire(import.meta.url)("./onboard-plan.cjs");
const { STATUS, STEP_LABEL } = Plan;

/** Lỗi "chưa làm được lúc này, thử lại sau" (vd AI đang bận): không tính là tài khoản hỏng. */
export class RetryLater extends Error { constructor(msg) { super(msg); this.retryLater = true; } }

const errText = (e) => String((e && e.message) || e || "lỗi không rõ").split("\n")[0].slice(0, 300);

/**
 * Làm phần tạo kênh cho một tài khoản (tới hết bước cài đặt kênh).
 * @param {object} job  bản ghi trong hàng đợi (bị SỬA tại chỗ; gọi save() sau mỗi bước)
 * @param {{ secret:object, settings:object, deps:object, log:(m:string)=>void, save:()=>void, now?:()=>number, rng?:()=>number }} ctx
 * @returns {Promise<"nurturing"|"done"|"retry"|"error">}
 */
export async function runCreate(job, ctx) {
  const { secret, deps, log, save } = ctx;
  const now = ctx.now || Date.now;
  const settings = Plan.normalizeSettings(ctx.settings);
  const tag = `[${job.email}]`;
  const step = (name) => { job.step = name; save(); log(`${tag} ${STEP_LABEL[name]}…`); };
  job.done = job.done || {};
  job.status = STATUS.RUNNING; job.error = ""; job.note = "";
  if (!job.startedAt) job.startedAt = now();
  save();

  try {
    if (!job.done.competitor) {
      step("competitor");
      const c = await deps.ensureCompetitor(job.competitor);
      job.competitorId = String(c.channelId); job.competitorTitle = c.title || ""; job.competitorHandle = c.handle || "";
      job.done.competitor = true; save();
      log(`${tag} kênh đối thủ: ${c.title || c.handle || c.channelId}`);
    }

    if (!job.done.profile) {
      step("profile");
      const p = await deps.createProfile({ name: job.profileName, proxy: secret.proxy || "" });
      job.gpmProfileId = String(p.id); job.profileName = p.name || job.profileName;
      job.done.profile = true; save(); // ghi ID NGAY: hỏng ở bước sau thì lần chạy lại không tạo profile thứ hai
      log(`${tag} profile GPM ${job.gpmProfileId}${p.reused ? " (dùng lại profile cùng tên)" : ""}`);
    }

    if (!job.done.plan) {
      step("plan");
      job.plan = await deps.generatePlan({ competitorId: job.competitorId, taken: await deps.takenNames(job.id) });
      job.done.plan = true; save();
      log(`${tag} AI đặt tên kênh: ${job.plan.title}`);
    }

    // Ảnh kênh là việc PHỤ: không có khóa, không tìm được ảnh hay Studio không nhận thì chỉ ghi chú lại,
    // kênh vẫn được coi là tạo xong.
    let art = null;
    if (settings.channelArt && !job.done.art && !job.done.setup) {
      try {
        log(`${tag} tìm ảnh đại diện và banner…`);
        art = await deps.prepareArt(job);
        job.artNote = ""; save();
      } catch (e) { job.artNote = "chưa có ảnh kênh: " + errText(e); save(); log(`${tag} ⚠️ ${job.artNote}`); }
    }

    if (!job.done.setup) {
      const r = await deps.withBrowser({ id: job.gpmProfileId, name: job.profileName }, async (page, plog) => {
        if (!job.done.login) {
          step("login");
          await deps.login(page, { email: job.email, password: secret.password, recoveryEmail: secret.recoveryEmail, twoFactorSecret: secret.twoFactorSecret }, plog);
          job.done.login = true; save();
        }
        if (!job.done.channel) {
          step("channel");
          await deps.ensureChannel(page, plog, { name: job.plan.title });
          job.done.channel = true; save();
        }
        step("setup");
        const res = await deps.setupChannel(page, job.plan, plog);
        if (art) {
          step("art");
          try {
            const a = await deps.uploadArt(page, art, plog);
            job.done.art = true;
            job.artNote = a && a.failed && a.failed.length ? "chưa thay được: " + a.failed.map((k) => (k === "avatar" ? "ảnh đại diện" : "banner")).join(", ") : "";
          } catch (e) { job.artNote = "chưa thay được ảnh kênh: " + errText(e); plog(`⚠️ ${job.artNote}`); }
          save();
        }
        return res;
      });
      job.channelId = (r && r.channelId) || ""; job.handle = (r && r.handle) || "";
      job.done.setup = true; save();
      log(`${tag} ✅ đã cài đặt kênh${job.handle ? " @" + String(job.handle).replace(/^@/, "") : ""}`);
    }

    if (settings.nurtureDays > 0) {
      if (!job.done.nurtureReg) {
        await deps.registerNurture({ gpmProfileId: job.gpmProfileId, name: job.profileName, competitorId: job.competitorId, competitorHandle: job.competitorHandle });
        job.done.nurtureReg = true;
      }
      job.status = STATUS.NURTURING; job.step = "nurture";
      job.nurtureTotal = settings.nurtureDays; job.nurtureDone = job.nurtureDone || 0;
      job.nextNurtureAt = Plan.nextNurtureAfter(now(), true, ctx.rng);
      save();
      return "nurturing";
    }
    await finalize(job, ctx);
    return "done";
  } catch (e) {
    if (e && e.retryLater) {
      job.status = STATUS.QUEUED; job.note = errText(e); save();
      log(`${tag} ⏳ ${errText(e)} — sẽ thử lại`);
      return "retry";
    }
    job.status = STATUS.ERROR; job.error = `${STEP_LABEL[job.step] || job.step || "chạy"}: ${errText(e)}`;
    save();
    log(`${tag} ❌ ${job.error}`);
    return "error";
  }
}

/**
 * Một phiên nuôi cho tài khoản đang ở trạng thái nuôi. Phiên hỏng KHÔNG làm tài khoản thành lỗi:
 * vẫn tính là một phiên và hẹn phiên sau, lỗi ghi vào job.note để người dùng thấy.
 */
export async function runNurtureSession(job, ctx) {
  const { deps, log, save } = ctx;
  const now = ctx.now || Date.now;
  const tag = `[${job.email}]`;
  log(`${tag} treo nuôi kênh, phiên ${(job.nurtureDone || 0) + 1}/${job.nurtureTotal || 0}…`);
  let note = "";
  try {
    const r = await deps.nurtureOnce({ gpmProfileId: job.gpmProfileId });
    if (r && r.stopped) { log(`${tag} phiên nuôi bị dừng giữa chừng — sẽ chạy lại`); job.nextNurtureAt = now() + 10 * 60000; save(); return "stopped"; }
    if (r && r.ok) log(`${tag} ✅ đã xem ${r.watched || 0} video`);
    else { note = "phiên nuôi lỗi: " + errText((r && r.errors && r.errors[0]) || "không rõ"); log(`${tag} ⚠️ ${note}`); }
  } catch (e) { note = "phiên nuôi lỗi: " + errText(e); log(`${tag} ⚠️ ${note}`); }
  job.note = note;
  job.nurtureDone = (job.nurtureDone || 0) + 1;
  if (job.nurtureDone >= (job.nurtureTotal || 0)) { await finalize(job, ctx); return "done"; }
  job.nextNurtureAt = Plan.nextNurtureAfter(now(), false, ctx.rng);
  save();
  return "nurturing";
}

/** Xong hết: thêm vào danh sách Kênh nếu người dùng đã tick. Thêm hỏng không làm mất việc đã làm. */
export async function finalize(job, ctx) {
  const { deps, log, save } = ctx;
  const now = ctx.now || Date.now;
  const settings = Plan.normalizeSettings(ctx.settings);
  const tag = `[${job.email}]`;
  job.status = STATUS.DONE; job.step = ""; job.nextNurtureAt = 0; job.finishedAt = now();
  if (settings.addToChannels && !job.appChannelName) {
    try {
      const r = await deps.addToChannels(job, settings);
      job.appChannelName = r.name; job.addError = "";
      log(`${tag} ✅ đã thêm vào Kênh với tên "${r.name}" và bật đăng hàng ngày`);
    } catch (e) {
      job.addError = errText(e);
      log(`${tag} ⚠️ kênh đã tạo xong nhưng chưa thêm được vào Kênh: ${job.addError}`);
    }
  }
  save();
  log(`${tag} 🏁 xong`);
}
