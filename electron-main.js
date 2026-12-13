import { spawn } from "child_process";
import { app, BrowserWindow, clipboard, dialog, ipcMain, safeStorage, shell } from "electron";
import fs from "fs";
import XLSX from "xlsx";
import https from "https";
import { createRequire } from "module";
import os from "os";
import path from "path";
import { fileURLToPath } from "url";
import { getMachineId } from "./license-check.js";
import { createSessionManager, appFeaturesChanged } from "./app-session.js";
import pLimit from "p-limit";
import sharp from "sharp";
import { createSheetRunner } from "./sheet/sheet-runner.js";
import { createWebStore, createDiskStore } from "./sheet/web-store.js";
import { configureSelectors } from "./sheet/ui-selectors.js";
import { planProxySync, addrOfProxy } from "./sheet/proxy-sync.js";
import { createManualStore, applyManualProxy, applyManualSchedule } from "./sheet/channel-manual.js";
import { createFileLog } from "./sheet/file-log.js";
import { isUploadedError } from "./sheet/resume-plan.js";
import { parseScheduledISO, formatStamp } from "./sheet/schedule-slots.js";
import { testGpmConnection, connectAndOpenStudio, connectProfile, closeProfile, getGpmApiVersion, listGpmGroups, listGpmProfilesFull, createGpmProfile, updateGpmProfileProxy } from "./sheet/gpm-client.js";
import { runLogin, runChangeThumb, runSchedule, stopAutomation, resetCancel, forEachProfile, loginOne, checkCancelled, isCancelled } from "./sheet/youtube-automation.js";
import { runDistribute, buildPlan, listVideos } from "./sheet/distribute.js";
import { runProxyCheck, maskProxy, checkProxy, toGpmProxy } from "./sheet/proxy-tools.js";
import { createMonitorAgent, createProxyHealth, buildSnapshot, proxyIdentity, toHttpBase, DEFAULT_SERVER_URL } from "./sheet/monitor-agent.js";
import { renderToBatchPatch, batchToRenderShared, mergeRenderSettings, batchBodyWithRender, batchRenderSchema } from "./sheet/render-share.js";
import { createTaskTracker, channelResultEvent, isTrackedTask, lastMeaningfulLine, batchesOfProfiles, batchTaskLabel, taskLabel } from "./sheet/task-monitor.js";
import { readLoginAccounts, readChannelPlans, attachProfileData, countNames } from "./sheet/excel-import.js";
import { resolveThumbRun, resolveScheduleRun } from "./sheet/run-options.js";
import { runCreateChannel, createChannelOne } from "./sheet/create-channel.js";
import { writeSample, SAMPLE_FILES, uniquePath } from "./sheet/excel-samples.js";
import { createDownloadProxyStore, describeProxy, initialProxyForForm } from "./sheet/download-proxy.js";
import { createUploadQueue } from "./sheet/upload-queue.js";
import * as veo3Adapter from "./sheet/veo3-adapter.js";
import { createNoticeService } from "./sheet/notice-window.js";
import puppeteer from "puppeteer-core";
import { createChannelKeyStore } from "./sheet/ai-keys.js";
import { optimizeVideo, buildThumbPrompt } from "./sheet/ai-optimize.js";
import { importCookiesIntoBrowser } from "./sheet/veo3/cookies-import.js";
import { createThumbAccountPool, drawWithAccounts, classifyDrawError } from "./sheet/ai-thumb-pool.js";
import { generateTitle, buildPrompt as buildTitlePromptPreview } from "./sheet/ai-title.js";
import { handleVeo3Generate } from "./sheet/veo3/image-generation.js";
import { startProfile as gpmStartProfile } from "./sheet/gpm-client.js";
import { sendTelegram, sendTelegramPhoto, buildDigest, buildChannelReport, parseTopicId } from "./sheet/telegram-notify.js";
import { renderOne, resolveFfmpegPaths } from "./sheet/render-core.js";
import { detectChromaColor } from "./sheet/chroma-detect.js";
import { downloadOne, copyLocalOverlay } from "./sheet/channel-download.js";
import { loadYtdlpSettings, saveYtdlpSettings } from "./sheet/ytdlp-config.js";
import { loadDownloadConfig, getNodeExecutable, getBgutilPaths } from "./sheet/download-options.js";
import { startPotServer } from "./sheet/pot-provider.js";
import { createCookiePool, resolveSheetCookieSource } from "./sheet/cookie-pool.js";
import { loadState, saveState, todayStr, computeRemaining } from "./sheet/runner-state.js";
import { loadResume, saveResume, getEntry } from "./sheet/resume-state.js";
import { listPendingUploads } from "./sheet/pending-uploads.js";
import { registerComposerIpc, getPresetsDir } from "./sheet/composer-ipc.js";
import { pickClipStart } from "./sheet/test-render-channel.js";
// Trend Research
import * as trendStore from "./sheet/trend-store.js";
import * as trendApi from "./sheet/trend-api.js";
import { runScan, getDashboardData, searchByKeyword, exportToExcel, sanitizeExportFilters, addWatchChannel, removeWatchChannel, checkWatchChannels } from "./sheet/trend-research.js";
import { createQuotaTracker, quotaLevel } from "./sheet/yt-quota.js";
import { startScheduler, stopScheduler } from "./sheet/trend-scheduler.js";
import { analyzeVideos } from "./sheet/trend-ai-analysis.js";
// Competitor (Video đối thủ — spec §5)
import * as competitorStore from "./sheet/competitor-store.js";
import { rankCompetitorVideos } from "./sheet/competitor-scoring.js";
import { scanCompetitorChannels, estimateScanUnits } from "./sheet/competitor-scan.js";
import { downloadCompetitorVideo } from "./sheet/competitor-download.js";
import { parseChannelInput } from "./sheet/trend-watch.js";
// Nuôi kênh (spec §6)
import * as nurtureStore from "./sheet/nurture-store.js";
import { runNurture } from "./sheet/nurture-runner.js";
import { collectCandidates } from "./sheet/nurture-collect.js";
import { watchVideo } from "./sheet/watch-session.js";
import { planInteractions, likeVideo, dislikeVideo, trySuggestionComment } from "./sheet/interactions.js";
import { withGpmProfileLock, acquireGpmProfile } from "./sheet/gpm-lock.js";
import { create as createYoutubeDl } from "youtube-dl-exec";

const require = createRequire(import.meta.url);
const { autoUpdater } = require("electron-updater");

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Helper function to get config directory (userData in production, __dirname in development)
function getConfigDir() {
  // In production (packaged), use userData directory
  // In development, use __dirname
  if (app.isPackaged) {
    return app.getPath("userData");
  } else {
    return __dirname;
  }
}

// Helper function to get app path (works in both dev and production)
function getAppPath() {
  if (app.isPackaged) {
    // In production, scripts are unpacked to app.asar.unpacked
    // process.resourcesPath points to the resources folder
    // Scripts will be in: resources/app.asar.unpacked/
    const resourcesPath = process.resourcesPath;
    const unpackedPath = path.join(resourcesPath, "app.asar.unpacked");

    // Check if unpacked directory exists (where scripts are unpacked)
    if (fs.existsSync(unpackedPath)) {
      return unpackedPath;
    }

    // Fallback: use resources path
    return resourcesPath;
  } else {
    return __dirname;
  }
}

let mainWindow;

// =================================================================
// AUTO UPDATER CONFIGURATION
// =================================================================

// Cấu hình auto-updater - GitHub Releases
autoUpdater.setFeedURL({
  provider: "github",
  owner: "Theanhvu1501",
  repo: "vid-master",
});

// Chỉ check update trong production (không check khi dev)
autoUpdater.autoDownload = false;
autoUpdater.autoInstallOnAppQuit = true;

// Flag để test auto-update trong dev mode (set = true để test)
const ENABLE_DEV_UPDATE_TEST = false; // ⚠️ CHỈ BẬT KHI CẦN TEST, NHỚ TẮT LẠI SAU!

// Override app.isPackaged để force test update trong dev mode
// CHỈ BẬT KHI ENABLE_DEV_UPDATE_TEST = true
if (ENABLE_DEV_UPDATE_TEST && !app.isPackaged) {
  console.log("🧪 [DEV MODE] Overriding app.isPackaged để test auto-update");
  Object.defineProperty(app, "isPackaged", {
    get: () => true,
    configurable: true,
  });

  // Force dev update config trong electron-updater (nếu có property này)
  try {
    if (
      autoUpdater &&
      typeof autoUpdater.forceDevUpdateConfig !== "undefined"
    ) {
      autoUpdater.forceDevUpdateConfig = true;
      console.log("🧪 [DEV MODE] Đã set forceDevUpdateConfig = true");
    }
  } catch (e) {
    // Property có thể không tồn tại, không sao
  }
}

// Log update events
autoUpdater.logger = {
  info: (message) => console.log(`[AutoUpdater] ${message}`),
  warn: (message) => console.warn(`[AutoUpdater] ${message}`),
  error: (message) => console.error(`[AutoUpdater] ${message}`),
};

// Các event handlers cho auto-updater
autoUpdater.on("checking-for-update", () => {
  console.log("🔍 [AutoUpdater] Đang kiểm tra cập nhật...");
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send("update-status", {
      status: "checking",
      message: "Đang kiểm tra cập nhật...",
    });
  } else {
    console.warn("⚠️ [AutoUpdater] mainWindow chưa sẵn sàng để gửi message");
  }
});

autoUpdater.on("update-available", (info) => {
  console.log(`✅ [AutoUpdater] Có bản cập nhật mới: ${info.version}`);
  console.log(`📋 [AutoUpdater] Release notes:`, info.releaseNotes);
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send("update-status", {
      status: "available",
      message: `Có bản cập nhật mới: v${info.version}`,
      version: info.version,
      releaseNotes: info.releaseNotes,
    });
    console.log(
      "✅ [AutoUpdater] Đã gửi update-status 'available' đến renderer"
    );
  } else {
    console.warn("⚠️ [AutoUpdater] mainWindow chưa sẵn sàng để gửi message");
  }
  // Không hiển thị dialog native, để renderer hiển thị custom dialog đẹp hơn
});

autoUpdater.on("update-not-available", (info) => {
  const currentVersion = app.getVersion();
  console.log(
    `✅ [AutoUpdater] Đã sử dụng phiên bản mới nhất: ${info?.version || "N/A"}`
  );
  console.log(`📌 [AutoUpdater] Phiên bản hiện tại của app: ${currentVersion}`);
  console.log(`📋 [AutoUpdater] Info object:`, JSON.stringify(info, null, 2));
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send("update-status", {
      status: "not-available",
      message: "Đã sử dụng phiên bản mới nhất",
      version: info?.version || currentVersion,
    });
  }
});

autoUpdater.on("error", (error) => {
  console.error(`❌ [AutoUpdater] Lỗi kiểm tra cập nhật: ${error.message}`);
  console.error(`❌ [AutoUpdater] Error stack:`, error.stack);
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send("update-status", {
      status: "error",
      message: `Lỗi: ${error.message}`,
    });
  }
});

autoUpdater.on("download-progress", (progressObj) => {
  const percent = Math.round(progressObj.percent);
  console.log(`📥 Đang tải: ${percent}%`);
  if (mainWindow) {
    mainWindow.webContents.send("update-progress", {
      percent,
      transferred: progressObj.transferred,
      total: progressObj.total,
    });
  }
});

autoUpdater.on("update-downloaded", (info) => {
  console.log(`✅ Đã tải xong bản cập nhật: ${info.version}`);
  if (mainWindow) {
    // Lưu version để hiển thị thông báo sau khi update
    const configDir = getConfigDir();
    const updateVersionPath = path.join(
      configDir,
      ".last-updated-version.json"
    );
    try {
      fs.writeFileSync(
        updateVersionPath,
        JSON.stringify({
          version: info.version,
          updatedAt: new Date().toISOString(),
        }),
        "utf-8"
      );
    } catch (err) {
      console.error("Error saving update version:", err);
    }

    mainWindow.webContents.send("update-status", {
      status: "downloaded",
      message: `Đã tải xong v${info.version}. Ứng dụng sẽ khởi động lại để cài đặt.`,
      version: info.version,
    });
  }
  // Không hiển thị dialog native, để renderer hiển thị custom dialog đẹp hơn
});

// Hàm kiểm tra update (chỉ chạy trong production, hoặc dev nếu ENABLE_DEV_UPDATE_TEST = true)
// Chỉ chạy khi người dùng yêu cầu (manual update)
function checkForUpdates() {
  const shouldCheck = app.isPackaged || ENABLE_DEV_UPDATE_TEST;

  if (shouldCheck) {
    if (!app.isPackaged && ENABLE_DEV_UPDATE_TEST) {
      console.log("🧪 [DEV MODE] Auto-update testing được bật!");
    }
    const currentVersion = app.getVersion();
    console.log(
      `🚀 Đang kiểm tra cập nhật... (Phiên bản hiện tại: ${currentVersion})`
    );
    console.log(`📦 GitHub repo: Theanhvu1501/vid-master`);

    // Đảm bảo mainWindow sẵn sàng trước khi check
    if (!mainWindow || mainWindow.isDestroyed()) {
      console.warn("⚠️ mainWindow chưa sẵn sàng, bỏ qua check update");
      return;
    }

    // Set timeout để detect nếu không có response
    let timeoutId = setTimeout(() => {
      console.warn(
        "⚠️ Timeout: Không nhận được phản hồi từ auto-updater sau 30 giây"
      );
      console.warn(
        "⚠️ Có thể do: GitHub không accessible, hoặc không có event được trigger"
      );
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send("update-status", {
          status: "error",
          message:
            "Timeout: Không thể kiểm tra cập nhật. Vui lòng thử lại sau.",
        });
      }
    }, 30000); // 30 giây timeout

    // Clear timeout khi có event nào đó
    const clearTimeoutWrapper = () => {
      if (timeoutId) {
        clearTimeout(timeoutId);
        timeoutId = null;
      }
    };

    // Lắng nghe tạm thời các event để clear timeout
    const checkHandler = () => clearTimeoutWrapper();
    autoUpdater.once("update-available", checkHandler);
    autoUpdater.once("update-not-available", checkHandler);
    autoUpdater.once("error", checkHandler);

    autoUpdater
      .checkForUpdates()
      .then((result) => {
        clearTimeoutWrapper();
        console.log("✅ [checkForUpdates] Promise resolved");
        if (result && result.updateInfo) {
          console.log(
            `📋 [checkForUpdates] Update info:`,
            JSON.stringify(result.updateInfo, null, 2)
          );
        } else {
          console.log(
            `📋 [checkForUpdates] Result:`,
            JSON.stringify(result, null, 2)
          );
        }
      })
      .catch((error) => {
        clearTimeoutWrapper();
        console.error("❌ [checkForUpdates] Lỗi khi kiểm tra update:", error);
        console.error("❌ [checkForUpdates] Error details:", {
          message: error.message,
          stack: error.stack,
          code: error.code,
          errno: error.errno,
        });
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send("update-status", {
            status: "error",
            message: `Lỗi kiểm tra cập nhật: ${error.message}`,
          });
        }
      });
  } else {
    console.log("⚠️ Chế độ development - bỏ qua kiểm tra update");
    console.log(
      "💡 Để test update trong dev mode, set ENABLE_DEV_UPDATE_TEST = true ở dòng 175"
    );
  }
}

// Auto check update sẽ được gọi sau khi window load xong (trong createWindow)
// Không cần gọi ở đây nữa vì có thể window chưa sẵn sàng

/**
 * Hiển thị dialog thông báo chưa đăng ký và copy machineId
 */
function showUnregisteredDialog(machineId) {
  return new Promise((resolve) => {
    // Copy machineId vào clipboard
    clipboard.writeText(machineId);

    const licenseWindow = new BrowserWindow({
      width: 550,
      height: 650,
      resizable: false,
      frame: false,
      transparent: false,
      backgroundColor: "#667eea",
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: false,
      },
      modal: true,
      show: false,
    });

    // Đọc file HTML và replace placeholder
    const dialogPath = path.join(__dirname, "license-dialog.html");
    let htmlContent = fs.readFileSync(dialogPath, "utf-8");
    htmlContent = htmlContent.replace("MACHINE_ID_PLACEHOLDER", machineId);

    // Load HTML từ data URL
    licenseWindow.loadURL(
      `data:text/html;charset=utf-8,${encodeURIComponent(htmlContent)}`
    );

    // Hiển thị window khi sẵn sàng
    licenseWindow.once("ready-to-show", () => {
      licenseWindow.show();
    });

    // Khi window đóng, quit app
    licenseWindow.on("closed", () => {
      app.quit();
      resolve();
    });

    // Prevent close by clicking outside (modal behavior)
    licenseWindow.setAlwaysOnTop(true);
  });
}

/**
 * Hiển thị dialog thông báo license đã bị khóa
 */
function showLicenseRevokedDialog(errorMessage) {
  return new Promise((resolve) => {
    // Disable mainWindow để không thể tương tác
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.setEnabled(false);
    }

    const revokedWindow = new BrowserWindow({
      width: 550,
      height: 600,
      resizable: false,
      frame: false,
      transparent: false,
      backgroundColor: "#dc3545",
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: false,
      },
      modal: true,
      parent: mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined,
      show: false,
    });

    // Đọc file HTML
    const dialogPath = path.join(__dirname, "license-revoked-dialog.html");
    let htmlContent = fs.readFileSync(dialogPath, "utf-8");

    // Inject error message vào HTML nếu có
    if (errorMessage) {
      // Escape HTML để tránh XSS
      const escapedError = errorMessage
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#039;");

      // Thay thế error text và hiển thị error details
      htmlContent = htmlContent.replace(
        '<div id="errorText"></div>',
        `<div id="errorText">${escapedError}</div>`
      );
      htmlContent = htmlContent.replace(
        'id="errorDetails" style="display: none;">',
        'id="errorDetails">'
      );
    }

    // Load HTML từ data URL
    revokedWindow.loadURL(
      `data:text/html;charset=utf-8,${encodeURIComponent(htmlContent)}`
    );

    // Hiển thị window khi sẵn sàng
    revokedWindow.once("ready-to-show", () => {
      revokedWindow.show();
      revokedWindow.focus();
      revokedWindow.setAlwaysOnTop(true);
    });

    // Ngăn chặn đóng bằng cách khác (như Alt+F4, ESC)
    revokedWindow.on("close", (event) => {
      // Chỉ cho phép đóng khi người dùng click nút đóng
      // Hoặc force quit
      app.quit();
    });

    // Khi window đóng, quit app
    revokedWindow.on("closed", () => {
      app.quit();
      resolve();
    });

    // Ngăn chặn minimize
    revokedWindow.on("minimize", (event) => {
      event.preventDefault();
      revokedWindow.show();
    });
  });
}

/**
 * Kiểm tra license trước khi mở app
 */
// ================= Đăng nhập tài khoản (thay cho kiểm tra license chỉ bằng mã máy) =================
// Vào được app khi: tài khoản + mật khẩu đúng VÀ mã máy này đang được admin gán cho tài khoản đó trên web.
// Mật khẩu không bao giờ được lưu; chỉ giữ token, mã hóa bằng kho của hệ điều hành (safeStorage).
const appSessionPath = () => path.join(getConfigDir(), ".app-session.bin");
const loginHintPath = () => path.join(getConfigDir(), ".app-login-hint.json");
const appSessionStore = {
  load() {
    if (!safeStorage.isEncryptionAvailable()) return null;
    try { return JSON.parse(safeStorage.decryptString(fs.readFileSync(appSessionPath()))); } catch { return null; }
  },
  save(v) {
    // Không mã hóa được thì KHÔNG lưu (không bao giờ ghi token dạng thô): lần mở sau đăng nhập lại.
    if (!v || !safeStorage.isEncryptionAvailable()) return false;
    fs.writeFileSync(appSessionPath(), safeStorage.encryptString(JSON.stringify(v)), { mode: 0o600 });
    return true;
  },
  clear() { try { fs.unlinkSync(appSessionPath()); } catch { /* chưa có */ } },
};
const appServerBase = () => toHttpBase(monitorServerUrl());
const sessionMgr = createSessionManager({ getBase: appServerBase, getMachineId, getHostname: () => { try { return os.hostname(); } catch { return ""; } }, store: appSessionStore });
// Selector YouTube Studio do admin cấu hình trên web. Nạp bản đã lưu ngay; mỗi lần upload sẽ hỏi server bản mới.
configureSelectors({
  getBase: appServerBase, getToken: () => sessionMgr.getToken(),
  cacheFile: path.join(getConfigDir(), ".web-cache", "ui-selectors.json"),
  log: (m) => console.log(m),
});

const readLoginHint = () => { try { return String(JSON.parse(fs.readFileSync(loginHintPath(), "utf-8")).user || ""); } catch { return ""; } };
const writeLoginHint = (user) => { try { fs.writeFileSync(loginHintPath(), JSON.stringify({ user }), "utf-8"); } catch { /* không quan trọng */ } };

let loginWin = null, loginNotice = "";
ipcMain.handle("app-login:info", (e) => {
  if (!loginWin || e.sender !== loginWin.webContents) return {};
  return { lastUser: readLoginHint(), notice: loginNotice };
});
ipcMain.handle("app-login:quit", (e) => { if (loginWin && e.sender === loginWin.webContents) loginWin.close(); });

// Hiện cửa sổ đăng nhập; trả true khi đăng nhập xong, false khi người dùng đóng cửa sổ.
function showLoginDialog(notice = "") {
  return new Promise((resolve) => {
    loginNotice = notice;
    let done = false;
    const finish = (ok) => { if (done) return; done = true; resolve(ok); };
    loginWin = new BrowserWindow({
      width: 460, height: 640, resizable: false, minimizable: false, maximizable: false, autoHideMenuBar: true,
      title: "Đăng nhập - VidMaster", icon: path.join(__dirname, "assets/icon.ico"), backgroundColor: "#0f1419", show: false,
      webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true, preload: path.join(__dirname, "login-preload.cjs") },
    });
    loginWin.setMenuBarVisibility(false);
    loginWin.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    loginWin.webContents.on("will-navigate", (ev) => ev.preventDefault());
    loginWin.loadFile("login-dialog.html");
    loginWin.once("ready-to-show", () => loginWin?.show());

    const handler = async (e, { username, password } = {}) => {
      if (!loginWin || e.sender !== loginWin.webContents) return { ok: false, message: "Không hợp lệ" };
      const r = await sessionMgr.login(String(username || ""), String(password || ""));
      if (r.ok) {
        writeLoginHint(String(username || "").trim());
        setTimeout(() => { finish(true); loginWin?.close(); }, 350);
        return { ok: true };
      }
      return { ok: false, kind: r.kind, message: r.message, retryAfter: r.retryAfter };
    };
    ipcMain.removeHandler("app-login:submit");
    ipcMain.handle("app-login:submit", handler);
    loginWin.on("closed", () => { ipcMain.removeHandler("app-login:submit"); loginWin = null; finish(false); });
  });
}

// Mở app: khôi phục phiên đã lưu, hỏi server còn hợp lệ không; không có/không hợp lệ thì bắt đăng nhập.

// Hộp thông báo/xác nhận theo style của app (cửa sổ nhỏ riêng, chạy được cả khi chưa có cửa sổ chính). Thay cho dialog.showMessageBox mặc định.
// Nếu không dựng được cửa sổ thì rơi về hộp mặc định để người dùng vẫn thấy thông báo.
const appNotice = createNoticeService({
  BrowserWindow, ipcMain,
  htmlPath: path.join(__dirname, "notice-dialog.html"),
  preloadPath: path.join(__dirname, "notice-preload.cjs"),
  iconPath: path.join(__dirname, "assets/icon.ico"),
  fallback: (parent, o) => dialog.showMessageBox(parent || undefined, { type: o.type || "info", title: o.title || "VidMaster", message: o.message || "", detail: o.detail || "", buttons: o.buttons || ["OK"], defaultId: o.defaultId, cancelId: o.cancelId }),
});

async function checkLicenseBeforeStart() {
  try {
    const r = await sessionMgr.restore();
    if (r.state === "valid") return true;
    if (r.state === "offline") { console.log(`⚠️ Không kết nối được server, dùng phiên đã lưu (offline ${r.ageDays} ngày)`); return true; }
    const notice = r.state === "invalid" || r.state === "need-online" ? r.message : "";
    const ok = await showLoginDialog(notice);
    if (!ok) { app.quit(); return false; }
    return true;
  } catch (error) {
    console.error("Error in login check:", error);
    await appNotice.show(null, { type: "error", title: "Lỗi", message: "Lỗi kiểm tra đăng nhập", detail: String(error?.message || error), buttons: ["Đóng"] });
    app.quit();
    return false;
  }
}

function createWindow() {
  mainWindow = new BrowserWindow({
    icon: path.join(__dirname, "assets/icon.ico"),
    width: 1400,
    height: 900,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      preload: path.join(__dirname, "preload.cjs"),
    },
  });

  mainWindow.loadFile("renderer.html");
  mainWindow.maximize(); // mở full màn hình
  // Thu giao diện còn 85% cho vừa nhiều thông tin hơn (đặt lại sau mỗi lần nạp trang)
  mainWindow.webContents.on("did-finish-load", () => { try { mainWindow.webContents.setZoomFactor(0.85); } catch { /* ignore */ } });

  // Auto-run sheet-watch khi mở app nếu người dùng đã bật "Tự chạy khi mở app"
  // Delay 4 s để renderer kịp gắn listener 'sheet:event' trước khi runner bắt đầu emit
  try {
    const sw = loadSheetSettings();
    if (sw.autoRunOnOpen && webConfigured() && sw.channelsRoot) {
      setTimeout(() => {
        try {
          sheetRunner = buildSheetRunner(mainWindow);
          sheetRunner.start((sw.pollSec || 300) * 1000);
        } catch (err) { console.error("Auto-run sheet-watch lỗi:", err); }
      }, 4000);
    }
  } catch (err) { console.error(err); }

  // Đợi window load xong rồi mới check update
  // Đảm bảo renderer.js đã load và setup listeners
  mainWindow.webContents.once("did-finish-load", () => {
    console.log("✅ Window đã load xong, bắt đầu check update sau 2 giây...");
    // Đợi thêm 2 giây để đảm bảo renderer.js đã setup listeners
    setTimeout(() => {
      checkForUpdates();
    }, 2000);
  });

  // Open DevTools in development (uncomment to enable)
  // mainWindow.webContents.openDevTools();
}

// Biến lưu interval check license
let licenseCheckInterval = null;
// Hỏi lại server mỗi giờ: admin gỡ máy / khóa tài khoản / thu hồi license thì có hiệu lực trong vòng 1 giờ.
const LICENSE_CHECK_INTERVAL = 60 * 60 * 1000;

