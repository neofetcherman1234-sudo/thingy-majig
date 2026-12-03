# Static Scramjet client

    npm install
    npm run build      # copies the prebuilt bundles into public/
    # deploy public/ to the ROOT of any https static host (GitHub Pages user site, Cloudflare Pages, Netlify, nginx...)

Open the page, enter your Wisp URL (wss://.../wisp/) and a site.

- Must be served from the root of a domain: the service worker needs `/sw.js` and the default prefix is `/~/sj/`.
- Needs https (or localhost).
- Wisp server is separate; this is client-only.

## Deploy

**Cloudflare Workers (static assets):** `npm install && npx wrangler login && npm run deploy:cf`
(or connect the repo in the dashboard with build command `npm install && npm run build`, deploy command `npx wrangler deploy`).

**Render:** New > Static Site (or Blueprint using `render.yaml`), build command `npm install && npm run build`, publish directory `public`.

Both serve from the root of their own domain, which Scramjet needs. Add `public/scramjet`, `public/controller`
and `public/libcurl` to .gitignore if you let the host run the build.
