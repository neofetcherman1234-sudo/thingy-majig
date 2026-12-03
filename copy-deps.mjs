// One-time build step: copies the prebuilt browser bundles into public/ so the site is 100% static.
import fs from "node:fs";
import path from "node:path";

const nm = path.resolve("node_modules/@mercuryworkshop");
const find = (pkg) => {
  const candidates = [path.join(nm, pkg), path.join(nm, "scramjet-controller/node_modules/@mercuryworkshop", pkg)];
  const hit = candidates.find((d) => fs.existsSync(path.join(d, "dist")));
  if (!hit) throw new Error(`Could not find ${pkg}/dist. Did npm install finish?`);
  return path.join(hit, "dist");
};

const targets = [
  ["scramjet", "public/scramjet"],
  ["scramjet-controller", "public/controller"],
  ["libcurl-transport", "public/libcurl"],
];
for (const [pkg, dest] of targets) {
  const src = find(pkg);
  fs.rmSync(dest, { recursive: true, force: true });
  fs.cpSync(src, dest, { recursive: true });
  console.log(`${pkg}/dist -> ${dest}`);
}

const need = ["scramjet/scramjet.js", "scramjet/scramjet.wasm", "controller/controller.api.js",
  "controller/controller.inject.js", "controller/controller.sw.js", "libcurl/index.js"];
const missing = need.filter((f) => !fs.existsSync(path.join("public", f)));
if (missing.length) { console.error("Missing expected files:", missing.join(", ")); process.exit(1); }
console.log("OK: public/ is ready to deploy to any static host.");
