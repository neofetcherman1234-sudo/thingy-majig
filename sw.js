// All proxy logic lives here. libcurl.js speaks TLS/HTTP over your Wisp server, entirely in the browser.
// Verify the latest version at https://www.npmjs.com/package/libcurl.js
const LIBCURL_VERSION = "0.7.0";
const LIBCURL_BASE = `https://cdn.jsdelivr.net/npm/libcurl.js@${LIBCURL_VERSION}/`;
// To self-host instead, copy libcurl.js + libcurl.wasm next to this file and use: const LIBCURL_BASE = "./libcurl/";

const WISP = new URL(self.location.href).searchParams.get("wisp");
const ROOT = new URL("./", self.location.href).pathname; // "/" or "/repo/"
const PREFIX = ROOT + "p/";

let initError = null;
try { importScripts(LIBCURL_BASE + "libcurl.js"); } catch (e) { initError = e; }

let ready = null;
const init = () => (ready ||= (async () => {
  if (initError) throw new Error("Could not load libcurl.js from " + LIBCURL_BASE + " (" + initError + ")");
  if (!WISP) throw new Error("No Wisp URL configured");
  libcurl.set_websocket(WISP);
  await libcurl.load_wasm(LIBCURL_BASE + "libcurl.wasm");
})().catch((e) => { ready = null; throw e; }));

const DEBUG = true; // logs every proxied request to the service worker console
const log = (...a) => { if (DEBUG) console.log("[proxy]", ...a); };

// ---- cookie jar (persisted in IndexedDB so it survives the worker being stopped) ----
const kv = {
  db: () => new Promise((res, rej) => { const r = indexedDB.open("jar", 1); r.onupgradeneeded = () => r.result.createObjectStore("kv"); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }),
  async get(k) { try { const db = await this.db(); return await new Promise((res) => { const q = db.transaction("kv").objectStore("kv").get(k); q.onsuccess = () => res(q.result); q.onerror = () => res(undefined); }); } catch { return undefined; } },
  async set(k, v) { try { const db = await this.db(); await new Promise((res) => { const t = db.transaction("kv", "readwrite"); t.objectStore("kv").put(v, k); t.oncomplete = res; t.onerror = res; }); } catch {} },
};
let jar = null;
const loadJar = async () => (jar ||= (await kv.get("jar")) || []);

function parseSetCookie(line, url) {
  const [pair, ...attrs] = line.split(";");
  const i = pair.indexOf("=");
  if (i < 1) return null;
  const c = { name: pair.slice(0, i).trim(), value: pair.slice(i + 1).trim(), domain: url.hostname, hostOnly: true,
    path: url.pathname.slice(0, url.pathname.lastIndexOf("/")) || "/", secure: false, expires: null };
  for (const a of attrs) {
    const [k, ...v] = a.split("=");
    const key = k.trim().toLowerCase(), val = v.join("=").trim();
    if (key === "domain" && val) { c.domain = val.replace(/^\./, "").toLowerCase(); c.hostOnly = false; }
    else if (key === "path" && val.startsWith("/")) c.path = val;
    else if (key === "secure") c.secure = true;
    else if (key === "max-age") { const n = parseInt(val, 10); if (!isNaN(n)) c.expires = Date.now() + n * 1000; }
    else if (key === "expires" && c.expires === null) { const t = Date.parse(val); if (!isNaN(t)) c.expires = t; }
  }
  if (!c.hostOnly && !(url.hostname === c.domain || url.hostname.endsWith("." + c.domain))) return null;
  return c;
}

async function storeCookies(res, url) {
  const lines = res.raw_headers
    ? res.raw_headers.filter(([k]) => k.toLowerCase() === "set-cookie").map(([, v]) => v)
    : (res.headers.getSetCookie?.() || []);
  if (!lines.length) return;
  const j = await loadJar();
  for (const line of lines) {
    const c = parseSetCookie(line, url);
    if (!c) continue;
    const idx = j.findIndex((x) => x.name === c.name && x.domain === c.domain && x.path === c.path);
    if (idx >= 0) j.splice(idx, 1);
    if (c.expires === null || c.expires > Date.now()) j.push(c);
  }
  await kv.set("jar", j);
}

async function cookieHeader(url) {
  const j = await loadJar();
  const now = Date.now();
  return j
    .filter((c) => (c.expires === null || c.expires > now)
      && (c.hostOnly ? url.hostname === c.domain : (url.hostname === c.domain || url.hostname.endsWith("." + c.domain)))
      && (url.pathname === c.path || url.pathname.startsWith(c.path.endsWith("/") ? c.path : c.path + "/"))
      && (!c.secure || url.protocol === "https:"))
    .sort((a, b) => b.path.length - a.path.length)
    .map((c) => `${c.name}=${c.value}`).join("; ");
}

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));