async function forceLogout(message) {
  try { monitorAgent.stop(); } catch { /* ignore */ }
  sessionMgr.logout();
  await appNotice.show(null, { type: "warning", icon: "🚪", title: "Đã đăng xuất", message: message || "Phiên đăng nhập không còn hợp lệ.", detail: "Ứng dụng sẽ khởi động lại để bạn đăng nhập lại.", buttons: ["Đăng nhập lại"] });
  app.relaunch();
  app.quit();
}

// Hỏi lại server định kỳ: admin gỡ máy / khóa tài khoản / thu hồi license thì có hiệu lực trong vòng 1 giờ.
async function checkLicensePeriodically() {
  try {
    const featuresBefore = sessionMgr.getAppFeatures();
    const r = await sessionMgr.verify();
    if (r.state === "invalid") await forceLogout(r.message);
    else if (r.state === "need-online") console.log("⚠️ " + r.message);
    else if (r.state === "valid" || r.state === "offline") {
      // So sánh appFeatures trước/sau; thông báo nếu đổi
      const featuresAfter = sessionMgr.getAppFeatures();
      if (appFeaturesChanged(featuresBefore, featuresAfter)) {
        const enforced = featuresAfter !== null;
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send("permissions:changed", { enforced, appFeatures: enforced ? featuresAfter : [] });
        }
      }
    }
  } catch (error) {
    console.error("Error in periodic session check:", error); // lỗi mạng: không đăng xuất oan
  }
}

function startPeriodicLicenseCheck() {
  // Dừng interval cũ nếu có
  if (licenseCheckInterval) {
    clearInterval(licenseCheckInterval);
  }

  console.log(
    `⏰ Bắt đầu kiểm tra license định kỳ mỗi ${
      LICENSE_CHECK_INTERVAL / 1000 / 60
    } phút`
  );

  // Check ngay lần đầu sau 1 phút (để app khởi động xong)
  setTimeout(() => {
    checkLicensePeriodically();
  }, 60 * 1000); // 1 phút

  // Sau đó check định kỳ
  licenseCheckInterval = setInterval(() => {
    checkLicensePeriodically();
  }, LICENSE_CHECK_INTERVAL);
}

// Dừng kiểm tra license định kỳ
function stopPeriodicLicenseCheck() {
  if (licenseCheckInterval) {
    clearInterval(licenseCheckInterval);
    licenseCheckInterval = null;
    console.log("⏹️ Đã dừng kiểm tra license định kỳ");
  }
}

// Hàm kiểm tra và hiển thị thông báo update thành công
async function checkAndShowUpdateSuccess() {
  try {
    const configDir = getConfigDir();
    const updateVersionPath = path.join(
      configDir,
      ".last-updated-version.json"
    );

    if (!fs.existsSync(updateVersionPath)) {
      return; // Không có file, chưa từng update
    }

    const updateInfo = JSON.parse(fs.readFileSync(updateVersionPath, "utf-8"));
    const currentVersion = app.getVersion();

    // Logic: Nếu version trong file khớp với version hiện tại
    // và file được tạo gần đây (trong 1 giờ) → đã update thành công
    if (
      updateInfo.version &&
      updateInfo.version === currentVersion &&
      updateInfo.updatedAt
    ) {
      const updateTime = new Date(updateInfo.updatedAt);
      const now = new Date();
      const hoursSinceUpdate = (now - updateTime) / (1000 * 60 * 60);

      // Chỉ hiển thị nếu update trong vòng 1 giờ trước
      if (hoursSinceUpdate < 1) {
        // Gửi message để renderer hiển thị custom dialog đẹp
        setTimeout(() => {
          // Đợi window sẵn sàng
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send("update-status", {
              status: "update-success",
              message: `Đã cập nhật lên phiên bản ${currentVersion}`,
              version: currentVersion,
            });

            // Xóa file sau khi đã gửi message
            setTimeout(() => {
              try {
                fs.unlinkSync(updateVersionPath);
              } catch (err) {
                console.error("Error deleting update version file:", err);
              }
            }, 3000);
          }
        }, 2000); // Đợi 2 giây sau khi window load
        return;
      }
    }

    // Nếu không khớp điều kiện, xóa file để tránh hiển thị lại
    try {
      fs.unlinkSync(updateVersionPath);
    } catch (err) {
      console.error("Error deleting update version file:", err);
    }
  } catch (error) {
    console.error("Error checking update success:", error);
    // Xóa file nếu có lỗi parse
    try {
      const configDir = getConfigDir();
      const updateVersionPath = path.join(
        configDir,
        ".last-updated-version.json"
      );
      if (fs.existsSync(updateVersionPath)) {
        fs.unlinkSync(updateVersionPath);
      }
    } catch (err) {
      // Ignore
    }
  }
}

app.whenReady().then(async () => {
  // Kiểm tra license trước khi mở window
  const canContinue = await checkLicenseBeforeStart();
  if (canContinue) {
    createWindow();
    // Bắt đầu kiểm tra license định kỳ sau khi window được tạo
    startPeriodicLicenseCheck();
    // Kiểm tra và hiển thị thông báo update thành công
    checkAndShowUpdateSuccess();

    // Kết nối giám sát (chỉ khi người dùng đã bật + nhập token)
    // Mặc định LUÔN đồng bộ lên web; chỉ bỏ qua khi người dùng đã tắt rõ ràng (monitorEnabled === false).
    try { if (loadSheetSettings().monitorEnabled !== false) monitorAgent.start(); } catch (err) { console.error("monitor start:", err); }

    // Làm nóng server PO token ngay lúc mở app: lần đầu trên máy mới, antivirus quét
    // node.exe nên server lên chậm — dựng sẵn ở đây thì lúc bấm tải là đã có token.
    // KHÔNG await: server lên chậm không được chặn cửa sổ hiện ra.
    ensurePotServer((message) => {
      const win = BrowserWindow.getAllWindows()[0];
      if (win && !win.isDestroyed()) win.webContents.send("sheet:event", { type: "log", message });
      console.log(message);
    });

    // Start Trend Research background scheduler (checks every 5 min if any profile is due).
    // Initial check runs ~30s after startup. Does not block app startup.
    try {
      startScheduler({
        gpmHost: getTrendGpmHost(),
        log: (msg) => console.log(msg),
        mainWindow,
        onScanComplete: (profile, result) => {
          console.log(`[TrendScheduler] Completed: ${profile.name} - ${result.totalVideos} videos`);
        },
      });
    } catch (err) {
      console.error("[TrendScheduler] Start error:", err);
    }
  }
});

app.on("window-all-closed", () => {
  // Dừng kiểm tra license khi đóng tất cả windows
  stopPeriodicLicenseCheck();
  if (process.platform !== "darwin") {
    app.quit();
  }
});

app.on("before-quit", () => {
  // Dừng kiểm tra license trước khi quit
  stopPeriodicLicenseCheck();
  // Tắt server PO token, không để tiến trình node mồ côi giữ cổng 4416 — lần mở app
  // sau sẽ tưởng cổng bận và nhảy sang 4417.
  stopPotServer();
  taskTracker.abortAll();
  monitorAgent.stop();
  // Dừng scheduler trend research
  stopScheduler();
  // Đóng Chrome riêng của tab Veo3 (nếu đang mở) để không mồ côi sau khi thoát app.
  veo3Adapter.destroy().catch(() => {});
});

app.on("activate", () => {
  if (BrowserWindow.getAllWindows().length === 0) {
    createWindow();
  }
});

// IPC handler để mở cửa sổ mới
ipcMain.handle("open-new-window", async () => {
  createWindow();
  return { success: true };
});

// Helper function để lấy projects directory
function getProjectsDir() {
  const configDir = getConfigDir();
  return path.join(configDir, "projects");
}

// Helper function để đảm bảo projects directory tồn tại
function ensureProjectsDir() {
  const projectsDir = getProjectsDir();
  if (!fs.existsSync(projectsDir)) {
    fs.mkdirSync(projectsDir, { recursive: true });
  }
  return projectsDir;
}

// Helper function để lấy file path của project config
function getProjectConfigPath(projectName) {
  const projectsDir = ensureProjectsDir();
  // Sanitize project name để tránh invalid file names
  const sanitizedName = projectName.replace(/[^a-zA-Z0-9_-]/g, "_");
  return path.join(projectsDir, `${sanitizedName}.json`);
}

// Helper function để lấy file path của current project
function getCurrentProjectPath() {
  const configDir = getConfigDir();
  return path.join(configDir, ".current-project.json");
}

// Tên project đang mở — tải theo Sheet đọc settings.download của đúng project này,
// giống hệt lúc bấm tải thủ công (run-script truyền PROJECT_NAME xuống download.js).
function getCurrentProjectName() {
  try {
    const p = getCurrentProjectPath();
    if (!fs.existsSync(p)) return "default";
    return JSON.parse(fs.readFileSync(p, "utf-8")).projectName || "default";
  } catch {
    return "default";
  }
}

// IPC handler để lấy danh sách projects
ipcMain.handle("get-projects", async () => {
  try {
    const projectsDir = ensureProjectsDir();
    const files = fs.readdirSync(projectsDir);
    const projects = files
      .filter((file) => file.endsWith(".json"))
      .map((file) => file.replace(".json", ""));
    return { success: true, projects };
  } catch (error) {
    console.error("Error getting projects:", error);
    return { success: false, error: error.message, projects: [] };
  }
});

// IPC handler để lấy danh sách projects kèm metadata (cho dashboard)
ipcMain.handle("get-projects-with-meta", async () => {
  try {
    const projectsDir = ensureProjectsDir();
    const currentProjectPath = getCurrentProjectPath();
    let currentProjectName = null;
    if (fs.existsSync(currentProjectPath)) {
      try {
        const content = fs.readFileSync(currentProjectPath, "utf-8");
        currentProjectName = JSON.parse(content).projectName;
      } catch (err) {
        // ignore
      }
    }
    const files = fs.readdirSync(projectsDir).filter((f) => f.endsWith(".json"));
    const list = [];
    for (const file of files) {
      const name = file.replace(".json", "");
      const filePath = path.join(projectsDir, file);
      let createdAt = null;
      let updatedAt = null;
      let projectName = name;
      let renderDay = null;
      let renderVideos = null;
      let outputFolder = null;
      let cycleDays = 1;
      let lastRenderAt = null;
      let starred = false;
      try {
        const content = fs.readFileSync(filePath, "utf-8");
        const data = JSON.parse(content);
        createdAt = data.createdAt || null;
        updatedAt = data.updatedAt || null;
        if (data.projectName) projectName = data.projectName;
        starred = !!data.starred;
        if (data.settings && data.settings.render) {
          const r = data.settings.render;
          renderDay = r.day != null ? String(r.day) : null;
          renderVideos = r.videos != null ? String(r.videos) : null;
          outputFolder = r.outputFolder || null;
          cycleDays = typeof r.cycleDays !== "undefined" ? Math.max(1, parseInt(r.cycleDays, 10) || 1) : (parseInt(r.day, 10) || 1);
          lastRenderAt = r.lastRenderAt || null;
        }
      } catch (err) {
        // ignore
      }
      const now = Date.now();
      const dayMs = 24 * 60 * 60 * 1000;
      let daysLeft = null;
      if (lastRenderAt) {
        const last = new Date(lastRenderAt).getTime();
        const nextDeadline = last + cycleDays * dayMs;
        daysLeft = Math.ceil((nextDeadline - now) / dayMs);
      } else {
        daysLeft = 0;
      }
      list.push({
        name,
        displayName: name === "default" ? "Mặc định" : projectName,
        createdAt,
        updatedAt,
        isCurrent: name === currentProjectName,
        renderDay,
        renderVideos,
        outputFolder,
        cycleDays,
        lastRenderAt,
        daysLeft,
        starred,
      });
    }
    // Sắp xếp: có sao (BKT) luôn ở đầu, trong mỗi nhóm sort theo ngày còn lại (gần deadline trước)
    list.sort((a, b) => {
      if (a.starred && !b.starred) return -1;
      if (!a.starred && b.starred) return 1;
      const da = a.daysLeft ?? 9999;
      const db = b.daysLeft ?? 9999;
      return da - db;
    });
    return { success: true, projects: list };
  } catch (error) {
    console.error("Error getting projects with meta:", error);
    return { success: false, error: error.message, projects: [] };
  }
});

// IPC handler: đánh dấu BKT (ngôi sao) cho dự án
ipcMain.handle("set-project-starred", async (event, projectName, starred) => {
  try {
    if (!projectName || projectName.trim() === "") {
      return { success: false, error: "Tên dự án không hợp lệ" };
    }
    const projectPath = getProjectConfigPath(projectName);
    if (!fs.existsSync(projectPath)) {
      return { success: false, error: "Dự án không tồn tại" };
    }
    const content = fs.readFileSync(projectPath, "utf-8");
    const data = JSON.parse(content);
    data.starred = !!starred;
    data.updatedAt = new Date().toISOString();
    fs.writeFileSync(projectPath, JSON.stringify(data, null, 2));
    return { success: true };
  } catch (error) {
    console.error("Error set-project-starred:", error);
    return { success: false, error: error.message };
  }
});

// ----- Cấu hình render DÙNG CHUNG theo mẻ (server giữ; đường dẫn/GPU/khóa API/proxy ở lại máy) -----
// Lưu: lấy phần dùng chung của cấu hình render đang mở trong tab Render, gửi lên mẻ. Phần riêng của máy KHÔNG đi đâu cả.
ipcMain.handle("batches:save-render", async (e, { id, render } = {}) => {
  try {
    if (!webConfigured()) return { ok: false, error: "Chưa đăng nhập." };
    const patch = renderToBatchPatch(render);
    // Ô "Ngày" ở tab Render là ngày người dùng muốn render: gửi kèm lên mẻ, không thì lần "Lấy cấu hình từ mẻ"
    // hay chạy Render của mẻ sau đó ghi đè lại ngày cũ của mẻ.
    const day = parseInt(render && render.day, 10);
    if (Number.isFinite(day) && day >= 1) patch.currentDay = day;
    const batch = await webStore().updateBatch(Number(id), patch);
    return { ok: true, batch, sent: Object.keys(patch.render || {}).length };
  } catch (err) { return { ok: false, status: err?.status || 0, offline: !!err?.offline, error: String(err?.message || err) }; }
});
// Lấy: ghi phần dùng chung của mẻ vào file dự án đang mở (đúng chỗ tab Render đọc), giữ nguyên mọi khóa riêng của máy.
// Renderer sau đó gọi lại loadSettings() để điền form bằng đường code sẵn có.
ipcMain.handle("batches:apply-render", async (e, { id, projectName } = {}) => {
  try {
    if (!webConfigured()) return { ok: false, error: "Chưa đăng nhập." };
    const list = await webStore().listBatches();
    const b = (list.batches || []).find((x) => x.id === Number(id));
    if (!b) return { ok: false, error: "Không thấy mẻ này (có thể đã bị xóa)." };
    const name = projectName && String(projectName).trim() ? String(projectName).trim() : getCurrentProjectName();
    const projectPath = getProjectConfigPath(name);
    let data = { projectName: name, settings: {} };
    if (fs.existsSync(projectPath)) { try { data = JSON.parse(fs.readFileSync(projectPath, "utf-8")); } catch { /* file hỏng: dựng lại từ đầu */ } }
    if (!data.settings || typeof data.settings !== "object") data.settings = {};
    const shared = batchToRenderShared(b);
    data.settings.render = mergeRenderSettings(data.settings.render || {}, shared);
    data.updatedAt = new Date().toISOString();
    fs.writeFileSync(projectPath, JSON.stringify(data, null, 2));
    return { ok: true, applied: Object.keys(shared).length, offline: !!list.offline, batchName: b.name };
  } catch (err) { return { ok: false, offline: !!err?.offline, error: String(err?.message || err) }; }
});
// Đánh dấu mẻ đã render xong (hạn render vòng tiếp = lần này + chu kỳ). Không có mẻ nào chọn thì bỏ qua.
ipcMain.handle("batches:mark-rendered", async (e, { id, day } = {}) => {
  try {
    if (!webConfigured() || !Number.isInteger(Number(id))) return { ok: false };
    const batch = await webStore().markBatchRendered(Number(id), day);
    return { ok: true, batch };
  } catch (err) { return { ok: false, offline: !!err?.offline, error: String(err?.message || err) }; }
});

// IPC handler: cập nhật thời điểm render cuối (sau khi chạy render xong)
ipcMain.handle("set-project-last-render", async (event, projectName) => {
  try {
    if (!projectName || projectName.trim() === "") {
      return { success: false, error: "Tên dự án không hợp lệ" };
    }
    const projectPath = getProjectConfigPath(projectName);
    if (!fs.existsSync(projectPath)) {
      return { success: false, error: "Dự án không tồn tại" };
    }
    const content = fs.readFileSync(projectPath, "utf-8");
    const data = JSON.parse(content);
    if (!data.settings) data.settings = {};
    if (!data.settings.render) data.settings.render = {};
    data.settings.render.lastRenderAt = new Date().toISOString();
    data.updatedAt = new Date().toISOString();
    fs.writeFileSync(projectPath, JSON.stringify(data, null, 2));
    return { success: true };
  } catch (error) {
    console.error("Error set-project-last-render:", error);
    return { success: false, error: error.message };
  }
});

// IPC handler để tạo project mới
ipcMain.handle("create-project", async (event, projectName) => {
  try {
    if (!projectName || projectName.trim() === "") {
      return { success: false, error: "Tên dự án không được để trống" };
    }

    const sanitizedName = projectName.trim().replace(/[^a-zA-Z0-9_-]/g, "_");
    if (sanitizedName === "") {
      return { success: false, error: "Tên dự án không hợp lệ" };
    }

    const projectPath = getProjectConfigPath(sanitizedName);
    if (fs.existsSync(projectPath)) {
      return { success: false, error: "Dự án đã tồn tại" };
    }

    // Tạo config mặc định cho project mới
    const defaultConfig = {
      projectName: sanitizedName,
      createdAt: new Date().toISOString(),
      settings: {},
    };

    fs.writeFileSync(projectPath, JSON.stringify(defaultConfig, null, 2));
    return { success: true, projectName: sanitizedName };
  } catch (error) {
    console.error("Error creating project:", error);
    return { success: false, error: error.message };
  }
});

// IPC handler để xóa project
ipcMain.handle("delete-project", async (event, projectName) => {
  try {
    if (!projectName || projectName.trim() === "") {
      return { success: false, error: "Tên dự án không hợp lệ" };
    }

    const projectPath = getProjectConfigPath(projectName);
    if (!fs.existsSync(projectPath)) {
      return { success: false, error: "Dự án không tồn tại" };
    }

    // Kiểm tra xem có phải project hiện tại không
    const currentProjectPath = getCurrentProjectPath();
    let currentProject = null;
    if (fs.existsSync(currentProjectPath)) {
      try {
        const currentContent = fs.readFileSync(currentProjectPath, "utf-8");
        currentProject = JSON.parse(currentContent).projectName;
      } catch (err) {
        // Ignore
      }
    }

    // Xóa file config
    fs.unlinkSync(projectPath);

    // Nếu là project hiện tại, xóa current project
    if (currentProject === projectName) {
      if (fs.existsSync(currentProjectPath)) {
        fs.unlinkSync(currentProjectPath);
      }
    }

    return { success: true };
  } catch (error) {
    console.error("Error deleting project:", error);
    return { success: false, error: error.message };
  }
});

// IPC handler để lưu config của project
ipcMain.handle("save-project-config", async (event, projectName, config) => {
  try {
    if (!projectName || projectName.trim() === "") {
      return { success: false, error: "Tên dự án không hợp lệ" };
    }

    const projectPath = getProjectConfigPath(projectName);
    let projectData = {
      projectName: projectName,
      settings: {},
    };

    // Đọc config hiện tại nếu có
    if (fs.existsSync(projectPath)) {
      try {
        const existingContent = fs.readFileSync(projectPath, "utf-8");
        projectData = JSON.parse(existingContent);
      } catch (err) {
        console.error(`Error reading existing project config: ${err.message}`);
      }
    }

    // Cập nhật settings, giữ lại lastRenderAt nếu config từ renderer không gửi
    const existingLastRender = projectData.settings?.render?.lastRenderAt;
    projectData.settings = config;
    if (existingLastRender && projectData.settings?.render && projectData.settings.render.lastRenderAt == null) {
      projectData.settings.render.lastRenderAt = existingLastRender;
    }
    projectData.updatedAt = new Date().toISOString();

    fs.writeFileSync(projectPath, JSON.stringify(projectData, null, 2));
    return { success: true };
  } catch (error) {
    console.error("Error saving project config:", error);
    return { success: false, error: error.message };
  }
});

// IPC handler để load config của project
// Mặc định load "default" nếu không có project được chỉ định
ipcMain.handle("load-project-config", async (event, projectName) => {
  try {
    // Nếu không có projectName hoặc là null, dùng "default"
    const projectToLoad = projectName && projectName.trim() !== "" 
      ? projectName.trim() 
      : "default";

    const projectPath = getProjectConfigPath(projectToLoad);
    if (!fs.existsSync(projectPath)) {
      // Nếu project không tồn tại, tạo project "default" với cấu trúc mẫu
      if (projectToLoad === "default") {
        const defaultProject = {
          projectName: "default",
          createdAt: new Date().toISOString(),
          settings: {},
          updatedAt: new Date().toISOString(),
        };
        fs.writeFileSync(
          projectPath,
          JSON.stringify(defaultProject, null, 2)
        );
        return { success: true, config: {} };
      }
      return { success: true, config: {} };
    }

    const content = fs.readFileSync(projectPath, "utf-8");
    const projectData = JSON.parse(content);
    return { success: true, config: projectData.settings || {} };
  } catch (error) {
    console.error("Error loading project config:", error);
    return { success: false, error: error.message, config: {} };
  }
});

// IPC handler để lấy project hiện tại
// Mặc định trả về "default" nếu không có project được chọn
ipcMain.handle("get-current-project", async () => {
  try {
    const currentProjectPath = getCurrentProjectPath();
    if (!fs.existsSync(currentProjectPath)) {
      // Nếu không có project được chọn, mặc định là "default"
      return { success: true, projectName: "default" };
    }

    const content = fs.readFileSync(currentProjectPath, "utf-8");
    const data = JSON.parse(content);
    const projectName = data.projectName || "default";
    // Đảm bảo project "default" tồn tại
    if (projectName === "default") {
      const defaultProjectPath = getProjectConfigPath("default");
      if (!fs.existsSync(defaultProjectPath)) {
        // Tạo project "default" với cấu trúc mẫu
        const defaultProject = {
          projectName: "default",
          createdAt: new Date().toISOString(),
          settings: {},
          updatedAt: new Date().toISOString(),
        };
        fs.writeFileSync(
          defaultProjectPath,
          JSON.stringify(defaultProject, null, 2)
        );
      }
    }
    return { success: true, projectName };
  } catch (error) {
    console.error("Error getting current project:", error);
    return { success: false, error: error.message, projectName: "default" };
  }
});

// IPC handler để set project hiện tại
ipcMain.handle("set-current-project", async (event, projectName) => {
  try {
    const currentProjectPath = getCurrentProjectPath();
    const data = { projectName: projectName || null };
    fs.writeFileSync(currentProjectPath, JSON.stringify(data, null, 2));
    return { success: true };
  } catch (error) {
    console.error("Error setting current project:", error);
    return { success: false, error: error.message };
  }
});

// Helper function để tải file với redirect handling
function downloadFile(url, filePath) {
  return new Promise((resolve, reject) => {
    const download = (currentUrl) => {
      const file = fs.createWriteStream(filePath);

      https
        .get(currentUrl, (response) => {
          // Xử lý redirect
          if (
            response.statusCode === 301 ||
            response.statusCode === 302 ||
            response.statusCode === 307 ||
            response.statusCode === 308
          ) {
            file.close();
            fs.unlinkSync(filePath);
            const redirectUrl = response.headers.location;
            if (!redirectUrl) {
              reject({ success: false, error: "Redirect URL không hợp lệ" });
              return;
            }
            // Follow redirect
            download(redirectUrl);
            return;
          }

          // Kiểm tra status code
          if (response.statusCode !== 200) {
            file.close();
            if (fs.existsSync(filePath)) {
              fs.unlinkSync(filePath);
            }
            reject({
              success: false,
              error: `Lỗi HTTP: ${response.statusCode} ${response.statusMessage}`,
            });
            return;
          }

          // Lấy content length để hiển thị progress (optional)
          const totalSize = parseInt(response.headers["content-length"], 10);
          let downloadedSize = 0;

          response.on("data", (chunk) => {
            downloadedSize += chunk.length;
          });

          response.pipe(file);

          file.on("finish", () => {
            file.close();
            resolve({
              success: true,
              message: `Đã tải yt-dlp mới nhất thành công!`,
              size: downloadedSize,
            });
          });
        })
        .on("error", (err) => {
          file.close();
          if (fs.existsSync(filePath)) {
            fs.unlinkSync(filePath);
          }
          reject({ success: false, error: `Lỗi kết nối: ${err.message}` });
        });
    };

    download(url);
  });
}

// IPC handlers cho auto-updater
ipcMain.handle("check-for-updates", async () => {
  if (!app.isPackaged) {
    return {
      success: false,
      message: "Chức năng này chỉ hoạt động trong phiên bản đã build",
    };
  }
  try {
    await autoUpdater.checkForUpdates();
    return { success: true, message: "Đang kiểm tra cập nhật..." };
  } catch (error) {
    return {
      success: false,
      message: error.message || "Lỗi khi kiểm tra cập nhật",
    };
  }
});

ipcMain.handle("download-update", async () => {
  if (!app.isPackaged) {
    return {
      success: false,
      message: "Chức năng này chỉ hoạt động trong phiên bản đã build",
    };
  }
  try {
    await autoUpdater.downloadUpdate();
    return { success: true, message: "Đang tải cập nhật..." };
  } catch (error) {
    return {
      success: false,
      message: error.message || "Lỗi khi tải cập nhật",
    };
  }
});

ipcMain.handle("install-update", async () => {
  if (!app.isPackaged) {
    return {
      success: false,
      message: "Chức năng này chỉ hoạt động trong phiên bản đã build",
    };
  }
  try {
    // Lưu version để hiển thị thông báo sau khi update
    const updateVersionPath = path.join(
      getConfigDir(),
      ".last-updated-version.json"
    );
    try {
      // Lấy version từ update info (nếu có trong memory hoặc từ event trước đó)
      // Nếu không có, dùng current version + 1 (fallback)
      const currentVersion = app.getVersion();
      fs.writeFileSync(
        updateVersionPath,
        JSON.stringify({
          version: currentVersion, // Sẽ được update khi app khởi động lại với version mới
          updatedAt: new Date().toISOString(),
        }),
        "utf-8"
      );
    } catch (err) {
      console.error("Error saving update version:", err);
    }

    autoUpdater.quitAndInstall(false, true);
    return { success: true, message: "Đang khởi động lại để cài đặt..." };
  } catch (error) {
    return {
      success: false,
      message: error.message || "Lỗi khi cài đặt cập nhật",
    };
  }
});

