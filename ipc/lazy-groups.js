// Nạp trễ các nhóm tính năng của tiến trình chính.
//
// Vì sao: trước đây electron-main.js chứa mọi handler IPC của mọi tab, nên mở app là nạp hết. Giờ mỗi
// nhóm dưới đây nằm ở một file riêng trong ipc/ và chỉ được import ở LẦN ĐẦU giao diện gọi tới một kênh
// của nhóm. Lúc mở app, file này chỉ đăng ký TÊN kênh với một handler "giữ chỗ".
//
// Thêm kênh mới vào một nhóm: viết ipcMain.handle("...") trong ipc/<nhóm>.js VÀ thêm tên kênh vào danh
// sách dưới đây. tests/ipc-lazy-groups.test.js so hai bên, lệch là báo đỏ (quên thêm thì giao diện gọi sẽ
// báo "No handler registered").

export const IPC_GROUPS = [
  {
    name: "veo3",
    file: "./veo3.js",
    channels: [
      "veo3:get", "veo3:add-account", "veo3:remove-account", "veo3:import-cookies", "veo3:pool-status",
      "veo3:open-login", "veo3:close-browser", "veo3:save-settings", "veo3:run", "veo3:stop", "veo3:open-file",
      "veo3:read-image",
    ],
  },
  {
    name: "automation",
    file: "./automation.js",
    channels: [
      "automation:login", "automation:change-thumb", "automation:schedule", "automation:distribute",
      "automation:proxy-check", "automation:create-channel", "automation:change-ga",
      "automation:distribute-preview", "automation:preview-excel", "automation:preview-run", "excel-sample:save",
      "automation:stop", "automation:create-channel-plan",
    ],
  },
  {
    name: "onboard",
    file: "./onboard.js",
    channels: [
      "onboard:get-state", "onboard:check", "onboard:add", "onboard:save-settings", "onboard:start", "onboard:pause",
      "onboard:skip-wait", "onboard:retry", "onboard:remove", "onboard:add-to-channels", "onboard:finish-now", "onboard:fill-backgrounds", "onboard:stop-backgrounds",
    ],
  },
  {
    name: "twitch",
    file: "./twitch.js",
    channels: ["twitch:get-state", "twitch:save-settings", "twitch:scan", "twitch:download", "twitch:run-all", "twitch:stop", "twitch:open-folder", "twitch:set-proxies", "twitch:search-categories"],
  },
  {
    name: "shared",
    file: "./shared.js",
    channels: ["shared:get", "shared:set-youtube-key", "shared:adopt-youtube-key", "shared:set-gpm-host", "shared:set-gpu", "shared:test-gpm", "shared:set-stock-key", "shared:proxy-add", "shared:proxy-profiles", "shared:channel-check", "shared:channel-check-stop", "shared:channel-check-auto-set", "shared:profile-add-channel", "shared:profile-update", "shared:proxy-apply-profile", "shared:proxy-alert-set", "shared:proxy-alerts", "shared:proxy-remove", "shared:proxy-check", "shared:proxy-set-expiry", "shared:proxy-apply-channel"],
  },
  {
    name: "assistant",
    file: "./assistant.js",
    channels: ["assistant:get-config", "assistant:set-config", "assistant:generate-plans", "assistant:stop", "assistant:chat-send", "assistant:chat-confirm", "assistant:chat-reset"],
  },
  {
    name: "trend",
    file: "./trend.js",
    channels: [
      "trend:quota", "trend:watch-add", "trend:watch-remove", "trend:watch-check", "trend:list-profiles",
      "trend:add-profile", "trend:update-profile", "trend:delete-profile", "trend:clear-hot", "trend:test-api-key",
      "trend:run-scan", "trend:get-dashboard", "trend:search", "trend:related", "trend:train", "trend:homepage",
      "trend:set-rules", "trend:refresh", "trend:open-video", "trend:copy-link", "trend:export",
      "trend:ai-key-get", "trend:ai-key-set", "trend:ai-key-clear", "trend:analyze", "trend:analyses-list",
      "trend:analyses-delete",
    ],
  },
  {
    name: "competitor",
    file: "./competitor.js",
    channels: [
      "competitor:get-state", "competitor:save-settings", "competitor:add-channel", "competitor:remove-channel",
      "competitor:scan", "competitor:scan-channel", "competitor:download", "competitor:choose-folder",
      "competitor:open-video", "competitor:test-api-key", "competitor:send-to-nurture",
    ],
  },
  {
    name: "nurture",
    file: "./nurture.js",
    channels: [
      "nurture:get-state", "nurture:save-settings", "nurture:save-profile", "nurture:remove-profile",
      "nurture:run", "nurture:stop", "nurture:try-comment", "nurture:open-comment", "nurture:save-group-source",
    ],
  },
];