const b64e = (s) => btoa(String.fromCharCode(...new TextEncoder().encode(s))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const b64d = (s) => { s = s.replace(/-/g, "+").replace(/_/g, "/"); while (s.length % 4) s += "="; return new TextDecoder().decode(Uint8Array.from(atob(s), (c) => c.charCodeAt(0))); };
const enc = (u) => PREFIX + b64e(u);
const dec = (pathname) => b64d(pathname.slice(PREFIX.length));

const SKIP = /^(#|data:|blob:|javascript:|mailto:|tel:|about:)/i;
const rw = (u, base) => {
  u = (u || "").trim();
  if (!u || SKIP.test(u)) return u;
  try { return enc(new URL(u, base).href); } catch { return u; }
};

const rewriteCSS = (css, base) => css
  .replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/gi, (m, q, u) => `url(${q}${rw(u, base)}${q})`)
  .replace(/@import\s+(['"])([^'"]+)\1/gi, (m, q, u) => `@import ${q}${rw(u, base)}${q}`);

function rewriteTag(tag, base) {
  if (/^<meta\b/i.test(tag) && /http-equiv\s*=\s*["']?refresh/i.test(tag))
    tag = tag.replace(/(content\s*=\s*["'][^"']*?url\s*=\s*)([^"';]+)/i, (m, a, u) => a + rw(u.trim().replace(/^['"]|['"]$/g, ""), base));
  tag = tag.replace(/\s(?:integrity|nonce|crossorigin)(?:=("[^"]*"|'[^']*'))?/gi, "");
  tag = tag.replace(/\b(srcset|imagesrcset)=("([^"]*)"|'([^']*)')/gi, (m, a, q, d, s) => {
    const out = (d ?? s).replace(/&amp;/g, "&").split(",").map((part) => {
      const [u, ...rest] = part.trim().split(/\s+/);
      return [rw(u, base), ...rest].join(" ");
    }).join(", ");
    return `${a}=${q[0]}${out}${q[0]}`;
  });
  return tag.replace(/\b(src|href|action|poster|formaction|data-src)=("([^"]*)"|'([^']*)')/gi, (m, a, q, d, s) =>
    `${a}=${q[0]}${rw((d ?? s).replace(/&amp;/g, "&"), base)}${q[0]}`);
}

// Runs inside proxied pages: sends JS-initiated requests back through the proxy.
function shim(P) {
  if (!location.pathname.startsWith(P)) return;
  const d = (s) => { s = s.replace(/-/g, "+").replace(/_/g, "/"); while (s.length % 4) s += "="; return new TextDecoder().decode(Uint8Array.from(atob(s), (c) => c.charCodeAt(0))); };
  const e = (s) => btoa(String.fromCharCode(...new TextEncoder().encode(s))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  let base; try { base = d(location.pathname.slice(P.length)); } catch { return; }
  const SKIP = /^(#|data:|blob:|javascript:|mailto:|tel:|about:)/i;
  const px = (u) => {
    u = String(u);
    if (!u || SKIP.test(u) || u.startsWith(P)) return u;
    try {
      let a = new URL(u, base);
      if (a.origin === location.origin) {
        if (a.pathname.startsWith(P)) return a.href;
        a = new URL(a.pathname + a.search + a.hash, base);
      }
      return P + e(a.href);
    } catch { return u; }
  };
  const _fetch = window.fetch;
  window.fetch = (i, init) => _fetch(i instanceof Request ? new Request(px(i.url), i) : px(i instanceof URL ? i.href : i), init);
  const _open = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (m, u, ...r) { return _open.call(this, m, px(u), ...r); };
  const ATTR = { src: 1, href: 1, poster: 1, action: 1, formaction: 1 };
  const _sa = Element.prototype.setAttribute;
  Element.prototype.setAttribute = function (n, v) { return _sa.call(this, n, ATTR[String(n).toLowerCase()] ? px(v) : v); };
  for (const [C, p] of [[HTMLImageElement, "src"], [HTMLMediaElement, "src"], [HTMLSourceElement, "src"],
    [HTMLScriptElement, "src"], [HTMLIFrameElement, "src"], [HTMLLinkElement, "href"],
    [HTMLAnchorElement, "href"], [HTMLVideoElement, "poster"], [HTMLFormElement, "action"]]) {
    const desc = Object.getOwnPropertyDescriptor(C.prototype, p);
    if (desc && desc.set) Object.defineProperty(C.prototype, p, { ...desc, set(v) { desc.set.call(this, px(v)); } });
  }
}
const SHIM_TAG = `<script>(${shim.toString()})(${JSON.stringify(PREFIX)})</script>`;

function rewriteHTML(html, base) {
  html = html.replace(/<base\b[^>]*>/gi, "");
  html = html.replace(/<[a-zA-Z][^>]*>/g, (t) => rewriteTag(t, base));
  html = html.replace(/(<style\b[^>]*>)([\s\S]*?)(<\/style>)/gi, (m, a, b, c) => a + rewriteCSS(b, base) + c);
  return /<head[^>]*>/i.test(html) ? html.replace(/<head[^>]*>/i, (m) => m + SHIM_TAG) : SHIM_TAG + html;
}

const MIME = { mp4: "video/mp4", m4v: "video/mp4", webm: "video/webm", mov: "video/quicktime", mp3: "audio/mpeg",
  m4a: "audio/mp4", ogg: "audio/ogg", wav: "audio/wav", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg",
  gif: "image/gif", webp: "image/webp", avif: "image/avif", svg: "image/svg+xml", ico: "image/x-icon",
  css: "text/css", js: "text/javascript", json: "application/json" };
const guessType = (p) => MIME[(p.split(".").pop() || "").toLowerCase()] || "";

const KEEP = ["content-type", "content-range", "accept-ranges", "content-disposition", "etag",
  "last-modified", "cache-control", "expires", "content-language"];

function outHeaders(res, type, keepLength) {
  const h = new Headers();
  for (const k of KEEP) { const v = res.headers.get(k); if (v) h.set(k, v); }
  if (type) h.set("content-type", type);
  // Only trust content-length for raw media; decoded text would make it wrong.
  if (keepLength && /^(image|video|audio)\//i.test(type) && !res.headers.get("content-encoding")) {
    const l = res.headers.get("content-length");
    if (l) h.set("content-length", l);
  }
  return h;
}

self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (url.origin !== location.origin) return;
  if (url.pathname.startsWith(PREFIX)) return e.respondWith(handle(e.request, url));
  try {
    const ref = new URL(e.request.referrer);
    if (ref.origin === location.origin && ref.pathname.startsWith(PREFIX)) return e.respondWith(handle(e.request, url));
  } catch {}
  // otherwise: our own files (index.html, sw.js) load normally
});

async function handle(req, url) {
  let target;
  if (url.pathname.startsWith(PREFIX)) {
    try {
      const t = new URL(dec(url.pathname));
      if (url.search) t.search = url.search; // GET forms append ?q=... to the action URL; it replaces the original query
      target = t.href;
    } catch { return new Response("Bad URL", { status: 400 }); }
  } else {
    // un-rewritten request from a proxied page: resolve against the page's real URL
    target = new URL(url.pathname + url.search, dec(new URL(req.referrer).pathname)).href;
  }

  try { await init(); } catch (err) { return new Response("Proxy init failed: " + err.message, { status: 502 }); }

  const headers = {};
  for (const [k, v] of req.headers)
    if (!["host", "origin", "referer", "cookie", "content-length"].includes(k)) headers[k] = v;
  headers["referer"] = new URL(target).origin + "/"; // image CDNs often hotlink-check
  const ck = await cookieHeader(new URL(target));
  if (ck) headers["cookie"] = ck;

  const body = req.method === "GET" || req.method === "HEAD" ? undefined : await req.arrayBuffer();

  let res;
  try { res = await libcurl.fetch(target, { method: req.method, headers, body, redirect: "manual" }); }
  catch (err) { return new Response("Proxy fetch failed: " + err, { status: 502 }); }

  await storeCookies(res, new URL(target));
  log(req.method, target, res.status, res.headers.get("location") || "");

  const loc = res.headers.get("location");
  if (res.status >= 300 && res.status < 400 && loc)
    return new Response(null, { status: res.status, headers: { location: enc(new URL(loc, target).href) } });

  const type = res.headers.get("content-type") || guessType(new URL(target).pathname);
  const nullBody = [101, 204, 205, 304].includes(res.status) || req.method === "HEAD";

  if (!nullBody && /text\/(html|css)/i.test(type)) {
    const cs = /charset=([^;]+)/i.exec(type)?.[1]?.trim() || "utf-8";
    let td; try { td = new TextDecoder(cs); } catch { td = new TextDecoder(); }
    const text = td.decode(await res.arrayBuffer());
    const isHTML = /text\/html/i.test(type);
    return new Response(isHTML ? rewriteHTML(text, target) : rewriteCSS(text, target),
      { status: res.status, headers: outHeaders(res, (isHTML ? "text/html" : "text/css") + "; charset=utf-8", false) });
  }

  const h = outHeaders(res, type, true);

  // WebKit insists on 206 + Content-Range for <video>/<audio>. If the origin ignored Range, slice ourselves.
  const range = req.headers.get("range");
  if (range && res.status === 200 && !nullBody) {
    const m = /bytes=(\d*)-(\d*)/.exec(range);
    if (m) {
      const buf = new Uint8Array(await res.arrayBuffer());
      const total = buf.length;
      let start, end;
      if (m[1] === "") { start = Math.max(0, total - parseInt(m[2], 10)); end = total - 1; }
      else { start = parseInt(m[1], 10); end = m[2] ? Math.min(parseInt(m[2], 10), total - 1) : total - 1; }
      if (start >= total) return new Response(null, { status: 416, headers: { "content-range": `bytes */${total}` } });
      h.set("content-range", `bytes ${start}-${end}/${total}`);
      h.set("content-length", String(end - start + 1));
      h.set("accept-ranges", "bytes");
      return new Response(buf.slice(start, end + 1), { status: 206, headers: h });
    }
  }
  if (res.status === 206) h.set("accept-ranges", "bytes");
  return new Response(nullBody ? null : res.body, { status: res.status, headers: h });
}