// IPC handler để tải yt-dlp mới nhất
ipcMain.handle("download-ytdlp", async () => {
  try {
    const appPath = getAppPath();
    const binDir = path.join(appPath, "bin");
    const ytdlpPath = path.join(binDir, "yt-dlp.exe");
    const downloadUrl =
      "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe";

    // Đảm bảo thư mục bin tồn tại
    if (!fs.existsSync(binDir)) {
      fs.mkdirSync(binDir, { recursive: true });
    }

    // Tải file
    const result = await downloadFile(downloadUrl, ytdlpPath);
    return {
      ...result,
      message: result.message || "Đã tải yt-dlp mới nhất thành công!",
    };
  } catch (error) {
    const errorMsg =
      error?.error || error?.message || error?.toString() || String(error);
    console.error(`Error downloading yt-dlp: ${errorMsg}`);
    return { success: false, error: errorMsg };
  }
});

// ================= AI viết title (Gemini) =================
// Cài đặt + khóa lưu TẠI MÁY (khóa mã hóa bằng safeStorage). Giao diện chỉ nhận bản không có khóa.
// ================= AI tối ưu title + thumbnail theo kênh =================
// Khóa AI do người dùng tự nhập cho TỪNG kênh, lưu tại máy và mã hóa (safeStorage); không lên server, không trả lại giao diện.
const aiKeyDisk = createDiskStore({ dir: getConfigDir(), fs, path });
// Proxy TẢI riêng của từng kênh (có user/mật khẩu): lưu mã hóa tại máy, theo tên kênh. Web chỉ nhận địa chỉ scheme://host:port.
const downloadProxies = createDownloadProxyStore({
  io: { read: (n) => aiKeyDisk.read(n), write: (n, d) => aiKeyDisk.write(n, d) },
  crypto: { available: () => safeStorage.isEncryptionAvailable(), encrypt: (t) => safeStorage.encryptString(t).toString("base64"), decrypt: (t) => safeStorage.decryptString(Buffer.from(t, "base64")) },
});
const channelKeys = createChannelKeyStore({
  io: { read: (n) => aiKeyDisk.read(n), write: (n, d) => aiKeyDisk.write(n, d) },
  crypto: { available: () => safeStorage.isEncryptionAvailable(), encrypt: (t) => safeStorage.encryptString(t).toString("base64"), decrypt: (t) => safeStorage.decryptString(Buffer.from(t, "base64")) },
});
ipcMain.handle("ai:key-get", (e, name) => ({ ok: true, ...channelKeys.view(name) }));
ipcMain.handle("ai:key-set", (e, { name, key } = {}) => channelKeys.set(name, key));
ipcMain.handle("ai:key-clear", (e, name) => channelKeys.clear(name));
// Chặn hai bên cùng giành một profile GPM: bước AI đang dùng profile thì hàng đợi upload phải chờ (upload mở lại profile sẽ cắt phiên AI).
const profileLocks = new Map();
async function lockProfile(profileId) {
  const prev = profileLocks.get(profileId) || Promise.resolve();
  let release; const mine = new Promise((r) => { release = r; });
  profileLocks.set(profileId, prev.then(() => mine));
  await prev;
  return () => { release(); if (profileLocks.get(profileId) === mine) profileLocks.delete(profileId); };
}
const thumbPool = createThumbAccountPool({ listAccounts: () => veo3Adapter.accounts.list() });
const makeAiOptimizer = (emitEvent) => async ({ channel, title, descriptionPath, thumbPath, gpmHost, profileId }) => optimizeVideo({
  channel, title, descriptionPath, thumbPath,
  deps: {
    getKey: (n) => channelKeys.get(n),
    generateTitle,
    // Đọc/ghi qua buffer: sharp mở theo đường dẫn bị lỗi với tên file tiếng Nhật rất dài (title video).
    normalizeThumb: async (p) => { const buf = await sharp(fs.readFileSync(p)).resize(1280, 720, { fit: "cover" }).jpeg({ quality: 90 }).toBuffer(); fs.writeFileSync(p, buf); },
    exists: (p) => fs.existsSync(p), readText: (p) => fs.readFileSync(p, "utf-8"), unlink: (p) => fs.unlinkSync(p),
    rename: (a, b) => fs.renameSync(a, b), copy: (a, b) => fs.copyFileSync(a, b),
    log: (message) => emitEvent({ type: "log", message }),
    makeThumb: async ({ title: t, referencePath, outPath, customRule = "", sampleImages = [] }) => {
      const nm = channel.sheetName || channel.name;
      const say = (m) => emitEvent({ type: "log", message: `[${nm}] ${m}` });

      // Chuẩn bị hình mẫu: chuyển data URI thành buffer
      const sampleRefs = [];
      for (let i = 0; i < sampleImages.length && sampleRefs.length < 3; i++) {
        const uri = sampleImages[i];
        if (uri && typeof uri === "string" && uri.startsWith("data:image/")) {
          const m = uri.match(/^data:(image\/[^;]+);base64,(.+)$/);
          if (m) {
            const mime = m[1];
            const ext = mime === "image/png" ? ".png" : mime === "image/webp" ? ".webp" : ".jpg";
            const buffer = Buffer.from(m[2], "base64");
            sampleRefs.push({ buffer, mime, filename: `sample${i + 1}${ext}` });
          }
        }
      }

      // 1) Xoay vòng các account Veo3 đã đăng nhập (Chrome riêng, ít bị Google chặn hơn profile GPM). Account hết hạn mức thì nghỉ, chuyển account khác.
      const tmpDir = path.join(app.getPath("userData"), "veo3", "thumb-tmp");
      const r = await drawWithAccounts({
        pool: thumbPool, log: say,
        draw: async (acc) => {
          let last = {};
          const referenceImages = [
            { filePath: referencePath, mime: "image/jpeg", filename: "reference.jpg" },
            ...sampleRefs,
          ];
          const res = await veo3Adapter.generateForAccount(acc.id, {
            prompt: buildThumbPrompt(t, customRule, sampleRefs.length > 0),
            model: "Nano Banana pro", aspectRatio: "16:9", outputCount: 1,
            referenceImages,
          }, (d) => { if (d && (d.step === "need_login" || d.error)) last = d; }, { outputDir: tmpDir, headless: true });
          const f = res && res.ok ? res.images?.[0]?.filePath : null;
          if (f && fs.existsSync(f)) { fs.copyFileSync(f, outPath); try { fs.unlinkSync(f); } catch { /* file tạm */ } return { ok: true }; }
          return { ok: false, kind: classifyDrawError({ step: last.step, errorCode: last.errorCode, message: last.error || last.message }), message: last.error || last.message || "không tạo được ảnh" };
        },
      });
      if (r.ok) { say(`AI vẽ thumbnail bằng account Veo3 "${veo3Adapter.accounts.get(r.accountId)?.name || r.accountId.slice(0, 8)}".`); return outPath; }
      // Chỉ dùng account Veo3 để vẽ thumbnail (KHÔNG dùng profile GPM). Veo3 trượt thì báo đúng lý do.
      const why = r.tried.length
        ? r.tried.map((x) => x.message).filter(Boolean).join("; ")
        : "chưa có account Veo3 nào đăng nhập. Vào tab “Tạo ảnh Veo3”, thêm account và đăng nhập Google Flow.";
      throw new Error(why);
    },
  },
});

// ================= Sinh ảnh bằng Veo3 (Google Flow API qua Puppeteer) =================
// Quản lý nhiều account Google, mỗi account một Chrome profile riêng.
const veo3Settings = { model: "Nano Banana pro", aspectRatio: "16:9", parallelJobs: 1, headless: true, outputDir: "" };
let veo3Run = null; // AbortController khi đang chạy
const veo3OutputDir = () => {
  if (veo3Settings.outputDir && fs.existsSync(veo3Settings.outputDir)) return veo3Settings.outputDir;
  const d = path.join(getConfigDir(), "veo3", "output");
  try { fs.mkdirSync(d, { recursive: true }); } catch { /* veo3 tự tạo */ }
  return d;
};

ipcMain.handle("veo3:get", () => {
  try {
    return { ok: true, accounts: veo3Adapter.accounts.list(), settings: veo3Settings, running: !!veo3Run };
  } catch (err) {
    return { ok: false, error: String(err?.message || err) };
  }
});

ipcMain.handle("veo3:add-account", () => {
  try {
    veo3Adapter.accounts.add({});
    return { ok: true, accounts: veo3Adapter.accounts.list() };
  } catch (err) { return { ok: false, error: String(err?.message || err) }; }
});

ipcMain.handle("veo3:remove-account", async (e, accountId) => {
  try {
    await veo3Adapter.closeAccountBrowser(accountId);
    veo3Adapter.accounts.remove(accountId);
    return { ok: true, accounts: veo3Adapter.accounts.list() };
  } catch (err) { return { ok: false, error: String(err?.message || err) }; }
});

// Nhập cookie đăng nhập Google cho một account (thay cho đăng nhập tay). Giá trị cookie không bao giờ được ghi log.
ipcMain.handle("veo3:import-cookies", async (e, { accountId, text } = {}) => {
  try {
    const acc = veo3Adapter.accounts.get(accountId);
    if (!acc) return { ok: false, error: "Account không tồn tại." };
    const browser = await veo3Adapter.ensureBrowserFor(accountId, { headless: true });
    const r = await importCookiesIntoBrowser({ browser, text: String(text || "").slice(0, 2_000_000) });
    if (r.ok) veo3Adapter.accounts.update(accountId, { lastLoginStatus: r.loggedIn ? "logged_in" : "logged_out" });
    await veo3Adapter.closeAccountBrowser(accountId); // đóng để cookie được ghi xuống profile
    return { ok: r.ok, loggedIn: r.loggedIn, count: r.count, domains: r.summary?.domains, error: r.error, accounts: veo3Adapter.accounts.list() };
  } catch (err) { return { ok: false, error: String(err?.message || err).slice(0, 200) }; }
});
ipcMain.handle("veo3:pool-status", () => ({ ok: true, now: Date.now(), accounts: thumbPool.status() }));

ipcMain.handle("veo3:open-login", async (e, accountId) => {
  try {
    await veo3Adapter.openLoginWindow(accountId);
    return { ok: true };
  } catch (err) { return { ok: false, error: String(err?.message || err) }; }
});

ipcMain.handle("veo3:close-browser", async (e, accountId) => {
  try {
    await veo3Adapter.closeAccountBrowser(accountId);
    return { ok: true };
  } catch (err) { return { ok: false, error: String(err?.message || err) }; }
});

ipcMain.handle("veo3:save-settings", (e, patch) => {
  try {
    if (patch && typeof patch === "object") {
      if (patch.model) veo3Settings.model = String(patch.model);
      if (patch.aspectRatio) veo3Settings.aspectRatio = String(patch.aspectRatio);
      if (patch.parallelJobs !== undefined) veo3Settings.parallelJobs = Math.max(1, Math.min(10, Number(patch.parallelJobs) || 1));
      if (patch.outputDir !== undefined) veo3Settings.outputDir = String(patch.outputDir || "");
    }
    return { ok: true, settings: veo3Settings };
  } catch (err) { return { ok: false, error: String(err?.message || err) }; }
});

ipcMain.handle("veo3:run", async (e, prompts) => {
  if (veo3Run) return { ok: false, error: "Đang có một lô ảnh chạy. Đợi xong hoặc bấm Dừng." };
  const list = (Array.isArray(prompts) ? prompts : []).map((x) => String(x ?? "").slice(0, 2000)).filter(Boolean).slice(0, 200);
  if (!list.length) return { ok: false, error: "Không có prompt nào." };
  const accounts = veo3Adapter.accounts.list();
  if (!accounts.length) return { ok: false, error: "Chưa có account nào. Thêm account và đăng nhập trước." };

  const controller = new AbortController();
  veo3Run = controller;
  const send = (payload) => { try { mainWindow?.webContents.send("veo3:progress", payload); } catch { /* cửa sổ đã đóng */ } };

  try {
    const results = await veo3Adapter.generateImages(
      list,
      { model: veo3Settings.model, aspectRatio: veo3Settings.aspectRatio, parallelJobs: veo3Settings.parallelJobs, headless: true, outputDir: veo3OutputDir() },
      (ev) => send({ type: "item", ...ev }),
      { signal: controller.signal }
    );
    return { ok: true, results };
  } catch (err) {
    if (err.name === "AbortError") return { ok: false, error: "Đã hủy." };
    return { ok: false, error: String(err?.message || err) };
  } finally {
    veo3Run = null;
    send({ type: "end" });
  }
});

ipcMain.handle("veo3:stop", () => {
  if (veo3Run) { veo3Run.abort(); veo3Run = null; }
  return { ok: true };
});

ipcMain.handle("veo3:open-file", (e, p) => {
  try {
    const f = String(p || "");
    if (f && fs.existsSync(f)) { shell.showItemInFolder(f); return { ok: true }; }
    return { ok: false, error: "Không thấy file." };
  } catch (err) { return { ok: false, error: String(err?.message || err) }; }
});

ipcMain.handle("veo3:read-image", (e, p) => {
  try {
    const f = path.resolve(String(p || ""));
    if (!/\.(png|jpe?g|webp)$/i.test(f) || !fs.existsSync(f)) return { ok: false, error: "Không hợp lệ." };
    const st = fs.statSync(f);
    if (st.size > 8 * 1024 * 1024) return { ok: false, error: "Ảnh quá lớn để xem trước." };
    const mime = /\.png$/i.test(f) ? "image/png" : /\.webp$/i.test(f) ? "image/webp" : "image/jpeg";
    return { ok: true, dataUrl: `data:${mime};base64,${fs.readFileSync(f).toString("base64")}` };
  } catch (err) { return { ok: false, error: String(err?.message || err) }; }
});

// Cài đặt yt-dlp dùng chung toàn app (ytdlp-settings.json). Tách khỏi project JSON để
// YouTube đổi cơ chế thì sửa đúng MỘT chỗ, áp cho cả tải thủ công lẫn chạy theo Sheet.
ipcMain.handle("ytdlp:get-settings", async () => loadYtdlpSettings(getConfigDir()));
ipcMain.handle("ytdlp:save-settings", async (event, settings) => {
  try {
    return { success: true, ...saveYtdlpSettings(getConfigDir(), settings) };
  } catch (error) {
    return { success: false, error: error?.message || String(error) };
  }
});

// IPC handler để tự động phát hiện GPU codec
ipcMain.handle("detect-gpu-codec", async () => {
  return new Promise((resolve) => {
    try {
      const appPath = getAppPath();
      const ffmpegPath = path.join(appPath, "bin", "ffmpeg.exe");
      
      // Kiểm tra xem ffmpeg có tồn tại không
      if (!fs.existsSync(ffmpegPath)) {
        console.warn(`FFmpeg không tìm thấy tại: ${ffmpegPath}`);
        resolve({ success: false, codec: null, error: "FFmpeg không tìm thấy" });
        return;
      }

      const checkProcess = spawn(ffmpegPath, ["-encoders"]);
      let output = "";

      checkProcess.stdout.on("data", (data) => {
        output += data.toString();
      });

      checkProcess.stderr.on("data", (data) => {
        output += data.toString();
      });

      checkProcess.on("close", () => {
        // Ưu tiên theo thứ tự: NVIDIA > Intel > AMD
        // Kiểm tra NVIDIA NVENC
        if (output.includes("h264_nvenc")) {
          console.log("✅ Phát hiện GPU: NVIDIA (h264_nvenc)");
          resolve({ success: true, codec: "h264_nvenc" });
          return;
        }
        
        // Kiểm tra Intel QuickSync
        if (output.includes("h264_qsv")) {
          console.log("✅ Phát hiện GPU: Intel QuickSync (h264_qsv)");
          resolve({ success: true, codec: "h264_qsv" });
          return;
        }
        
        // Kiểm tra AMD AMF
        if (output.includes("h264_amf")) {
          console.log("✅ Phát hiện GPU: AMD AMF (h264_amf)");
          resolve({ success: true, codec: "h264_amf" });
          return;
        }
        
        // Không tìm thấy GPU encoder nào
        console.warn("⚠️ Không phát hiện GPU encoder nào");
        resolve({ success: false, codec: null, error: "Không tìm thấy GPU encoder" });
      });

      checkProcess.on("error", (error) => {
        console.error(`❌ Lỗi khi kiểm tra GPU encoder: ${error.message}`);
        resolve({ success: false, codec: null, error: error.message });
      });
    } catch (error) {
      console.error(`❌ Lỗi trong detect-gpu-codec: ${error.message}`);
      resolve({ success: false, codec: null, error: error.message });
    }
  });
});

// ===== Sheet-watch feature =====
function sheetSettingsPath() {
  return path.join(getConfigDir(), "sheet-settings.json");
}
function loadSheetSettings() {
  try { return JSON.parse(fs.readFileSync(sheetSettingsPath(), "utf-8")); }
  catch { return { channelsRoot: "", pollSec: 300, autoRunOnOpen: false, useGPU: false, videoSpeed: 0.95, gpuVideoCodec: "h264_nvenc", gpmIdleCloseMin: 10, cleanupEnabled: false, cleanupKeepDays: 1 }; }
}
function saveSheetSettings(s) { fs.writeFileSync(sheetSettingsPath(), JSON.stringify(s, null, 2), "utf-8"); }

const YTDLP_PATH = path.join(getAppPath(), "bin", "yt-dlp.exe");
let sheetRunner = null;

// ===== Giám sát trên web (chỉ gửi LÊN server, không nhận lệnh) =====
// Token kết nối do server cấp tự động lần đầu, lưu riêng khỏi sheet-settings.json: file đó là cấu hình
// người dùng hay sao chép/gửi nhờ hỗ trợ, token thì không được lẫn vào.
const monitorTokenPath = () => path.join(getConfigDir(), ".monitor-token.json");
function loadMonitorToken() {
  try { return String(JSON.parse(fs.readFileSync(monitorTokenPath(), "utf-8")).token || ""); } catch { return ""; }
}
function saveMonitorToken(token) {
  if (!token) { try { fs.unlinkSync(monitorTokenPath()); } catch { /* chưa có file */ } return; }
  fs.writeFileSync(monitorTokenPath(), JSON.stringify({ token }), { encoding: "utf-8", mode: 0o600 });
}
// Địa chỉ server mặc định cố định trong app; biến môi trường chỉ để chạy thử trên máy dev.
const monitorServerUrl = () => process.env.VIDMASTER_SERVER_URL || DEFAULT_SERVER_URL;
// Chỉ cờ bật/tắt mới ảnh hưởng kết nối.
const monitorSettingsKey = (s) => JSON.stringify([!!s?.monitorEnabled]);
const proxyHealth = createProxyHealth({ checkFn: (raw) => checkProxy(raw) });

// ===== Dữ liệu kênh và video lấy từ WEB (thay cho Google Sheet) =====
// Cấu hình kênh + danh sách video + trạng thái nằm trên web; máy giữ bản sao để chạy khi mất mạng. User/mật khẩu proxy chỉ nằm
// trong GPM profile của kênh trên máy này, không bao giờ lên web (xem gpmProxyMap bên dưới).

// Mỗi tài khoản + máy có bộ nhớ đệm riêng: đổi tài khoản trên cùng máy không đọc nhầm dữ liệu của người khác.
function webStoreDir() {
  const u = sessionMgr.getUser();
  return path.join(getConfigDir(), ".web-cache", String(u?.id ?? "anon"));
}
let webStoreInst = null, webStoreFor = "";
function webStore() {
  const key = String(sessionMgr.getUser()?.id ?? "anon");
  if (webStoreInst && webStoreFor === key) return webStoreInst;
  webStoreFor = key;
  webStoreInst = createWebStore({
    getBase: appServerBase, getToken: () => sessionMgr.getToken(),
    disk: createDiskStore({ dir: webStoreDir(), fs, path }),
    getProfileProxy,
    getOwnProxy: (name) => downloadProxies.get(name),
    // Server báo phiên không còn hợp lệ (gỡ máy, khóa tài khoản, đổi mật khẩu): không dùng tiếp dữ liệu trên web
    onAuthLost: (err) => { if (err?.reason && err.reason !== "token") console.log("[web] phiên không còn hợp lệ:", err.reason); },
    log: (m) => console.log(`[web] ${m}`),
  });
  return webStoreInst;
}
const webConfigured = () => !!sessionMgr.getToken();
const webChannels = () => webStore().readConfigSheet();
const webUrls = (name) => webStore().readChannelUrls(name);

// Dựng ảnh chụp trạng thái từ Sheet + file trạng thái trên máy. Trả null khi chưa cấu hình Sheet
// (khác với "Sheet rỗng": gửi snapshot rỗng sẽ xoá hết kênh đang hiện trên web).
async function collectMonitorSnapshot() {
  const s = loadSheetSettings();
  if (!webConfigured() || !s.channelsRoot) return null;
  const channels = await webChannels();

  // Đọc danh sách video từng kênh (đã có cache trên máy, chỉ tải lại khi web báo thay đổi)
  const urlsByChannel = new Map();
  for (let i = 0; i < channels.length; i += 3) {
    await Promise.all(channels.slice(i, i + 3).map(async (c) => {
      try { urlsByChannel.set(c.sheetName, await webUrls(c.sheetName)); }
      catch { /* lỗi: để null -> web hiện "—", không báo hết video nhầm */ }
    }));
  }

  // Số liệu YouTube đọc từ cache cục bộ (do lần làm mới trước ghi lại)
  const statsByChannel = new Map();
  try { for (const r of loadStatsCache()) statsByChannel.set(r.sheetName, r); } catch { /* thiếu số liệu không phải lỗi */ }

  // Kiểm tra proxy chạy nền; xong thì gửi snapshot bù để web thấy kết quả sớm.
  const idents = channels.filter((c) => c.enabled && c.videoSource !== "local").map((c) => proxyIdentity(c.proxy)).filter(Boolean);
  const uniq = [...new Map(idents.map((p) => [p.key, p])).values()];
  proxyHealth.refresh(uniq).then((n) => { if (n > 0) monitorAgent?.requestSnapshot(); }).catch(() => {});

  return buildSnapshot({
    channels, urlsByChannel, statsByChannel,
    state: loadState(path.join(s.channelsRoot, "runner-state.json")),
    resume: loadResume(path.join(s.channelsRoot, "resume-state.json")),
    today: todayStr(new Date()),
    fileExists: (p) => { try { return fs.existsSync(p); } catch { return false; } },
    proxyHealth: proxyHealth.snapshot(),
  });
}

// Theo dõi tác vụ chạy tay. emit gửi qua agent (agent tự bỏ qua khi chưa bật giám sát), lỗi ở đây không bao giờ lan sang tác vụ thật.
const taskTracker = createTaskTracker({ emit: (m) => monitorAgent?.onTaskEvent(m) });
const monitorAgent = createMonitorAgent({
  getSettings: loadSheetSettings,
  getToken: loadMonitorToken,
  getAppToken: () => sessionMgr.getToken(),
  saveToken: saveMonitorToken,
  getServerUrl: monitorServerUrl,
  getMachineId,
  appVersion: app.getVersion(),
  collectSnapshot: collectMonitorSnapshot,
  getState: () => ({
    running: !!sheetRunner?.isRunning?.(), watching: !!sheetRunner?.isWatching?.(),
    // Tác vụ chạy tay (render, tải, đổi thumbnail, lên lịch...). Có cái này thì web không còn báo "rảnh" khi máy đang bận.
    tasks: taskTracker.list(),
  }),
  log: (m) => console.log(`[monitor] ${m}`),
  onStatus: (st) => {
    for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.webContents.send("monitor:status", st);
  },
  // Cấu hình kênh đổi ở web hoặc máy khác: báo giao diện nạp lại (dữ liệu vẫn lấy qua API HTTP)
  onChannelsChanged: () => {
    for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.webContents.send("channels:changed");
  },
});
let sheetRunnerWin = null;   // cửa sổ mà runner đang phát sự kiện tới
let sheetRunnerKey = null;   // ảnh chụp cấu hình lúc dựng runner (đổi -> phải dựng lại)

// --- PO token (bgutil) ------------------------------------------------------
// Một server duy nhất cho cả app, dựng lúc mở và tắt lúc thoát. Không có nó thì
// yt-dlp báo "PO Token Providers: none" và YouTube hoặc chặn thẳng, hoặc âm thầm
// chỉ trả về format rác (đo được: 360p thay vì 2160p).
let potServer = null;

function bgutilPaths() {
  return getBgutilPaths(getAppPath());
}

async function ensurePotServer(log = () => {}) {
  if (potServer) return potServer;
  const { serverDir } = bgutilPaths();
  if (!serverDir) {
    log("⚠️ Chưa có bin/bgutil — chạy `node scripts/setup-bgutil.mjs` để tránh bị YouTube chặn");
    return null;
  }
  potServer = await startPotServer({
    nodePath: getNodeExecutable(getAppPath()),
    serverDir,
    log,
  });
  return potServer;
}

async function stopPotServer() {
  try {
    await potServer?.stop?.();
  } catch {
    // Tắt app rồi, tiến trình con chết theo cũng được.
  }
  potServer = null;
}

// Cờ PO token truyền cho yt-dlp. Gom một chỗ để hai luồng tải không trôi khác nhau.
function potOptions() {
  const { pluginDir, scriptPath } = bgutilPaths();
  return {
    pluginDirs: pluginDir,
    potBaseUrl: potServer?.baseUrl || null,
    potScriptPath: scriptPath,
  };
}

// --- pool cookie ------------------------------------------------------------
// Giữ vị trí xoay vòng GIỮA các lần tải: dựng pool mới cho mỗi video thì cookie đã
// cháy lại bị thử đầu tiên ở mọi video, tốn một lượt bị chặn mỗi lần.
// Nhưng vẫn phải dựng lại khi người dùng đổi cấu hình giữa chừng, nên khoá theo
// chính cặp (thư mục, file).
let cookiePoolCache = { key: null, pool: null };

function getCookiePool({ folder, file }) {
  const key = `${folder || ""}|${file || ""}`;
  if (cookiePoolCache.key !== key) {
    cookiePoolCache = { key, pool: createCookiePool({ folder, file }) };
  }
  return cookiePoolCache.pool;
}

