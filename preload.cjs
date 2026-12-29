const { contextBridge, ipcRenderer, webFrame } = require("electron");

contextBridge.exposeInMainWorld("electronAPI", {
  // Cỡ chữ toàn app (thu/phóng cả giao diện). 1 = 100%.
  setZoom: (f) => { const n = Number(f); if (n >= 0.6 && n <= 1.6) webFrame.setZoomFactor(n); },
  selectFolder: () => ipcRenderer.invoke("select-folder"),
  selectFile: (options) => ipcRenderer.invoke("select-file", options),
  runScript: (scriptPath, args, options) =>
    ipcRenderer.invoke("run-script", scriptPath, args, options),
  stopScript: (scriptName) => ipcRenderer.invoke("script:stop", scriptName),
  saveRenderConfig: (config) =>
    ipcRenderer.invoke("save-render-config", config),
  loadRenderConfig: () => ipcRenderer.invoke("load-render-config"),
  openNewWindow: () => ipcRenderer.invoke("open-new-window"),
  downloadYtDlp: () => ipcRenderer.invoke("download-ytdlp"),
  getProjects: () => ipcRenderer.invoke("get-projects"),
  getProjectsWithMeta: () => ipcRenderer.invoke("get-projects-with-meta"),
  createProject: (projectName) =>
    ipcRenderer.invoke("create-project", projectName),
  deleteProject: (projectName) =>
    ipcRenderer.invoke("delete-project", projectName),
  saveProjectConfig: (projectName, config) =>
    ipcRenderer.invoke("save-project-config", projectName, config),
  loadProjectConfig: (projectName) =>
    ipcRenderer.invoke("load-project-config", projectName),
  getCurrentProject: () => ipcRenderer.invoke("get-current-project"),
  setCurrentProject: (projectName) =>
    ipcRenderer.invoke("set-current-project", projectName),
  setProjectLastRender: (projectName) =>
    ipcRenderer.invoke("set-project-last-render", projectName),
  setProjectStarred: (projectName, starred) =>
    ipcRenderer.invoke("set-project-starred", projectName, starred),
  syncConfigFiles: (configs) =>
    ipcRenderer.invoke("sync-config-files", configs),
  checkForUpdates: () => ipcRenderer.invoke("check-for-updates"),
  downloadUpdate: () => ipcRenderer.invoke("download-update"),
  installUpdate: () => ipcRenderer.invoke("install-update"),
  onUpdateStatus: (callback) => {
    ipcRenderer.on("update-status", (event, data) => callback(data));
  },
  onUpdateProgress: (callback) => {
    ipcRenderer.on("update-progress", (event, data) => callback(data));
  },
  removeUpdateListeners: () => {
    ipcRenderer.removeAllListeners("update-status");
    ipcRenderer.removeAllListeners("update-progress");
  },
  onScriptOutput: (callback) => {
    ipcRenderer.on("script-output", (event, data) => callback(data));
  },
  removeScriptOutputListener: () => {
    ipcRenderer.removeAllListeners("script-output");
  },
  detectGpuCodec: () => ipcRenderer.invoke("detect-gpu-codec"),
  // Khóa AI theo từng kênh (lưu tại máy, mã hóa; giao diện không bao giờ nhận lại khóa).
  ai: {
    keyGet: (name) => ipcRenderer.invoke("ai:key-get", name),
    keySet: (name, key) => ipcRenderer.invoke("ai:key-set", { name, key }),
    keyClear: (name) => ipcRenderer.invoke("ai:key-clear", name),
  },
  // Quyền truy cập tính năng (appFeatures) — phân quyền theo role, cập nhật realtime từ server.
  permissions: {
    get: () => ipcRenderer.invoke("permissions:get"),
    onChanged: (cb) => { const h = (_e, d) => cb(d); ipcRenderer.on("permissions:changed", h); return () => ipcRenderer.removeListener("permissions:changed", h); },
  },
  // Sinh ảnh bằng Veo3 (Google Flow API qua Puppeteer): quản lý account, chạy song song.
  veo3: {
    get: () => ipcRenderer.invoke("veo3:get"),
    addAccount: () => ipcRenderer.invoke("veo3:add-account"),
    removeAccount: (id) => ipcRenderer.invoke("veo3:remove-account", id),
    openLogin: (id) => ipcRenderer.invoke("veo3:open-login", id),
    importCookies: (accountId, text) => ipcRenderer.invoke("veo3:import-cookies", { accountId, text }),
    poolStatus: () => ipcRenderer.invoke("veo3:pool-status"),
    closeBrowser: (id) => ipcRenderer.invoke("veo3:close-browser", id),
    saveSettings: (s) => ipcRenderer.invoke("veo3:save-settings", s),
    run: (prompts) => ipcRenderer.invoke("veo3:run", prompts),
    stop: () => ipcRenderer.invoke("veo3:stop"),
    openFile: (p) => ipcRenderer.invoke("veo3:open-file", p),
    readImage: (p) => ipcRenderer.invoke("veo3:read-image", p),
    onProgress: (cb) => { const h = (_e, d) => cb(d); ipcRenderer.on("veo3:progress", h); return () => ipcRenderer.removeListener("veo3:progress", h); },
  },
  // Cài đặt yt-dlp dùng chung toàn app (không thuộc project nào).
  ytdlp: {
    getSettings: () => ipcRenderer.invoke("ytdlp:get-settings"),
    saveSettings: (s) => ipcRenderer.invoke("ytdlp:save-settings", s),
  },
  sheet: {
    testConnection: (s) => ipcRenderer.invoke("sheet:test-connection", s),
    channelsList: () => ipcRenderer.invoke("channels:list"),
    channelsUpdate: (id, body, oldName) => ipcRenderer.invoke("channels:update", { id, body, oldName }),
    channelsCreate: (body) => ipcRenderer.invoke("channels:create", { body }),
    channelsDelete: (id) => ipcRenderer.invoke("channels:delete", { id }),
    // Proxy tải riêng của kênh (lưu mã hóa trên máy; web chỉ nhận địa chỉ ip:port)
    dlProxyGet: (name, info = {}) => ipcRenderer.invoke("dlproxy:get", { name, gpmProfileId: info.gpmProfileId, webProxy: info.webProxy, videoSource: info.videoSource }),
    dlProxySet: (name, proxy) => ipcRenderer.invoke("dlproxy:set", { name, proxy }),
    dlProxyClear: (name) => ipcRenderer.invoke("dlproxy:clear", { name }),
    // Số video dựng cùng lúc riêng của kênh (lưu trên máy này; trống = theo số chung trong cài đặt)
    renderLimitGet: (name) => ipcRenderer.invoke("renderlimit:get", { name }),
    renderLimitSet: (name, value) => ipcRenderer.invoke("renderlimit:set", { name, value }),
    renderLimitClear: (name) => ipcRenderer.invoke("renderlimit:clear", { name }),
    channelsImportPick: () => ipcRenderer.invoke("channels:import-pick"),
    channelsImport: (rows, opts = {}) => ipcRenderer.invoke("channels:import", { rows, apply: !!opts.apply, removeMissing: !!opts.removeMissing }),
    batchesList: () => ipcRenderer.invoke("batches:list"),
    batchesCountVideos: (folder) => ipcRenderer.invoke("batches:count-videos", { folder }),
    batchesActionRun: (id, body) => ipcRenderer.invoke("batches:action-run", { id, body }),
    batchesSaveRender: (id, render) => ipcRenderer.invoke("batches:save-render", { id, render }),
    batchesApplyRender: (id, projectName) => ipcRenderer.invoke("batches:apply-render", { id, projectName }),
    batchesMarkRendered: (id, day) => ipcRenderer.invoke("batches:mark-rendered", { id, day }),
    batchesSchema: () => ipcRenderer.invoke("batches:schema"),
    batchesCreate: (body) => ipcRenderer.invoke("batches:create", { body }),
    batchesSaveLocal: (id, local) => ipcRenderer.invoke("batches:save-local", { id, local }),
    batchesUpdate: (id, body) => ipcRenderer.invoke("batches:update", { id, body }),
    batchesDelete: (id) => ipcRenderer.invoke("batches:delete", { id }),
    batchesAddChannel: (id, gpmProfileId, name) => ipcRenderer.invoke("batches:add-channel", { id, gpmProfileId, name }),
    batchesRemoveChannel: (id, gpmProfileId) => ipcRenderer.invoke("batches:remove-channel", { id, gpmProfileId }),
    channelStats: (days) => ipcRenderer.invoke("channels:stats", { days }),
    channelsManualSet: (id, patch) => ipcRenderer.invoke("channels:manual-set", { id, patch }),
    openLogs: () => ipcRenderer.invoke("logs:open"),
    channelVideos: (sheetName) => ipcRenderer.invoke("channels:videos", { sheetName }),
    syncProxy: () => ipcRenderer.invoke("channels:sync-proxy"),
    gpmSetProfileProxy: (profileId, rawProxy) => ipcRenderer.invoke("gpm:set-profile-proxy", { profileId, rawProxy }),
    loadSettings: () => ipcRenderer.invoke("sheet:load-settings"),
    saveSettings: (s) => ipcRenderer.invoke("sheet:save-settings", s),
    selectRoot: () => ipcRenderer.invoke("sheet:select-root"),
    start: () => ipcRenderer.invoke("sheet:start"),
    stop: () => ipcRenderer.invoke("sheet:stop"),
    runNow: (sheetName) => ipcRenderer.invoke("sheet:run-now", sheetName),
    testRender: (sheetName) => ipcRenderer.invoke("sheet:test-render", sheetName),
    // Video đã render nhưng chưa lên lịch (panel "Chờ đăng").
    pendingUploads: (sheetName) => ipcRenderer.invoke("sheet:pending-uploads", sheetName),
    // Đăng lại thủ công — chỉ upload lại file đã render, không tải/render lại.
    retryUpload: ({ sheetName, urls } = {}) => ipcRenderer.invoke("sheet:retry-upload", { sheetName, urls }),
    retryFailed: ({ sheetName, urls } = {}) => ipcRenderer.invoke("sheet:retry-failed", { sheetName, urls }),
    listStatsChannels: () => ipcRenderer.invoke("yt:list-channels"),
    refreshStats: () => ipcRenderer.invoke("yt:refresh-stats"),
    fetchSourceUrls: (sheetName, sortBy) => ipcRenderer.invoke("yt:fetch-source-urls", { sheetName, sortBy }),
    addUrls: (sheetName, urls) => ipcRenderer.invoke("channels:add-urls", { sheetName, urls }),
    aiTestOptimize: (sheetName, mode) => ipcRenderer.invoke("ai:test-optimize", { sheetName, mode }),
    aiTestImage: (filePath) => ipcRenderer.invoke("ai:test-image", { filePath }),
    videosAction: ({ sheetName, action, ids, filter } = {}) => ipcRenderer.invoke("channels:videos-action", { sheetName, action, ids, filter }),
    videosExcelPick: (sheetName) => ipcRenderer.invoke("channels:videos-excel-pick", { sheetName }),
    videosImportRows: ({ sheetName, rows, keepStatus } = {}) => ipcRenderer.invoke("channels:videos-import-rows", { sheetName, rows, keepStatus }),
    onEvent: (cb) => ipcRenderer.on("sheet:event", (e, data) => cb(data)),
    removeEventListener: () => ipcRenderer.removeAllListeners("sheet:event"),
    // Giám sát trên web: trạng thái kết nối tới server (chỉ đọc).
    monitorStatus: () => ipcRenderer.invoke("monitor:get-status"),
    // Tài khoản đang đăng nhập trên máy này
    accountGet: () => ipcRenderer.invoke("account:get"),
    accountCopyMachineId: () => ipcRenderer.invoke("account:copy-machine-id"),
    accountLogout: () => ipcRenderer.invoke("account:logout"),
    onMonitorStatus: (cb) => ipcRenderer.on("monitor:status", (e, data) => cb(data)),
    onChannelsChanged: (cb) => ipcRenderer.on("channels:changed", () => cb()),
    gpmTest: (gpmHost) => ipcRenderer.invoke("gpm:test", { gpmHost }),
    gpmListChannels: () => ipcRenderer.invoke("gpm:list-channels"),
    gpmListGroups: (gpmHost) => ipcRenderer.invoke("gpm:list-groups", { gpmHost }),
    gpmListProfilesFull: (gpmHost) => ipcRenderer.invoke("gpm:list-profiles-full", { gpmHost }),
    gpmGetProfileProxy: (profileId) => ipcRenderer.invoke("gpm:get-profile-proxy", { profileId }),
    gpmConnect: (args) => ipcRenderer.invoke("gpm:connect", args),
    gpmTestTelegram: (token, chatId, topicId) => ipcRenderer.invoke("gpm:test-telegram", { token, chatId, topicId }),
  },
  // Giai đoạn 2A — tab Composer (sheet/composer-ipc.js). Namespace RIÊNG, không đụng các khối
  // ở trên: mọi kênh mới của composer nằm gọn trong đây.
  composer: {
    presetsDir: () => ipcRenderer.invoke("composer:presetsDir"),
    list: () => ipcRenderer.invoke("composer:list"),
    load: (name) => ipcRenderer.invoke("composer:load", name),
    save: (preset) => ipcRenderer.invoke("composer:save", preset),
    delete: (name) => ipcRenderer.invoke("composer:delete", name),
    validate: (preset) => ipcRenderer.invoke("composer:validate", preset),
    pickAsset: (options) => ipcRenderer.invoke("composer:pickAsset", options),
    previewFrame: (opts) => ipcRenderer.invoke("composer:previewFrame", opts),
    // Giai đoạn 2B — canvas kéo thả: khung hình đại diện thật cho lớp background/overlay/video.
    extractThumb: (opts) => ipcRenderer.invoke("composer:extractThumb", opts),
    renderTest: (opts) => ipcRenderer.invoke("composer:renderTest", opts),
    onRenderTestLog: (cb) => ipcRenderer.on("composer:renderTestLog", (event, data) => cb(data)),
    removeRenderTestLogListener: () => ipcRenderer.removeAllListeners("composer:renderTestLog"),
  },
  // Tự động hoá: chạy trên profile GPM đã chọn (danh sách lấy từ GPM local).
  automation: {
    login: (opts) => ipcRenderer.invoke("automation:login", opts),
    changeThumb: (opts) => ipcRenderer.invoke("automation:change-thumb", opts),
    schedule: (opts) => ipcRenderer.invoke("automation:schedule", opts),
    distribute: (opts) => ipcRenderer.invoke("automation:distribute", opts),
    proxyCheck: (opts) => ipcRenderer.invoke("automation:proxy-check", opts),
    createChannel: (opts) => ipcRenderer.invoke("automation:create-channel", opts),
    // Tạo channel từ bản soạn đã duyệt (tab "Tạo kênh bằng AI"); kết quả từng profile về qua onChannelResult.
    createChannelPlan: (opts) => ipcRenderer.invoke("automation:create-channel-plan", opts),
    onChannelResult: (cb) => { const h = (_e, d) => cb(d); ipcRenderer.on("automation:channel-result", h); return () => ipcRenderer.removeListener("automation:channel-result", h); },
    changeGA: (opts) => ipcRenderer.invoke("automation:change-ga", opts),
    previewExcel: (opts) => ipcRenderer.invoke("automation:preview-excel", opts),
    previewRun: (opts) => ipcRenderer.invoke("automation:preview-run", opts),
    distributePreview: (opts) => ipcRenderer.invoke("automation:distribute-preview", opts),
    stop: () => ipcRenderer.invoke("automation:stop"),
    saveSample: (kind, opts = {}) => ipcRenderer.invoke("excel-sample:save", { kind, direct: !!opts.direct }),
    onLog: (cb) => ipcRenderer.on("automation:log", (event, msg) => cb(msg)),
    removeLogListener: () => ipcRenderer.removeAllListeners("automation:log"),
  },
  // Trợ lý AI — soạn nội dung kênh từ kênh đối thủ. Khóa API không bao giờ đi qua đây về giao diện.
  twitch: {
    getState: () => ipcRenderer.invoke("twitch:get-state"),
    saveSettings: (settings) => ipcRenderer.invoke("twitch:save-settings", { settings }),
    scan: () => ipcRenderer.invoke("twitch:scan"),
    download: (logins) => ipcRenderer.invoke("twitch:download", { logins }),
    runAll: () => ipcRenderer.invoke("twitch:run-all"),
    stop: () => ipcRenderer.invoke("twitch:stop"),
    openFolder: () => ipcRenderer.invoke("twitch:open-folder"),
    setProxies: (text) => ipcRenderer.invoke("twitch:set-proxies", { text }),
    onEvent: (cb) => { const h = (_e, d) => cb(d); ipcRenderer.on("twitch:event", h); return () => ipcRenderer.removeListener("twitch:event", h); },
  },
  onboard: {
    getState: () => ipcRenderer.invoke("onboard:get-state"),
    check: () => ipcRenderer.invoke("onboard:check"),
    add: (text) => ipcRenderer.invoke("onboard:add", { text }),
    saveSettings: (settings) => ipcRenderer.invoke("onboard:save-settings", { settings }),
    start: () => ipcRenderer.invoke("onboard:start"),
    pause: () => ipcRenderer.invoke("onboard:pause"),
    skipWait: () => ipcRenderer.invoke("onboard:skip-wait"),
    retry: (id) => ipcRenderer.invoke("onboard:retry", { id }),
    remove: (id) => ipcRenderer.invoke("onboard:remove", { id }),
    addToChannels: (id) => ipcRenderer.invoke("onboard:add-to-channels", { id }),
    finishNow: (id) => ipcRenderer.invoke("onboard:finish-now", { id }),
    fillBackgrounds: (id) => ipcRenderer.invoke("onboard:fill-backgrounds", { id }),
    stopBackgrounds: () => ipcRenderer.invoke("onboard:stop-backgrounds"),
    onEvent: (cb) => { const h = (_e, d) => cb(d); ipcRenderer.on("onboard:event", h); return () => ipcRenderer.removeListener("onboard:event", h); },
  },
  shared: {
    get: () => ipcRenderer.invoke("shared:get"),
    setYoutubeKey: (apiKey) => ipcRenderer.invoke("shared:set-youtube-key", { apiKey }),
    adoptYoutubeKey: () => ipcRenderer.invoke("shared:adopt-youtube-key"),
    setGpmHost: (gpmHost) => ipcRenderer.invoke("shared:set-gpm-host", { gpmHost }),
    proxyAdd: (text, expiresAt) => ipcRenderer.invoke("shared:proxy-add", { text, expiresAt }),
    proxyApplyChannel: (channelId, proxyId) => ipcRenderer.invoke("shared:proxy-apply-channel", { channelId, proxyId }),
    proxySetExpiry: (ids, date) => ipcRenderer.invoke("shared:proxy-set-expiry", { ids, date }),
    proxyRemove: (id) => ipcRenderer.invoke("shared:proxy-remove", { id }),
    proxyCheck: (ids) => ipcRenderer.invoke("shared:proxy-check", { ids }),
    setStockKey: (provider, apiKey) => ipcRenderer.invoke("shared:set-stock-key", { provider, apiKey }),
    testGpm: (gpmHost) => ipcRenderer.invoke("shared:test-gpm", { gpmHost }),
  },
  assistant: {
    getConfig: () => ipcRenderer.invoke("assistant:get-config"),
    setConfig: (patch) => ipcRenderer.invoke("assistant:set-config", patch),
    generatePlans: (opts) => ipcRenderer.invoke("assistant:generate-plans", opts),
    stop: () => ipcRenderer.invoke("assistant:stop"),
    chatSend: (msg) => ipcRenderer.invoke("assistant:chat-send", msg),
    chatConfirm: (ans) => ipcRenderer.invoke("assistant:chat-confirm", ans),
    chatReset: () => ipcRenderer.invoke("assistant:chat-reset"),
    onChatEvent: (cb) => { const h = (_e, d) => cb(d); ipcRenderer.on("assistant:chat-event", h); return () => ipcRenderer.removeListener("assistant:chat-event", h); },
    onOpenTab: (cb) => { const h = (_e, d) => cb(d); ipcRenderer.on("assistant:open-tab", h); return () => ipcRenderer.removeListener("assistant:open-tab", h); },
    onEvent: (cb) => { const h = (_e, d) => cb(d); ipcRenderer.on("assistant:event", h); return () => ipcRenderer.removeListener("assistant:event", h); },
  },
  // Video đối thủ — quét + tải video nổi bật từ các kênh Youtube đối thủ (spec §5).
  competitor: {
    getState: () => ipcRenderer.invoke("competitor:get-state"),
    saveSettings: (settings) => ipcRenderer.invoke("competitor:save-settings", { settings }),
    addChannel: (input) => ipcRenderer.invoke("competitor:add-channel", { input }),
    removeChannel: (channelId) => ipcRenderer.invoke("competitor:remove-channel", { channelId }),
    scan: () => ipcRenderer.invoke("competitor:scan"),
    scanChannel: (channelId) => ipcRenderer.invoke("competitor:scan-channel", { channelId }),
    download: (videoIds, options) => ipcRenderer.invoke("competitor:download", { videoIds, options }),
    chooseFolder: () => ipcRenderer.invoke("competitor:choose-folder"),
    openVideo: (videoId) => ipcRenderer.invoke("competitor:open-video", { videoId }),
    sendToNurture: (videoIds, gpmProfileIds) => ipcRenderer.invoke("competitor:send-to-nurture", { videoIds, gpmProfileIds }),
    testApiKey: (apiKey) => ipcRenderer.invoke("competitor:test-api-key", { apiKey }),
    onProgress: (cb) => { const h = (_e, d) => cb(d); ipcRenderer.on("competitor:progress", h); return () => ipcRenderer.removeListener("competitor:progress", h); },
  },
  // Trend Research - Nghiên cứu video tiềm năng
  trend: {
    listProfiles: () => ipcRenderer.invoke("trend:list-profiles"),
    addProfile: (profile) => ipcRenderer.invoke("trend:add-profile", profile),
    updateProfile: (id, updates) => ipcRenderer.invoke("trend:update-profile", { id, updates }),
    deleteProfile: (id) => ipcRenderer.invoke("trend:delete-profile", id),
    testApiKey: (apiKey) => ipcRenderer.invoke("trend:test-api-key", apiKey),
    runScan: (profileId) => ipcRenderer.invoke("trend:run-scan", profileId),
    getDashboard: (profileId, filters) => ipcRenderer.invoke("trend:get-dashboard", { profileId, filters }),
    search: (profileId, keyword, options) => ipcRenderer.invoke("trend:search", { profileId, keyword, options }),
    related: (profileId, videoUrl, options) => ipcRenderer.invoke("trend:related", { profileId, videoUrl, options }),
    train: (profileId, gpmProfileId, keywords, videosPerKeyword) => ipcRenderer.invoke("trend:train", { profileId, gpmProfileId, keywords, videosPerKeyword }),
    setRules: (profileId, rules) => ipcRenderer.invoke("trend:set-rules", { profileId, rules }),
    quota: (profileId) => ipcRenderer.invoke("trend:quota", { profileId }),
    watchAdd: (profileId, input) => ipcRenderer.invoke("trend:watch-add", { profileId, input }),
    watchRemove: (profileId, channelId) => ipcRenderer.invoke("trend:watch-remove", { profileId, channelId }),
    watchCheck: (profileId, channelId) => ipcRenderer.invoke("trend:watch-check", { profileId, channelId }),
    refresh: (profileId, maxAgeDays) => ipcRenderer.invoke("trend:refresh", { profileId, maxAgeDays }),
    openVideo: (profileId, videoId) => ipcRenderer.invoke("trend:open-video", { profileId, videoId }),
    copyLink: (videoId) => ipcRenderer.invoke("trend:copy-link", { videoId }),
    homepage: (profileId, rounds) => ipcRenderer.invoke("trend:homepage", { profileId, rounds }),
    onTrainProgress: (cb) => { const h = (_e, d) => cb(d); ipcRenderer.on("trend:train-progress", h); return () => ipcRenderer.removeListener("trend:train-progress", h); },
    export: (profileId, filters) => ipcRenderer.invoke("trend:export", { profileId, filters }),
    // AI Analysis - khóa riêng cho phân tích trend (không dùng khóa của kênh)
    aiKeyGet: () => ipcRenderer.invoke("trend:ai-key-get"),
    aiKeySet: (key) => ipcRenderer.invoke("trend:ai-key-set", { key }),
    aiKeyClear: () => ipcRenderer.invoke("trend:ai-key-clear"),
    analyze: (profileId, videoIds, options) => ipcRenderer.invoke("trend:analyze", { profileId, videoIds, options }),
    analysesList: (profileId) => ipcRenderer.invoke("trend:analyses-list", { profileId }),
    analysesDelete: (profileId, id) => ipcRenderer.invoke("trend:analyses-delete", { profileId, id }),
    onProgress: (cb) => ipcRenderer.on("trend:progress", (event, data) => cb(data)),
    removeProgressListener: () => ipcRenderer.removeAllListeners("trend:progress"),
    // Background scan completion notification (from scheduler)
    onScanComplete: (cb) => { const h = (_e, d) => cb(d); ipcRenderer.on("trend:scan-complete", h); return () => ipcRenderer.removeListener("trend:scan-complete", h); },
    // Clear hot count for a profile
    clearHot: (profileId) => ipcRenderer.invoke("trend:clear-hot", { profileId }),
  },
  // Nuôi kênh (spec §6) — tự động xem/like/comment trên các GPM profile để giữ tương tác tự nhiên.
  nurture: {
    getState: () => ipcRenderer.invoke("nurture:get-state"),
    saveSettings: (settings) => ipcRenderer.invoke("nurture:save-settings", { settings }),
    saveProfile: (profile) => ipcRenderer.invoke("nurture:save-profile", { profile }),
    removeProfile: (id) => ipcRenderer.invoke("nurture:remove-profile", { id }),
    run: (profileIds) => ipcRenderer.invoke("nurture:run", { profileIds }),
    stop: () => ipcRenderer.invoke("nurture:stop"),
    onProgress: (cb) => { const h = (_e, d) => cb(d); ipcRenderer.on("nurture:progress", h); return () => ipcRenderer.removeListener("nurture:progress", h); },
  },
});
