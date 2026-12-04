importScripts("/baremux/index.js");
importScripts("/uv/uv.bundle.js");
importScripts("/uv/uv.config.js");
importScripts(__uv$config.sw || "/uv/uv.sw.js");

const uv = new UVServiceWorker();

// ---- WebKit hardening for images / audio / video ----
const MIME = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp",
  avif: "image/avif", svg: "image/svg+xml", ico: "image/x-icon", mp4: "video/mp4", m4v: "video/mp4",
  webm: "video/webm", mov: "video/quicktime", mp3: "audio/mpeg", m4a: "audio/mp4", ogg: "audio/ogg", wav: "audio/wav" };

function realHref(reqUrl) {
  try {
    const rest = reqUrl.slice(location.origin.length + __uv$config.prefix.length).split("#")[0];
    return new URL(__uv$config.decodeUrl(rest)).href;
  } catch { return ""; }
}
const realPath = (reqUrl) => { try { return new URL(realHref(reqUrl)).pathname; } catch { return ""; } };

const DEBUG = true; // logs failures and video chunk requests to the service worker console

async function fixup(req, res) {
  const media = ["image", "video", "audio"].includes(req.destination);
  const range = req.headers.get("range");
  if (!(media || range) || (res.status !== 200 && res.status !== 206)) return res;

  const h = new Headers(res.headers);
  let changed = false;

  // Safari rejects media/images served with a missing or generic type
  const ct = h.get("content-type") || "";
  if (!ct || /octet-stream|binary/i.test(ct)) {
    const g = MIME[(realPath(req.url).split(".").pop() || "").toLowerCase()];
    if (g) { h.set("content-type", g); changed = true; }
  }

  // Safari requires 206 + Content-Range for <video>/<audio>; slice ourselves if the origin ignored Range
  if (range && res.status === 200) {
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
  if (res.status === 206 && !h.get("accept-ranges")) { h.set("accept-ranges", "bytes"); changed = true; }
  return changed ? new Response(res.body, { status: res.status, statusText: res.statusText, headers: h }) : res;
}

async function handleRequest(event) {
  if (!uv.route(event)) return fetch(event.request);
  const res = await uv.fetch(event);
  if (DEBUG) {
    const href = realHref(event.request.url);
    if (res.status >= 400 || /videoplayback|googlevideo/.test(href))
      console.log("[uv]", event.request.method, res.status, res.headers.get("content-type"), href.slice(0, 160));
  }
  try { return await fixup(event.request, res); } catch { return res; }
}

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
self.addEventListener("fetch", (event) => { event.respondWith(handleRequest(event)); });