function buildSheetRunner(win) {
  const s = loadSheetSettings();
  const store = webStore();
  const statePath = path.join(s.channelsRoot, "runner-state.json");
  const resumePath = path.join(s.channelsRoot, "resume-state.json");
  const emitEvent = (evt) => {
    try { fileLog().event(evt); } catch { /* ghi file lỗi không ảnh hưởng runner */ }
    if (win && !win.isDestroyed()) win.webContents.send("sheet:event", evt);
    // Chép sự kiện lên web giám sát. Lỗi ở đây không bao giờ được ảnh hưởng tới runner.
    try { monitorAgent?.onSheetEvent(evt); } catch { /* ignore */ }
  };
  // Topic của group Telegram: nhiều máy chung 1 group thì mỗi máy một topic.
  // Bỏ trống → undefined → tin vào General như trước.
  const tgTopicId = parseTopicId(s.gpmTelegramTopicId);
  // Hàng đợi upload GPM (state riêng, log ra cùng luồng sự kiện Sheet).
  const uploadQueue = createUploadQueue({
    lockProfile,
    // Giữ profile GPM suốt lúc upload 1 video: thay thumb / lên lịch / quét trend / nuôi kênh không được mở lại profile giữa chừng.
    holdProfile: (profileId, job) => acquireGpmProfile(profileId, `đang upload video của kênh ${job?.sheetName || ""}`.trim(), {
      onWait: (owner) => emitEvent({ type: "log", message: `[${job?.sheetName || profileId}] ⏳ profile GPM đang bận (${owner}) — đợi xong rồi mới upload` }),
    }),
    // Nguồn sự thật = Sheet cột C: đọc trạng thái upload của kênh → slot đã dùng + url đã lên lịch.
    readChannelUploads: async (sheetName) => {
      const rows = await store.readChannelUrls(sheetName);
      const scheduledUrls = new Set();
      const usedSlots = [];
      for (const { url, uploadStatus } of rows) {
        const iso = parseScheduledISO(uploadStatus);
        if (iso) { scheduledUrls.add(url); usedSlots.push(iso); }
      }
      return { scheduledUrls, usedSlots };
    },
    log: (message) => emitEvent({ type: "log", message }),
    emit: emitEvent, // phát sự kiện upload-status lên bảng UI
    // connectProfile tự đóng phiên đang mở của profile trước khi start — truyền log để
    // người dùng thấy nó có thật sự đóng cái gì hay không.
    connect: (gpmHost, profileId) =>
      connectProfile(gpmHost, profileId, { log: (message) => emitEvent({ type: "log", message }) }),
    // Rảnh bấy lâu thì tắt trình duyệt GPM (0 = luôn giữ mở). Đọc 1 lần lúc dựng runner:
    // đổi cấu hình khi đang chạy thì phải Dừng → Chạy lại.
    idleCloseMs: Math.max(0, Number(s.gpmIdleCloseMin ?? 10) || 0) * 60_000,

    // Ghi ngược trạng thái từng bước vào cột C của tab kênh.
    setUploadStatus: (sheetName, rowIndex, status) => store.setUploadStatus(sheetName, rowIndex, status),
    // Gửi 1 digest Telegram khi hàng đợi upload rảnh.
    notifyDigest: async (results) => {
      if (!s.gpmTelegramEnabled) return; // người dùng tắt thông báo
      const text = buildDigest(results);
      if (!text) return;
      if (!s.gpmTelegramToken || !s.gpmTelegramChatId) return;
      const r = await sendTelegram(s.gpmTelegramToken, s.gpmTelegramChatId, text, { threadId: tgTopicId });
      if (!r.ok) emitEvent({ type: "log", message: `Telegram lỗi: ${r.error || "?"}` });
    },
    // Xong một kênh → một tin mang cả ảnh trang Nội dung lẫn kết quả của riêng kênh đó.
    // Phải bật RIÊNG ô "Gửi kèm ảnh…"; không bật thì để null hẳn để hàng đợi khỏi tốn
    // công chụp (~20s/kênh) và chỉ còn digest tổng như trước.
    // Đọc 1 lần lúc dựng runner — đổi cấu hình khi đang chạy thì phải Dừng → Chạy lại.
    notifyChannel: !(s.gpmTelegramEnabled && s.gpmTelegramPhoto) ? null : async (sheetName, results, image) => {
      if (!s.gpmTelegramToken || !s.gpmTelegramChatId) return;
      const caption = buildChannelReport(sheetName, results);
      // Mất ảnh không được làm mất kết quả: không chụp được thì gửi tin chữ.
      const r = image
        ? await sendTelegramPhoto(s.gpmTelegramToken, s.gpmTelegramChatId, image, caption, { threadId: tgTopicId })
        : await sendTelegram(s.gpmTelegramToken, s.gpmTelegramChatId, caption, { threadId: tgTopicId });
      if (!r.ok) emitEvent({ type: "log", message: `Telegram [${sheetName}] lỗi: ${r.error || "?"}` });
    },
  });
  return createSheetRunner({
    uploadQueue,
    aiOptimizer: makeAiOptimizer(emitEvent),
    refreshStats: async () => {
      const r = await refreshChannelStats();
      emitEvent({ type: "stats", ...r });
      if (!r.ok) throw new Error(r.error);
    },
    config: {
      channelsRoot: s.channelsRoot, statePath, renderConcurrency: 2,
      presetsDir: getPresetsDir(app), // thiếu dòng này thì mọi kênh renderMode:"composer" bị sheet-runner.js bỏ qua preset (config.presetsDir undefined)
      useGPU: !!s.useGPU,
      gpuVideoCodec: s.gpuVideoCodec || "h264_nvenc",
      videoSpeed: (typeof s.videoSpeed === "number" && s.videoSpeed > 0) ? s.videoSpeed : 0.95,
      gpmEnabled: !!s.gpmEnabled,
      gpmHost: s.gpmHost || "127.0.0.1:19995",
      gpmLocale: s.gpmLocale || "vi",
      cleanupEnabled: !!s.cleanupEnabled,
      // Không ?? 1 ở đây: để nguyên giá trị thô cho planCleanup tự quyết, vì 0 là giá trị
      // HỢP LỆ (xoá ngay khi upload xong) còn null/"" mới là "chưa cấu hình" -> lùi về 1.
      cleanupKeepDays: s.cleanupKeepDays,
    },
    sheetsApi: {
      readConfigSheet: () => store.readConfigSheet(),
      readChannelUrls: (name) => store.readChannelUrls(name),
      setUrlStatus: (name, row, status) => store.setUrlStatus(name, row, status),
      setUploadStatus: (name, row, status) => store.setUploadStatus(name, row, status),
      appendUrls: (name, urls) => store.appendUrls(name, urls),
    },
    // Preflight đầu lượt: GPM có đang chạy không. Ném lỗi = chưa mở GPM.
    checkGpm: async () => { await testGpmConnection(s.gpmHost || "127.0.0.1:19995"); return true; },
    // extractorArgs VÀ cấu hình tải đọc TỪNG LƯỢT TẢI (không cache lúc dựng runner):
    // YouTube đổi cơ chế giữa chừng thì người dùng sửa trong app là lượt kế đã ăn ngay,
    // khỏi Dừng → Chạy lại.
    // Tải theo Sheet dùng ĐÚNG cấu hình của tab "Tải video" (cookies, Drive, ngôn ngữ)
    // như khi bấm tải thủ công; riêng proxy vẫn lấy từ cột proxy trong Sheet (opts.proxy).
    downloader: (url, dir, opts) => {
      const { extractorArgs } = loadYtdlpSettings(getConfigDir());
      const dl = loadDownloadConfig(getProjectsDir(), getCurrentProjectName());
      const jsRuntime = getNodeExecutable(getAppPath());
      // Ghi ra log những gì thực sự truyền cho yt-dlp: nó BỎ QUA âm thầm key extractor lạ
      // và cookies sai đường dẫn, gõ sai không có lỗi nào cả — nhìn log là biết ngay.
      // Đọc lại settings Sheet MỖI LƯỢT như đọc lại cấu hình tải: cookie cháy giữa
      // chừng thì người dùng bỏ cookie mới vào rồi sửa trong app là lượt kế ăn ngay,
      // khỏi phải Dừng → Chạy lại cả lượt đang chạy dở.
      // Cookie riêng của Sheet thắng; để trống mới lùi về cấu hình tab "Tải video",
      // nên ai đang chạy Sheet bằng cookie ở tab đó không bị mất gì.
      const ckSrc = resolveSheetCookieSource(loadSheetSettings(), dl);
      const cookiesNote = ckSrc.file
        ? (fs.existsSync(ckSrc.file) ? path.basename(ckSrc.file) : `${ckSrc.file} (KHÔNG THẤY FILE)`)
        : "không dùng";
      // Nhiều cookie thì xoay vòng khi bị chặn; thư mục rỗng thì lùi về file đơn.
      const cookiePool = getCookiePool(ckSrc);
      const pot = potOptions();
      // Ghi rõ cookie lấy từ ĐÂU: có hai chỗ cấu hình cookie, không nói ra thì sửa
      // nhầm chỗ rồi ngồi đoán vì sao vẫn bị chặn.
      const from = { sheet: " [settings Sheet]", download: ' [tab "Tải video"]', none: "" }[ckSrc.source];
      const cookiesInfo =
        cookiePool.size > 1 ? `${cookiePool.size} file (xoay vòng)${from}` : `${cookiesNote}${from}`;
      emitEvent({
        type: "log",
        message: `tải: extractor-args=${extractorArgs || "(không truyền)"} | cookies=${cookiesInfo} | js-runtime=${jsRuntime} | PO token=${pot.potBaseUrl || (pot.pluginDirs ? "script mode" : "KHÔNG CÓ")}`,
      });
      return downloadOne(url, dir, {
        ...opts,
        cookiePool,
        // Kênh bật AI thì lấy kèm mô tả gốc (--write-description) để AI viết title mới dựa vào đó.
        ...(opts?.wantDescription ? { descDir: dir } : {}),
        downloadDrive: dl.downloadDrive,
        driveLanguage: dl.driveLanguage,
        // descDir cố tình bỏ trống: kênh chạy theo Sheet lấy tiêu đề/mô tả từ cột trong
        // Sheet, bật --write-description chỉ rơi file .description thừa vào overlays/.
        jsRuntime,
        ytdlpPath: YTDLP_PATH,
        extractorArgs,
        ...pot,
        onRotate: ({ to, attempt, total }) =>
          emitEvent({
            type: "log",
            message: `🔄 Bị chặn — đổi cookie (${attempt}/${total}): ${to ? path.basename(to) : "không có"}`,
          }),
      });
    },
    copyLocalOverlay,
    listLocalInputs: (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.toLowerCase().endsWith(".mp4")).sort() : []),
    renderer: (opts) => renderOne(opts),
    detectChroma: (videoPath, palette) =>
      detectChromaColor(videoPath, palette, { ffmpegPath: resolveFfmpegPaths().ffmpegPath, spawn, sharp }),
    listBackgrounds: (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.toLowerCase().endsWith(".mp4")) : []),
    // Liệt kê kèm mtime/size cho khâu tự dọn video cũ. stat từng file riêng trong try:
    // file bị xoá xen giữa readdir và stat chỉ nên biến mất khỏi danh sách, không được
    // ném hỏng cả lượt dọn.
    listFilesWithStat: (dir) => {
      let names = [];
      try { names = fs.readdirSync(dir); } catch { return []; }
      return names.flatMap((name) => {
        const p = path.join(dir, name);
        try {
          const st = fs.statSync(p);
          return st.isFile() ? [{ path: p, mtimeMs: st.mtimeMs, size: st.size }] : [];
        } catch { return []; }
      });
    },
    ensureDirs: (root) => {
      const dirs = {
        backgroundsDir: path.join(root, "backgrounds"),
        overlaysDir: path.join(root, "overlays"),
        outputDir: path.join(root, "output"),
        inputsDir: path.join(root, "inputs"),
      };
      for (const d of [dirs.overlaysDir, dirs.outputDir, dirs.inputsDir]) if (!fs.existsSync(d)) fs.mkdirSync(d, { recursive: true });
      return dirs;
    },
    stateStore: { load: () => loadState(statePath), save: (st) => saveState(statePath, st) },
    resumeStore: { load: () => loadResume(resumePath), save: (st) => saveResume(resumePath, st) },
    fileExists: (p) => { try { return fs.existsSync(p); } catch { return false; } },
    emit: emitEvent,
    now: () => new Date(),
    pLimitFn: (n) => pLimit(n),
    rand: () => Math.random(),
    unlink: (p) => { try { fs.unlinkSync(p); } catch { /* ignore */ } },
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    // ===== Ba dep dưới đây CHỈ nhánh "Test render" dùng =====
    ensureDir: (d) => { if (!fs.existsSync(d)) fs.mkdirSync(d, { recursive: true }); },
    cutClip: (opts) => cutClip(opts),
    // shell.openPath nuốt lỗi vào giá trị trả về (chuỗi rỗng = ok) chứ không ném — không
    // mở được player thì cũng chỉ là phiền, file render vẫn nằm đó, đừng để nó giết cả lượt.
    openFile: (p) => {
      shell.openPath(p).then((err) => {
        if (err) emitEvent({ type: "log", message: `Không mở được video: ${err}` });
      });
    },
  });
}

// Cắt <seconds> giây ở đoạn giữa video. RE-ENCODE chứ không -c copy: copy cắt theo
// keyframe nên hay ra vài giây đen/đứng hình ở đầu — mà đầu clip lại đúng là chỗ người
// dùng nhìn để đánh giá bản render. 30 giây ultrafast chỉ tốn vài giây.
function cutClip({ input, output, seconds }) {
  const { ffmpegPath, ffprobePath } = resolveFfmpegPaths();
  return new Promise((resolve, reject) => {
    const probe = spawn(ffprobePath, [
      "-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", input,
    ]);
    let out = "";
    probe.stdout.on("data", (d) => { out += d.toString(); });
    probe.on("error", reject);
    probe.on("close", () => {
      const start = pickClipStart(parseFloat(out.trim()), seconds);
      // -ss ĐẶT SAU -i (output seek): chậm hơn input seek một chút nhưng cắt đúng mốc,
      // không phụ thuộc keyframe gần nhất.
      const ff = spawn(ffmpegPath, [
        "-y", "-i", input, "-ss", String(start), "-t", String(seconds),
        "-c:v", "libx264", "-preset", "ultrafast", "-crf", "18",
        "-c:a", "aac", "-b:a", "192k", output,
      ]);
      let err = "";
      ff.stderr.on("data", (d) => { err += d.toString().slice(-2000); });
      ff.on("error", reject);
      ff.on("close", (code) => {
        if (code === 0) resolve(output);
        // Vài trăm ký tự cuối của stderr: dòng cuối mới là câu ffmpeg nói vì sao nó chết.
        else reject(new Error(`cắt clip thất bại (ffmpeg mã ${code}): ${err.trim().slice(-300)}`));
      });
    });
  });
}

// ===== Theo dõi kênh YouTube =====
// App KHÔNG giữ API key YouTube nào: mọi lời gọi YouTube đi qua server, dùng key dùng chung do quản trị viên đặt trên web.

// Không còn Sheet: điều kiện duy nhất là đã đăng nhập tài khoản.
function requireSheetSettings() {
  return webConfigured() ? null : "Chưa đăng nhập.";
}

// Số liệu YouTube (sub/view/số video) lưu cục bộ trên máy: cấu hình kênh nằm trên web nên không còn ô nào để ghi ngược vào.
const statsCachePath = () => path.join(getConfigDir(), ".channel-stats.json");
function loadStatsCache() {
  try { const o = JSON.parse(fs.readFileSync(statsCachePath(), "utf-8")); return Array.isArray(o.rows) ? o.rows : []; } catch { return []; }
}
function saveStatsCache(rows) {
  try { fs.writeFileSync(statsCachePath(), JSON.stringify({ at: Date.now(), rows }), "utf-8"); } catch { /* không quan trọng */ }
}

// Lấy số liệu từ YouTube (qua server, key dùng chung) cho mọi kênh có Link kênh, rồi lưu cục bộ. Một kênh hỏng chỉ làm hỏng dòng của nó.
// Lỗi của YouTube/key (chưa có key, key bị từ chối, hết quota) được báo đúng nguyên nhân, không phải "mọi kênh đều lỗi".
const ytErrorText = (e) => {
  const code = e?.code || "", msg = String(e?.message || e);
  if (code === "no-key") return "Hệ thống chưa có API key YouTube. Nhờ quản trị viên thêm ở trang web: tab Cấu hình → API key YouTube.";
  if (code === "forbidden" || code === "key") return "API key YouTube dùng chung bị từ chối hoặc không hợp lệ. Quản trị viên cần thay key ở trang web (tab Cấu hình → API key YouTube).";
  if (code === "quota") return "API key YouTube đã hết hạn mức hôm nay (quota). Thử lại ngày mai hoặc dùng key khác.";
  return msg;
};
async function refreshChannelStats() {
  const st = loadSheetSettings();
  const bad = requireSheetSettings(st);
  if (bad) return { ok: false, error: bad };
  let r;
  try { r = await webStore().youtubeStats(); }
  catch (err) { return { ok: false, offline: !!err?.offline, code: err?.code || "", error: ytErrorText(err) }; }
  const channels = await webChannels();
  const byName = new Map((r.rows || []).map((x) => [x.name, x]));
  const updatedAt = formatStamp(new Date());
  const rows = [];
  for (const ch of channels) {
    const base = { sheetName: ch.sheetName, sourceHandle: ch.sourceHandle || "", channelUrl: ch.channelUrl || "" };
    const s = byName.get(ch.sheetName);
    if (!s || s.noUrl) { rows.push({ ...base }); continue; } // kênh không khai Link kênh
    if (s.error) { rows.push({ ...base, error: s.error }); continue; }
    rows.push({ ...base, subscribers: s.subscribers, views: s.views, videoCount: s.videoCount, hidden: s.hidden, updatedAt });
  }
  saveStatsCache(rows.filter((x) => !x.error));
  return { ok: true, rows, missing: [] };
}

// Danh sách kênh cho bảng số liệu, KHÔNG gọi YouTube API: số liệu đọc từ lần làm mới trước.
async function listStatsChannels() {
  const st = loadSheetSettings();
  const bad = requireSheetSettings(st);
  if (bad) return { ok: false, error: bad };
  const channels = await webChannels();
  const cache = new Map(loadStatsCache().map((r) => [r.sheetName, r]));
  return {
    ok: true,
    missing: [],
    rows: channels.map((c) => {
      const r = cache.get(c.sheetName) || {};
      return {
        sheetName: c.sheetName, sourceHandle: c.sourceHandle || "", channelUrl: c.channelUrl || "",
        subscribers: r.subscribers, hidden: !!r.hidden, views: r.views, videoCount: r.videoCount, updatedAt: r.updatedAt,
      };
    }),
  };
}

// sortBy: "views" (view cao nhất) | "newest" (mới nhất). Server gọi YouTube bằng key dùng chung, lọc trùng và thêm vào danh sách của kênh.
async function fetchSourceUrlsFor(sheetName, sortBy = "views") {
  const st = loadSheetSettings();
  const bad = requireSheetSettings(st);
  if (bad) return { ok: false, error: bad };
  await webChannels(); // làm mới bản đồ tên kênh -> id trên web
  try {
    const r = await webStore().fetchSourceUrls(sheetName, sortBy);
    return { ok: true, added: r.added, skipped: r.skipped };
  } catch (err) {
    if (err?.status === 404) return { ok: false, error: `Không thấy kênh "${sheetName}" trên web (hoặc kênh chưa được gán cho máy này).` };
    return { ok: false, offline: !!err?.offline, code: err?.code || "", error: ytErrorText(err) };
  }
}

// Ảnh chụp các trường cấu hình mà buildSheetRunner đọc MỘT LẦN lúc dựng. Đổi bất kỳ trường
// nào trong đây thì runner đang giữ đã lạc hậu và phải dựng lại.
function sheetSettingsKey(s) {
  return JSON.stringify([
    String(sessionMgr.getUser()?.id ?? ""), s?.channelsRoot ?? "",
    !!s?.gpmEnabled, s?.gpmHost ?? "", s?.gpmIdleCloseMin ?? 10, s?.gpmLocale ?? "vi",
    !!s?.gpmTelegramEnabled, s?.gpmTelegramToken ?? "", s?.gpmTelegramChatId ?? "",
    s?.gpmTelegramTopicId ?? "", !!s?.gpmTelegramPhoto,
    !!s?.useGPU, s?.gpuVideoCodec ?? "", s?.videoSpeed ?? 0.95,
    !!s?.cleanupEnabled, s?.cleanupKeepDays ?? 1,
  ]);
}

// MỘT runner cho mỗi cửa sổ. Trước đây run-now và test-render dựng runner tạm rồi vứt đi;
// nếu "đăng lại thủ công" cũng dựng riêng thì có hai uploadQueue và hai phiên GPM cùng
// profile -> bản nháp trùng, tranh slot giờ, và cờ `running` của runner không còn chặn được
// gì (mỗi object một cờ).
function getSheetRunner(win) {
  const key = sheetSettingsKey(loadSheetSettings());
  if (sheetRunner && sheetRunnerWin === win && sheetRunnerKey === key) return sheetRunner;
  // Đang chạy thì KHÔNG dựng lại: runner mới có cờ running=false riêng, sẽ chạy chồng lên
  // lượt đang dở của runner cũ. Giữ bản cũ; cấu hình mới áp dụng ở lần dựng kế tiếp
  // (đúng quy ước "đổi cấu hình khi đang chạy thì Stop rồi Start lại").
  if (sheetRunner && sheetRunner.isRunning?.()) return sheetRunner;
  sheetRunner = buildSheetRunner(win);
  sheetRunnerWin = win;
  sheetRunnerKey = key;
  return sheetRunner;
}

// ===== Màn hình Kênh trong app: xem và SỬA cấu hình các kênh của máy này (cùng dữ liệu với web) =====
// Mọi thay đổi đi qua máy chủ nên web và app không thể lệch nhau. Mất mạng thì chỉ xem, không sửa được.
// Log ra file theo ngày (sheet/file-log.js): <thư mục cấu hình>/logs/vidmaster-YYYY-MM-DD.log, giữ 14 ngày.
let _fileLog = null;
function fileLog() { if (!_fileLog) _fileLog = createFileLog(path.join(getConfigDir(), "logs")); return _fileLog; }
ipcMain.handle("logs:open", async () => {
  try {
    const f = fileLog().fileOf();
    fs.mkdirSync(path.dirname(f), { recursive: true });
    if (fs.existsSync(f)) shell.showItemInFolder(f); else await shell.openPath(path.dirname(f));
    return { ok: true, dir: path.dirname(f) };
  } catch (err) { return { ok: false, error: String(err?.message || err) }; }
});
// Hạn proxy / "lịch tới" NHẬP TAY: lưu riêng trên máy (sheet/channel-manual.js), áp lên dữ liệu web khi trả cho giao diện.
const manualStore = () => createManualStore(path.join(getConfigDir(), ".channel-manual.json"));
function applyManual(channels) {
  const all = manualStore().all();
  for (const c of channels || []) {
    const m = all[String(c?.id ?? "")];
    if (!m) continue;
    applyManualProxy(c, m);
    applyManualSchedule(c, m);
    c.manual = { ...m };
  }
  return channels;
}
ipcMain.handle("channels:list", async () => {
  try {
    if (!webConfigured()) return { ok: false, error: "Chưa đăng nhập." };
    const r = await webStore().listChannelConfigs();
    if (r && Array.isArray(r.channels)) applyManual(r.channels);
    return r;
  } catch (err) { return { ok: false, offline: !!err?.offline, error: String(err?.message || err) }; }
});
// Lưu hạn proxy / lịch tới nhập tay cho một kênh (theo ID web). Chỉ ghi trên máy này nên chạy được cả khi mất mạng.
ipcMain.handle("channels:manual-set", async (e, { id, patch } = {}) => {
  try {
    const r = manualStore().set(id, patch || {});
    // Báo các cửa sổ nạp lại (bảng Kênh + Thống kê kênh hiện ngày mới)
    if (r.ok) for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.webContents.send("channels:changed");
    return r;
  } catch (err) { return { ok: false, error: String(err?.message || err) }; }
});
// Thống kê theo ngày của các kênh thuộc máy này (tab "Thống kê kênh")
ipcMain.handle("channels:stats", async (e, { days } = {}) => {
  try {
    if (!webConfigured()) return { ok: false, error: "Chưa đăng nhập." };
    const n = [7, 14, 30].includes(Number(days)) ? Number(days) : 14;
    const r = await webStore().channelStats(n, new Date().getTimezoneOffset());
    // View/sub lấy từ bản YouTube đã lưu trên máy (làm mới bằng nút "Cập nhật view/sub"); chưa có thì để trống chứ không bịa số
    const yt = new Map(loadStatsCache().map((x) => [x.sheetName, x]));
    for (const c of r.channels || []) {
      const s = yt.get(c.name);
      c.yt = s ? { subscribers: s.subscribers ?? null, views: s.views ?? null, videoCount: s.videoCount ?? null, hidden: !!s.hidden, updatedAt: s.updatedAt || null } : null;
    }
    // Cờ BKT (để tô màu) lấy từ cấu hình kênh nếu số liệu thống kê không kèm sẵn. Lỗi thì thôi, không chặn thống kê.
    if ((r.channels || []).some((c) => c.monetized === undefined)) {
      try {
        const cfg = await webStore().listChannelConfigs();
        const byId = new Map((cfg?.channels || []).map((x) => [String(x.id), x]));
        for (const c of r.channels || []) if (c.monetized === undefined) c.monetized = !!byId.get(String(c.id))?.monetized;
      } catch { /* không quan trọng */ }
    }
    applyManual(r.channels);
    // "Đã up, chưa xong" (bản nháp hỏng ở bước thumb/lịch): web chưa đếm riêng -> app đếm từ danh sách video của kênh.
    await Promise.all((r.channels || []).map(async (c) => {
      try {
        const rows = await webUrls(c.name);
        const draft = rows.filter((x) => isUploadedError(x.uploadStatus)).length;
        c.videoStats = { ...(c.videoStats || {}), draft };
      } catch { /* mất mạng: bỏ qua số này */ }
    }));
    return r;
  } catch (err) { return { ok: false, offline: !!err?.offline, error: String(err?.message || err) }; }
});
// Danh sách URL video của một kênh (từ web, có ETag + bản lưu khi mất mạng), kèm trạng thái cột tải/render và upload
ipcMain.handle("channels:videos", async (e, { sheetName } = {}) => {
  try {
    if (!webConfigured()) return { ok: false, error: "Chưa đăng nhập." };
    const name = String(sheetName || "").trim();
    if (!name) return { ok: false, error: "Thiếu tên kênh" };
    return { ok: true, rows: await webUrls(name) };
  } catch (err) { return { ok: false, offline: !!err?.offline, error: String(err?.message || err) }; }
});
// Nhập link video bằng tay vào kênh (server tự bỏ trùng với video đã có; link đã được giao diện lọc http(s), server kiểm lại).
const videoFail = (err, name) => (err?.status === 404
  ? { ok: false, error: `Không thấy kênh "${name}" trên web (hoặc kênh chưa được gán cho máy này).` }
  : { ok: false, offline: !!err?.offline, error: String(err?.message || err) });
