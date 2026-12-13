/* Đổi emoji dùng làm icon (▶ 📁 ⚙️ 🗑️ …) trên NÚT, TIÊU ĐỀ, NHÃN thành icon nét mảnh một màu (bộ Lucide, như app Công nợ).
 *
 * - App có ~90 loại emoji rải trong HTML và hơn 20 file JS; thay tay từng chỗ dễ sót và dễ vỡ, nên làm một lớp hiển thị:
 *   quét DOM lúc mở và theo dõi DOM thay đổi (MutationObserver, gom theo khung hình) để đổi cả nút do JS vẽ ra sau.
 * - Chỉ đụng tới text bên trong các phần tử giao diện (TARGET). Không đụng log, ô nhập, <pre>, <code>, ô chọn
 *   (<option> không chứa được SVG nên chỉ bỏ emoji).
 * - Emoji không có trong bảng thì bỏ đi (giữ chữ), để không còn icon kiểu sticker lẫn với icon nét.
 * - Không đổi chữ của nút, chỉ thay ký tự emoji, nên code đọc/ghi textContent vẫn chạy như cũ.
 */
(function () {
  "use strict";
  const SVG_NS = "http://www.w3.org/2000/svg";
  // Đường vẽ lấy từ Lucide (ISC). Mỗi mục: danh sách phần tử [tag, thuộc tính] hoặc chuỗi path "d".
  const P = {
    play: ["M6 3l14 9-14 9V3z"],
    square: [["rect", { x: 6, y: 6, width: 12, height: 12, rx: 1 }]],
    pause: [["rect", { x: 14, y: 4, width: 4, height: 16, rx: 1 }], ["rect", { x: 6, y: 4, width: 4, height: 16, rx: 1 }]],
    skip: ["m5 4 10 8-10 8V4z", "M19 5v14"],
    refresh: ["M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8", "M21 3v5h-5", "M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16", "M8 16H3v5"],
    download: ["M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4", "m7 10 5 5 5-5", "M12 15V3"],
    upload: ["M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4", "m17 8-5-5-5 5", "M12 3v12"],
    folder: ["M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"],
    file: ["M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z", "M14 2v4a2 2 0 0 0 2 2h4", "M10 9H8", "M16 13H8", "M16 17H8"],
    clipboard: [["rect", { x: 8, y: 2, width: 8, height: 4, rx: 1 }], "M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"],
    pencil: ["M21.17 6.81a1 1 0 0 0-3.99-3.98L3.84 16.17a2 2 0 0 0-.5.83l-1.32 4.35a.5.5 0 0 0 .62.62l4.35-1.32a2 2 0 0 0 .83-.5z", "m15 5 4 4"],
    settings: ["M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z", ["circle", { cx: 12, cy: 12, r: 3 }]],
    wrench: ["M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"],
    trash: ["M3 6h18", "M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6", "M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2", "M10 11v6", "M14 11v6"],
    flask: ["M10 2v7.31", "M14 9.3V1.99", "M8.5 2h7", "M14 9.3a6.5 6.5 0 1 1-4 0", "M5.52 16h12.96"],
    image: [["rect", { x: 3, y: 3, width: 18, height: 18, rx: 2 }], ["circle", { cx: 9, cy: 9, r: 2 }], "m21 15-3.09-3.09a2 2 0 0 0-2.82 0L6 21"],
    film: [["rect", { x: 2, y: 2, width: 20, height: 20, rx: 2.18 }], "M7 2v20", "M17 2v20", "M2 12h20", "M2 7h5", "M2 17h5", "M17 17h5", "M17 7h5"],
    eye: ["M2.06 12.35a1 1 0 0 1 0-.7 10.75 10.75 0 0 1 19.88 0 1 1 0 0 1 0 .7 10.75 10.75 0 0 1-19.88 0", ["circle", { cx: 12, cy: 12, r: 3 }]],
    plug: ["M12 22v-5", "M9 8V2", "M15 8V2", "M18 8v5a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V8Z"],
    link: ["M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71", "M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"],
    globe: [["circle", { cx: 12, cy: 12, r: 10 }], "M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20", "M2 12h20"],
    key: ["m15.5 7.5 2.3 2.3a1 1 0 0 0 1.4 0l2.1-2.1a1 1 0 0 0 0-1.4L19 4", "m21 2-9.6 9.6", ["circle", { cx: 7.5, cy: 15.5, r: 5.5 }]],
    lock: [["rect", { x: 3, y: 11, width: 18, height: 11, rx: 2 }], "M7 11V7a5 5 0 0 1 10 0v4"],
    unlock: [["rect", { x: 3, y: 11, width: 18, height: 11, rx: 2 }], "M7 11V7a5 5 0 0 1 9.9-1"],
    eraser: ["m7 21-4.3-4.3c-1-1-1-2.5 0-3.4l9.6-9.6c1-1 2.5-1 3.4 0l5.6 5.6c1 1 1 2.5 0 3.4L13 21", "M22 21H7", "m5 11 9 9"],
    clock: [["circle", { cx: 12, cy: 12, r: 10 }], "M12 6v6l4 2"],
    bulb: ["M15 14c.2-1 .7-1.7 1.5-2.5 1-.9 1.5-2.2 1.5-3.5A6 6 0 0 0 6 8c0 1 .2 2.2 1.5 3.5.7.7 1.3 1.5 1.5 2.5", "M9 18h6", "M10 22h4"],
    palette: [["circle", { cx: 13.5, cy: 6.5, r: 0.5 }], ["circle", { cx: 17.5, cy: 10.5, r: 0.5 }], ["circle", { cx: 8.5, cy: 7.5, r: 0.5 }], ["circle", { cx: 6.5, cy: 12.5, r: 0.5 }], "M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10c.93 0 1.65-.75 1.65-1.69 0-.44-.18-.84-.44-1.13-.29-.29-.44-.65-.44-1.13a1.64 1.64 0 0 1 1.67-1.67h2c3.05 0 5.55-2.5 5.55-5.55C21.97 6.01 17.46 2 12 2z"],
    search: ["m21 21-4.34-4.34", ["circle", { cx: 11, cy: 11, r: 8 }]],
    calendar: ["M8 2v4", "M16 2v4", ["rect", { x: 3, y: 4, width: 18, height: 18, rx: 2 }], "M3 10h18"],
    save: ["M15.2 3a2 2 0 0 1 1.4.6l3.8 3.8a2 2 0 0 1 .6 1.4V19a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z", "M17 21v-7a1 1 0 0 0-1-1H8a1 1 0 0 0-1 1v7", "M7 3v4a1 1 0 0 0 1 1h7"],
    plus: ["M5 12h14", "M12 5v14"],
    x: ["M18 6 6 18", "m6 6 12 12"],
    check: ["M20 6 9 17l-5-5"],
    alert: ["m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3", "M12 9v4", "M12 17h.01"],
    target: [["circle", { cx: 12, cy: 12, r: 10 }], ["circle", { cx: 12, cy: 12, r: 6 }], ["circle", { cx: 12, cy: 12, r: 2 }]],
    tag: ["M12.59 2.59A2 2 0 0 0 11.17 2H4a2 2 0 0 0-2 2v7.17a2 2 0 0 0 .59 1.42l8.7 8.7a2.43 2.43 0 0 0 3.42 0l6.58-6.58a2.43 2.43 0 0 0 0-3.42z", ["circle", { cx: 7.5, cy: 7.5, r: 0.5 }]],
    moon: ["M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"],
    sun: [["circle", { cx: 12, cy: 12, r: 4 }], "M12 2v2", "M12 20v2", "m4.93 4.93 1.41 1.41", "m17.66 17.66 1.41 1.41", "M2 12h2", "M20 12h2", "m6.34 17.66-1.41 1.41", "m19.07 4.93-1.41 1.41"],
    monitor: [["rect", { x: 2, y: 3, width: 20, height: 14, rx: 2 }], "M8 21h8", "M12 17v4"],
    logout: ["M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4", "m16 17 5-5-5-5", "M21 12H9"],
    coins: [["circle", { cx: 8, cy: 8, r: 6 }], "M18.09 10.37A6 6 0 1 1 10.34 18", "M7 6h1v4", "m16.71 13.88.7.71-2.82 2.82"],
    package: ["M11 21.73a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73z", "M12 22V12", "m3.3 7 8.7 5 8.7-5"],
    puzzle: ["M15.39 4.39a1 1 0 0 0 1.68-.474 2.5 2.5 0 1 1 3.014 3.015 1 1 0 0 0-.474 1.68l1.683 1.682a2.414 2.414 0 0 1 0 3.414L19.61 15.39a1 1 0 0 1-1.68-.474 2.5 2.5 0 1 0-3.014 3.015 1 1 0 0 1 .474 1.68l-1.683 1.682a2.414 2.414 0 0 1-3.414 0L8.61 19.61a1 1 0 0 0-1.68.474 2.5 2.5 0 1 1-3.014-3.015 1 1 0 0 0 .474-1.68l-1.683-1.682a2.414 2.414 0 0 1 0-3.414L4.39 8.61a1 1 0 0 1 1.68.474 2.5 2.5 0 1 0 3.014-3.015 1 1 0 0 1-.474-1.68l1.683-1.682a2.414 2.414 0 0 1 3.414 0z"],
    sparkles: ["M9.94 15.5A2 2 0 0 0 8.5 14.06l-6.14-1.58a.5.5 0 0 1 0-.96L8.5 9.94A2 2 0 0 0 9.94 8.5l1.58-6.14a.5.5 0 0 1 .96 0L14.06 8.5A2 2 0 0 0 15.5 9.94l6.14 1.58a.5.5 0 0 1 0 .96L15.5 14.06a2 2 0 0 0-1.44 1.44l-1.58 6.14a.5.5 0 0 1-.96 0z", "M20 3v4", "M22 5h-4"],
    zap: ["M4 14a1 1 0 0 1-.78-1.63l9.9-10.2a.5.5 0 0 1 .86.46l-1.92 6.02A1 1 0 0 0 13 10h7a1 1 0 0 1 .78 1.63l-9.9 10.2a.5.5 0 0 1-.86-.46l1.92-6.02A1 1 0 0 0 11 14z"],
    flame: ["M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.07-2.14-.22-4.05 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.15.43-2.29 1-3a2.5 2.5 0 0 0 2.5 2.5z"],
    pin: ["M12 17v5", "M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"],
    arrow: ["M5 12h14", "m12 5 7 7-7 7"],
    ticket: ["M2 9a3 3 0 0 1 0 6v2a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-2a3 3 0 0 1 0-6V7a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2Z", "M13 5v2", "M13 17v2", "M13 11v2"],
    flag: ["M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z", "M4 22v-7"],
    help: [["circle", { cx: 12, cy: 12, r: 10 }], "M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3", "M12 17h.01"],
    bot: ["M12 8V4H8", ["rect", { x: 4, y: 8, width: 16, height: 12, rx: 2 }], "M2 14h2", "M20 14h2", "M15 13v2", "M9 13v2"],
    mail: [["rect", { x: 2, y: 4, width: 20, height: 16, rx: 2 }], "m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7"],
    chart: ["M3 3v16a2 2 0 0 0 2 2h16", "M18 17V9", "M13 17V5", "M8 17v-3"],
    user: [["circle", { cx: 12, cy: 8, r: 5 }], "M20 21a8 8 0 0 0-16 0"],
    bell: ["M10.27 21a2 2 0 0 0 3.46 0", "M3.26 15.33A1 1 0 0 0 4 17h16a1 1 0 0 0 .74-1.67C19.41 13.96 18 12.5 18 8A6 6 0 0 0 6 8c0 4.5-1.41 5.96-2.74 7.33"],
    music: ["M9 18V5l12-2v13", ["circle", { cx: 6, cy: 18, r: 3 }], ["circle", { cx: 18, cy: 16, r: 3 }]],
    scissors: [["circle", { cx: 6, cy: 6, r: 3 }], "M8.12 8.12 12 12", "M20 4 8.12 15.88", ["circle", { cx: 6, cy: 18, r: 3 }], "M14.8 14.8 20 20"],
    dot: [["circle", { cx: 12, cy: 12, r: 5, fill: "currentColor" }]],
  };
  // Emoji → [icon, lớp màu tuỳ chọn]
  const MAP = {
    "▶": "play", "🚀": "play", "⏹": "square", "⏸": "pause", "⏭": "skip", "⏩": "skip", "🔄": "refresh", "🔁": "refresh", "♻": "refresh",
    "⬇": "download", "📥": "download", "⬆": "upload", "📤": "upload", "📁": "folder", "📂": "folder", "🗂": "folder",
    "📄": "file", "📜": "file", "📝": "pencil", "📃": "file", "📑": "file", "📋": "clipboard", "✏": "pencil", "✎": "pencil", "🖊": "pencil", "🖋": "pencil",
    "⚙": "settings", "🔧": "wrench", "🛠": "wrench", "🗑": "trash", "🧪": "flask", "🔬": "flask", "🖼": "image", "📸": "image", "📷": "image", "🎞": "film",
    "🎬": "film", "🎥": "film", "📹": "film", "👁": "eye", "👀": "eye", "🔌": "plug", "🔗": "link", "🌐": "globe", "🔑": "key", "🔐": "lock", "🔒": "lock",
    "🔓": "unlock", "🧹": "eraser", "⏱": "clock", "⏳": "clock", "⌛": "clock", "🕐": "clock", "💡": "bulb", "🎨": "palette", "🔍": "search", "🔎": "search",
    "📅": "calendar", "📆": "calendar", "🗓": "calendar", "💾": "save", "➕": "plus", "✕": "x", "✖": "x", "❌": ["x", "ui-ico-bad"],
    "✅": ["check", "ui-ico-ok"], "✓": "check", "✔": "check", "☑": "check", "👍": "check", "⚠": ["alert", "ui-ico-warn"], "🎯": "target", "🏷": "tag",
    "🌙": "moon", "☀": "sun", "🖥": "monitor", "💻": "monitor", "🚪": "logout", "💰": "coins", "💵": "coins", "📦": "package", "🧩": "puzzle",
    "✨": "sparkles", "🎉": "sparkles", "⚡": "zap", "🔥": "flame", "📌": "pin", "📍": "pin", "👉": "arrow", "➡": "arrow", "🎫": "ticket", "🏁": "flag",
    "🚩": "flag", "❓": "help", "❔": "help", "ℹ": "help", "🤖": "bot", "📧": "mail", "✉": "mail", "📊": "chart", "📈": "chart", "👤": "user", "👥": "user",
    "🔔": "bell", "🎵": "music", "🎶": "music", "✂": "scissors", "🍪": "key",
    "🔴": ["dot", "ui-ico-bad"], "🟢": ["dot", "ui-ico-ok"], "🟡": ["dot", "ui-ico-warn"], "🟠": ["dot", "ui-ico-warn"], "🔵": ["dot", "ui-ico-info"], "⚪": "dot",
  };
  // Emoji (kể cả biến thể ️ và ký tự nối) — dùng cờ u để bắt đúng ký tự ngoài BMP
  const EMOJI_RE = /(?:[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B06}\u{2B07}\u{2B50}\u{23E9}-\u{23FA}\u{25B6}\u{2139}\u{2194}-\u{21AA}\u{2705}\u{274C}\u{2753}-\u{2755}])\u{FE0F}?(?:\u{200D}[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]\u{FE0F}?)*/gu;
  const TARGET = "button, h1, h2, h3, h4, h5, h6, summary, label, legend, th, a, .icon, .tab-label, .card-section-title, .ccc-title, .cv-sep, .vv-pill, .chip, .badge, .pill, [role='tab'], [role='menuitem'], .settings-menu-item, .modal-header, .section-title, .card-title";
  const SKIP = "pre, code, textarea, input, script, style, svg, [contenteditable=''], [contenteditable='true'], .sw-log, .output, .log, .ui-ico-skip";

  const cache = new Map();
  function makeIcon(name, cls) {
    let tpl = cache.get(name);
    if (!tpl) {
      tpl = document.createElementNS(SVG_NS, "svg");
      for (const [k, v] of Object.entries({ viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "stroke-width": "2", "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true" })) tpl.setAttribute(k, v);
      for (const part of P[name]) {
        const [tag, attrs] = typeof part === "string" ? ["path", { d: part }] : part;
        const n = document.createElementNS(SVG_NS, tag);
        for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v));
        tpl.append(n);
      }
      cache.set(name, tpl);
    }
    const svg = tpl.cloneNode(true);
    svg.setAttribute("class", "ui-ico" + (cls ? " " + cls : ""));
    return svg;
  }
  function lookup(e) {
    const base = e.replace(/[\u{FE0F}\u{200D}]/gu, "");
    const hit = MAP[base] || MAP[[...base][0]];
    if (!hit) return null;
    return Array.isArray(hit) ? { name: hit[0], cls: hit[1] } : { name: hit };
  }

  function fixTextNode(t) {
    const parent = t.parentElement;
    if (!parent) return;
    const text = t.nodeValue;
    EMOJI_RE.lastIndex = 0;
    if (!EMOJI_RE.test(text)) return;
    if (parent.closest(SKIP)) return;
    // <option>/<select>: không chứa được SVG → chỉ bỏ emoji
    if (parent.closest("option, select, optgroup, title")) { t.nodeValue = text.replace(EMOJI_RE, "").replace(/^\s+/, ""); return; }
    if (!parent.closest(TARGET)) return;
    const frag = document.createDocumentFragment();
    let last = 0, m;
    EMOJI_RE.lastIndex = 0;
    while ((m = EMOJI_RE.exec(text))) {
      let before = text.slice(last, m.index);
      if (before) frag.append(before);
      const ic = lookup(m[0]);
      if (ic) frag.append(makeIcon(ic.name, ic.cls));
      last = m.index + m[0].length;
      // bỏ khoảng trắng ngay sau emoji ở đầu chữ: icon đã có khoảng cách riêng
      if (ic && text[last] === " ") last++;
      else if (!ic && text[last] === " " && (m.index === 0 || /\s$/.test(before))) last++;
    }
    if (last < text.length) frag.append(text.slice(last));
    t.replaceWith(frag);
  }

  function scan(root) {
    if (!root) return;
    if (root.nodeType === 3) { fixTextNode(root); return; }
    if (root.nodeType !== 1 && root.nodeType !== 11) return;
    if (root.nodeType === 1 && root.closest(SKIP)) return;
    EMOJI_RE.lastIndex = 0;
    if (!EMOJI_RE.test(root.textContent || "")) return;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const nodes = [];
    for (let n = walker.nextNode(); n; n = walker.nextNode()) nodes.push(n);
    nodes.forEach(fixTextNode);
  }

  let queue = new Set(), scheduled = false;
  function flush() {
    scheduled = false;
    const items = queue; queue = new Set();
    for (const n of items) if (n.isConnected) scan(n);
  }
  function enqueue(n) {
    queue.add(n);
    if (!scheduled) { scheduled = true; requestAnimationFrame(flush); }
  }
  function start() {
    scan(document.body);
    new MutationObserver((muts) => {
      for (const m of muts) {
        if (m.type === "characterData") enqueue(m.target);
        else for (const n of m.addedNodes) if (n.nodeType === 1 || n.nodeType === 3) enqueue(n);
      }
    }).observe(document.body, { childList: true, subtree: true, characterData: true });
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
  window.UiIcons = { scan, makeIcon };
})();
