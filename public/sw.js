importScripts("/baremux/index.js");
importScripts("/uv/uv.bundle.js");
importScripts("/uv/uv.config.js");
importScripts(__uv$config.sw || "/uv/uv.sw.js");

const uv = new UVServiceWorker();

// UV turns any error in a subresource request into an empty 500. Surface the real error in the log,
// and hand the transport an ArrayBuffer instead of a Blob for request bodies (POST/PUT).
function wrapBareClient() {
  if (!uv.bareClient || typeof uv.bareClient.fetch !== "function") return;
  const origFetch = uv.bareClient.fetch.bind(uv.bareClient);
uv.bareClient.fetch = async (url, init = {}) => {
  const t0 = Date.now();
  try {
    const b = init.body;
    if (b != null && typeof b !== "string" && !(b instanceof ArrayBuffer) && !ArrayBuffer.isView(b)) {
      init = { ...init, body: await new Response(b).arrayBuffer() };
    }
    if (init.headers instanceof Headers) {
      init = { ...init, headers: Object.fromEntries(init.headers) };
    }
    return await origFetch(url, init);
  } catch (err) {
    // same as before, but include the error name too
    const msg = (err && err.name ? err.name + ": " : "") + String((err && err.stack) || err).split("\n").slice(0, 3).join(" | ");
    send({ kind: "error", method: init.method || "GET", dest: "transport", url: String(url).slice(0, 220), ms: Date.now() - t0, msg });
    throw err;
  }
};
}

// ---- connection log: every proxied request is broadcast to the page's Tools panel ----
const logCh = new BroadcastChannel("uv-log");
const send = (o) => { try { logCh.postMessage({ t: Date.now(), ...o }); } catch {} };

wrapBareClient();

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

// returns { res, note }; note describes any change we made (shown in the log)
async function fixup(req, res) {
  const media = ["image", "video", "audio"].includes(req.destination);
  const range = req.headers.get("range");
  if (!(media || range) || (res.status !== 200 && res.status !== 206)) return { res, note: "" };

  const h = new Headers(res.headers);
  const notes = [];

  // Safari rejects media/images served with a missing or generic type
  const ct = h.get("content-type") || "";
  if (!ct || /octet-stream|binary/i.test(ct)) {
    const g = MIME[(realPath(req.url).split(".").pop() || "").toLowerCase()];
    if (g) { h.set("content-type", g); notes.push("type->" + g); }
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
      if (start >= total) return { res: new Response(null, { status: 416, headers: { "content-range": `bytes */${total}` } }), note: "416" };
      h.set("content-range", `bytes ${start}-${end}/${total}`);
      h.set("content-length", String(end - start + 1));
      h.set("accept-ranges", "bytes");
      notes.push(`synthesized 206 (origin sent full ${total}B)`);
      return { res: new Response(buf.slice(start, end + 1), { status: 206, headers: h }), note: notes.join("; ") };
    }
  }
  if (res.status === 206 && !h.get("accept-ranges")) { h.set("accept-ranges", "bytes"); notes.push("added accept-ranges"); }
  if (!notes.length) return { res, note: "" };
  return { res: new Response(res.body, { status: res.status, statusText: res.statusText, headers: h }), note: notes.join("; ") };
}

async function handleRequest(event) {
  if (!uv.route(event)) return fetch(event.request);
  const req = event.request, href = realHref(req.url).slice(0, 220), t0 = Date.now();
  let res;
  try { res = await uv.fetch(event); }
  catch (err) {
    const msg = String((err && err.message) || err);
    send({ kind: "error", method: req.method, dest: req.destination, url: href, ms: Date.now() - t0, msg });
    console.log("[uv] ERROR", req.method, href, msg);
    return new Response("Proxy error: " + msg, { status: 502 });
  }
  let out = res, note = "";
  try { ({ res: out, note } = await fixup(req, res)); } catch (e) { out = res; note = "fixup failed: " + e; }
  send({ kind: "req", method: req.method, status: out.status, type: out.headers.get("content-type") || "",
    len: out.headers.get("content-length") || "", range: req.headers.get("range") || "", dest: req.destination,
    mode: req.mode, url: href, ms: Date.now() - t0, note });
  if (out.status >= 400) console.log("[uv]", req.method, out.status, href);
  return out;
}

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => { e.waitUntil(self.clients.claim()); send({ kind: "sw", msg: "service worker activated" }); });
self.addEventListener("fetch", (event) => { event.respondWith(handleRequest(event)); });