// TEST AI: chạy đúng pipeline optimizeVideo của kênh với 1 ảnh gốc do người dùng chọn.
// mode "title": chỉ viết title (nhanh, không cần Veo3). mode "full": viết title + vẽ lại thumbnail.
// Trả prompt title + prompt thumbnail (để xem rule có vào không), title mới, và đường dẫn ảnh gốc/ảnh mới. KHÔNG upload.
ipcMain.handle("ai:test-optimize", async (e, { sheetName, mode } = {}) => {
  const name = String(sheetName || "").trim();
  const win = BrowserWindow.fromWebContents(e.sender);
  const emitEvent = (evt) => { try { if (win && !win.isDestroyed()) win.webContents.send("sheet:event", evt); } catch { /* ignore */ } };
  const say = (m) => emitEvent({ type: "log", message: "[TEST-AI][" + name + "] " + m });
  try {
    if (!webConfigured()) return { ok: false, error: "Chưa đăng nhập." };
    if (!name) return { ok: false, error: "Thiếu tên kênh" };
    if (!channelKeys.get(name)) return { ok: false, error: "Kênh chưa có khóa AI. Vào Cấu hình kênh, bật AI và dán khóa Gemini." };

    const cfg = await webStore().listChannelConfigs();
    if (!cfg.ok) return { ok: false, error: "Không tải được cấu hình kênh." };
    const ch = (cfg.channels || []).find((c) => (c.name || c.sheetName) === name);
    if (!ch) return { ok: false, error: "Không thấy kênh \"" + name + "\" (chưa gán cho máy này?)." };
    const p = ch.params || {};
    const samples = Array.isArray(p.aiThumbSamples) ? p.aiThumbSamples.filter((x) => typeof x === "string" && x.trim()) : [];
    const channel = { sheetName: name, name, gpmProfileId: ch.gpmProfileId || p.gpmProfileId || "", aiTitleRule: p.aiTitleRule || "", aiThumbRule: p.aiThumbRule || "", aiThumbSamples: samples };

    const pick = await dialog.showOpenDialog(win, { title: "Chọn ảnh gốc để test", properties: ["openFile"], filters: [{ name: "Ảnh", extensions: ["jpg", "jpeg", "png", "webp"] }] });
    if (pick.canceled || !pick.filePaths || !pick.filePaths[0]) return { ok: false, canceled: true };
    const srcImg = pick.filePaths[0];
    const origTitle = path.basename(srcImg).replace(/\.[^.]+$/, "");

    // Prompt để xem trước (title + thumbnail), cho người dùng kiểm rule có vào đúng không.
    const titlePrompt = buildTitlePromptPreview({ fileTitle: origTitle, channelName: name, customRule: channel.aiTitleRule });
    const thumbPromptPreview = buildThumbPrompt("(title mới AI sẽ viết)", channel.aiThumbRule, samples.length > 0);

    const testDir = path.join(app.getPath("userData"), "veo3", "test-ai");
    try { fs.mkdirSync(testDir, { recursive: true }); } catch { /* đã có */ }
    const stamp = Date.now();
    const origCopy = path.join(testDir, "orig-" + stamp + path.extname(srcImg));
    fs.copyFileSync(srcImg, origCopy);

    // mode title: chỉ gọi generateTitle. mode full: chạy optimizeVideo (title + vẽ ảnh).
    if (mode === "title") {
      say("Viết title theo rule…");
      const r = await generateTitle({ apiKey: channelKeys.get(name), fileTitle: origTitle, original: origTitle, channelName: name, retries: 2, customRule: channel.aiTitleRule });
      const newTitle = r && r.ok && r.title ? r.title.trim() : "";
      say(newTitle ? ("Title mới: " + newTitle) : ("Không viết được title (" + ((r && (r.error || r.code)) || "lỗi") + ")"));
      return { ok: true, mode, origTitle, newTitle, titlePrompt, thumbPrompt: thumbPromptPreview, origImage: origCopy, newImage: "", thumbChanged: false, hasSamples: samples.length };
    }

    const thumbPath = path.join(testDir, "new-" + stamp + ".jpg");
    fs.copyFileSync(srcImg, thumbPath); // optimizeVideo vẽ đè lên file này (giữ .orig cạnh đó)
    const gpmHost = gpmHostOf(loadSheetSettings().gpmHost);
    say("Chạy đầy đủ: viết title + vẽ thumbnail…");
    const res = await makeAiOptimizer(emitEvent)({ channel, title: origTitle, descriptionPath: "", thumbPath, gpmHost, profileId: channel.gpmProfileId });
    const newImage = res.thumbChanged && fs.existsSync(thumbPath) ? thumbPath : "";
    say("Xong. Title: " + (res.title || "(không đổi)") + " | Thumbnail: " + (res.thumbChanged ? "đã vẽ" : "giữ gốc" + (res.skipped ? " (" + res.skipped + ")" : "")));
    return { ok: true, mode: "full", origTitle, newTitle: res.title || "", titlePrompt, thumbPrompt: thumbPromptPreview, origImage: origCopy, newImage, thumbChanged: !!res.thumbChanged, skipped: res.skipped || "", hasSamples: samples.length };
  } catch (err) {
    say("Lỗi: " + String(err && err.message || err));
    return { ok: false, error: String(err && err.message || err) };
  }
});
// Đọc ảnh test thành data URL để hiện trong cửa sổ (file nằm ngoài thư mục app, renderer không mở trực tiếp được).
ipcMain.handle("ai:test-image", async (e, { filePath } = {}) => {
  try {
    const f = String(filePath || "");
    if (!f || !fs.existsSync(f)) return { ok: false };
    const ext = path.extname(f).toLowerCase();
    const mime = ext === ".png" ? "image/png" : ext === ".webp" ? "image/webp" : "image/jpeg";
    return { ok: true, dataUrl: "data:" + mime + ";base64," + fs.readFileSync(f).toString("base64") };
  } catch { return { ok: false }; }
});
ipcMain.handle("channels:add-urls", async (e, { sheetName, urls } = {}) => {
  const name = String(sheetName || "").trim();
  try {
    if (!webConfigured()) return { ok: false, error: "Chưa đăng nhập." };
    if (!name) return { ok: false, error: "Thiếu tên kênh" };
    const list = (Array.isArray(urls) ? urls : []).map((u) => String(u ?? "").trim()).filter(Boolean);
    if (!list.length) return { ok: false, error: "Chưa có link nào." };
    await webChannels(); // làm mới bản đồ tên kênh -> id trên web
    const added = await webStore().appendUrls(name, list);
    return { ok: true, added, sent: list.length };
  } catch (err) { return videoFail(err, name); }
});
// Làm lại / Đăng lại / Xóa video của kênh, theo danh sách id đã chọn hoặc theo nhóm lọc (cùng logic với web).
ipcMain.handle("channels:videos-action", async (e, { sheetName, action, ids, filter } = {}) => {
  const name = String(sheetName || "").trim();
  try {
    if (!webConfigured()) return { ok: false, error: "Chưa đăng nhập." };
    if (!name) return { ok: false, error: "Thiếu tên kênh" };
    await webChannels();
    const changed = await webStore().videosAction(name, { action: String(action || ""), ids: Array.isArray(ids) ? ids.map(Number).filter(Number.isInteger) : undefined, filter: typeof filter === "string" ? filter : undefined });
    return { ok: true, changed };
  } catch (err) { return videoFail(err, name); }
});
// Chọn file Excel của kênh: trả danh sách tab và các dòng (A link, B/C trạng thái) của từng tab để giao diện cho chọn tab.
ipcMain.handle("channels:videos-excel-pick", async (e, { sheetName } = {}) => {
  try {
    const r = await dialog.showOpenDialog(mainWindow, { title: "Chọn file Excel danh sách video", properties: ["openFile"], filters: [{ name: "Excel", extensions: ["xlsx", "xls", "csv"] }] });
    if (r.canceled || !r.filePaths?.[0]) return { ok: false, canceled: true };
    const wb = XLSX.readFile(r.filePaths[0]);
    const want = String(sheetName || "").trim().toLowerCase();
    const tabs = wb.SheetNames.map((n) => ({
      name: n,
      rows: XLSX.utils.sheet_to_json(wb.Sheets[n], { header: 1, defval: "", raw: false })
        .filter((x) => Array.isArray(x) && String(x[0] ?? "").trim())
        .map((x) => [String(x[0]).trim(), String(x[1] ?? ""), String(x[2] ?? "")]),
    }));
    const best = (tabs.find((t) => t.name.toLowerCase() === want) || tabs[0] || {}).name || "";
    return { ok: true, file: path.basename(r.filePaths[0]), tabs, best };
  } catch (err) { return { ok: false, error: "Không đọc được file: " + String(err?.message || err) }; }
});
// Nhập các dòng đã chọn từ Excel (giữ hoặc bỏ trạng thái đã làm).
ipcMain.handle("channels:videos-import-rows", async (e, { sheetName, rows, keepStatus } = {}) => {
  const name = String(sheetName || "").trim();
  try {
    if (!webConfigured()) return { ok: false, error: "Chưa đăng nhập." };
    if (!name) return { ok: false, error: "Thiếu tên kênh" };
    const src = Array.isArray(rows) ? rows : [];
    if (!src.length) return { ok: false, error: "Không có dòng nào để nhập." };
    const clean = src.filter(Array.isArray).map((r) => (keepStatus ? [String(r[0] ?? ""), String(r[1] ?? ""), String(r[2] ?? "")] : [String(r[0] ?? ""), "", ""]));
    await webChannels();
    return { ok: true, ...(await webStore().importVideoRows(name, clean)) };
  } catch (err) { return videoFail(err, name); }
});
// ----- App là nơi SỬA cấu hình: tạo/xóa kênh Auto, nhập Excel, quản lý mẻ. Server giữ dữ liệu, web chỉ xem. -----
const cfgFail = (err) => ({ ok: false, status: err?.status || 0, code: err?.code || "", offline: !!err?.offline, error: String(err?.message || err) });
const cfgCall = (fn) => async (e, args = {}) => {
  try {
    if (!webConfigured()) return { ok: false, error: "Chưa đăng nhập." };
    return { ok: true, ...(await fn(args)) };
  } catch (err) { return cfgFail(err); }
};
ipcMain.handle("channels:create", cfgCall(async ({ body }) => ({ channel: await webStore().createChannelConfig(body) })));
ipcMain.handle("channels:delete", cfgCall(async ({ id }) => { await webStore().deleteChannelConfig(Number(id)); return {}; }));
// Chọn file Excel rồi gửi lên server xem trước/áp dụng. Server cắt cột tài khoản và user/mật khẩu proxy trước khi xử lý.
ipcMain.handle("channels:import-pick", async () => {
  try {
    const r = await dialog.showOpenDialog(mainWindow, { title: "Chọn file Excel cấu hình kênh", properties: ["openFile"], filters: [{ name: "Excel", extensions: ["xlsx", "xls", "csv"] }] });
    if (r.canceled || !r.filePaths?.[0]) return { ok: false, canceled: true };
    const { readSheetRows } = await import("./sheet/excel-import.js");
    return { ok: true, file: r.filePaths[0], rows: readSheetRows(r.filePaths[0]) };
  } catch (err) { return { ok: false, error: "Không đọc được file: " + String(err?.message || err) }; }
});
ipcMain.handle("channels:import", cfgCall(async ({ rows, apply, removeMissing }) => ({ plan: await webStore().importChannelConfigs(rows, { apply: !!apply, removeMissing: !!removeMissing }) })));
// Đường dẫn thư mục của hành động trong mẻ: lưu TẠI MÁY (cùng thư mục cache theo tài khoản), không lên server. Xem sheet/batch-local.cjs.
const batchLocal = require("./sheet/batch-local.cjs");
const batchLocalDisk = () => createDiskStore({ dir: webStoreDir(), fs, path });
const readBatchLocal = () => { const d = batchLocalDisk().read("batch-local"); return d && typeof d === "object" && !Array.isArray(d) ? d : {}; };
function saveBatchLocal(id, local) {
  const all = readBatchLocal(), clean = batchLocal.cleanLocal(local), cur = batchLocal.cleanLocal(all[String(id)]);
  for (const kind of Object.keys(clean)) cur[kind] = { ...(cur[kind] || {}), ...clean[kind] };
  for (const kind of Object.keys(cur)) { for (const k of Object.keys(cur[kind])) if (cur[kind][k] === "") delete cur[kind][k]; if (!Object.keys(cur[kind]).length) delete cur[kind]; }
  if (Object.keys(cur).length) all[String(id)] = cur; else delete all[String(id)];
  batchLocalDisk().write("batch-local", all);
}
// Mẻ trả cho giao diện: cài đặt hành động = phần từ server + đường dẫn từ máy này
function withLocal(b, all) { return b && typeof b === "object" ? { ...b, actions: batchLocal.joinSettings(b.actions, (all || {})[String(b.id)]) } : b; }

ipcMain.handle("batches:list", async () => { try { if (!webConfigured()) return { ok: false, error: "Chưa đăng nhập." }; const r = await webStore().listBatches(); if (r && Array.isArray(r.batches)) { let all = readBatchLocal(); if (!r.offline) { const pruned = batchLocal.pruneLocal(all, r.batches.map((b) => b.id)); if (Object.keys(pruned).length !== Object.keys(all).length) { all = pruned; try { batchLocalDisk().write("batch-local", all); } catch { /* không quan trọng */ } } } return { ...r, batches: r.batches.map((b) => withLocal(b, all)) }; } return r; } catch (err) { return cfgFail(err); } });
ipcMain.handle("batches:create", cfgCall(async ({ body }) => { const plan = batchLocal.planUpdate(body); const batch = await webStore().createBatch(batchBodyWithRender(plan.remoteBody)); if (plan.saveLocal && batch && batch.id) saveBatchLocal(batch.id, plan.saveLocal); return { batch: withLocal(batch, readBatchLocal()) }; }));
ipcMain.handle("batches:action-run", cfgCall(async ({ id, body }) => ({ batch: await webStore().reportBatchAction(Number(id), body) })));
// Đếm video ở một thư mục (đệ quy, giới hạn độ sâu và số file) để xác nhận render có ra video thật. Chỉ đọc, không sửa gì.
ipcMain.handle("batches:count-videos", async (e, { folder } = {}) => {
  try {
    const root = String(folder || "").trim();
    if (!root || !fs.existsSync(root) || !fs.statSync(root).isDirectory()) return { ok: false, error: "Thư mục không tồn tại" };
    let count = 0, newest = 0, seen = 0;
    const walk = (dir, depth) => {
      if (depth > 4 || seen > 20000) return;
      let list; try { list = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const d of list) {
        seen++;
        const p = path.join(dir, d.name);
        if (d.isDirectory()) walk(p, depth + 1);
        else if (/\.(mp4|mov|mkv|webm|avi)$/i.test(d.name)) { count++; try { newest = Math.max(newest, fs.statSync(p).mtimeMs); } catch { /* bỏ qua */ } }
      }
    };
    walk(root, 0);
    return { ok: true, count, newest };
  } catch (err) { return { ok: false, error: String((err && err.message) || err) }; }
});
ipcMain.handle("batches:schema", () => ({ ok: true, schema: batchRenderSchema() }));
ipcMain.handle("batches:update", cfgCall(async ({ id, body }) => {
  const plan = batchLocal.planUpdate(body);
  if (plan.saveLocal) saveBatchLocal(Number(id), plan.saveLocal);       // đường dẫn: chỉ ở máy này
  if (!plan.callServer) return { batch: null, localOnly: true };         // không còn gì để gửi server
  const batch = await webStore().updateBatch(Number(id), batchBodyWithRender(plan.remoteBody));
  return { batch: withLocal(batch, readBatchLocal()) };
}));
// Lưu nháp đường dẫn thư mục của một mẻ (gọi khi người dùng chọn thư mục): chỉ ghi file trên máy
ipcMain.handle("batches:save-local", async (e, { id, local } = {}) => { try { saveBatchLocal(Number(id), local); return { ok: true }; } catch (err) { return { ok: false, error: String(err?.message || err) }; } });
ipcMain.handle("batches:delete", cfgCall(async ({ id }) => { await webStore().deleteBatch(Number(id)); return {}; }));
ipcMain.handle("batches:add-channel", cfgCall(async ({ id, gpmProfileId, name }) => ({ batch: await webStore().addBatchChannel(Number(id), { gpmProfileId, name }) })));
ipcMain.handle("batches:remove-channel", cfgCall(async ({ id, gpmProfileId }) => ({ batch: await webStore().removeBatchChannel(Number(id), gpmProfileId) })));

// Proxy tải riêng của kênh: đọc (đầy đủ user/mật khẩu, để hiện cho chính người dùng trên máy này) / đặt / xóa.
// Trả proxy ĐANG được dùng để tải của kênh (riêng > GPM profile > web) kèm nguồn, để ô Proxy tải hiện đúng cái app sẽ dùng.
// Chỉ đi giữa tiến trình chính và giao diện trên máy này, không bao giờ lên web.
ipcMain.handle("dlproxy:get", async (e, { name, gpmProfileId, webProxy, videoSource } = {}) => {
  try {
    const own = downloadProxies.get(name);
    let gpm = "", gpmError = false;
    if (!own && gpmProfileId && videoSource !== "local") {
      try { gpm = String((await getProfileProxy(gpmProfileId)) || ""); } catch { gpmError = true; }
    }
    return { ok: true, ...initialProxyForForm({ own, gpm, web: webProxy, videoSource }), gpmError };
  } catch (err) { return { ok: false, error: String(err?.message || err) }; }
});
ipcMain.handle("dlproxy:set", (e, { name, proxy } = {}) => downloadProxies.set(name, proxy));
ipcMain.handle("dlproxy:clear", (e, { name } = {}) => downloadProxies.clear(name));
// Đổi tên kênh: dữ liệu cục bộ khoá theo TÊN phải chuyển theo tên mới, nếu không proxy/khóa AI/quota
// sẽ "biến mất" và lần tải sau có thể chạy bằng IP thật. Server đã đổi tên xong mới gọi hàm này.
function migrateChannelLocalData(oldName, newName) {
  const from = String(oldName ?? "").trim(), to = String(newName ?? "").trim();
  if (!from || !to || from === to) return { ok: true, warnings: [] };
  const warnings = [];
  try { const r = downloadProxies.rename(from, to); if (!r.ok) warnings.push("proxy tải: " + r.error); }
  catch (e) { warnings.push("proxy tải: " + String(e?.message || e)); }
  try { const r = channelKeys.rename(from, to); if (!r.ok) warnings.push("khóa AI: " + r.error); }
  catch (e) { warnings.push("khóa AI: " + String(e?.message || e)); }
  // Số liệu YouTube đã lưu của kênh (đọc từ .channel-stats.json trên máy).
  try {
    const rows = loadStatsCache(), next = [];
    let changed = false;
    for (const r of rows) {
      if (r && r.sheetName === to) { changed = true; continue; } // bản cũ trùng tên mới: bỏ
      if (r && r.sheetName === from) { next.push({ ...r, sheetName: to }); changed = true; }
      else next.push(r);
    }
    if (changed) saveStatsCache(next);
  } catch (e) { warnings.push("số liệu YouTube: " + String(e?.message || e)); }
  const root = String(loadSheetSettings().channelsRoot || "").trim();
  if (root) {
    const moveKey = (file, load, save, label) => {
      try {
        const data = load(file);
        if (!data || !Object.prototype.hasOwnProperty.call(data, from)) return;
        data[to] = data[from]; delete data[from];
        save(file, data);
      } catch (e) { warnings.push(label + ": " + String(e?.message || e)); }
    };
    moveKey(path.join(root, "runner-state.json"), loadState, saveState, "hạn mức hôm nay");
    moveKey(path.join(root, "resume-state.json"), loadResume, saveResume, "trạng thái tải/render");
    // Thư mục riêng của kênh (video đã tải/render, background, overlay...). Chỉ đổi khi tên mới chưa có
    // thư mục; đã có thì KHÔNG gộp để tránh trộn dữ liệu của hai kênh.
    try {
      const oldDir = path.join(root, from), newDir = path.join(root, to);
      if (oldDir !== newDir && fs.existsSync(oldDir)) {
        if (fs.existsSync(newDir)) warnings.push("Thư mục tên mới đã có sẵn nên không tự đổi tên thư mục kênh.");
        else fs.renameSync(oldDir, newDir);
      }
    } catch (e) { warnings.push("thư mục kênh: " + String(e?.message || e)); }
  }
  return { ok: true, warnings };
}
ipcMain.handle("channels:update", async (e, { id, body, oldName } = {}) => {
  try {
    if (!webConfigured()) return { ok: false, error: "Chưa đăng nhập." };
    const newName = body && typeof body.name === "string" ? body.name.trim() : "";
    if (newName && oldName && newName !== oldName && sheetRunner?.isRunning?.()) {
      return { ok: false, error: "Đang chạy một lượt — dừng lại rồi đổi tên kênh để tránh hỏng file đang tải/render." };
    }
    const channel = await webStore().updateChannelConfig(Number(id), body);
    const local = oldName && channel?.name && String(oldName) !== channel.name
      ? migrateChannelLocalData(oldName, channel.name)
      : null;
    return { ok: true, channel, local };
  } catch (err) {
    // 409: kênh vừa được sửa ở nơi khác hoặc trùng tên; kèm code để giao diện báo đúng.
    return { ok: false, status: err?.status || 0, code: err?.code || "", offline: !!err?.offline, error: String(err?.message || err) };
  }
});

// ===== Proxy của kênh lấy từ GPM profile =====
// Web chỉ giữ scheme://host:port (để tra hạn proxy). User/mật khẩu nằm trong GPM trên máy này và không bao giờ lên web.
// Danh sách profile (kèm proxy) được nhớ 30 giây để mỗi lượt đọc cấu hình không phải hỏi GPM từng kênh.
let gpmProxyCache = { at: 0, host: "", map: null };
async function gpmProxyMap() {
  const host = gpmHostOf(loadSheetSettings().gpmHost);
  const c = gpmProxyCache;
  if (c.map && c.host === host && Date.now() - c.at < 30_000) return c.map;
  const map = new Map((await listGpmProfilesFull(host)).map((p) => [p.id, p.rawProxy || ""]));
  gpmProxyCache = { at: Date.now(), host, map };
  return map;
}
const getProfileProxy = async (profileId) => (await gpmProxyMap()).get(String(profileId || "").trim()) || null;

// Gửi địa chỉ proxy của GPM profile lên web cho các kênh của máy này. GPM không chạy thì bỏ qua, không báo lỗi.
async function syncProxyAddrToWeb() {
  try {
    if (!webConfigured()) return { ok: false, error: "Chưa đăng nhập." };
    const map = await gpmProxyMap();
    const list = await webStore().listChannelConfigs();
    if (list.offline) return { ok: true, changed: 0, offline: true };
    // Proxy tải riêng của từng kênh (lưu trên máy) thắng proxy của GPM khi gửi địa chỉ lên web.
    const ownByName = new Map(list.channels.map((c) => [c.name, downloadProxies.get(c.name)]).filter(([, v]) => v));
    const plan = planProxySync(list.channels, map, ownByName);
    let changed = 0;
    for (const p of plan) {
      try { await webStore().updateChannelConfig(p.id, { proxy: p.proxy, version: p.version }); changed++; }
      catch (e) { if (e?.status !== 409) throw e; /* kênh vừa được sửa chỗ khác: lần đồng bộ sau sẽ làm lại */ }
    }
    return { ok: true, changed };
  } catch (err) { return { ok: false, error: String(err?.message || err) }; }
}
ipcMain.handle("channels:sync-proxy", () => syncProxyAddrToWeb());

// Ghi proxy đầy đủ (có user/mật khẩu) vào GPM profile của máy này; trả lại CHỈ địa chỉ scheme://host:port để gửi lên web.
ipcMain.handle("gpm:set-profile-proxy", async (e, { profileId, rawProxy } = {}) => {
  try {
    const pid = String(profileId || "").trim();
    if (!pid) return { ok: false, error: "Thiếu GPM Profile" };
    const addr = addrOfProxy(rawProxy);
    if (!addr) return { ok: false, error: "Proxy không đọc được (dạng ip:port:user:pass)" };
    await updateGpmProfileProxy(gpmHostOf(loadSheetSettings().gpmHost), pid, toGpmProxy(rawProxy));
    gpmProxyCache = { at: 0, host: "", map: null }; // lần đọc sau lấy bản mới
    return { ok: true, addr };
  } catch (err) { return { ok: false, error: String(err?.message || err) }; }
});

// Kiểm tra kết nối tới web: lấy cấu hình kênh của máy này.
ipcMain.handle("sheet:test-connection", async () => {
  try {
    if (!webConfigured()) return { success: false, error: "Chưa đăng nhập." };
    const channels = await webChannels();
    return { success: true, channelCount: channels.length, enabledCount: channels.filter((c) => c.enabled).length, tabs: channels.map((c) => c.sheetName), hasConfigTab: true };
  } catch (err) {
    return { success: false, error: String(err?.message || err) };
  }
});
ipcMain.handle("sheet:load-settings", async () => loadSheetSettings());
ipcMain.handle("sheet:save-settings", async (e, s) => {
  const before = loadSheetSettings();
  saveSheetSettings(s);
  // Chỉ nối lại khi cấu hình giám sát thật sự đổi: ô nhập tự lưu sau mỗi lần gõ, đổi các ô khác không được làm rớt kết nối.
  if (monitorSettingsKey(before) !== monitorSettingsKey(s)) monitorAgent?.reconfigure();
  return { success: true };
});
ipcMain.handle("account:get", () => {
  const u = sessionMgr.getUser();
  // expiresAt: "YYYY-MM-DD" | null (không giới hạn / admin); daysLeft: số ngày còn dùng được (tính cả ngày hạn) | null
  return { loggedIn: sessionMgr.isLoggedIn(), username: u?.username || "", displayName: u?.displayName || u?.username || "", role: u?.role || "", expiresAt: u?.expiresAt || null, daysLeft: Number.isFinite(u?.daysLeft) ? u.daysLeft : null, machineId: getMachineId() };
});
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
ipcMain.handle("permissions:get", () => {
  const appFeatures = sessionMgr.getAppFeatures();
  const enforced = appFeatures !== null;
  return { enforced, appFeatures: enforced ? appFeatures : [] };
});
ipcMain.handle("account:logout", async () => {
  // Người dùng đã xác nhận ở hộp "Xác nhận đăng xuất" theo style của app trong cửa sổ chính (confirmLogout) nên KHÔNG hỏi lại lần nữa:
  // trước đây hộp này bị hỏi hai lần (một hộp theo style, một hộp mặc định của hệ điều hành).
  try { taskTracker.abortAll(); monitorAgent.stop(); } catch { /* ignore */ }
  sessionMgr.logout();
  app.relaunch();
  app.quit();
  return { ok: true };
});
ipcMain.handle("monitor:get-status", async () => ({ ...(monitorAgent?.getStatus() || { state: "off", message: "Chưa bật" }), machineId: getMachineId() }));
ipcMain.handle("sheet:select-root", async () => {
  const r = await dialog.showOpenDialog({ properties: ["openDirectory"] });
  return r.canceled ? null : r.filePaths[0];
});
ipcMain.handle("sheet:start", async (e) => {
  const win = BrowserWindow.fromWebContents(e.sender);
  const s = loadSheetSettings();
  const runner = getSheetRunner(win);
  runner.stop();
  runner.start((s.pollSec || 300) * 1000);
  return { success: true };
});
ipcMain.handle("sheet:stop", async () => { if (sheetRunner) sheetRunner.stop(); return { success: true }; });
// Test render: xem thử 1 video/kênh. Dùng lại runner đang chạy nếu có (để chia chung cờ
// running, không giẫm lên lượt thật); chưa chạy thì dựng như sheet:run-now.
ipcMain.handle("sheet:test-render", async (e, sheetName) => {
  try {
    const win = BrowserWindow.fromWebContents(e.sender);
    const runner = getSheetRunner(win);
    await runner.testRenderNow(sheetName || undefined);
    return { success: true };
  } catch (err) {
    return { success: false, error: String(err?.message || err) };
  }
});
ipcMain.handle("sheet:run-now", async (e, sheetName) => {
  const win = BrowserWindow.fromWebContents(e.sender);
  const runner = getSheetRunner(win);
  await runner.runNow(sheetName || undefined);
  return { success: true };
});

