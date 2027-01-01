import { spawn } from "child_process";
import { app, BrowserWindow, clipboard, dialog, ipcMain, safeStorage, shell } from "electron";
import fs from "fs";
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
import { testGpmConnection, connectAndOpenStudio, connectProfile, getGpmApiVersion, listGpmGroups, listGpmProfilesFull, updateGpmProfileProxy } from "./sheet/gpm-client.js";
import { maskProxy, checkProxy, toGpmProxy } from "./sheet/proxy-tools.js";
import { createMonitorAgent, createProxyHealth, buildSnapshot, proxyIdentity, toHttpBase, DEFAULT_SERVER_URL } from "./sheet/monitor-agent.js";
import { renderToBatchPatch, batchToRenderShared, mergeRenderSettings, batchBodyWithRender, batchRenderSchema } from "./sheet/render-share.js";
import { createTaskTracker, isTrackedTask, lastMeaningfulLine, batchTaskLabel, taskLabel } from "./sheet/task-monitor.js";
import { createDownloadProxyStore, initialProxyForForm } from "./sheet/download-proxy.js";
import { createRenderLimitStore, parseRenderConcurrency, resolveRenderConcurrency, MAX_RENDER_CONCURRENCY } from "./sheet/render-concurrency.js";
import { createUploadQueue } from "./sheet/upload-queue.js";
import * as veo3Adapter from "./sheet/veo3-adapter.js";
import { createNoticeService } from "./sheet/notice-window.js";
import { registerLazyIpcGroups } from "./ipc/lazy-groups.js";
import { setFeatureProvider } from "./sheet/feature-gate.js";
import { createChannelKeyStore } from "./sheet/ai-keys.js";
import { optimizeVideo, buildThumbPrompt } from "./sheet/ai-optimize.js";
import { createThumbAccountPool, drawWithAccounts, classifyDrawError } from "./sheet/ai-thumb-pool.js";
import { generateTitle, buildPrompt as buildTitlePromptPreview } from "./sheet/ai-title.js";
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
import { resolveYoutubeApiKey } from "./sheet/shared-settings.js";
import { ensureChannelFolders } from "./sheet/channel-folders.js";
import * as trendApi from "./sheet/trend-api.js";
import { createQuotaTracker } from "./sheet/yt-quota.js";
import { startScheduler, stopScheduler } from "./sheet/trend-scheduler.js";
// Competitor (Video đối thủ — spec §5)
// Nuôi kênh (spec §6)
import { acquireGpmProfile } from "./sheet/gpm-lock.js";

const require = createRequire(import.meta.url);
// Thư viện nặng chỉ nạp khi dùng tới, không nạp lúc mở app.
let xlsxLib = null;
const xlsx = () => (xlsxLib ||= require("xlsx"));
const { autoUpdater } = require("electron-updater");

