// Page scraping + HLS playlist parsing. Pure functions, no network.
// Ported from embed_dl.py so the site finds streams the same way the CLI does.
(function (root) {
  "use strict";

  // ------------------------------------------------ p,a,c,k,e,d unpacker
  const PACKED_RE =
    /eval\(function\(p,a,c,k,e,[dr]\)[\s\S]*?\}\(\s*'((?:[^'\\]|\\.)*)'\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*'((?:[^'\\]|\\.)*)'\.split\('\|'\)/g;
  const ALPHA = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";

  function baseN(num, base) {
    if (num === 0) return "0";
    let out = "";
    while (num) {
      const r = num % base;
      num = Math.floor(num / base);
      out = (base <= 62 ? ALPHA[r] : String.fromCharCode(r + 161)) + out;
    }
    return out;
  }

  function unescapeJs(s) {
    return s.replace(/\\(x[0-9a-fA-F]{2}|u[0-9a-fA-F]{4}|.)/g, (_, e) =>
      e.length > 1 ? String.fromCharCode(parseInt(e.slice(1), 16)) : e);
  }

  function unpackAll(text) {
    const found = [];
    for (const m of text.matchAll(PACKED_RE)) {
      const p = unescapeJs(m[1]);
      const a = parseInt(m[2], 10), c = parseInt(m[3], 10);
      const k = m[4].split("|");
      const words = new Map();
      for (let i = 0; i < c; i++) {
        const key = baseN(i, a);
        words.set(key, i < k.length && k[i] ? k[i] : key);
      }
      found.push(p.replace(/\b\w+\b/g, (w) => (words.has(w) ? words.get(w) : w)));
    }
    return found;
  }

  // ------------------------------------------------ page scraping
  const STREAM_RE =
    /(["'])((?:https?:)?\/\/[^"'\s<>]+?\.(?:m3u8|mp4|webm|mkv)(?:\?[^"'\s<>]*)?)\1|(["'])(\/[^"'\s<>]+?\.(?:m3u8|mp4)(?:\?[^"'\s<>]*)?)\3/gi;
  const IFRAME_RE = /<iframe[^>]+src=["']([^"']+)["']/gi;
  const TITLE_RE =
    /<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)|<title>([^<]+)<\/title>/i;

  function htmlUnescape(s) {
    return s
      .replace(/&#(\d+);/g, (_, d) => String.fromCharCode(+d))
      .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCharCode(parseInt(h, 16)))
      .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
      .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
  }

  function findStreams(text, pageUrl) {
    const out = [];
    for (let blob of [text, ...unpackAll(text)]) {
      blob = blob.replace(/\\\//g, "/");
      for (const m of blob.matchAll(STREAM_RE)) {
        let u = m[2] || m[4];
        if (u.startsWith("//")) u = "https:" + u;
        try {
          u = new URL(u, pageUrl).href;
        } catch { continue; }
        if (!out.includes(u)) out.push(u);
      }
    }
    // Prefer streams on the page's own host: CDN links are often tied to the
    // visitor's IP and refuse the proxy.
    const host = new URL(pageUrl).hostname;
    const s = (u) => score(u) + (new URL(u).hostname === host ? 8 : 0);
    return out.sort((x, y) => s(y) - s(x));
  }

  function findIframes(text, pageUrl) {
    const out = [];
    for (const m of text.matchAll(IFRAME_RE)) {
      try { out.push(new URL(htmlUnescape(m[1]), pageUrl).href); } catch {}
    }
    return out;
  }

  function findTitle(text) {
    const m = text.match(TITLE_RE);
    return m ? htmlUnescape((m[1] || m[2]).trim()) : "";
  }

  function score(url) {
    let s = 0;
    if (url.includes(".m3u8")) s += 10;
    if (url.includes("master")) s += 5;
    if (/(preview|thumb|sprite|trailer|ads?[/_.])/i.test(url)) s -= 20;
    return s;
  }

  function candidatePages(url) {
    const u = new URL(url);
    const parts = u.pathname.split("/").filter(Boolean);
    const out = [url];
    if (parts.length) {
      const vid = parts[parts.length - 1].split(".")[0];
      for (const pat of ["/e/", "/embed/", "/v/", "/f/", "/"]) {
        const c = u.origin + pat + vid;
        if (!out.includes(c)) out.push(c);
      }
    }
    return out;
  }

  // hgcloud / StreamWish-family hosts now serve a "Page is loading..." stub that
  // redirects to a random mirror with the same /e/<id> path. These mirrors serve the
  // real player page directly. (Decoded from the host's loader script, Nov 2026.)
  const MIRRORS = ["vibuxer.com", "hgplaycdn.com", "audinifer.com", "medixiru.com",
                   "niramirus.com", "playnixes.com"];
  const LOADER_RE = /<script[^>]+src=["']\/main\.js|Page is loading, please wait/i;

  function isLoaderPage(text) { return LOADER_RE.test(text) && !/eval\(function\(p,a,c,k,e/.test(text); }

  function mirrorPages(url) {
    const u = new URL(url);
    const parts = u.pathname.split("/").filter(Boolean);
    if (!parts.length) return [];
    const vid = parts[parts.length - 1].split(".")[0];
    return MIRRORS.filter((d) => d !== u.hostname).map((d) => "https://" + d + "/e/" + vid);
  }

  function safeName(name) {
    name = name.replace(/\s*[-|]\s*(hgcloud|streamwish|watch|download).*$/i, "");
    return name.replace(/[\\/:*?"<>|]+/g, "_").trim().slice(0, 150) || "video";
  }

  // ------------------------------------------------ HLS playlists
  function parseAttrs(s) {
    const out = {};
    for (const m of s.matchAll(/([A-Z0-9-]+)=("([^"]*)"|[^,]*)/g)) {
      out[m[1]] = m[3] !== undefined ? m[3] : m[2];
    }
    return out;
  }

  // Returns {type:"master", variants:[{url,bandwidth,resolution,audio}], audio:{group:[{url,name,default}]}}
  //      or {type:"media", segments:[{url,key,seq}], map, encrypted}
  function parsePlaylist(text, baseUrl) {
    const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    if (!lines.length || !lines[0].startsWith("#EXTM3U")) throw new Error("Not an HLS playlist");
    const abs = (u) => new URL(u, baseUrl).href;

    if (lines.some((l) => l.startsWith("#EXT-X-STREAM-INF"))) {
      const variants = [], audio = {};
      for (let i = 0; i < lines.length; i++) {
        const l = lines[i];
        if (l.startsWith("#EXT-X-MEDIA:")) {
          const a = parseAttrs(l.slice(13));
          if (a.TYPE === "AUDIO" && a.URI) {
            (audio[a["GROUP-ID"]] ||= []).push({ url: abs(a.URI), name: a.NAME || a.LANGUAGE || "audio", default: a.DEFAULT === "YES" });
          }
        } else if (l.startsWith("#EXT-X-STREAM-INF:")) {
          const a = parseAttrs(l.slice(18));
          const next = lines[i + 1];
          if (next && !next.startsWith("#")) {
            variants.push({
              url: abs(next),
              bandwidth: +(a["AVERAGE-BANDWIDTH"] || a.BANDWIDTH || 0),
              resolution: a.RESOLUTION || "",
              audio: a.AUDIO || null,
            });
            i++;
          }
        }
      }
      variants.sort((x, y) => y.bandwidth - x.bandwidth);
      return { type: "master", variants, audio };
    }

    const segments = [];
    let key = null, map = null, seq = 0, encrypted = false;
    for (const l of lines) {
      if (l.startsWith("#EXT-X-MEDIA-SEQUENCE:")) seq = parseInt(l.split(":")[1], 10) || 0;
      else if (l.startsWith("#EXT-X-KEY:")) {
        const a = parseAttrs(l.slice(11));
        if (a.METHOD === "NONE") key = null;
        else if (a.METHOD === "AES-128") { key = { url: abs(a.URI), iv: a.IV || null }; encrypted = true; }
        else throw new Error("This stream is DRM-protected (" + a.METHOD + "), which is not supported.");
      } else if (l.startsWith("#EXT-X-MAP:")) {
        const a = parseAttrs(l.slice(11));
        map = { url: abs(a.URI), range: a.BYTERANGE || null };
      } else if (l.startsWith("#EXT-X-SESSION-KEY") || l.startsWith("#EXT-X-SESSION-DATA")) {
        continue;
      } else if (!l.startsWith("#")) {
        segments.push({ url: abs(l), key, seq: seq++ });
      }
    }
    return { type: "media", segments, map, encrypted };
  }

  const api = { isLoaderPage, mirrorPages, MIRRORS, unpackAll, findStreams, findIframes, findTitle, candidatePages, safeName, parsePlaylist, score };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.EmbedExtract = api;
})(typeof window !== "undefined" ? window : globalThis);
