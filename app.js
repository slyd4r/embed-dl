// embed-dl web: find the stream behind an embed link and save it as .mp4 in the browser.
(function () {
  "use strict";
  const X = window.EmbedExtract;
  const $ = (id) => document.getElementById(id);
  const ui = {
    form: $("find-form"), url: $("url"), referer: $("referer"), name: $("name"),
    findBtn: $("find-btn"), results: $("results"), title: $("title"), choice: $("choice"),
    dlBtn: $("dl-btn"), cancelBtn: $("cancel-btn"), bar: $("bar"), log: $("log"),
    proxy: $("proxy"), key: $("key"), saveSettings: $("save-settings"),
  };

  // ------------------------------------------------ settings
  const settings = {
    get proxy() {
      return (localStorage.getItem("embeddl.proxy") || window.EMBED_DL_CONFIG.proxy || "").replace(/\/+$/, "");
    },
    get key() { return localStorage.getItem("embeddl.key") || ""; },
  };
  ui.proxy.value = settings.proxy;
  ui.key.value = settings.key;
  ui.saveSettings.onclick = () => {
    localStorage.setItem("embeddl.proxy", ui.proxy.value.trim());
    localStorage.setItem("embeddl.key", ui.key.value);
    log("Settings saved.");
  };
  if (!settings.proxy) {
    $("settings").open = true;
    log("First, set your proxy URL in Settings below (see the README for the 2-minute setup).");
  }

  function log(msg, replace) {
    ui.log.textContent = replace ? msg : (ui.log.textContent ? ui.log.textContent + "\n" : "") + msg;
  }

  // ------------------------------------------------ proxy fetch
  async function pfetch(url, referer, signal, tries = 3) {
    if (!settings.proxy) throw new Error("No proxy set. Open Settings and enter your Worker URL.");
    const q = new URLSearchParams({ url });
    if (referer) q.set("referer", referer);
    const headers = settings.key ? { "X-Key": settings.key } : {};
    let lastErr;
    for (let i = 0; i < tries; i++) {
      try {
        const res = await fetch(settings.proxy + "/?" + q, { headers, signal });
        if (res.status === 403 || res.status === 401) {
          throw Object.assign(new Error("Proxy refused: " + (await res.text())), { fatal: true });
        }
        if (!res.ok) throw new Error("HTTP " + res.status + " for " + url);
        return { res, finalUrl: res.headers.get("X-Final-Url") || url };
      } catch (e) {
        lastErr = e;
        if (e.fatal || signal?.aborted) throw e;
        await new Promise((r) => setTimeout(r, 600 * (i + 1)));
      }
    }
    if (lastErr instanceof TypeError) {
      lastErr = new Error("Could not reach the proxy (" + lastErr.message + "). Check the proxy URL in Settings.");
    }
    throw lastErr;
  }
  const ptext = async (url, referer, signal) => {
    const { res, finalUrl } = await pfetch(url, referer, signal);
    return { text: await res.text(), finalUrl };
  };

  // ------------------------------------------------ find
  const isDirect = (u) => /\.(m3u8|mp4|webm|mkv)$/i.test(new URL(u).pathname);

  async function scrape(url, referer) {
    const seen = new Set();
    const queue = X.candidatePages(url).map((p) => [p, referer, 0]);
    let title = "", triedMirrors = false;
    while (queue.length || !triedMirrors) {
      if (!queue.length) {
        triedMirrors = true;
        log("  trying mirror hosts...");
        for (const m of X.mirrorPages(url)) queue.push([m, url, 0]);
        continue;
      }
      const [page, ref, depth] = queue.shift();
      if (seen.has(page) || depth > 2) continue;
      seen.add(page);
      let r;
      try {
        r = await ptext(page, ref);
      } catch (e) {
        if (e.fatal) throw e;
        log("  skip " + page + " (" + e.message + ")");
        continue;
      }
      log("  read " + r.finalUrl + " (" + r.text.length + " bytes)");
      if (!title) title = X.findTitle(r.text);
      const streams = X.findStreams(r.text, r.finalUrl);
      if (streams.length) return { streams, page: r.finalUrl, title: X.findTitle(r.text) || title };
      if (X.isLoaderPage(r.text) && !triedMirrors) {
        // The host only serves a redirect stub; go straight to the mirrors.
        triedMirrors = true;
        log("  loader page, trying mirror hosts...");
        queue.unshift(...X.mirrorPages(r.finalUrl).map((m) => [m, url, 0]));
        continue;
      }
      for (const f of X.findIframes(r.text, r.finalUrl)) queue.push([f, r.finalUrl, depth + 1]);
    }
    return { streams: [], page: url, title };
  }

  let options = [], title = "";

  ui.form.onsubmit = async (ev) => {
    ev.preventDefault();
    const url = ui.url.value.trim();
    const referer = ui.referer.value.trim() || null;
    ui.results.hidden = true;
    ui.findBtn.disabled = true;
    log("Looking for the video...", true);
    try {
      let streams, page, foundTitle = "";
      if (isDirect(url)) {
        streams = [url]; page = referer;
      } else {
        ({ streams, page, title: foundTitle } = await scrape(url, referer));
      }
      if (!streams.length) {
        throw new Error(
          "No video stream found on that page. If the player only loads after JavaScript runs, " +
          "open the page, press F12 > Network, filter m3u8, copy that URL and paste it here " +
          "(put the embed page in Options > Referer).");
      }
      title = foundTitle;
      options = [];
      for (const s of streams) {
        await addOptions(s, page);
        if (options.some((o) => o.kind === "hls")) break; // one working HLS source is enough
      }
      if (!options.length) throw new Error("Found links, but none could be opened.");
      ui.title.textContent = title || "Video found";
      ui.choice.innerHTML = "";
      options.forEach((o, i) => ui.choice.add(new Option(o.label, i)));
      ui.results.hidden = false;
      log("Found " + options.length + " option(s). Pick one and press Download.");
    } catch (e) {
      log("Error: " + e.message);
    } finally {
      ui.findBtn.disabled = false;
    }
  };

  async function addOptions(streamUrl, referer) {
    const path = new URL(streamUrl).pathname.toLowerCase();
    if (!path.endsWith(".m3u8")) {
      options.push({ kind: "file", url: streamUrl, referer, label: "Direct file: " + path.split("/").pop() });
      return;
    }
    try {
      const { text, finalUrl } = await ptext(streamUrl, referer);
      const pl = X.parsePlaylist(text, finalUrl);
      if (pl.type === "master") {
        for (const v of pl.variants) {
          const audio = v.audio && pl.audio[v.audio] ? pl.audio[v.audio] : null;
          const kbps = v.bandwidth ? Math.round(v.bandwidth / 1000) + " kbps" : "";
          options.push({
            kind: "hls", url: v.url, referer, separateAudio: !!audio,
            label: [v.resolution || "stream", kbps].filter(Boolean).join(" · "),
          });
        }
      } else {
        options.push({ kind: "hls", url: finalUrl, referer, playlist: pl, label: "HLS stream (" + pl.segments.length + " parts)" });
      }
    } catch (e) {
      log("  could not open " + streamUrl + ": " + e.message);
    }
  }

  // ------------------------------------------------ output sinks
  async function openSink(filename, mime) {
    if (window.showSaveFilePicker) {
      try {
        const handle = await window.showSaveFilePicker({ suggestedName: filename });
        const w = await handle.createWritable();
        return { write: (b) => w.write(b), close: () => w.close(), abort: () => w.abort(), streaming: true };
      } catch (e) {
        if (e.name === "AbortError") throw new Error("Save cancelled.");
        // fall through to in-memory
      }
    }
    const parts = [];
    return {
      write: async (b) => { parts.push(b); },
      close: async () => {
        const a = document.createElement("a");
        a.href = URL.createObjectURL(new Blob(parts, { type: mime }));
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 60000);
      },
      abort: async () => { parts.length = 0; },
      streaming: false,
    };
  }

  // ------------------------------------------------ download
  let controller = null;
  ui.cancelBtn.onclick = () => controller && controller.abort();

  ui.dlBtn.onclick = async () => {
    const opt = options[+ui.choice.value];
    if (!opt) return;
    const base = X.safeName(ui.name.value.trim() || title || new URL(ui.url.value).pathname.split("/").pop() || "video");
    controller = new AbortController();
    ui.dlBtn.disabled = ui.findBtn.disabled = true;
    ui.cancelBtn.hidden = false;
    ui.bar.hidden = false;
    ui.bar.value = 0;
    let sink;
    try {
      // Ask for the save location first, while the click still counts as a user gesture.
      sink = await openSink(base + ".mp4", "video/mp4");
      log("Downloading...", true);
      if (opt.kind === "file") await downloadFile(opt, sink, controller.signal);
      else await downloadHls(opt, sink, controller.signal);
      await sink.close();
      ui.bar.value = 1;
      log("Done: saved " + base + ".mp4");
    } catch (e) {
      if (sink) await sink.abort().catch(() => {});
      log(controller.signal.aborted ? "Cancelled." : "Error: " + e.message);
    } finally {
      ui.dlBtn.disabled = ui.findBtn.disabled = false;
      ui.cancelBtn.hidden = true;
      controller = null;
    }
  };

  const fmtMB = (n) => (n / 1048576).toFixed(1) + " MB";

  async function downloadFile(opt, sink, signal) {
    const { res } = await pfetch(opt.url, opt.referer, signal);
    const total = +res.headers.get("Content-Length") || 0;
    const reader = res.body.getReader();
    let got = 0, last = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      await sink.write(value);
      got += value.length;
      if (Date.now() - last > 300) {
        last = Date.now();
        if (total) ui.bar.value = got / total;
        log("Downloading... " + fmtMB(got) + (total ? " of " + fmtMB(total) : ""), true);
      }
    }
  }

  // Some hosts disguise TS segments as images by prepending junk; find the real start.
  function tsStart(u8) {
    for (let i = 0; i < Math.min(u8.length - 376, 65536); i++) {
      if (u8[i] === 0x47 && u8[i + 188] === 0x47 && u8[i + 376] === 0x47) return i;
    }
    return 0;
  }

  async function downloadHls(opt, sink, signal) {
    let pl = opt.playlist;
    if (!pl) {
      const { text, finalUrl } = await ptext(opt.url, opt.referer, signal);
      pl = X.parsePlaylist(text, finalUrl);
      if (pl.type !== "media") throw new Error("Unexpected nested master playlist.");
    }
    if (opt.separateAudio) log("Note: this quality keeps its audio in a separate track; only the main track is saved. Try another quality if the file has no sound.");
    const segs = pl.segments;
    const n = segs.length;
    if (!n) throw new Error("Playlist has no segments (live stream?).");

    const keys = new Map();
    async function getKey(k) {
      if (!keys.has(k.url)) {
        keys.set(k.url, (async () => {
          const { res } = await pfetch(k.url, opt.referer, signal);
          const raw = await res.arrayBuffer();
          return crypto.subtle.importKey("raw", raw, "AES-CBC", false, ["decrypt"]);
        })());
      }
      return keys.get(k.url);
    }
    function ivFor(seg) {
      const iv = new Uint8Array(16);
      if (seg.key.iv) {
        const hex = seg.key.iv.replace(/^0x/i, "").padStart(32, "0");
        for (let i = 0; i < 16; i++) iv[i] = parseInt(hex.substr(i * 2, 2), 16);
      } else {
        new DataView(iv.buffer).setUint32(12, seg.seq);
      }
      return iv;
    }
    async function getSeg(i) {
      const seg = segs[i];
      const { res } = await pfetch(seg.url, opt.referer, signal, 4);
      let buf = await res.arrayBuffer();
      if (seg.key) {
        buf = await crypto.subtle.decrypt({ name: "AES-CBC", iv: ivFor(seg) }, await getKey(seg.key), buf);
      }
      return new Uint8Array(buf);
    }

    // fMP4 segments: just concatenate init + parts. TS segments: remux to MP4 with mux.js.
    let push;
    if (pl.map) {
      const { res } = await pfetch(pl.map.url, opt.referer, signal);
      await sink.write(new Uint8Array(await res.arrayBuffer()));
      push = (u8) => sink.write(u8);
    } else {
      const tm = new muxjs.mp4.Transmuxer();
      let out = [], wroteInit = false;
      tm.on("data", (s) => {
        if (!wroteInit) { out.push(new Uint8Array(s.initSegment)); wroteInit = true; }
        out.push(new Uint8Array(s.data));
      });
      push = async (u8) => {
        const start = tsStart(u8);
        tm.push(start ? u8.subarray(start) : u8);
        tm.flush();
        const chunks = out; out = [];
        for (const c of chunks) await sink.write(c);
      };
    }

    // Download up to 6 parts in parallel, but write them strictly in order.
    const AHEAD = 6;
    const pending = new Map();
    let launched = 0, bytes = 0;
    const t0 = Date.now();
    for (let i = 0; i < n; i++) {
      while (launched < n && launched < i + AHEAD) {
        const p = getSeg(launched);
        p.catch(() => {}); // handled when awaited
        pending.set(launched++, p);
      }
      const u8 = await pending.get(i);
      pending.delete(i);
      bytes += u8.length;
      await push(u8);
      ui.bar.value = (i + 1) / n;
      const speed = bytes / Math.max(1, (Date.now() - t0) / 1000);
      log("Downloading part " + (i + 1) + " of " + n + " · " + fmtMB(bytes) + " · " + fmtMB(speed) + "/s", true);
    }
  }
})();
