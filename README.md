# Static Ultraviolet client (WebKit-hardened)

    npm install
    npm run build      # copies UV, bare-mux and epoxy bundles into public/
    # deploy public/ to the ROOT of an https static host (Render static site, Cloudflare Workers assets, ...)

Render: build `npm install && npm run build`, publish dir `public`, Root Directory blank.
Cloudflare: `npm run deploy:cf`.

Open the page, enter your Wisp URL (wss://.../wisp/) and a site. `public/sw.js` wraps Ultraviolet and fixes
image/audio/video responses for Safari (missing content-type, Range -> 206).
Versions are pinned with ^ ranges; `public/uv/uv.config.js` is yours and is never overwritten by the build.
