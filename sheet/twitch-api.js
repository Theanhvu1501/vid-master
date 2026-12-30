/**
 * Đọc dữ liệu công khai của Twitch: danh sách kênh đang live, phần About (để tìm link YouTube) và các buổi live cũ (VOD).
 * Dùng cổng dữ liệu mà chính trang twitch.tv gọi (gql.twitch.tv) với mã ứng dụng công khai của trang web —
 * không cần đăng nhập, không cần khóa. Đây KHÔNG phải API chính thức có cam kết: Twitch đổi thì phải sửa ở đây.
 * `fetchFn` truyền vào được để test.
 */

const GQL_URL = "https://gql.twitch.tv/gql";
const WEB_CLIENT_ID = "kimne78kx3ncx6brgo4mv6wki5h1ko";
const PAGE = 30;          // danh sách chung: Twitch chỉ cho tối đa 30 kênh mỗi lần hỏi
const PAGE_IN_GAME = 100; // trong một danh mục thì cho tới 100. Twitch hiện từ chối trang thứ hai, nên lấy trang đầu càng đầy càng tốt.

async function gql(query, variables, { fetchFn = globalThis.fetch, signal } = {}) {
  let lastErr = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (signal && signal.aborted) throw new Error("đã dừng");
    try {
      const res = await fetchFn(GQL_URL, { method: "POST", signal, headers: { "Client-ID": WEB_CLIENT_ID, "Content-Type": "application/json" }, body: JSON.stringify({ query, variables }) });
      if (!res.ok) throw new Error(`Twitch trả HTTP ${res.status}`);
      const body = await res.json();
      if (body && Array.isArray(body.errors) && body.errors.length && !body.data) throw new Error("Twitch báo lỗi: " + String(body.errors[0].message || "không rõ"));
      return (body && body.data) || {};
    } catch (e) {
      if (signal && signal.aborted) throw new Error("đã dừng");
      lastErr = e;
      await new Promise((r) => setTimeout(r, 600 * (attempt + 1)));
    }
  }
  throw lastErr;
}

const RESERVED = new Set(["watch", "playlist", "shorts", "live", "embed", "results", "feed", "hashtag", "premium", "gaming", "music", "redirect", "clip", "post", "t", "about", "account", "subscription_center"]);