// Danh sách video đã render nhưng chưa lên lịch — nguồn cho panel "Chờ đăng".
// Chỉ đọc Sheet + resume-state.json + sự tồn tại của file, không đụng gì.
ipcMain.handle("sheet:pending-uploads", async (e, sheetName) => {
  try {
    const s = loadSheetSettings();
    if (!webConfigured() || !s.channelsRoot || !s.gpmEnabled) {
      return { ok: true, channels: [] }; // chưa đăng nhập / GPM tắt -> không có gì để đăng
    }
    let channels = await webChannels();
    // KHÔNG lọc theo `enabled`: kênh đang tạm dừng vẫn có video đã render xong chờ đăng.
    // Ẩn chúng đi đúng là lỗi đang sửa (việc còn nợ mà không thấy ở đâu). Upload lại không
    // cần tải/render nên tạm dừng kênh không phải lý do để giấu.
    channels = channels.filter((c) => c.uploadEnabled !== false);
    if (sheetName) channels = channels.filter((c) => c.sheetName === sheetName);
    const resume = loadResume(path.join(s.channelsRoot, "resume-state.json"));
    const out = [];
    for (const ch of channels) {
      let rows = [];
      try {
        rows = await webUrls(ch.sheetName);
      } catch {
        continue; // tab hỏng không được làm mất danh sách các kênh còn lại
      }
      const videos = listPendingUploads({
        rows,
        resolveEntry: (url) => getEntry(resume, ch.sheetName, url),
        fileExists: (p) => { try { return fs.existsSync(p); } catch { return false; } },
      });
      if (videos.length) out.push({ sheetName: ch.sheetName, videos });
    }
    return { ok: true, channels: out };
  } catch (err) {
    return { ok: false, error: String(err?.message || err) };
  }
});

// Đăng lại thủ công: chỉ đẩy file đã render vào lại hàng đợi upload.
// Thử lại video lỗi của kênh (lỗi tải/render làm lại từ đầu; lỗi upload đăng lại). Không tự chạy lượt mới: người dùng bấm Chạy sau.
ipcMain.handle("sheet:retry-failed", async (e, { sheetName, urls } = {}) => {
  try {
    const win = BrowserWindow.fromWebContents(e.sender);
    return await getSheetRunner(win).retryFailed(String(sheetName || "").trim(), Array.isArray(urls) ? urls : undefined);
  } catch (err) {
    return { ok: false, reset: 0, uploads: 0, skipped: [], error: String(err?.message || err) };
  }
});
ipcMain.handle("sheet:retry-upload", async (e, { sheetName, urls } = {}) => {
  try {
    const win = BrowserWindow.fromWebContents(e.sender);
    const runner = getSheetRunner(win);
    return await runner.retryUploads(String(sheetName || "").trim(), urls);
  } catch (err) {
    return { ok: false, queued: 0, skipped: [], error: String(err?.message || err) };
  }
});


registerComposerIpc({ ipcMain, app, BrowserWindow }); // Giai đoạn 2A — tab Composer: 9 kênh composer:* (sheet/composer-ipc.js)
ipcMain.handle("yt:list-channels", async () => {
  try { return await listStatsChannels(); }
  catch (err) { return { ok: false, error: String(err?.message || err) }; }
});

ipcMain.handle("yt:refresh-stats", async () => {
  try { return await refreshChannelStats(); }
  catch (err) { return { ok: false, error: String(err?.message || err) }; }
});

ipcMain.handle("yt:fetch-source-urls", async (e, { sheetName, sortBy } = {}) => {
  try { return await fetchSourceUrlsFor((sheetName || "").trim(), sortBy === "newest" ? "newest" : "views"); }
  catch (err) { return { ok: false, error: String(err?.message || err) }; }
});

ipcMain.handle("gpm:test", async (e, { gpmHost } = {}) => {
  try {
    const host = (gpmHost || "").trim() || "127.0.0.1:19995";
    const profiles = await testGpmConnection(host);
    return { ok: true, profiles, apiVersion: getGpmApiVersion(host) };
  } catch (err) {
    return { ok: false, error: String(err?.message || err) };
  }
});

ipcMain.handle("gpm:list-channels", async () => {
  try {
    const st = loadSheetSettings();
    if (!webConfigured()) return { ok: false, error: "Chưa đăng nhập." };
    const channels = await webChannels();
    // Quota hôm nay: đọc runner-state.json để card hiện "3/8". computeRemaining tự
    // coi quota là 0 khi lastRunDate khác hôm nay, nên không cần reset thủ công.
    const store = webStore();
    const today = todayStr(new Date());
    // Nạp danh sách video của từng kênh (server, hoặc bản sao trên đĩa khi mất mạng) rồi mới đếm; chưa nạp thì renderedToday luôn là 0.
    await Promise.all(channels.map((c) => store.readChannelUrls(c.sheetName).catch(() => null)));
    return {
      ok: true,
      channels: channels.map((c) => {
        const perDay = parseInt(c.videosPerDay, 10) || 0;
        return {
          sheetName: c.sheetName,
          gpmProfileId: c.gpmProfileId || "",
          videosPerDay: perDay,
          enabled: !!c.enabled,
          // Đếm từ danh sách video của kênh (server / bản sao khi mất mạng). Chưa nạp được danh sách thì coi như 0.
          countToday: (() => { try { return store.renderedToday(c.sheetName, today); } catch { return 0; } })(),
        };
      }),
    };
  } catch (err) {
    return { ok: false, error: String(err?.message || err) };
  }
});

ipcMain.handle("gpm:test-telegram", async (e, { token, chatId, topicId } = {}) => {
  try {
    const r = await sendTelegram((token || "").trim(), (chatId || "").trim(),
      "✅ VidMaster: test thông báo Telegram thành công.", { threadId: topicId });
    return r.ok ? { ok: true } : { ok: false, error: r.error || "gửi thất bại" };
  } catch (err) {
    return { ok: false, error: String(err?.message || err) };
  }
});

ipcMain.handle("gpm:connect", async (e, { gpmHost, profileId } = {}) => {
  try {
    const host = (gpmHost || "").trim() || "127.0.0.1:19995";
    const pid = (profileId || "").trim();
    if (!pid) return { ok: false, error: "Kênh chưa có GPM Profile ID." };
    await connectAndOpenStudio(host, pid);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: String(err?.message || err) };
  }
});

ipcMain.handle("gpm:list-groups", async (e, { gpmHost } = {}) => {
  try {
    const host = (gpmHost || "").trim() || "127.0.0.1:19995";
    const groups = await listGpmGroups(host);
    return { ok: true, groups };
  } catch (err) {
    return { ok: false, error: String(err?.message || err) };
  }
});

ipcMain.handle("gpm:list-profiles-full", async (e, { gpmHost } = {}) => {
  try {
    const host = (gpmHost || "").trim() || "127.0.0.1:19995";
    const profiles = (await listGpmProfilesFull(host)).map(({ rawProxy, ...p }) => ({ ...p, proxyMasked: maskProxy(rawProxy), hasProxy: !!rawProxy }));
    const groups = await listGpmGroups(host);
    return { ok: true, profiles, groups };
  } catch (err) {
    return { ok: false, error: String(err?.message || err) };
  }
});
// Proxy ĐẦY ĐỦ (có user/mật khẩu) của một GPM profile, chỉ trả cho giao diện trên máy này khi người dùng
// chọn profile trong form Proxy tải. Không đi lên web, không nằm trong danh sách profile (danh sách chỉ có địa chỉ).
ipcMain.handle("gpm:get-profile-proxy", async (e, { profileId } = {}) => {
  try {
    const pid = String(profileId || "").trim();
    if (!pid) return { ok: false, error: "Thiếu GPM Profile" };
    const raw = await getProfileProxy(pid);
    return { ok: true, proxy: String(raw || "") };
  } catch (err) {
    return { ok: false, error: String(err?.message || err) };
  }
});

// ============================================================================
// YouTube Automation IPC Handlers (Auto Login, Auto Thumb, Auto Schedule)
// ============================================================================

// ============================================================================
// TỰ ĐỘNG HOÁ: chạy trên các profile GPM do người dùng chọn (danh sách lấy từ GPM local).
// Log đẩy về renderer qua "automation:log". Luồng Google Sheet (tạo profile, gán proxy, tạo channel)
// nằm ở tab Theo dõi Sheet, dùng chung cấu hình Sheet ở đó.
// ============================================================================
const gpmHostOf = (h) => (h || "").trim() || "127.0.0.1:19995";

// Chặn chạy chồng: hai tác vụ cùng mở/đóng profile GPM sẽ đá nhau; và Theo dõi Sheet đang chạy
// thì đóng profile của nó giữa chừng upload.
let automationBusy = null;
// Mẻ của máy này (bản đã lưu trên đĩa nếu mất mạng). Dùng để gắn tên mẻ vào tác vụ: web hiện "Lên lịch đăng · Mẻ A".
// Lỗi ở đây không bao giờ được làm hỏng tác vụ thật: không biết mẻ thì dùng nhãn thường.
async function batchLabelFor(key, profiles) {
  const base = taskLabel(key);
  try {
    if (!webConfigured() || !Array.isArray(profiles) || !profiles.length) return { label: base, batches: [] };
    const r = await webStore().listBatches();
    const hit = batchesOfProfiles(r.batches, profiles);
    return { label: batchTaskLabel(base, hit), batches: hit };
  } catch { return { label: base, batches: [] }; }
}
function guardedHandler(channel, run) {
  ipcMain.handle(channel, async (e, opts = {}) => {
    try {
      if (automationBusy) return { success: false, error: `Đang chạy "${automationBusy}" — đợi xong hoặc bấm Dừng rồi chạy lại` };
      if (sheetRunner?.isRunning?.()) return { success: false, error: "Theo dõi Sheet đang chạy một lượt — đợi xong rồi chạy lại để tránh đóng nhầm profile đang upload" };
      const win = BrowserWindow.fromWebContents(e.sender);
      // Ghi file cả log tự động hoá, TRỪ tác vụ dùng tài khoản/mật khẩu (đăng nhập, tạo channel — UNTRACKED_TASKS).
      const toFile = isTrackedTask(channel);
      const onLog = (msg) => {
        if (toFile) { try { fileLog().write(msg, channel.replace(/^automation:/, "")); } catch { /* ignore */ } }
        if (win && !win.isDestroyed()) win.webContents.send("automation:log", { task: channel, msg });
      };
      automationBusy = channel;
      resetCancel(); // mỗi lượt bắt đầu với cờ dừng sạch
      // Theo dõi cho web giám sát. Mọi lỗi của phần theo dõi bị nuốt, không bao giờ ảnh hưởng tới việc chạy thật.
      // Đăng nhập kênh, tạo channel, tự động hóa theo Sheet làm TRỰC TIẾP trong app và KHÔNG báo lên web
      // (chúng dùng tài khoản/mật khẩu). Xem UNTRACKED_TASKS trong sheet/task-monitor.js.
      const tracked = isTrackedTask(channel);
      const taskLbl = tracked ? await batchLabelFor(channel, opts.profiles) : null;
      const taskId = tracked ? taskTracker.start(channel, { total: Array.isArray(opts.profiles) ? opts.profiles.length : null, label: taskLbl.label }) : null;
      const userOnResult = opts.onResult;
      const onResult = tracked
        ? async (p, r) => {
            try { monitorAgent?.onTaskChannelResult(taskId, channelResultEvent(channel, p, r)); taskTracker.progress(taskId, { channel: p?.name }); } catch { /* ignore */ }
            return userOnResult?.(p, r);
          }
        : userOnResult;
      let result, stopped = false;
      try {
        result = await run({ ...opts, onLog, onResult });
        return result;
      } catch (err) {
        result = { success: false, error: String(err?.message || err) };
        return result;
      } finally {
        try { stopped = isCancelled(); } catch { /* ignore */ }
        if (taskId) taskTracker.finish(taskId, result, { stopped });
      }
    } catch (err) {
      return { success: false, error: String(err?.message || err) };
    } finally {
      automationBusy = null;
    }
  });
}

const needProfiles = (o) => {
  if (!Array.isArray(o.profiles) || !o.profiles.length) throw new Error("Chưa chọn profile nào");
  // label = tên + đuôi ID khi tên trùng (do giao diện tính) — chỉ để hiển thị trong log, KHÔNG dùng để ghép.
  return o.profiles.map((p) => ({ id: String(p.id), name: String(p.name ?? ""), label: String(p.label || p.name || "") }));
};

// Cờ "Kênh BKT" của từng profile, tra theo PROFILE ID trong cột "GPM Profile ID" của Sheet (không theo tên).
// Không đọc được Sheet (chưa cấu hình, mất mạng...) thì coi mọi kênh là kênh thường và báo ra log, không chặn việc chạy.
async function monetizedFlags(o, host) {
  try {
    const channels = await webChannels();
    const map = new Map();
    for (const c of channels) if (c.gpmProfileId) map.set(c.gpmProfileId, !!c.monetized);
    return { map, note: "" };
  } catch (e) {
    return { map: new Map(), note: `không đọc được cờ "Kênh BKT" từ web (${String(e?.message || e).split("\n")[0]}) — mọi kênh được coi là kênh thường` };
  }
}

// Gắn cờ BKT vào các profile sắp chạy và ghi rõ kênh nào được chạy theo quy trình BKT.
async function withMonetized(o, host, list) {
  const { map, note } = await monetizedFlags(o, host);
  if (note) o.onLog(`⚠️ ${note}`);
  const out = list.map((p) => ({ ...p, monetized: map.get(p.id) === true }));
  const bkt = out.filter((p) => p.monetized).map((p) => p.label || p.name);
  if (bkt.length) o.onLog(`💰 Chạy theo quy trình kênh BKT: ${bkt.join(", ")}`);
  return out;
}

// Số profile GPM theo từng tên. Tên trùng thì ghép theo tên sẽ nhầm profile nên phải biết để chặn.
async function gpmNameCounts(host) {
  return countNames(await listGpmProfilesFull(host));
}

function logAttachSkips(o, r) {
  for (const n of r.missing) o.onLog(`[${n}] ⏭ bỏ qua: không có dòng nào trong Excel khớp (cột A: Profile ID hoặc tên profile)`);
  for (const n of r.ambiguous) o.onLog(`[${n}] ⏭ bỏ qua: Excel có nhiều dòng cùng khoá ở cột A`);
  for (const n of r.duplicated) o.onLog(`[${n}] ⏭ bỏ qua: tên profile trùng với profile khác trong GPM — hãy ghi Profile ID vào cột A để không bị nhầm`);
}

// --- Chạy trên profile GPM đã chọn ---
guardedHandler("automation:login", async (o) => {
  const profiles = needProfiles(o);
  const host = gpmHostOf(o.gpmHost);
  if (!o.accountsFile || !fs.existsSync(o.accountsFile)) throw new Error("Chưa chọn file Excel tài khoản (hoặc file không tồn tại)");
  const r = attachProfileData(profiles, readLoginAccounts(o.accountsFile), await gpmNameCounts(host));
  logAttachSkips(o, r);
  if (!r.matched.length) throw new Error("Không profile nào khớp với file Excel (cột A: Profile ID hoặc tên profile)");
  return runLogin({ ...o, gpmHost: host, profiles: r.matched.map((p) => ({ id: p.id, name: p.name, label: p.label, account: p.data })) });
});

// Đổi thumbnail: thư mục riêng của từng profile ghép theo Profile ID (o.thumbFolders = { [id]: thư mục }),
// profile nào không có thư mục riêng thì dùng thư mục chung (o.thumbFolder).
guardedHandler("automation:change-thumb", async (o) => {
  const profiles = needProfiles(o);
  const run = resolveThumbRun({ profiles, folders: o.thumbFolders, defaultFolder: o.thumbFolder, numVideos: o.numVideos });
  if (run.error) throw new Error(run.error);
  for (const x of run.skipped) o.onLog(`[${x.name}] ⏭ bỏ qua: ${x.reason}`);
  if (!run.profiles.length) throw new Error("Không có profile nào chạy được — xem các dòng bỏ qua ở trên");
  const host = gpmHostOf(o.gpmHost);
  return runChangeThumb({ ...o, gpmHost: host, profiles: await withMonetized(o, host, run.profiles) });
});

// Lên lịch: không dùng Excel. Giờ đăng, số ngày, ngày bắt đầu nhập chung cho mọi profile đã chọn.
guardedHandler("automation:schedule", async (o) => {
  const run = resolveScheduleRun({ profiles: needProfiles(o), postTimes: o.postTimes, numDays: o.numDays, startDate: o.startDate });
  if (run.error) throw new Error(run.error);
  const host = gpmHostOf(o.gpmHost);
  return runSchedule({ ...o, ...run.options, gpmHost: host, profiles: await withMonetized(o, host, run.profiles) });
});

guardedHandler("automation:distribute", async (o) => {
  if (!o.videoFolder || !fs.existsSync(o.videoFolder)) throw new Error("Chưa chọn thư mục video (hoặc thư mục không tồn tại)");
  if (!String(o.postTimes || "").trim()) throw new Error("Chưa nhập giờ đăng");
  const host = gpmHostOf(o.gpmHost);
  return runDistribute({ ...o, gpmHost: host, profiles: await withMonetized(o, host, needProfiles(o)) });
});

guardedHandler("automation:proxy-check", (o) => runProxyCheck({ ...o, gpmHost: gpmHostOf(o.gpmHost), profiles: needProfiles(o) }));

guardedHandler("automation:create-channel", async (o) => {
  const profiles = needProfiles(o);
  const host = gpmHostOf(o.gpmHost);
  if (!o.planFile || !fs.existsSync(o.planFile)) throw new Error("Chưa chọn file Excel tạo channel (hoặc file không tồn tại)");
  const counts = await gpmNameCounts(host);
  const r = attachProfileData(profiles, readChannelPlans(o.planFile), counts);
  logAttachSkips(o, r);
  if (!r.matched.length) throw new Error("Không profile nào khớp với file Excel (cột A: Profile ID hoặc tên profile)");
  // File tài khoản (tuỳ chọn) cũng ghép theo Profile ID trước, tên sau, và chặn khi tên trùng.
  let accounts = new Map();
  if (o.accountsFile && fs.existsSync(o.accountsFile)) {
    const a = attachProfileData(r.matched, readLoginAccounts(o.accountsFile), counts);
    accounts = new Map(a.matched.map((p) => [p.id, p.data]));
  }
  return runCreateChannel({
    ...o, gpmHost: host,
    profiles: r.matched.map((p) => ({
      id: p.id, name: p.name, label: p.label, account: accounts.get(p.id) || null,
      plan: { title: p.data.title, description: p.data.description, videoDescription: p.data.videoDescription, tags: p.data.tags, handle: p.data.handle },
    })),
  });
});

// Đổi GA (Google Account): chuyển kênh YouTube sang account khác.
guardedHandler("automation:change-ga", async (o) => {
  const { runChangeGA } = await import("./sheet/change-ga.js");
  const { readChangeGAPlans } = await import("./sheet/excel-import.js");
  const profiles = needProfiles(o);
  const host = gpmHostOf(o.gpmHost);
  if (!o.planFile || !fs.existsSync(o.planFile)) throw new Error("Chưa chọn file Excel đổi GA (hoặc file không tồn tại)");
  const counts = await gpmNameCounts(host);
  const r = attachProfileData(profiles, readChangeGAPlans(o.planFile), counts);
  logAttachSkips(o, r);
  if (!r.matched.length) throw new Error("Không profile nào khớp với file Excel (cột A: Profile ID hoặc tên profile)");
  // File tài khoản (tuỳ chọn) để đăng nhập trước nếu cần.
  let accounts = new Map();
  if (o.accountsFile && fs.existsSync(o.accountsFile)) {
    const a = attachProfileData(r.matched, readLoginAccounts(o.accountsFile), counts);
    accounts = new Map(a.matched.map((p) => [p.id, p.data]));
  }
  return runChangeGA({
    ...o, gpmHost: host,
    manualTimeout: (o.manualTimeout || 300) * 1000, // convert từ giây sang ms
    profiles: r.matched.map((p) => ({
      id: p.id, name: p.name, label: p.label, account: accounts.get(p.id) || null,
      plan: { channelId: p.data.channelId, targetEmail: p.data.targetEmail, targetName: p.data.targetName },
    })),
  });
});

// Xem trước kế hoạch rải video (không mở trình duyệt, không đăng gì).
ipcMain.handle("automation:distribute-preview", async (e, o = {}) => {
  try {
    const profiles = needProfiles(o);
    if (!o.videoFolder || !fs.existsSync(o.videoFolder)) throw new Error("Chưa chọn thư mục video (hoặc thư mục không tồn tại)");
    if (!String(o.postTimes || "").trim()) throw new Error("Chưa nhập giờ đăng");
    const plan = buildPlan({ ...o, profiles, videos: listVideos(o.videoFolder), startDate: new Date() });
    return { success: true, plan: {
      leftover: plan.leftover.length,
      channels: plan.channels.map((c) => ({ name: c.name, items: c.items.map((i) => ({ title: i.title, hasThumb: !!i.thumbnailPath, scheduleISO: i.scheduleISO })) })),
    } };
  } catch (err) { return { success: false, error: String(err?.message || err) }; }
});

// Xem trước các chức năng chạy theo Excel (không mở trình duyệt, không ghi gì).
ipcMain.handle("automation:preview-excel", async (e, o = {}) => {
  try {
    const profiles = needProfiles(o);
    const file = o.kind === "login" ? o.accountsFile : o.planFile;
    if (!file || !fs.existsSync(file)) throw new Error("Chưa chọn file Excel (hoặc file không tồn tại)");
    let items;
    if (o.kind === "login") {
      items = readLoginAccounts(file);
    } else if (o.kind === "changega") {
      const { readChangeGAPlans } = await import("./sheet/excel-import.js");
      items = readChangeGAPlans(file);
    } else {
      items = readChannelPlans(file);
    }
    const r = attachProfileData(profiles, items, await gpmNameCounts(gpmHostOf(o.gpmHost)));
    return {
      success: true, total: items.length,
      ready: r.matched.map((p) => `${p.label}${p.by === "id" ? " (khớp theo Profile ID)" : ""}`),
      missing: r.missing, ambiguous: r.ambiguous, duplicated: r.duplicated,
    };
  } catch (err) { return { success: false, error: String(err?.message || err) }; }
});

// Xem trước đổi thumbnail / lên lịch (không mở trình duyệt, không ghi gì).
ipcMain.handle("automation:preview-run", async (e, o = {}) => {
  try {
    const profiles = needProfiles(o);
    const { map: bktMap, note: bktNote } = await monetizedFlags(o, gpmHostOf(o.gpmHost));
    const bktSet = new Set([...bktMap].filter(([, v]) => v).map(([k]) => k));
    if (o.kind === "thumb") {
      const run = resolveThumbRun({ profiles, folders: o.thumbFolders, defaultFolder: o.thumbFolder, numVideos: o.numVideos });
      if (run.error) throw new Error(run.error);
      return {
        success: true, kind: "thumb", skipped: run.skipped,
        ready: run.profiles.map((p) => ({ name: p.label, folder: p.thumbFolder, images: p.imageCount, numVideos: p.numVideos, own: p.ownFolder, bkt: bktSet.has(p.id) })),
      };
    }
    if (o.kind === "schedule") {
      const run = resolveScheduleRun({ profiles, postTimes: o.postTimes, numDays: o.numDays, startDate: o.startDate });
      if (run.error) throw new Error(run.error);
      return { success: true, kind: "schedule", profiles: run.profiles.map((p) => p.label), bkt: run.profiles.filter((p) => bktSet.has(p.id)).map((p) => p.label), days: run.days, times: run.studioTimes, videosPerProfile: run.videosPerProfile };
    }
    throw new Error("Loại xem trước không hợp lệ");
  } catch (err) { return { success: false, error: String(err?.message || err) }; }
});

// Tạo profile và đăng nhập kênh làm TRỰC TIẾP trong app (tab Tự động hóa, bằng file Excel): tài khoản và mật khẩu không bao giờ lên web.

// Lưu file Excel mẫu: hộp thoại "Lưu thành", rồi ghi file. Windows tự hỏi nếu ghi đè file có sẵn.
ipcMain.handle("excel-sample:save", async (e, { kind, direct } = {}) => {
  try {
    if (!SAMPLE_FILES[kind]) throw new Error(`Không có file mẫu loại "${kind}"`);
    const isTxt = /\.txt$/i.test(SAMPLE_FILES[kind]);
    const win = BrowserWindow.fromWebContents(e.sender);
    // direct: lưu thẳng vào thư mục Downloads (không hỏi gì), tên không đè file cũ, rồi mở thư mục chứa file.
    const r = direct
      ? { canceled: false, filePath: uniquePath(app.getPath("downloads"), SAMPLE_FILES[kind]) }
      : await dialog.showSaveDialog(win, {
        title: "Lưu file mẫu",
        defaultPath: path.join(app.getPath("documents"), SAMPLE_FILES[kind]),
        filters: isTxt ? [{ name: "Văn bản", extensions: ["txt"] }] : [{ name: "Excel", extensions: ["xlsx"] }],
      });
    if (r.canceled || !r.filePath) return { success: true, canceled: true };
    // Mẫu đầy đủ ⚙config là file có sẵn trong docs/sheet-mau (59 cột, màu theo mode, tab hướng dẫn).
    const fullSheetSource = path.join(getAppPath(), "docs", "sheet-mau", "Vid-Master-Template-3.xlsx");
    const outPath = await writeSample(kind, r.filePath, { fullSheetSource });
    if (direct) { try { shell.showItemInFolder(outPath); } catch { /* không mở được thư mục thì thôi, file đã lưu */ } }
    return { success: true, path: outPath };
  } catch (err) { return { success: false, error: String(err?.message || err) }; }
});

