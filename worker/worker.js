/**
 * embed-dl proxy: a tiny CORS proxy for the embed-dl web page.
 *
 * The page (on GitHub Pages) can't read other sites directly because of
 * browser CORS rules, so it asks this Worker to fetch the host page, the
 * playlists and the video segments, sending the Referer/Origin the host
 * expects. Nothing is stored; bytes are streamed straight through.
 *
 *   GET /?url=<encoded target>&referer=<encoded page url>
 *
 * Settings (Worker > Settings > Variables):
 *   ALLOWED_ORIGINS  comma-separated page origins allowed to use this proxy,
 *                    e.g. "https://yourname.github.io,http://localhost:8000"
 *   ACCESS_KEY       optional; if set, requests must send header X-Key with it
 */

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
  "(KHTML, like Gecko) Chrome/131.0 Safari/537.36";

const PRIVATE_HOST =
  /^(localhost|.*\.local|.*\.internal|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|0\.|\[?::1\]?|\[?f[cd][0-9a-f]{2}:)/i;

function corsHeaders(origin) {
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
    "Access-Control-Allow-Headers": "Range, X-Key",
    "Access-Control-Expose-Headers":
      "X-Final-Url, Content-Length, Content-Range, Content-Type",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin",
  };
}

function fail(status, msg, origin) {
  return new Response(msg, {
    status,
    headers: { "Content-Type": "text/plain", ...(origin ? corsHeaders(origin) : {}) },
  });
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get("Origin") || "";
    const allowed = (env.ALLOWED_ORIGINS || "")
      .split(",")
      .map((s) => s.trim().replace(/\/$/, ""))
      .filter(Boolean);

    if (!allowed.includes(origin)) {
      return fail(403, "Origin not allowed. Add it to ALLOWED_ORIGINS.", null);
    }
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders(origin) });
    }
    if (request.method !== "GET" && request.method !== "HEAD") {
      return fail(405, "Only GET", origin);
    }
    if (env.ACCESS_KEY && request.headers.get("X-Key") !== env.ACCESS_KEY) {
      return fail(401, "Wrong or missing access key.", origin);
    }

    const params = new URL(request.url).searchParams;
    let target, referer;
    try {
      target = new URL(params.get("url") || "");
      referer = params.get("referer") ? new URL(params.get("referer")) : null;
    } catch {
      return fail(400, "Bad url parameter.", origin);
    }
    if (!/^https?:$/.test(target.protocol) || PRIVATE_HOST.test(target.hostname)) {
      return fail(400, "Only public http(s) URLs.", origin);
    }

    const headers = {
      "User-Agent": UA,
      "Accept-Language": "en-US,en;q=0.9",
      Accept: "*/*",
    };
    if (referer) {
      headers.Referer = referer.href;
      // Most hosts check Origin on playlist/segment requests from their player.
      if (referer.origin !== target.origin) headers.Origin = referer.origin;
    }
    const range = request.headers.get("Range");
    if (range) headers.Range = range;

    let upstream;
    try {
      upstream = await fetch(target.href, {
        method: request.method,
        headers,
        redirect: "follow",
      });
    } catch (e) {
      return fail(502, "Upstream fetch failed: " + e.message, origin);
    }

    const out = new Headers(corsHeaders(origin));
    for (const h of ["Content-Type", "Content-Length", "Content-Range", "Accept-Ranges"]) {
      const v = upstream.headers.get(h);
      if (v) out.set(h, v);
    }
    out.set("X-Final-Url", upstream.url || target.href);
    out.set("Cache-Control", "no-store");
    return new Response(upstream.body, { status: upstream.status, headers: out });
  },
};