/**
 * Dựng bộ nạp trễ. Trả về { ensure(name), isLoaded(name) } (dùng cho test và để nạp sẵn nếu cần).
 *
 * - ipcMain: đối tượng có handle(channel, fn) — ipcMain thật của Electron.
 * - makeCtx: hàm trả về những thứ dùng chung cấp cho nhóm; gọi một lần cho mỗi nhóm, lúc nhóm được nạp.
 * - load: cách import file của nhóm (thay được trong test).
 */
export function createLazyIpc({ ipcMain, makeCtx, groups = IPC_GROUPS, load = (file) => import(file), log = console }) {
  const loading = new Map(); // name -> Promise<Map<channel, handler>>

  function ensure(name) {
    if (loading.has(name)) return loading.get(name);
    const group = groups.find((g) => g.name === name);
    if (!group) return Promise.reject(new Error(`Không có nhóm IPC "${name}"`));
    const p = (async () => {
      const mod = await load(group.file);
      const handlers = new Map();
      const groupIpc = {
        handle(channel, fn) {
          if (!group.channels.includes(channel)) {
            // Kênh có trong file nhóm nhưng chưa khai trong IPC_GROUPS: giao diện sẽ không gọi tới được.
            log.error(`[ipc] Kênh "${channel}" của nhóm "${name}" chưa khai trong IPC_GROUPS (ipc/lazy-groups.js)`);
          }
          if (handlers.has(channel)) throw new Error(`Kênh IPC "${channel}" bị đăng ký hai lần trong nhóm "${name}"`);
          handlers.set(channel, fn);
        },
      };
      await mod.register(ctxWithIpc(makeCtx(), groupIpc));
      return handlers;
    })();
    // Nạp hỏng (thiếu file, lỗi cú pháp) thì quên đi để lần gọi sau thử lại, không kẹt mãi ở lỗi cũ.
    p.catch(() => { if (loading.get(name) === p) loading.delete(name); });
    loading.set(name, p);
    return p;
  }

  for (const group of groups) {
    for (const channel of group.channels) {
      ipcMain.handle(channel, async (event, ...args) => {
        const handlers = await ensure(group.name);
        const fn = handlers.get(channel);
        if (!fn) throw new Error(`Nhóm "${group.name}" không có handler cho kênh "${channel}"`);
        return fn(event, ...args);
      });
    }
  }

  return { ensure, isLoaded: (name) => loading.has(name) };
}

// Giữ nguyên các getter của ctx (mainWindow, sheetRunner phải đọc ra giá trị HIỆN TẠI): `{ ...ctx }` sẽ chép
// giá trị lúc nạp và làm mất tính "sống" đó, nên chép bằng property descriptor rồi mới gắn ipcMain của nhóm.
function ctxWithIpc(src, groupIpc) {
  const ctx = Object.create(null, Object.getOwnPropertyDescriptors(src || {}));
  Object.defineProperty(ctx, "ipcMain", { value: groupIpc, enumerable: true });
  return ctx;
}

export function registerLazyIpcGroups(opts) {
  return createLazyIpc(opts);
}