ipcMain.handle("automation:stop", () => { stopAutomation(); return { ok: true }; });

// ============================================================================
// TREND RESEARCH - Nghiên cứu video tiềm năng
// ============================================================================

// Helper để lấy GPM host cho trend research. Dùng cùng nguồn với các handler khác.
function getTrendGpmHost() {
  return gpmHostOf(loadSheetSettings().gpmHost);
}

// Đếm hạn mức YouTube API (ước tính theo lệnh app đã gửi), lưu cùng thư mục dữ liệu trend, không chứa key gốc.
const ytQuota = createQuotaTracker({
  io: {
    read: () => { try { return JSON.parse(fs.readFileSync(trendStore.quotaFilePath(), "utf8")); } catch { return {}; } },
    write: (d) => fs.writeFileSync(trendStore.quotaFilePath(), JSON.stringify(d, null, 2)),
  },
});
trendApi.setQuotaTracker(ytQuota);

ipcMain.handle("trend:quota", (event, { profileId } = {}) => {
  const p = trendStore.getProfile(profileId);
  if (!p || !p.apiKey) return { ok: true, hasKey: false };
  const st = ytQuota.status(p.apiKey);
  return { ok: true, hasKey: true, ...st, level: quotaLevel(st) };
});

ipcMain.handle("trend:watch-add", async (event, { profileId, input } = {}) => addWatchChannel(profileId, input));
ipcMain.handle("trend:watch-remove", (event, { profileId, channelId } = {}) => removeWatchChannel(profileId, channelId));
ipcMain.handle("trend:watch-check", async (event, { profileId, channelId } = {}) => checkWatchChannels(profileId, { onlyChannelId: channelId || null, log: (m) => console.log("[trend:watch]", m) }));

ipcMain.handle("trend:list-profiles", () => {
  // Trả về profiles với apiKey thay bằng hasApiKey (không gửi key thật xuống renderer)
  // Cũng bỏ seenHotIds (privacy/size) nhưng giữ hotCount
  trendStore.ensureDefaultRulesForAll(); // profile tạo từ trước khi có tính năng rule: gắn bộ rule mặc định một lần
  return trendStore.loadProfiles().map(trendStore.toPublicProfile);
});

ipcMain.handle("trend:add-profile", (event, profile) => {
  const created = trendStore.addProfile(profile);
  trendStore.ensureDefaultRules(created.id);
  return trendStore.toPublicProfile(trendStore.getProfile(created.id));
});

ipcMain.handle("trend:update-profile", (event, { id, updates }) => {
  // Nếu apiKey là empty/undefined, không cập nhật (giữ key cũ)
  const { apiKey, ...rest } = updates;
  const safeUpdates = apiKey ? { ...rest, apiKey } : rest;
  const updated = trendStore.updateProfile(id, safeUpdates);
  // updateProfile returns null for unknown id; toPublicProfile(null) returns null
  return trendStore.toPublicProfile(updated);
});

ipcMain.handle("trend:delete-profile", (event, id) => {
  trendStore.deleteProfile(id);
  return { ok: true };
});

ipcMain.handle("trend:clear-hot", (event, { profileId }) => {
  // Validate profileId is a non-empty string
  if (typeof profileId !== "string" || !profileId.trim()) {
    return { ok: false, error: "profileId phải là chuỗi không rỗng" };
  }
  // Check profile exists
  const profile = trendStore.getProfile(profileId);
  if (!profile) {
    return { ok: false, error: "Profile không tồn tại" };
  }
  trendStore.clearHotCount(profileId);
  return { ok: true };
});

ipcMain.handle("trend:test-api-key", async (event, apiKey) => {
  return await trendApi.testApiKey(apiKey);
});

ipcMain.handle("trend:run-scan", async (event, profileId) => {
  const gpmHost = getTrendGpmHost();
  return await runScan(profileId, {
    gpmHost,
    log: (msg) => {
      console.log(`[Trend] ${msg}`);
      event.sender.send("trend:progress", { message: msg });
    },
    onProgress: (p) => event.sender.send("trend:progress", p),
  });
});

ipcMain.handle("trend:get-dashboard", (event, { profileId, filters }) => {
  return getDashboardData(profileId, filters);
});

ipcMain.handle("trend:search", async (event, { profileId, keyword, options }) => {
  return await searchByKeyword(profileId, keyword, options);
});

ipcMain.handle("trend:related", async (event, { profileId, videoUrl, options }) => {
  // Tìm video liên quan từ 1 video gốc (đối thủ)
  const trendApi = await import("./sheet/trend-api.js");
  const videoId = trendApi.extractVideoId(videoUrl);
  if (!videoId) throw new Error("Link YouTube không hợp lệ. Hỗ trợ: youtube.com/watch?v=..., youtu.be/..., youtube.com/shorts/...");
  const profile = trendStore.getProfile(profileId);
  if (!profile || !profile.apiKey) throw new Error("Profile không có API key");
  return await trendApi.getRelatedVideos(profile.apiKey, videoId, options);
});

// Gom video từ cột gợi ý bên phải trong lúc train/quét (đếm số lần thấy), rồi lưu một lượt khi xong
function newSuggestedCollector() {
  const m = new Map();
  return {
    add: (list) => { for (const v of list || []) if (v && v.videoId) m.set(v.videoId, { videoId: v.videoId, seenCount: ((m.get(v.videoId) || {}).seenCount || 0) + 1 }); },
    list: () => [...m.values()],
  };
}

// Train kênh trắng: xem video theo từ khóa để YouTube gợi ý
ipcMain.handle("trend:train", async (event, { profileId, gpmProfileId, keywords, videosPerKeyword }) => {
  const { trainProfile } = await import("./sheet/trend-train.js");
  const { saveRecommendedVideos } = await import("./sheet/trend-research.js");
  const send = (data) => mainWindow?.webContents?.send("trend:train-progress", data);
  const col = newSuggestedCollector();
  const r = await trainProfile({ gpmProfileId, gpmHost: getTrendGpmHost(), keywords, videosPerKeyword, onProgress: send, onSuggested: col.add });
  const sug = col.list();
  if (profileId && sug.length) {
    try {
      send({ step: "save", message: "Đang lưu " + sug.length + " video từ cột gợi ý..." });
      const saved = await saveRecommendedVideos(profileId, sug, { source: "suggested" });
      return { ...r, suggestedFound: sug.length, suggestedSaved: saved.saved };
    } catch (e) { return { ...r, suggestedFound: sug.length, suggestedSaved: 0, saveError: e.message }; }
  }
  return { ...r, suggestedFound: sug.length, suggestedSaved: 0 };
});

// Quét sâu trang chủ của kênh trắng, lưu video kèm số liệu
ipcMain.handle("trend:homepage", async (event, { profileId, rounds } = {}) => {
  const profile = trendStore.getProfile(profileId);
  if (!profile) throw new Error("Profile không tồn tại");
  if (!profile.gpmProfileId) throw new Error("Profile chưa chọn GPM profile");
  const { getHomepageVideos } = await import("./sheet/trend-train.js");
  const { saveRecommendedVideos } = await import("./sheet/trend-research.js");
  const send = (data) => mainWindow?.webContents?.send("trend:train-progress", data);
  const col = newSuggestedCollector();
  const r = await getHomepageVideos({ gpmProfileId: profile.gpmProfileId, gpmHost: getTrendGpmHost(), rounds: Math.min(Math.max(parseInt(rounds, 10) || 4, 1), 10), onProgress: send, onSuggested: col.add });
  if (!r.ok) return r;
  send({ step: "save", message: "Đang lấy view/sub và mức thường ngày của kênh cho " + r.videos.length + " video..." });
  const home = await saveRecommendedVideos(profileId, r.videos, { source: "homepage" });
  let sugSaved = 0;
  const sug = col.list();
  if (sug.length) { try { sugSaved = (await saveRecommendedVideos(profileId, sug, { source: "suggested" })).saved; } catch { /* trang chủ đã lưu rồi, phần gợi ý lỗi thì bỏ */ } }
  trendStore.updateProfile(profileId, { lastScanAt: new Date().toISOString() });
  return { ok: true, found: r.videos.length, saved: home.saved, withBaseline: home.withBaseline, suggestedSaved: sugSaved };
});

// Rule bắt trend sớm của profile (chuẩn hóa ở main, giao diện không tự ghi thẳng vào kho)
ipcMain.handle("trend:set-rules", async (event, { profileId, rules } = {}) => {
  const { saveRules } = await import("./sheet/trend-research.js");
  return saveRules(profileId, rules);
});

// Làm mới số liệu video đã lưu (view/sub/mức thường ngày) để có tốc độ tăng view và sửa số liệu thiếu
ipcMain.handle("trend:refresh", async (event, { profileId, maxAgeDays } = {}) => {
  const { refreshStoredVideos } = await import("./sheet/trend-research.js");
  const days = Math.min(Math.max(parseInt(maxAgeDays, 10) || 30, 1), 365);
  return await refreshStoredVideos(profileId, { maxAgeDays: days, log: (m) => console.log("[trend:refresh]", m) });
});

// Mở 1 video bằng đúng GPM profile của kênh trắng
ipcMain.handle("trend:open-video", async (event, { profileId, videoId } = {}) => {
  const profile = trendStore.getProfile(profileId);
  if (!profile) throw new Error("Profile không tồn tại");
  const { openVideoInProfile } = await import("./sheet/trend-train.js");
  return await openVideoInProfile({ gpmProfileId: profile.gpmProfileId, gpmHost: getTrendGpmHost(), videoId });
});

// ============================================================================
// ==================== Video đối thủ (competitor) IPC ========================
// ============================================================================

/** Gửi sự kiện competitor:progress tới tất cả cửa sổ đang mở. */
function sendCompetitorProgress(payload) {
  try {
    for (const w of BrowserWindow.getAllWindows()) {
      if (!w.isDestroyed()) w.webContents.send("competitor:progress", payload);
    }
  } catch (err) {
    console.error("[competitor:progress] gửi sự kiện lỗi:", err && err.message);
  }
}

/** Ép về số nguyên hợp lệ; sai kiểu thì trả về fallback. */
function competitorInt(v, fallback, { min = -Infinity, max = Infinity } = {}) {
  const n = parseInt(v, 10);
  if (!Number.isFinite(n)) return fallback;
  if (n < min) return min;
  if (n > max) return max;
  return n;
}

/** Chuẩn hoá settings từ renderer: clamp các trường về khoảng hợp lệ (spec §5.1). */
function clampCompetitorSettings(raw) {
  const s = raw && typeof raw === "object" ? raw : {};
  const dl = s.download && typeof s.download === "object" ? s.download : {};
  return {
    ...(typeof s.apiKey === "string" ? { apiKey: s.apiKey } : {}),
    recentDays: competitorInt(s.recentDays, 30, { min: 1, max: 365 }),
    maxVideos: competitorInt(s.maxVideos, 20, { min: 1, max: 100 }),
    minViews: Math.max(0, competitorInt(s.minViews, 1000, { min: 0 })),
    minOutlier: Number.isFinite(Number(s.minOutlier)) ? Math.max(0, Number(s.minOutlier)) : 1.5,
    minEngagementRate: (() => {
      const n = Number(s.minEngagementRate);
      if (!Number.isFinite(n)) return 0.01;
      return Math.min(1, Math.max(0, n));
    })(),
    download: {
      folder: typeof dl.folder === "string" ? dl.folder : "",
      video: dl.video !== false,
      thumbnail: dl.thumbnail !== false,
      description: dl.description !== false,
      transcript: dl.transcript !== false,
      audio: dl.audio !== false,
      concurrency: competitorInt(dl.concurrency, 1, { min: 1, max: 2 }),
    },
  };
}

/** Dựng paths cho downloadCompetitorVideo (giống luồng tải kênh trong sheet-runner). */
function buildCompetitorPaths() {
  const { extractorArgs } = loadYtdlpSettings(getConfigDir());
  const dl = loadDownloadConfig(getProjectsDir(), getCurrentProjectName());
  const ckSrc = resolveSheetCookieSource(loadSheetSettings(), dl);
  const cookiePool = getCookiePool(ckSrc);
  const pot = potOptions();
  const jsRuntime = getNodeExecutable(getAppPath());
  const { ffmpegPath } = resolveFfmpegPaths();
  return {
    ytdlpPath: YTDLP_PATH,
    ffmpegPath,
    cookiesFile: ckSrc.file || null,
    cookiePool,
    extractorArgs,
    pluginDirs: pot.pluginDirs,
    potBaseUrl: pot.potBaseUrl,
    potScriptPath: pot.potScriptPath,
    jsRuntime,
    proxyUrl: null,
  };
}

/** spawnFn cho downloadCompetitorVideo: chạy ffmpeg và trả về Promise. */
function competitorSpawnFn(cmd, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: "ignore" });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`ffmpeg thoát với mã ${code}`));
    });
  });
}

// competitor:get-state — trả settings (ẩn apiKey) + danh sách kênh + video đã chấm điểm (cắt maxVideos)
ipcMain.handle("competitor:get-state", async () => {
  try {
    const settings = competitorStore.loadSettings();
    const pub = competitorStore.publicSettings(settings);
    const channels = competitorStore.loadChannels();
    const ranked = rankCompetitorVideos(competitorStore.loadVideos(), settings);
    const videos = ranked.slice(0, pub.maxVideos);
    let quota = null;
    if (settings.apiKey) {
      try {
        const st = ytQuota.status(settings.apiKey);
        quota = { hasKey: true, ...st, level: quotaLevel(st) };
      } catch { /* bỏ qua */ }
    }
    return { ok: true, settings: pub, channels, videos, quota };
  } catch (err) {
    return { ok: false, error: err && err.message ? err.message : String(err) };
  }
});

// competitor:save-settings — merge patch, apiKey rỗng thì giữ key cũ, clamp về khoảng hợp lệ
ipcMain.handle("competitor:save-settings", async (_event, { settings } = {}) => {
  try {
    const clamped = clampCompetitorSettings(settings);
    const current = competitorStore.loadSettings();
    // apiKey rỗng (người dùng xoá) thì GIỮ key cũ — không lưu rỗng.
    if (typeof clamped.apiKey === "string" && clamped.apiKey.trim() === "") {
      delete clamped.apiKey;
    }
    const saved = competitorStore.saveSettings(clamped);
    return { ok: true, settings: competitorStore.publicSettings(saved) };
  } catch (err) {
    return { ok: false, error: err && err.message ? err.message : String(err) };
  }
});

// competitor:add-channel — parse input (UC... / @handle / URL), resolve qua YouTube API, lưu vào store
ipcMain.handle("competitor:add-channel", async (_event, { input } = {}) => {
  try {
    const settings = competitorStore.loadSettings();
    if (!settings.apiKey) return { ok: false, error: "Chưa cấu hình YouTube API key. Mở Cài đặt và nhập key trước." };
    const parsed = parseChannelInput(input);
    if (!parsed) return { ok: false, error: "Không nhận ra kênh. Dán link dạng youtube.com/@tên-kênh, mã UC..., hoặc link một video của kênh." };
    if (parsed.type === "unsupported") return { ok: false, error: parsed.reason };
    const info = await trendApi.resolveChannel(settings.apiKey, parsed);
    const res = competitorStore.addChannel({ ...info, input: String(input || "").trim() });
    if (!res.added) return { ok: false, error: res.reason || "Không thêm được kênh" };
    return { ok: true, channel: res.list.find((c) => c.channelId === info.channelId), channels: res.list };
  } catch (err) {
    return { ok: false, error: err && err.message ? err.message : String(err) };
  }
});

// competitor:remove-channel
ipcMain.handle("competitor:remove-channel", async (_event, { channelId } = {}) => {
  try {
    const list = competitorStore.removeChannel(channelId);
    return { ok: true, channels: list };
  } catch (err) {
    return { ok: false, error: err && err.message ? err.message : String(err) };
  }
});

// competitor:scan — quét toàn bộ kênh đối thủ, upsertVideos kết quả
ipcMain.handle("competitor:scan", async () => {
  try {
    const settings = competitorStore.loadSettings();
    if (!settings.apiKey) return { ok: false, error: "Chưa cấu hình YouTube API key. Mở Cài đặt và nhập key trước." };
    const channels = competitorStore.loadChannels();
    if (channels.length === 0) return { ok: false, error: "Chưa có kênh đối thủ nào. Hãy thêm kênh trước." };
    // Kiểm tra quota ước tính
    const estimated = estimateScanUnits(channels.length);
    const quotaStatus = ytQuota.status(settings.apiKey);
    if (quotaStatus && Number.isFinite(quotaStatus.remaining) && quotaStatus.remaining < estimated) {
      return { ok: false, error: `Hạn mức API còn khoảng ${quotaStatus.remaining} đơn vị, cần ~${estimated} để quét ${channels.length} kênh. Hãy đợi qua ngày hôm sau hoặc đổi key khác.` };
    }
    sendCompetitorProgress({ type: "scan-start", total: channels.length });
    const result = await scanCompetitorChannels({
      apiKey: settings.apiKey,
      channels,
      settings,
      deps: { getChannelRecentUploads: trendApi.getChannelRecentUploads },
      onProgress: (p) => sendCompetitorProgress({ type: "scan", ...p }),
    });
    if (result.videos && result.videos.length) {
      competitorStore.upsertVideos(result.videos);
    }
    sendCompetitorProgress({ type: "scan-done", found: result.found, scanned: result.scanned, stoppedByQuota: result.stoppedByQuota });
    return { ok: true, ...result };
  } catch (err) {
    return { ok: false, error: err && err.message ? err.message : String(err) };
  }
});

// competitor:scan-channel — quét một kênh cụ thể
ipcMain.handle("competitor:scan-channel", async (_event, { channelId } = {}) => {
  try {
    const settings = competitorStore.loadSettings();
    if (!settings.apiKey) return { ok: false, error: "Chưa cấu hình YouTube API key." };
    const channels = competitorStore.loadChannels();
    const target = channels.find((c) => c && String(c.channelId) === String(channelId));
    if (!target) return { ok: false, error: "Không tìm thấy kênh này trong danh sách." };
    sendCompetitorProgress({ type: "scan-start", total: 1 });
    const result = await scanCompetitorChannels({
      apiKey: settings.apiKey,
      channels: [target],
      settings,
      deps: { getChannelRecentUploads: trendApi.getChannelRecentUploads },
      onProgress: (p) => sendCompetitorProgress({ type: "scan", ...p }),
    });
    if (result.videos && result.videos.length) {
      competitorStore.upsertVideos(result.videos);
    }
    sendCompetitorProgress({ type: "scan-done", found: result.found, scanned: result.scanned, stoppedByQuota: result.stoppedByQuota });
    return { ok: true, ...result };
  } catch (err) {
    return { ok: false, error: err && err.message ? err.message : String(err) };
  }
});

// competitor:download — tải video theo IDs, cập nhật downloadedAt/downloadDir/files, phát progress
ipcMain.handle("competitor:download", async (_event, { videoIds, options } = {}) => {
  try {
    const settings = competitorStore.loadSettings();
    const ids = Array.isArray(videoIds) ? videoIds.map(String) : [];
    if (ids.length === 0) return { ok: false, error: "Chưa chọn video nào để tải." };
    const allVideos = competitorStore.loadVideos();
    const targets = ids.map((id) => allVideos.find((v) => v && String(v.videoId) === id)).filter(Boolean);
    if (targets.length === 0) return { ok: false, error: "Không tìm thấy video nào trong danh sách đã quét." };
    if (!settings.download || !settings.download.folder) {
      return { ok: false, error: "Chưa chọn thư mục lưu. Mở Cài đặt và chọn thư mục trước." };
    }
    if (!fs.existsSync(settings.download.folder)) {
      fs.mkdirSync(settings.download.folder, { recursive: true });
    }
    const paths = buildCompetitorPaths();
    const ytdlFactory = () => createYoutubeDl(paths.ytdlpPath);
    const deps = { ytdlFactory, spawnFn: competitorSpawnFn };
    const concurrency = Math.min(2, Math.max(1, Number(settings.download.concurrency) || 1));
    const results = [];
    // Giới hạn concurrency: dùng p-limit (đã import ở đầu file).
    const limit = pLimit(concurrency);
    const total = targets.length;
    await Promise.all(targets.map((video, idx) => limit(async () => {
      const startedAt = Date.now();
      sendCompetitorProgress({ type: "download-start", videoId: video.videoId, title: video.title, index: idx, total });
      let res;
      try {
        res = await downloadCompetitorVideo({ video, settings, paths, deps });
      } catch (err) {
        res = { videoId: video.videoId, ok: false, files: [], errors: [(err && err.message) || String(err)] };
      }
      // Cập nhật downloadedAt/downloadDir/files vào store cho video này
      const update = { videoId: video.videoId };
      if (res.ok && !res.skipped) {
        update.downloadedAt = new Date().toISOString();
        update.downloadDir = settings.download.folder;
        update.files = Array.isArray(res.files) ? res.files : [];
      }
      try { competitorStore.upsertVideos([update]); } catch (e) { console.error("[competitor:download] upsert lỗi:", e && e.message); }
      results.push(res);
      sendCompetitorProgress({
        type: "download-done",
        videoId: video.videoId,
        index: idx,
        total,
        ok: res.ok,
        skipped: !!res.skipped,
        files: res.files || [],
        errors: res.errors || [],
        durationMs: Date.now() - startedAt,
      });
    })));
    const downloadedCount = results.filter((r) => r.ok && !r.skipped).length;
    const skippedCount = results.filter((r) => r.skipped).length;
    const failedCount = results.filter((r) => !r.ok).length;
    return { ok: true, downloaded: downloadedCount, skipped: skippedCount, failed: failedCount, results };
  } catch (err) {
    return { ok: false, error: err && err.message ? err.message : String(err) };
  }
});

// competitor:choose-folder — mở dialog chọn thư mục lưu video
ipcMain.handle("competitor:choose-folder", async () => {
  try {
    const result = await dialog.showOpenDialog(mainWindow, {
      properties: ["openDirectory", "createDirectory"],
    });
    if (result.canceled || !result.filePaths || result.filePaths.length === 0) {
      return { ok: false, canceled: true };
    }
    return { ok: true, folder: result.filePaths[0] };
  } catch (err) {
    return { ok: false, error: err && err.message ? err.message : String(err) };
  }
});

// competitor:open-video — mở video trên YouTube bằng trình duyệt mặc định
ipcMain.handle("competitor:open-video", async (_event, { videoId } = {}) => {
  try {
    if (!/^[a-zA-Z0-9_-]{11}$/.test(String(videoId || ""))) {
      return { ok: false, error: "Mã video không hợp lệ" };
    }
    await shell.openExternal("https://www.youtube.com/watch?v=" + videoId);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err && err.message ? err.message : String(err) };
  }
});

// competitor:test-api-key — kiểm tra API key có hoạt động không (qua trendApi.testApiKey)
ipcMain.handle("competitor:test-api-key", async (_event, { apiKey } = {}) => {
  try {
    if (typeof apiKey !== "string" || !apiKey.trim()) {
      return { ok: false, error: "Chưa nhập API key" };
    }
    return await trendApi.testApiKey(apiKey);
  } catch (err) {
    return { ok: false, error: err && err.message ? err.message : String(err) };
  }
});

// competitor:send-to-nurture — gửi video đã chọn từ tab "Video đối thủ" sang tab "Nuôi kênh".
// Mỗi video được gắn vào profile nuôi kênh tương ứng GPM profile, kèm link kênh gốc để
// nurture có thể quét thêm video cùng kênh. Không lưu link video vào source.channels
// (channels chỉ chứa URL kênh chuẩn https://www.youtube.com/channel/<id>).
ipcMain.handle("competitor:send-to-nurture", async (_event, { videoIds, gpmProfileIds } = {}) => {
  try {
    // Validate videoIds: mảng các YouTube ID 11 ký tự.
    const ids = Array.isArray(videoIds)
      ? videoIds.map((v) => String(v || "").trim()).filter((v) => v.length === 11)
      : [];
    if (!ids.length) {
      return { ok: false, error: "Chọn ít nhất một video hợp lệ (mã video 11 ký tự)" };
    }
    // Validate gpmProfileIds: không rỗng.
    const profileIds = Array.isArray(gpmProfileIds)
      ? gpmProfileIds.map((v) => String(v || "").trim()).filter(Boolean)
      : [];
    if (!profileIds.length) {
      return { ok: false, error: "Chọn ít nhất một kênh nuôi (GPM profile)" };
    }

    // Load videos từ competitor store để lấy channelId của mỗi video.
    const allVideos = competitorStore.loadVideos();
    const byId = new Map();
    for (const v of allVideos) {
      if (v && v.videoId) byId.set(String(v.videoId), v);
    }

    // Lấy tên GPM profile (best-effort): nếu không gọi được thì lùi về id.
    let nameById = new Map();
    try {
      const gpmHost = getTrendGpmHost();
      if (gpmHost) {
        const list = await listGpmProfilesFull(gpmHost);
        for (const p of list) {
          if (p && p.id) nameById.set(String(p.id), String(p.name || "").trim());
        }
      }
    } catch (err) {
      console.error("[competitor:send-to-nurture] không lấy được tên GPM profile, dùng id:", err && err.message);
    }

    let addedCount = 0;

    for (const gpmProfileId of profileIds) {
      // Lấy bản ghi hiện có (nếu có) để giữ nguyên keywords/channels/videos cũ.
      const existingList = nurtureStore.loadProfiles();
      const existing = existingList.find((p) => String(p.gpmProfileId || "").trim() === gpmProfileId);
      const prevSource = existing && existing.source && typeof existing.source === "object" ? existing.source : {};
      const prevChannels = Array.isArray(prevSource.channels) ? prevSource.channels.slice() : [];
      const prevKeywords = Array.isArray(prevSource.keywords) ? prevSource.keywords.slice() : [];
      const prevVideos = Array.isArray(prevSource.videos) ? prevSource.videos.slice() : [];

      const newChannels = [];
      const newVideos = [];
      const channelSeen = new Set(prevChannels.map((c) => String(c || "").trim()).filter(Boolean));
      const videoSeen = new Set(prevVideos.map((v) => String(v || "").trim()).filter(Boolean));

      for (const vid of ids) {
        const v = byId.get(vid);
        const channelId = v && typeof v.channelId === "string" ? v.channelId.trim() : "";
        if (channelId) {
          const url = `https://www.youtube.com/channel/${channelId}`;
          if (!channelSeen.has(url)) {
            channelSeen.add(url);
            newChannels.push(url);
          }
        }
        if (!videoSeen.has(vid)) {
          videoSeen.add(vid);
          newVideos.push(vid);
          addedCount += 1;
        }
      }

      const channels = [...prevChannels, ...newChannels];
      const videos = [...prevVideos, ...newVideos];
      const keywords = prevKeywords;

      // Xác định type: "mixed" khi có nhiều hơn một nhóm (channels/keywords/videos cùng tồn tại).
      const hasChannels = channels.length > 0;
      const hasKeywords = keywords.length > 0;
      const hasVideos = videos.length > 0;
      const kinds = [hasChannels, hasKeywords, hasVideos].filter(Boolean).length;
      const type = kinds > 1 ? "mixed" : prevSource.type || (hasChannels ? "channels" : hasKeywords ? "keywords" : hasVideos ? "videos" : "mixed");

      const name = nameById.get(gpmProfileId) || existing?.name || gpmProfileId;

      nurtureStore.upsertProfile({
        gpmProfileId,
        name,
        source: { type, channels, keywords, videos },
      });
    }

    return { ok: true, added: addedCount, profiles: profileIds.length };
  } catch (err) {
    return { ok: false, error: err && err.message ? err.message : String(err) };
  }
});