/** Chuẩn hóa một link kênh YouTube; trả "" nếu không phải link kênh (link video, playlist... không tính). */
export function youtubeChannelUrl(raw) {
  const m = /(?:https?:\/\/)?(?:www\.|m\.)?youtube\.com\/([^\s"'<>)\]]+)/i.exec(String(raw || ""));
  if (!m) return "";
  // Link nằm giữa câu hay dính dấu câu ở cuối ("...@abc, cảm ơn") -> gọt đi.
  const parts = m[1].split(/[?#]/)[0].replace(/[.,;:!]+$/, "").split("/").filter(Boolean);
  if (!parts.length) return "";
  const head = parts[0];
  if (head.startsWith("@")) return "https://www.youtube.com/" + head;
  if (["channel", "c", "user"].includes(head.toLowerCase())) return parts[1] ? `https://www.youtube.com/${head.toLowerCase()}/${parts[1]}` : "";
  if (RESERVED.has(head.toLowerCase())) return "";
  return "https://www.youtube.com/" + head;
}

/** Tìm mọi link kênh YouTube trong một loạt chuỗi (link mạng xã hội, link và chữ ở các ô About, mô tả kênh). Không lặp. */
export function findYoutubeLinks(texts) {
  const out = [], seen = new Set();
  for (const t of texts || []) {
    for (const hit of String(t || "").match(/(?:https?:\/\/)?(?:www\.|m\.)?youtube\.com\/[^\s"'<>)\]]+/gi) || []) {
      const url = youtubeChannelUrl(hit), key = url.toLowerCase();
      if (url && !seen.has(key)) { seen.add(key); out.push(url); }
    }
  }
  return out;
}

const STREAM_FIELDS = "id title viewersCount language broadcaster { login displayName } game { name slug }";
const toStream = (n) => ({
  login: String(n?.broadcaster?.login || "").toLowerCase(), displayName: n?.broadcaster?.displayName || n?.broadcaster?.login || "",
  viewers: Number(n?.viewersCount) || 0, language: String(n?.language || "").toLowerCase(), title: n?.title || "", game: n?.game?.name || "",
});

/** Tìm danh mục (game) theo tên hoặc slug người dùng gõ. Trả { name, slug } hoặc null. */
export async function findCategory(input, opts) {
  const text = String(input || "").trim();
  if (!text) return null;
  const slug = text.toLowerCase().replace(/^https?:\/\/(www\.)?twitch\.tv\/directory\/(category|game)\//, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  const d = await gql("query($slug:String!,$name:String!){ bySlug: game(slug:$slug){ name slug } byName: game(name:$name){ name slug } }", { slug, name: text }, opts);
  const g = d.bySlug || d.byName;
  return g ? { name: g.name, slug: g.slug } : null;
}

/**
 * Tìm danh mục gần giống chữ người dùng gõ (Twitch tự tìm gần đúng), đông người xem trước.
 * @returns {Promise<{ name, slug, viewers:number }[]>}
 */
export async function searchCategories(input, opts) {
  const text = String(input || "").trim();
  if (!text) return [];
  const d = await gql("query($q:String!){ searchCategories(query:$q, first:25){ edges{ node{ name slug viewersCount } } } }", { q: text }, opts);
  const out = [], seen = new Set();
  for (const e of (d.searchCategories && d.searchCategories.edges) || []) {
    const n = e && e.node;
    if (!n || !n.slug || seen.has(n.slug)) continue;
    seen.add(n.slug); out.push({ name: n.name || n.slug, slug: n.slug, viewers: Number(n.viewersCount) || 0 });
  }
  return out.sort((a, b) => b.viewers - a.viewers);
}

/**
 * Danh sách kênh đang live, đông người xem trước. Lọc theo ngôn ngữ và số người xem ngay tại đây.
 * @param {{ categorySlug?:string, language?:string, minViewers?:number, maxViewers?:number, limit?:number }} f
 */
export async function listLive(f = {}, opts = {}) {
  const limit = Math.max(1, Number(f.limit) || 50), lang = String(f.language || "").toLowerCase();
  const min = Number(f.minViewers) || 0, max = Number(f.maxViewers) || 0;
  const out = [], seen = new Set();
  let after = null;
  // Nhờ Twitch lọc ngôn ngữ luôn: lọc ở máy thì chỉ soi được ~1200 kênh đông nhất, ngôn ngữ ít người gần như không còn kênh nào.
  let langs = /^[a-z]{2,3}(-[a-z]{2,4})?$/.test(lang) ? [lang.toUpperCase().replace("-", "_")] : null;
  const ask = (lg) => {
    const o = `options:{sort:VIEWER_COUNT${lg ? ", broadcasterLanguages:$langs" : ""}}`, lv = lg ? ",$langs:[Language!]" : "", extra = lg ? { langs: lg } : {};
    return f.categorySlug
      ? gql(`query($slug:String!,$first:Int!,$after:Cursor${lv}){ game(slug:$slug){ streams(first:$first, after:$after, ${o}){ pageInfo{hasNextPage} edges{ cursor node{ ${STREAM_FIELDS} } } } } }`, { slug: f.categorySlug, first: PAGE_IN_GAME, after, ...extra }, opts)
      : gql(`query($first:Int!,$after:Cursor${lv}){ streams(first:$first, after:$after, ${o}){ pageInfo{hasNextPage} edges{ cursor node{ ${STREAM_FIELDS} } } } }`, { first: PAGE, after, ...extra }, opts);
  };
  for (let page = 0; page < 40 && out.length < limit; page++) {
    let d;
    try { d = await ask(langs); }
    catch (e) {
      // Mã ngôn ngữ Twitch không nhận (người dùng gõ tay) -> quay về lọc ở máy như cũ.
      if (!langs || page > 0 || (opts.signal && opts.signal.aborted)) throw e;
      langs = null; d = await ask(null);
    }
    const conn = f.categorySlug ? d.game && d.game.streams : d.streams;
    const edges = (conn && conn.edges) || [];
    if (!edges.length) break;
    let belowMin = false;
    for (const e of edges) {
      const s = toStream(e.node);
      if (!s.login || seen.has(s.login)) continue;
      if (s.viewers < min) { belowMin = true; continue; }
      if (max && s.viewers > max) continue;
      if (lang && s.language !== lang) continue;
      seen.add(s.login); out.push(s);
      if (out.length >= limit) break;
    }
    after = edges[edges.length - 1].cursor;
    // Xếp theo người xem giảm dần: đã gặp kênh dưới mức tối thiểu thì các trang sau chỉ còn kênh nhỏ hơn.
    if (belowMin || !conn.pageInfo || !conn.pageInfo.hasNextPage || !after) break;
  }
  return out;
}

/**
 * Kênh có buổi live cũ trong một danh mục, KHÔNG cần đang live: lấy các buổi live cũ được xem nhiều nhất gần đây rồi gom theo chủ kênh.
 * Twitch chỉ cho hỏi theo danh mục (không có danh sách chung) và chỉ trả trang đầu, tối đa 100 video.
 * @returns {Promise<{ login, displayName, viewers:0, language, title, game, offline:boolean }[]>} offline = lúc hỏi kênh không live
 */
export async function listVideoChannels(f = {}, opts = {}) {
  if (!f.categorySlug) return [];
  const limit = Math.max(1, Number(f.limit) || 50), lang = String(f.language || "").toLowerCase();
  const d = await gql(`query($slug:String!,$first:Int!,$langs:[String!]){ game(slug:$slug){ name videos(first:$first, types:[ARCHIVE], languages:$langs, sort:VIEWS){ edges{ node{ id title language owner{ login displayName stream{ id } } } } } } }`,
    { slug: f.categorySlug, first: PAGE_IN_GAME, langs: lang ? [lang] : null }, opts);
  const out = [], seen = new Set();
  for (const e of (d.game && d.game.videos && d.game.videos.edges) || []) {
    const v = e && e.node, o = v && v.owner, login = String((o && o.login) || "").toLowerCase();
    if (!login || seen.has(login)) continue;
    if (lang && String(v.language || "").toLowerCase() !== lang) continue;
    seen.add(login);
    out.push({ login, displayName: o.displayName || o.login, viewers: 0, language: String(v.language || "").toLowerCase(), title: v.title || "", game: d.game.name || "", offline: !o.stream });
    if (out.length >= limit) break;
  }
  return out;
}

/**
 * Phần About + các buổi live cũ của một kênh.
 * @returns {Promise<{ login, displayName, youtube:string[], vods:{id,title,lengthSeconds,publishedAt}[] } | null>} null = kênh không còn.
 */
export async function channelInfo(login, { vodCount = 10, ...opts } = {}) {
  const d = await gql(`query($login:String!,$n:Int!){ user(login:$login){ login displayName description
    channel{ socialMedias{ title url } }
    panels{ __typename ... on DefaultPanel { title description linkURL } }
    videos(first:$n, type:ARCHIVE, sort:TIME){ edges{ node{ id title lengthSeconds publishedAt status } } } } }`, { login, n: Math.max(1, Math.min(50, vodCount)) }, opts);
  const u = d.user;
  if (!u) return null;
  const texts = [u.description];
  for (const s of (u.channel && u.channel.socialMedias) || []) texts.push(s && s.url);
  for (const p of u.panels || []) texts.push(p && p.linkURL, p && p.description, p && p.title);
  const vods = ((u.videos && u.videos.edges) || []).map((e) => e.node).filter((v) => v && v.id && String(v.status || "").toUpperCase() !== "RECORDING")   // buổi đang live chưa ghi xong thì bỏ
    .map((v) => ({ id: String(v.id), title: v.title || "", lengthSeconds: Number(v.lengthSeconds) || 0, publishedAt: v.publishedAt || "" }));
  return { login: String(u.login || login).toLowerCase(), displayName: u.displayName || u.login || login, youtube: findYoutubeLinks(texts), vods };
}
