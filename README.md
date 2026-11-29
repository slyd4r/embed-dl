# embed-dl web

A one-page website: paste a video page or embed link (for example `https://hgcloud.to/xxxx`),
pick a quality, and the video is saved to your computer as an `.mp4`. All the downloading and
converting happens inside the visitor's browser.

```
site/      the static website  -> GitHub Pages
worker/    a ~100-line proxy    -> Cloudflare Workers (free plan)
```

## Why there are two parts

GitHub Pages can only serve static files, and browsers won't let a page on `github.io` read
another site's pages or video files (CORS). So the page sends those requests through a tiny
Cloudflare Worker that fetches them with the right Referer/Origin headers and passes the bytes
straight back. Nothing is stored on the Worker.

A side effect: the host is contacted from Cloudflare, not from your own connection, so a host
your ISP blocks can still be read.

## How it finds and saves the video

1. Reads the page (plus `/e/<id>`, `/embed/<id>` variants and iframes), unpacks
   `eval(function(p,a,c,k,e,d)...)` player code, and pulls out `.m3u8` / `.mp4` links.
   This is the same logic as the Python CLI in `embed-dl/`.
2. For HLS (`.m3u8`): lists the qualities, downloads the parts 6 at a time, decrypts
   standard AES-128 parts, and remuxes MPEG-TS to MP4 with [mux.js](https://github.com/videojs/mux.js)
   (fMP4 streams are joined as-is). Parts disguised as images are handled.
3. In Chrome and Edge the file is written straight to disk (you choose where), so big videos
   are fine. Firefox and Safari keep it in memory and then download it, which suits videos up to ~1–2 GB.

DRM-protected streams (Widevine, PlayReady, FairPlay, SAMPLE-AES) are refused by design.

## Setup (about 10 minutes, all free)

### 1. Deploy the proxy (Cloudflare)
1. Sign up at <https://dash.cloudflare.com> (free).
2. Workers & Pages > Create > Create Worker > name it `embed-dl-proxy` > Deploy.
3. Edit code > replace everything with `worker/worker.js` > Deploy.
4. Settings > Variables and Secrets > add text variable
   `ALLOWED_ORIGINS` = `https://YOUR-GITHUB-USERNAME.github.io,http://localhost:8000`
   (optional: add secret `ACCESS_KEY` so only people with the key can use it).
5. Note the URL, e.g. `https://embed-dl-proxy.yourname.workers.dev`.

Or with the CLI: edit `worker/wrangler.toml`, then `npx wrangler deploy` inside `worker/`.

### 2. Publish the site (GitHub Pages)
1. Create a GitHub repo (e.g. `embed-dl`) and put the contents of `site/` in the repo root.
2. In `config.js`, set `proxy` to your Worker URL.
3. Repo Settings > Pages > Source: Deploy from a branch > `main` / root > Save.
4. Open `https://YOUR-GITHUB-USERNAME.github.io/embed-dl/`.

### Try it locally first
```
cd site && python -m http.server 8000
```
then open <http://localhost:8000> and set the proxy URL under Settings.

## If it says "No video stream found"
Some hosts build the link only after JavaScript runs, or show a Cloudflare bot check to the
Worker. Open the video page, press F12 > Network, filter `m3u8`, copy that URL and paste it
into the box, with the embed page in Options > Referer.

## Limits
- Cloudflare's free plan allows 100,000 requests a day. A 1-hour video is roughly 600–1,000 requests.
- Qualities that keep audio in a separate track save the main track only.
- The MP4 is "fragmented" MP4. It plays in VLC, browsers and phones; if an old player struggles with it, run `ffmpeg -i in.mp4 -c copy out.mp4`.

Only download videos you have the right to.