// ============================================================================
// ==================== Nuôi kênh (nurture) IPC ===============================
// ============================================================================

/** Gửi sự kiện nurture:progress tới tất cả cửa sổ đang mở. */
function sendNurtureProgress(payload) {
  try {
    for (const w of BrowserWindow.getAllWindows()) {
      if (!w.isDestroyed()) w.webContents.send("nurture:progress", payload);
    }
  } catch (err) {
    console.error("[nurture:progress] gửi sự kiện lỗi:", err && err.message);
  }
}

// Trạng thái chạy nuôi kênh: chỉ cho phép một lần chạy tại một thời điểm.
let nurtureRunning = false;
let nurtureAbortController = null;

// nurture:get-state — trả về settings, profiles và runs
ipcMain.handle("nurture:get-state", async () => {
  try {
    const settings = nurtureStore.loadSettings();
    const profiles = nurtureStore.loadProfiles();
    const runs = nurtureStore.loadRuns();
    return { ok: true, settings, profiles, runs, running: nurtureRunning };
  } catch (err) {
    return { ok: false, error: err && err.message ? err.message : String(err) };
  }
});

// nurture:save-settings — chuẩn hóa và lưu settings
ipcMain.handle("nurture:save-settings", async (_event, { settings } = {}) => {
  try {
    const saved = nurtureStore.saveSettings(settings);
    return { ok: true, settings: saved };
  } catch (err) {
    return { ok: false, error: err && err.message ? err.message : String(err) };
  }
});

// nurture:save-profile — thêm hoặc cập nhật một profile
ipcMain.handle("nurture:save-profile", async (_event, { profile } = {}) => {
  try {
    const { profile: saved, profiles } = nurtureStore.upsertProfile(profile);
    return { ok: true, profile: saved, profiles };
  } catch (err) {
    return { ok: false, error: err && err.message ? err.message : String(err) };
  }
});

// nurture:remove-profile — xóa một profile
ipcMain.handle("nurture:remove-profile", async (_event, { id } = {}) => {
  try {
    const profiles = nurtureStore.removeProfile(id);
    return { ok: true, profiles };
  } catch (err) {
    return { ok: false, error: err && err.message ? err.message : String(err) };
  }
});

// nurture:run — chạy nuôi kênh cho danh sách profile ID
ipcMain.handle("nurture:run", async (_event, { profileIds } = {}) => {
  try {
    if (nurtureRunning) {
      return { ok: false, error: "Đang có một phiên nuôi kênh chạy. Vui lòng đợi hoặc dừng trước khi chạy lại." };
    }

    const allProfiles = nurtureStore.loadProfiles();
    const ids = Array.isArray(profileIds) ? profileIds.map(String) : [];
    const profiles = allProfiles.filter((p) => ids.includes(String(p.id)) || ids.includes(String(p.gpmProfileId)));

    if (profiles.length === 0) {
      return { ok: false, error: "Không có profile nào hợp lệ để chạy." };
    }

    const settings = nurtureStore.loadSettings();
    const gpmHost = settings.gpmHost || "127.0.0.1:19995";

    nurtureRunning = true;
    nurtureAbortController = new AbortController();
    const signal = nurtureAbortController.signal;

    const deps = {
      connectProfile,
      closeProfile,
      withProfileLock: withGpmProfileLock,
      collectCandidates,
      watchVideo,
      planInteractions,
      likeVideo,
      dislikeVideo,
      trySuggestionComment,
      totalsForDay: nurtureStore.totalsForDay,
      loadRuns: () => nurtureStore.loadRuns(),
    };

    let results;
    let stopped = false;
    try {
      const out = await runNurture({
        profiles,
        settings,
        gpmHost,
        deps,
        onProgress: sendNurtureProgress,
        signal,
      });
      results = out.results;
      stopped = out.stopped;
    } catch (runErr) {
      results = profiles.map((p) => ({
        profileId: String(p.id || ""),
        gpmProfileId: String(p.gpmProfileId || ""),
        ok: false,
        watched: 0, liked: 0, disliked: 0, commented: 0,
        errors: [String((runErr && runErr.message) || runErr)],
        stopped,
      }));
    }

    // Lưu kết quả từng profile vào runs.json và cập nhật lastRunAt/lastResult.
    const nowIso = new Date().toISOString();
    for (const r of results) {
      try {
        nurtureStore.appendRun({
          profileId: r.profileId,
          gpmProfileId: r.gpmProfileId,
          watched: r.watched,
          liked: r.liked,
          disliked: r.disliked,
          commented: r.commented,
          errors: r.errors || [],
          stopped: r.stopped || stopped,
        });
      } catch (e) {
        console.error("[nurture:run] appendRun lỗi:", e && e.message);
      }
      try {
        nurtureStore.upsertProfile({
          id: r.profileId,
          gpmProfileId: r.gpmProfileId,
          lastRunAt: nowIso,
          lastResult: {
            ok: !!r.ok,
            stopped: !!(r.stopped || stopped),
            watched: r.watched,
            liked: r.liked,
            disliked: r.disliked,
            commented: r.commented,
            errors: r.errors || [],
          },
        });
      } catch (e) {
        console.error("[nurture:run] upsertProfile lỗi:", e && e.message);
      }
    }

    nurtureRunning = false;
    nurtureAbortController = null;

    return { ok: true, results, stopped };
  } catch (err) {
    nurtureRunning = false;
    nurtureAbortController = null;
    return { ok: false, error: err && err.message ? err.message : String(err) };
  }
});

// nurture:stop — hủy phiên nuôi kênh đang chạy
ipcMain.handle("nurture:stop", async () => {
  try {
    if (!nurtureRunning || !nurtureAbortController) {
      return { ok: true, message: "Không có phiên nuôi kênh nào đang chạy." };
    }
    nurtureAbortController.abort();
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err && err.message ? err.message : String(err) };
  }
});

// Copy link video vào clipboard (chỉ nhận mã video hợp lệ, tự dựng link, không nhận chuỗi tùy ý)
ipcMain.handle("trend:copy-link", (event, { videoId } = {}) => {
  if (!/^[a-zA-Z0-9_-]{11}$/.test(String(videoId || ""))) throw new Error("Mã video không hợp lệ");
  clipboard.writeText("https://www.youtube.com/watch?v=" + videoId);
  return { ok: true };
});

ipcMain.handle("trend:export", async (event, { profileId, filters }) => {
  // Validate profileId
  if (typeof profileId !== "string" || !profileId) {
    return { ok: false, error: "Profile ID không hợp lệ" };
  }
  // Check profile exists
  const profile = trendStore.getProfile(profileId);
  if (!profile) {
    return { ok: false, error: "Profile không tồn tại" };
  }
  // Sanitize filters
  const safeFilters = sanitizeExportFilters(filters);

  const result = await dialog.showSaveDialog(mainWindow, {
    defaultPath: `trend-videos-${new Date().toISOString().slice(0, 10)}.xlsx`,
    filters: [{ name: "Excel", extensions: ["xlsx"] }],
  });
  if (result.canceled) return { ok: false, canceled: true };

  try {
    const filePath = await exportToExcel(profileId, safeFilters, result.filePath);
    return { ok: true, path: filePath };
  } catch (err) {
    return { ok: false, error: err.message || "Lỗi xuất file Excel" };
  }
});

// ================= Trend AI Analysis =================
// Khóa AI cho trend analysis lưu với tên đặc biệt __trend-ai__ trong channelKeys store.
// Dùng chung cơ chế với khóa AI theo kênh, nhưng không bị prune khi danh sách kênh thay đổi
// (vì channelKeys.prune hiện KHÔNG được gọi ở đâu trong codebase).

const TREND_AI_KEY_NAME = "__trend-ai__";

ipcMain.handle("trend:ai-key-get", () => {
  // Trả về { ok, hasKey, keyHint } - KHÔNG trả về khóa thật
  return { ok: true, ...channelKeys.view(TREND_AI_KEY_NAME) };
});

ipcMain.handle("trend:ai-key-set", (_event, { key } = {}) => {
  return channelKeys.set(TREND_AI_KEY_NAME, key);
});

ipcMain.handle("trend:ai-key-clear", () => {
  return channelKeys.clear(TREND_AI_KEY_NAME);
});

async function runTrendAnalysis({ profileId, videoIds, options } = {}) {
  // Validate profileId
  if (typeof profileId !== "string" || !profileId) {
    return { ok: false, error: "Profile ID không hợp lệ" };
  }

  // Check profile exists
  const profile = trendStore.getProfile(profileId);
  if (!profile) {
    return { ok: false, error: "Profile không tồn tại" };
  }

  // Get AI key (from dedicated trend AI slot)
  const apiKey = channelKeys.get(TREND_AI_KEY_NAME);
  if (!apiKey) {
    return { ok: false, error: "Chưa cấu hình Gemini API key cho phân tích AI" };
  }

  // Có video do YouTube đề xuất: phân tích từ BẢN TỔNG HỢP (so sánh nhóm nổi bật với phần còn lại), không phải 10 tiêu đề thô
  try {
    const { buildDigest } = await import("./sheet/trend-digest.js");
    const { buildDigestPrompt } = await import("./sheet/trend-ai-analysis.js");
    const { countryTimezone } = await import("./sheet/trend-digest.js");
    const { fetchThumbImages } = await import("./sheet/trend-ai-analysis.js");
    const wantImages = !options || options.thumbnails !== false;
    const onlyRule = (options && typeof options.ruleId === "string") ? (profile.rules || []).filter((r) => r.id === options.ruleId) : (profile.rules || []);
    const digest = buildDigest(trendStore.loadVideos(profileId), { rules: onlyRule, tz: countryTimezone(profile.country) });
    if (digest && digest.tooFew) {
      return { ok: false, error: "Chưa đủ dữ liệu để phân tích: mới có " + digest.poolSize + " video được YouTube đề xuất, chưa chọn nổi 3 video nổi bật. Hãy quét thêm (Quét sâu trang chủ) rồi thử lại." };
    }
    // Thumbnail: tải mẫu (nổi bật + đối chứng) để AI nhìn. Lỗi tải ảnh thì phân tích tiếp không có ảnh, không dừng cả lượt.
    let images = [], imageMeta = [];
    if (digest && !digest.tooFew && wantImages && digest.thumbSamples) {
      const items = [
        ...digest.thumbSamples.winners.map((v, i) => ({ label: "W" + (i + 1), group: "nổi bật", ...v })),
        ...digest.thumbSamples.rest.map((v, i) => ({ label: "R" + (i + 1), group: "đối chứng", ...v })),
      ];
      const got = await fetchThumbImages(items.map((it) => ({ label: it.label, url: it.thumbnail })));
      const ok = new Set(got.map((g) => g.label));
      images = got;
      imageMeta = items.filter((it) => ok.has(it.label));
    }
    const prompt = digest ? buildDigestPrompt(digest, { images: imageMeta }) : "";
    if (prompt) {
      const result = await analyzeVideos([], { apiKey, prompt, images });
      return result.ok ? { ...result, basis: { pool: digest.poolSize, winners: digest.winnersCount, definition: digest.definition, usedFallback: digest.usedFallback, images: images.length, timezone: digest.posting ? digest.posting.tz : null } } : result;
    }
  } catch (err) {
    console.error("[trend:analyze] tổng hợp lỗi, dùng cách cũ:", err?.message);
  }

  // Load videos from store (NOT from renderer to prevent prompt injection)
  // Use sanitized filters similar to export, limit to 10 videos
  const safeFilters = sanitizeExportFilters({});
  safeFilters.limit = 10;

  let videos = trendStore.queryVideos(profileId, safeFilters);

  // If videoIds provided, filter to only those IDs (but still from store data)
  if (Array.isArray(videoIds) && videoIds.length > 0) {
    const idSet = new Set(videoIds.map(String));
    videos = videos.filter((v) => idSet.has(String(v.videoId)));
  }

  if (!videos || videos.length === 0) {
    return { ok: false, error: "Không có video để phân tích. Vui lòng quét dữ liệu trước." };
  }

  try {
    const result = await analyzeVideos(videos, { apiKey });
    return result; // { ok: true, insights } or { ok: false, code, error }
  } catch (err) {
    // Should not happen since analyzeVideos never throws, but just in case
    return { ok: false, error: err?.message || "Lỗi không xác định khi phân tích" };
  }
}

// Mỗi profile chỉ chạy một lần phân tích tại một thời điểm (tránh bấm 2 lần tốn hạn mức Gemini)
const analyzingProfiles = new Set();

ipcMain.handle("trend:analyze", async (event, args = {}) => {
  const profileId = args && args.profileId;
  if (typeof profileId !== "string" || !profileId) return { ok: false, error: "Profile ID không hợp lệ" };
  if (analyzingProfiles.has(profileId)) return { ok: false, error: "Profile này đang được phân tích, đợi xong rồi thử lại." };
  analyzingProfiles.add(profileId);
  try {
    const result = await runTrendAnalysis(args);
    if (result && result.ok && result.insights) {
      const profile = trendStore.getProfile(profileId);
      const rid = args.options && args.options.ruleId;
      const rule = rid && profile ? (profile.rules || []).find((r) => r.id === rid) : null;
      try { return { ...result, saved: trendStore.addAnalysis(profileId, { scopeLabel: rule ? "Rule: " + rule.name : "Tất cả rule đang bật", basis: result.basis || null, insights: result.insights }) }; }
      catch (e) { console.error("[trend:analyze] không lưu được kết quả:", e?.message); }
    }
    return result;
  } finally { analyzingProfiles.delete(profileId); }
});

ipcMain.handle("trend:analyses-list", (event, { profileId } = {}) => trendStore.loadAnalyses(profileId));
ipcMain.handle("trend:analyses-delete", (event, { profileId, id } = {}) => trendStore.deleteAnalysis(profileId, id));

// IPC Handlers
ipcMain.handle("select-folder", async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    properties: ["openDirectory"],
  });
  return result.canceled ? null : result.filePaths[0];
});

ipcMain.handle("select-file", async (event, options = {}) => {
  const result = await dialog.showOpenDialog(mainWindow, {
    properties: ["openFile"],
    filters: options.filters || [{ name: "All Files", extensions: ["*"] }],
  });
  return result.canceled ? null : result.filePaths[0];
});

// IPC handler để lưu render config vào file
// DEPRECATED: Không còn tạo file .render-config.json riêng lẻ nữa
// Config được lưu trong project JSON
ipcMain.handle("save-render-config", async (event, config) => {
  // Không còn tạo file config riêng lẻ - config được lưu trong project JSON
  return { success: true };
});

// IPC handler để đọc render config từ file
// DEPRECATED: Không còn đọc từ file .render-config.json nữa
// Config được đọc từ project JSON
ipcMain.handle("load-render-config", async () => {
  // Không còn đọc từ file config riêng lẻ - config được đọc từ project JSON
  return { success: true, config: null };
});

// IPC handler để sync config files từ project settings
// DEPRECATED: Không còn tạo file config riêng lẻ nữa, scripts đọc trực tiếp từ project JSON
// Giữ lại để tương thích ngược nhưng không làm gì
ipcMain.handle("sync-config-files", async (event, configs) => {
  // Không còn tạo file config riêng lẻ - scripts đọc trực tiếp từ project JSON
  // Thông qua environment variable PROJECT_NAME
  return { success: true };
});

// Tiến trình script đang chạy theo tên file (render.js…), để nút Dừng của mẻ diệt được render đang chạy.
// Diệt cả CÂY tiến trình: render.js gọi ffmpeg, chỉ kill node thì ffmpeg vẫn chạy tiếp.
const runningScripts = new Map(); // scriptKey -> Set<ChildProcess>
function trackScriptChild(key, child) {
  if (!runningScripts.has(key)) runningScripts.set(key, new Set());
  const set = runningScripts.get(key);
  set.add(child);
  const drop = () => { set.delete(child); if (!set.size) runningScripts.delete(key); };
  child.once("close", drop);
  child.once("error", drop);
}
function killProcessTree(child) {
  if (!child || child.exitCode !== null || child.killed) return;
  if (process.platform === "win32" && child.pid) {
    try { spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true }).on("error", () => { try { child.kill(); } catch { /* ignore */ } }); }
    catch { try { child.kill(); } catch { /* ignore */ } }
  } else { try { child.kill("SIGKILL"); } catch { /* ignore */ } }
}
ipcMain.handle("script:stop", (_e, scriptName) => {
  const key = path.basename(String(scriptName || ""));
  const set = runningScripts.get(key);
  if (!set || !set.size) return { ok: true, stopped: 0 };
  const n = set.size;
  for (const c of set) killProcessTree(c);
  return { ok: true, stopped: n };
});

ipcMain.handle(
  "run-script",
  async (event, scriptPath, args = [], options = {}) => {
    try {
      return await new Promise((resolve, reject) => {
        // Không cần fileMapping nữa - scripts sẽ đọc paths trực tiếp từ config files
        // Config files sẽ được ghi vào userData directory (có thể ghi được trong production)

        const configDir = getConfigDir();
        const appPath = getAppPath();

        // Helper function để serialize error messages
        const getErrorMessage = (err) => {
          if (typeof err === "string") return err;
          if (err && err.message) return err.message;
          if (err && err.toString) return err.toString();
          return String(err);
        };

        // Tạo unique ID cho job để tránh conflict khi chạy đồng thời
        const jobId =
          options.jobId ||
          `job-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;

        // Lấy project name hiện tại (mặc định là "default")
        let projectName = "default";
        try {
          const currentProjectPath = getCurrentProjectPath();
          if (fs.existsSync(currentProjectPath)) {
            const content = fs.readFileSync(currentProjectPath, "utf-8");
            const data = JSON.parse(content);
            projectName = data.projectName || "default";
          }
        } catch (err) {
          console.warn("Error getting current project, using default:", err);
        }

        // Set environment variables để scripts biết đọc config từ project JSON
        // Phải khai báo env trước khi sử dụng
        const env = {
          ...process.env,
          CONFIG_DIR: configDir,
          PROJECT_NAME: projectName, // Truyền project name để scripts đọc từ project JSON
          PROJECTS_DIR: path.join(configDir, "projects"), // Đường dẫn đến thư mục projects
          // Cài đặt yt-dlp dùng chung (sửa được trong app) — download.js đọc từ đây.
          YTDLP_EXTRACTOR_ARGS: loadYtdlpSettings(configDir).extractorArgs,
          // Địa chỉ server PO token đã dựng sẵn. Chuỗi rỗng khi chưa lên: download.js
          // vẫn tải được nhờ script mode, chỉ chậm hơn.
          POT_BASE_URL: potServer?.baseUrl || "",
          ...options.env,
        };

        // Truyền renderConfig qua environment variable (JSON string) thay vì tạo file
        // Để tránh conflict khi chạy đồng thời nhiều job, mỗi job có jobId riêng
        if (options.renderConfig) {
          try {
            // Truyền config qua environment variable dưới dạng JSON string
            env.RENDER_CONFIG_JSON = JSON.stringify(options.renderConfig);
            env.RENDER_JOB_ID = jobId; // Truyền jobId để tránh conflict
          } catch (err) {
            console.error(
              `Error serializing render config: ${getErrorMessage(err)}`
            );
            event.sender.send(
              "script-output",
              `⚠️ Cảnh báo: Lỗi khi serialize config: ${getErrorMessage(err)}\n`
            );
          }
        }

        // Test Render config
        if (options.testRenderConfig) {
          try {
            env.TEST_RENDER_CONFIG_JSON = JSON.stringify(options.testRenderConfig);
          } catch (err) {
            console.error(`Error serializing test render config: ${getErrorMessage(err)}`);
          }
        }

        // KHÔNG TẠO các file .config.json riêng lẻ nữa
        // Scripts sẽ đọc trực tiếp từ projects/{PROJECT_NAME}.json

        // Xác định đường dẫn script và node executable
        let scriptFullPath = path.join(appPath, scriptPath);

        // Trong production, nếu script không tồn tại ở appPath, thử tìm ở các vị trí khác
        if (!fs.existsSync(scriptFullPath) && app.isPackaged) {
          // Thử các vị trí có thể:
          const possiblePaths = [
            path.join(appPath, scriptPath), // app.asar.unpacked (primary location)
            path.join(process.resourcesPath, "app.asar.unpacked", scriptPath), // explicit unpacked path
            path.join(process.resourcesPath, scriptPath), // resources folder (fallback)
          ];

          for (const possiblePath of possiblePaths) {
            if (fs.existsSync(possiblePath)) {
              scriptFullPath = possiblePath;
              console.log(`Found script at: ${scriptFullPath}`);
              break;
            }
          }
        }

        // Kiểm tra xem script có tồn tại không
        if (!fs.existsSync(scriptFullPath)) {
          const debugInfo = {
            scriptPath,
            appPath,
            isPackaged: app.isPackaged,
            asarPath: app.isPackaged ? app.getAppPath() : null,
            resourcesPath: process.resourcesPath,
            checkedPath: scriptFullPath,
          };
          const errorMsg = `Script không tồn tại: ${scriptPath}\nĐã kiểm tra: ${scriptFullPath}\nDebug: ${JSON.stringify(
            debugInfo,
            null,
            2
          )}`;
          console.error(errorMsg);
          event.sender.send("script-output", `❌ ${errorMsg}\n`);
          reject({
            success: false,
            error: `Script không tồn tại: ${scriptPath}`,
          });
          return;
        }

        console.log(`Running script: ${scriptFullPath}`);
        event.sender.send(
          "script-output",
          `📝 Đang chạy script: ${scriptPath}\n`
        );

        // Trong production, sử dụng node.exe từ app.asar.unpacked/bin nếu có
        // Trong development, sử dụng 'node' từ PATH
        let nodeExecutable = "node";
        if (app.isPackaged) {
          // Folder bin/ được unpack vào app.asar.unpacked/bin/
          const possibleNodePaths = [
            path.join(
              process.resourcesPath,
              "app.asar.unpacked",
              "bin",
              "node.exe"
            ),
            path.join(process.resourcesPath, "bin", "node.exe"), // Fallback
          ];

          let nodePath = null;
          for (const possiblePath of possibleNodePaths) {
            if (fs.existsSync(possiblePath)) {
              nodePath = possiblePath;
              break;
            }
          }

          if (nodePath) {
            nodeExecutable = nodePath;
            console.log(`Sử dụng Node.js từ: ${nodePath}`);
          } else {
            // Nếu không tìm thấy node.exe, thử dùng node từ PATH
            console.warn(
              `Node executable không tìm thấy. Đã kiểm tra: ${possibleNodePaths.join(
                ", "
              )}. Sử dụng 'node' từ PATH`
            );
          }
        }

        // env đã được khai báo ở trên, chỉ cần cập nhật NODE_PATH nếu cần

        // Trong production, set NODE_PATH để scripts có thể tìm node_modules
        if (app.isPackaged) {
          const asarPath = app.getAppPath();
          // node_modules có thể ở trong app.asar hoặc app.asar.unpacked
          const possibleNodeModulesPaths = [
            path.join(
              process.resourcesPath,
              "app.asar.unpacked",
              "node_modules"
            ), // unpacked first
            path.join(process.resourcesPath, "app.asar", "node_modules"), // in asar (if not unpacked)
          ];

          // Tìm node_modules path tồn tại
          let nodeModulesPath = null;
          for (const possiblePath of possibleNodeModulesPaths) {
            if (fs.existsSync(possiblePath)) {
              nodeModulesPath = possiblePath;
              break;
            }
          }

          // Nếu tìm thấy, thêm vào NODE_PATH
          if (nodeModulesPath) {
            const existingNodePath = env.NODE_PATH || "";
            env.NODE_PATH = existingNodePath
              ? `${nodeModulesPath}${path.delimiter}${existingNodePath}`
              : nodeModulesPath;
            console.log(`Set NODE_PATH to: ${env.NODE_PATH}`);
          } else {
            console.warn("Không tìm thấy node_modules trong production build");
          }
        }

        const child = spawn(nodeExecutable, [scriptFullPath, ...args], {
          cwd: appPath,
          stdio: "pipe",
          env: env,
        });
        const scriptKey = path.basename(scriptPath);
        trackScriptChild(scriptKey, child);
        const batchName = typeof options.batchName === "string" ? options.batchName.trim() : "";
        const taskId = isTrackedTask(scriptKey) ? taskTracker.start(scriptKey, batchName ? { label: batchTaskLabel(taskLabel(scriptKey), [{ name: batchName }]) } : {}) : null;
        const finishTask = (r) => { if (taskId) taskTracker.finish(taskId, r); };

        let stdout = "";
        let stderr = "";

        child.stdout.on("data", (data) => {
          stdout += data.toString();
          event.sender.send("script-output", data.toString());
        });

        child.stderr.on("data", (data) => {
          stderr += data.toString();
          event.sender.send("script-output", data.toString());
        });

        child.on("close", (code) => {
          // Không cần cleanup nữa - không tạo file config riêng lẻ
          // Config được truyền qua environment variable hoặc đọc từ project JSON

          if (code === 0) {
            finishTask({ success: true, message: "Hoàn tất" });
            resolve({ success: true, output: stdout });
          } else {
            const errorMsg = stderr || `Script exited with code ${code}`;
            finishTask({ success: false, error: lastMeaningfulLine(stderr) || `Script thoát với mã ${code}` });
            reject({ success: false, error: errorMsg, code });
          }
        });

        child.on("error", (error) => {
          // Không cần cleanup nữa - không tạo file config riêng lẻ

          const errorMsg = getErrorMessage(error);
          console.error(`Error spawning script: ${errorMsg}`);
          finishTask({ success: false, error: errorMsg });
          reject({ success: false, error: errorMsg });
        });
      });
    } catch (error) {
      // Catch any synchronous errors
      const errorMsg = error?.message || error?.toString() || String(error);
      console.error(`Error in run-script handler: ${errorMsg}`);
      return { success: false, error: errorMsg };
    }
  }
);