// Ghi lại mọi handler IPC đăng ký từ đây trở xuống, để Trợ lý AI (assistant/chat-tools.js) gọi lại đúng các kênh
// mà giao diện đang dùng thay vì có đường riêng vào dữ liệu. Chỉ tiến trình chính dùng; không mở thêm gì ra ngoài.
const ipcHandlers = new Map();
{
  const realHandle = ipcMain.handle.bind(ipcMain);
  ipcMain.handle = (channel, fn) => { ipcHandlers.set(channel, fn); return realHandle(channel, fn); };
}
/** Gọi một kênh IPC từ trong tiến trình chính như thể cửa sổ chính gọi (sự kiện tiến độ vẫn về cửa sổ chính). */
function callIpc(channel, arg) {
  const fn = ipcHandlers.get(channel);
  if (!fn) throw new Error(`Không có kênh IPC "${channel}"`);
  if (!mainWindow || mainWindow.isDestroyed()) throw new Error("Cửa sổ chính chưa sẵn sàng");
  return Promise.resolve(fn({ sender: mainWindow.webContents }, arg));
}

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
  // Cỡ chữ (thu/phóng) do người dùng chọn trong menu tài khoản; renderer tự đặt lúc mở (renderer.js applyUiZoom).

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
    const keysBefore = sessionMgr.getAppFeatureKeys();
    const r = await sessionMgr.verify();
    if (r.state === "invalid") await forceLogout(r.message);
    else if (r.state === "need-online") console.log("⚠️ " + r.message);
    else if (r.state === "valid" || r.state === "offline") {
      // So sánh appFeatures trước/sau; thông báo nếu đổi
      const featuresAfter = sessionMgr.getAppFeatures();
      if (appFeaturesChanged(featuresBefore, featuresAfter) || appFeaturesChanged(keysBefore, sessionMgr.getAppFeatureKeys())) {
        const enforced = featuresAfter !== null;
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send("permissions:changed", { enforced, appFeatures: enforced ? featuresAfter : [], knownKeys: sessionMgr.getAppFeatureKeys() });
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

    // Server PO token KHÔNG dựng lúc mở app nữa (một tiến trình node riêng, ~130 MB+): nó được
    // dựng khi một luồng tải sắp chạy — xem warmPotServer()/potServerReady() bên dưới.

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
// Tải ra file TẠM, kiểm tra xong mới thay file thật. Trước đây ghi thẳng lên yt-dlp.exe: mạng rớt giữa chừng hay
// GitHub trả lỗi là máy mất luôn yt-dlp.exe (hoặc còn nửa file) -> mọi lượt tải sau đó báo "Unknown error".
function downloadFile(url, filePath) {
  const tmp = filePath + ".tai-moi";
  const drop = () => { try { fs.rmSync(tmp, { force: true }); } catch { /* không sao */ } };
  return new Promise((resolve, reject) => {
    const fail = (error) => { drop(); reject({ success: false, error }); };
    const download = (currentUrl, hops) => {
      https
        .get(currentUrl, (response) => {
          if ([301, 302, 303, 307, 308].includes(response.statusCode)) {
            response.resume();
            const redirectUrl = response.headers.location;
            if (!redirectUrl || hops >= 8) return fail("Redirect URL không hợp lệ");
            return download(new URL(redirectUrl, currentUrl).toString(), hops + 1);
          }
          if (response.statusCode !== 200) { response.resume(); return fail(`Lỗi HTTP: ${response.statusCode} ${response.statusMessage}`); }

          const totalSize = parseInt(response.headers["content-length"], 10);
          let downloadedSize = 0;
          const file = fs.createWriteStream(tmp);
          response.on("data", (chunk) => { downloadedSize += chunk.length; });
          response.on("aborted", () => file.destroy(new Error("mất kết nối giữa chừng")));
          response.on("error", (err) => file.destroy(err));
          file.on("error", (err) => fail(`Lỗi khi tải: ${err.message}. Bản yt-dlp cũ vẫn được giữ nguyên.`));
          response.pipe(file);
          file.on("finish", () => file.close(() => {
            try {
              if (totalSize && downloadedSize !== totalSize) throw new Error(`tải thiếu (${downloadedSize}/${totalSize} byte)`);
              if (downloadedSize < 1024 * 1024) throw new Error("file tải về quá nhỏ, không phải yt-dlp");
              const head = Buffer.alloc(2), fd = fs.openSync(tmp, "r");
              try { fs.readSync(fd, head, 0, 2, 0); } finally { fs.closeSync(fd); }
              if (head.toString("latin1") !== "MZ") throw new Error("file tải về không phải chương trình Windows");
              fs.renameSync(tmp, filePath); // thay trong một bước: không có lúc nào máy thiếu yt-dlp.exe
            } catch (err) {
              return fail(`Không cập nhật được yt-dlp: ${err.message}. Bản yt-dlp cũ vẫn được giữ nguyên.`);
            }
            resolve({ success: true, message: `Đã tải yt-dlp mới nhất thành công!`, size: downloadedSize });
          }));
        })
        .on("error", (err) => fail(`Lỗi kết nối: ${err.message}`));
    };
    download(url, 0);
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
// Số video dựng cùng lúc đặt riêng cho từng kênh, lưu trên máy này (xem sheet/render-concurrency.js).
let renderLimitStore = null;
const renderLimits = () => (renderLimitStore ||= createRenderLimitStore({ file: path.join(getConfigDir(), "channel-render-limits.json") }));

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
// Một server duy nhất cho cả app, dựng khi luồng tải đầu tiên cần tới và tắt lúc thoát. Không có nó thì
// yt-dlp báo "PO Token Providers: none" và YouTube hoặc chặn thẳng, hoặc âm thầm
// chỉ trả về format rác (đo được: 360p thay vì 2160p).
let potServer = null;

function bgutilPaths() {
  return getBgutilPaths(getAppPath());
}

let potStarting = null;      // Promise đang dựng: hai luồng tải gọi cùng lúc không spawn hai server
let potFailedAt = 0;         // dựng hỏng thì nghỉ một lúc, không để MỖI lượt tải lại chờ dựng lại
const POT_RETRY_MS = 5 * 60 * 1000;

function potLog(message) {
  const win = BrowserWindow.getAllWindows()[0];
  if (win && !win.isDestroyed()) win.webContents.send("sheet:event", { type: "log", message });
  console.log(message);
}

async function ensurePotServer(log = potLog) {
  if (potServer) return potServer;
  if (potStarting) return potStarting;
  if (potFailedAt && Date.now() - potFailedAt < POT_RETRY_MS) return null;
  const { serverDir } = bgutilPaths();
  if (!serverDir) {
    potFailedAt = Date.now();
    log("⚠️ Chưa có bin/bgutil — chạy `node scripts/setup-bgutil.mjs` để tránh bị YouTube chặn");
    return null;
  }
  potStarting = startPotServer({ nodePath: getNodeExecutable(getAppPath()), serverDir, log })
    .then((srv) => { potServer = srv; potFailedAt = srv ? 0 : Date.now(); return srv; })
    .catch(() => { potFailedAt = Date.now(); return null; })
    .finally(() => { potStarting = null; });
  return potStarting;
}

// Dựng server ở nền, không chờ: gọi khi biết sắp có tải (dựng runner sheet-watch).
function warmPotServer() { ensurePotServer().catch(() => {}); }

// Chờ server lên nhưng CÓ HẠN: quá hạn thì tải tiếp bằng script mode như trước, server vẫn dựng tiếp ở nền.
function potServerReady(maxWaitMs = 8000) {
  return Promise.race([ensurePotServer().catch(() => null), new Promise((r) => setTimeout(() => r(null), maxWaitMs))]);
}

async function stopPotServer() {
  try {
    // Đang dựng dở lúc thoát app: chờ xong rồi tắt, kẻo để lại tiến trình node mồ côi.
    if (potStarting) await potStarting;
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
  warmPotServer(); // sheet-watch sắp tải video: dựng server PO token ở nền ngay từ bây giờ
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
      channelsRoot: s.channelsRoot, statePath,
      renderConcurrency: resolveRenderConcurrency(null, s.renderConcurrency),
      renderConcurrencyFor: (name) => renderLimits().get(name),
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
    resolveRenderConcurrency(null, s?.renderConcurrency),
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
    const wb = xlsx().readFile(r.filePaths[0]);
    const want = String(sheetName || "").trim().toLowerCase();
    const tabs = wb.SheetNames.map((n) => ({
      name: n,
      rows: xlsx().utils.sheet_to_json(wb.Sheets[n], { header: 1, defval: "", raw: false })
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
// Tạo kênh xong thì tạo luôn thư mục của kênh trên máy (kể cả backgrounds). Tạo thư mục hỏng không làm hỏng việc tạo kênh.
ipcMain.handle("channels:create", cfgCall(async ({ body }) => {
  const channel = await webStore().createChannelConfig(body);
  let folders = null;
  try { folders = ensureChannelFolders(loadSheetSettings().channelsRoot, channel?.name || body?.name); } catch (e) { folders = { ok: false, error: String(e?.message || e) }; }
  return { channel, folders };
}));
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
// Số video dựng cùng lúc riêng của kênh. value = null là kênh chưa đặt, đang theo số chung (globalValue).
ipcMain.handle("renderlimit:get", (e, { name } = {}) => ({
  ok: true, value: renderLimits().get(name), max: MAX_RENDER_CONCURRENCY,
  globalValue: resolveRenderConcurrency(null, loadSheetSettings().renderConcurrency),
}));
ipcMain.handle("renderlimit:set", (e, { name, value } = {}) => {
  if (String(value ?? "").trim() !== "" && parseRenderConcurrency(value) === null) return { ok: false, error: "Số video dựng cùng lúc phải là số từ 1 trở lên." };
  return renderLimits().set(name, value);
});
ipcMain.handle("renderlimit:clear", (e, { name } = {}) => renderLimits().clear(name));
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
  { const r = renderLimits().rename(from, to); if (!r.ok) warnings.push("số video dựng cùng lúc: " + r.error); } // không ném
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

/**
 * Nạp một proxy đầy đủ (có user/mật khẩu) vào MỘT kênh, đủ cả ba chỗ kênh dùng proxy:
 *   1) GPM profile của kênh (trình duyệt đăng video)  2) proxy tải riêng của kênh (lưu mã hóa trên máy)
 *   3) địa chỉ scheme://host:port trên web (để tra hạn).
 * GPM là bước dễ hỏng nhất (GPM chưa mở) nên làm TRƯỚC: hỏng ở đó thì chưa có gì bị đổi.
 * @returns {Promise<{ addr:string, gpm:boolean, webError:string }>}
 */
async function applyProxyToChannel(channel, rawProxy) {
  const addr = addrOfProxy(rawProxy);
  if (!addr) throw new Error("Proxy không đọc được");
  const pid = String(channel.gpmProfileId || "").trim();
  if (pid) {
    await updateGpmProfileProxy(gpmHostOf(loadSheetSettings().gpmHost), pid, toGpmProxy(rawProxy));
    gpmProxyCache = { at: 0, host: "", map: null };
  }
  const saved = downloadProxies.set(channel.name, rawProxy);
  if (!saved.ok) throw new Error(saved.error);
  let webError = "";
  try { await webStore().updateChannelConfig(channel.id, { proxy: addr, version: channel.version }); }
  catch (e) { webError = String(e?.message || e).split("\n")[0]; }   // lần đồng bộ proxy kế tiếp sẽ gửi lại địa chỉ
  try { for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.webContents.send("channels:changed"); } catch {}
  return { addr, gpm: !!pid, webError };
}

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
const permissionPayload = () => {
  const appFeatures = sessionMgr.getAppFeatures();
  const enforced = appFeatures !== null;
  return { enforced, appFeatures: enforced ? appFeatures : [], knownKeys: sessionMgr.getAppFeatureKeys() };
};
ipcMain.handle("permissions:get", permissionPayload);
setFeatureProvider(permissionPayload); // việc chạy ngầm cũng theo quyền (sheet/feature-gate.js)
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

const gpmHostOf = (h) => (h || "").trim() || "127.0.0.1:19995";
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

// ============================================================================
// CÁC NHÓM TÍNH NĂNG NẠP TRỄ (thư mục ipc/)
// Veo3, Tự động hoá YouTube, Trend, Video đối thủ, Nuôi kênh: mã của mỗi nhóm nằm ở ipc/<nhóm>.js và
// chỉ được import ở lần đầu giao diện gọi tới một kênh IPC của nhóm đó (xem ipc/lazy-groups.js).
// buildIpcContext() là những thứ dùng chung mà các nhóm mượn của file này. mainWindow/sheetRunner
// có thể bị gán lại nên cấp qua getter, nhóm luôn đọc được giá trị hiện tại.
// ============================================================================
const buildIpcContext = () => ({
  YTDLP_PATH, applyProxyToChannel, callIpc, channelKeys, fileLog, getAppPath, getConfigDir, getCookiePool, getCurrentProjectName, getProjectsDir,
  getTrendGpmHost, gpmHostOf, loadSheetSettings, saveSheetSettings, monitorAgent, potOptions, potServerReady, taskTracker, thumbPool,
  webChannels, webConfigured, webStore, ytQuota,
  get mainWindow() { return mainWindow; },
  get sheetRunner() { return sheetRunner; },
});
const lazyIpc = registerLazyIpcGroups({ ipcMain, makeCtx: buildIpcContext });

// Tạo kênh tự động: hàng đợi đang BẬT từ lần mở app trước thì nạp nhóm onboard sau khi app lên, để bộ lập lịch
// chạy tiếp (các phiên nuôi kéo dài nhiều ngày) mà không cần người dùng mở tab. Hàng đợi tắt thì không nạp gì.
app.whenReady().then(() => setTimeout(() => {
  try {
    const file = path.join(app.isPackaged ? app.getPath("userData") : process.cwd(), ".onboard", "state.json");
    if (fs.existsSync(file) && JSON.parse(fs.readFileSync(file, "utf8")).active === true) lazyIpc.ensure("onboard").catch((e) => console.error("[onboard] không nạp được:", e && e.message));
  } catch { /* file hỏng: để người dùng mở tab rồi xử lý */ }
  // Nuôi kênh: đang bật "Tự chạy theo lịch" thì nạp nhóm nurture để bộ hẹn giờ của nó chạy mà không cần mở tab.
  try {
    const file = path.join(app.isPackaged ? app.getPath("userData") : process.cwd(), ".channel-nurture", "settings.json");
    if (fs.existsSync(file) && JSON.parse(fs.readFileSync(file, "utf8")).autoRun === true) lazyIpc.ensure("nurture").catch((e) => console.error("[nurture] không nạp được:", e && e.message));
  } catch { /* file hỏng: mở tab Nuôi kênh sẽ báo */ }
  // Quản lý profile: đang bật "Tự kiểm kênh mỗi ngày" thì nạp nhóm shared để bộ hẹn giờ của nó chạy mà không cần mở trang.
  try { if (loadSheetSettings().channelCheckAuto === true) lazyIpc.ensure("shared").catch((e) => console.error("[kiểm kênh] không nạp được:", e && e.message)); } catch { /* bỏ qua */ }
}, 20000));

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
      // Tab "Tải video": download.js nhận địa chỉ server PO token qua POT_BASE_URL bên dưới.
      if (path.basename(String(scriptPath || "")) === "download.js") await potServerReady();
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
        // Tab "Lấy URL": ô key để trống thì dùng YouTube API key ở Cài đặt chung.
        if (path.basename(String(scriptPath || "")) === "get-url.js" && !String(env.YT_API_KEY || "").trim()) {
          try { env.YT_API_KEY = resolveYoutubeApiKey().key; } catch { /* để script tự báo thiếu key */ }
        }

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
