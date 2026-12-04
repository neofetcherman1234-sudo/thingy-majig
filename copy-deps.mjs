// One-time build step: copies prebuilt browser bundles into public/ so the site is 100% static.
import fs from "node:fs";
import path from "node:path";

const nm = path.resolve("node_modules");
const fromExport = async (spec, name) => { try { const m = await import(spec); return m[name] ?? null; } catch { return null; } };
const isDir = (d) => d && fs.existsSync(d) && fs.statSync(d).isDirectory();

const jobs = [
  { name: "Ultraviolet", pkg: "@titaniumnetwork-dev/ultraviolet", exp: ["@titaniumnetwork-dev/ultraviolet", "uvPath"],
    dest: "public/uv", skip: ["uv.config.js"], need: ["uv.bundle.js", "uv.client.js", "uv.handler.js", "uv.sw.js"] },
  { name: "bare-mux", pkg: "@mercuryworkshop/bare-mux", exp: ["@mercuryworkshop/bare-mux/node", "baremuxPath"],
    dest: "public/baremux", need: ["index.js", "worker.js"] },
  { name: "epoxy-transport", pkg: "@mercuryworkshop/epoxy-transport", exp: ["@mercuryworkshop/epoxy-transport", "epoxyPath"],
    dest: "public/epoxy", need: ["index.mjs"] },
];

let failed = false;
for (const j of jobs) {
  let src = await fromExport(...j.exp);
  if (!isDir(src)) src = path.join(nm, j.pkg, "dist");
  if (!isDir(src)) { console.error(`x ${j.name}: could not find its files (looked at ${src})`); failed = true; continue; }
  fs.mkdirSync(j.dest, { recursive: true });
  for (const f of fs.readdirSync(src, { recursive: true })) {
    const from = path.join(src, f);
    if (!fs.statSync(from).isFile() || f.endsWith(".map") || (j.skip || []).includes(f)) continue;
    fs.mkdirSync(path.dirname(path.join(j.dest, f)), { recursive: true });
    fs.copyFileSync(from, path.join(j.dest, f));
  }
  const missing = j.need.filter((f) => !fs.existsSync(path.join(j.dest, f)));
  if (missing.length) {
    console.error(`x ${j.name}: missing ${missing.join(", ")}. Found in ${src}: ${fs.readdirSync(src).join(", ")}`);
    failed = true;
  } else console.log(`ok ${j.name}: ${src} -> ${j.dest}`);
}
if (failed) process.exit(1);
console.log("OK: public/ is ready to deploy to any static host.");
