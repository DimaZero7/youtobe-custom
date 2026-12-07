// YouTube Custom for Android WebView (m.youtube.com)
// Full mobile port of yt-hide-most-relevant + native bridge storage, ad-skip, settings sheet.
(() => {
  if (window.__ytxContentLoaded) return;
  window.__ytxContentLoaded = true;

  const MARK = "data-yt-hide-most-relevant";
  const FILTERED_MARK = "data-ytx-filtered";
  const WATCHED_MARK = "data-ytx-watched";
  const SHORTS_MARK = "data-yt-subs-shorts";
  const SHORTS_URL = "/feed/subscriptions/shorts";

  // ---------- Storage wrapper over Android YtxBridge ----------
  const storageListeners = [];
  function storeGet(key, fallback) {
    try {
      let raw = "";
      if (window.YtxBridge && typeof window.YtxBridge.getItem === "function") {
        raw = window.YtxBridge.getItem(key) || "";
      } else {
        raw = localStorage.getItem("ytx_" + key) || "";
      }
      return raw ? JSON.parse(raw) : fallback;
    } catch {
      return fallback;
    }
  }
  function storeSet(key, val) {
    const serialized = JSON.stringify(val);
    try {
      if (window.YtxBridge && typeof window.YtxBridge.setItem === "function") {
        window.YtxBridge.setItem(key, serialized);
      } else {
        localStorage.setItem("ytx_" + key, serialized);
      }
    } catch {}
    for (const fn of storageListeners) {
      try {
        fn(key, val);
      } catch {}
    }
  }

  // ---------- Helpers ----------
  const isHome = () => location.pathname === "/" || location.pathname === "";
  const isSubscriptions = () => /^\/feed\/subscriptions\/?$/.test(location.pathname);
  const SUBS_SHORTS_PAGE = /^\/feed\/subscriptions\/shorts\/?$/;
  const isSubsShortsPage = () => SUBS_SHORTS_PAGE.test(location.pathname);
  const isChannelsPage = () => /^\/feed\/channels\/?$/.test(location.pathname);

  const shortsId = (href) => (href || "").match(/\/shorts\/([\w-]{11})/)?.[1] || null;
  const linkVideoId = (href) =>
    shortsId(href) || (href || "").match(/\/watch\?(?:[^#]*&)?v=([\w-]{11})/)?.[1] || null;

  const esc = (s) =>
    String(s || "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

  const normHandle = (h) => {
    try {
      return decodeURIComponent(h || "").toLowerCase().replace(/\/+$/, "");
    } catch {
      return (h || "").toLowerCase();
    }
  };
  const handleOf = (href) => (href || "").split("?")[0].match(/^\/@[^/]+/)?.[0] || "";
  const removeEl = (id) => document.getElementById(id)?.remove();

  // ---------- Toast ----------
  function toast(text, action) {
    let el = document.getElementById("ytx-toast");
    if (!el) {
      el = document.createElement("div");
      el.id = "ytx-toast";
      (document.body || document.documentElement).appendChild(el);
    }
    el.textContent = "";
    const msg = document.createElement("span");
    msg.textContent = text;
    el.appendChild(msg);
    const hide = () => el.classList.remove("ytx-show");
    if (action) {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = action.label;
      b.addEventListener("click", () => {
        hide();
        action.run();
      });
      el.appendChild(b);
    }
    el.classList.toggle("ytx-has-action", !!action);
    el.classList.add("ytx-show");
    clearTimeout(el._t);
    el._t = setTimeout(hide, action ? 5500 : 2800);
  }

  // ---------- InnerTube API (MWEB / WEB aware) ----------
  function readYtcfg(name) {
    try {
      const v = window.ytcfg?.get?.(name);
      if (v != null && v !== "") return String(v);
    } catch {}
    for (const s of document.scripts) {
      const m = s.textContent.match(new RegExp(`"${name}":"([^"]*)"`));
      if (m) return m[1];
    }
    return null;
  }

  async function sapisidHash() {
    const cookies = Object.fromEntries(
      document.cookie
        .split("; ")
        .filter(Boolean)
        .map((c) => {
          const i = c.indexOf("=");
          return [c.slice(0, i), c.slice(i + 1)];
        })
    );
    const sapisid = cookies.SAPISID || cookies["__Secure-3PAPISID"];
    if (!sapisid) return null;
    const ts = Math.floor(Date.now() / 1000);
    const buf = await crypto.subtle.digest(
      "SHA-1",
      new TextEncoder().encode(`${ts} ${sapisid} ${location.origin}`)
    );
    const hex = [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
    return `SAPISIDHASH ${ts}_${hex}`;
  }

  async function browse(body, path = "/youtubei/v1/browse", clientNameOverride = null) {
    const auth = await sapisidHash();
    if (!auth) throw new Error("нет входа в аккаунт");
    const defaultClient = location.hostname.startsWith("m.") ? "MWEB" : "WEB";
    const clientName = clientNameOverride || readYtcfg("INNERTUBE_CLIENT_NAME") || defaultClient;
    const clientVersion =
      clientNameOverride === "WEB"
        ? "2.20251101.00.00"
        : readYtcfg("INNERTUBE_CLIENT_VERSION") || "2.20251101.00.00";
    const headers = {
      "Content-Type": "application/json",
      Authorization: auth,
      "X-Origin": location.origin,
      "X-Goog-AuthUser": readYtcfg("SESSION_INDEX") || "0",
    };
    const pageId = readYtcfg("DELEGATED_SESSION_ID");
    if (pageId) headers["X-Goog-PageId"] = pageId;
    const res = await fetch(path + "?prettyPrint=false", {
      method: "POST",
      credentials: "include",
      headers,
      body: JSON.stringify({
        context: {
          client: {
            clientName,
            clientVersion,
            hl: document.documentElement.lang || "ru",
          },
        },
        ...body,
      }),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.text();
  }

  function parseShortsIds(text) {
    const out = [];
    const seen = new Set();
    for (const m of text.matchAll(/\\?\/shorts\\?\/([\w-]{11})/g)) {
      if (!seen.has(m[1])) {
        seen.add(m[1]);
        out.push(m[1]);
      }
    }
    // Mobile JSON also uses reelWatchEndpoint.videoId
    for (const m of text.matchAll(/"reelWatchEndpoint":\{"videoId":"([\w-]{11})"/g)) {
      if (!seen.has(m[1])) {
        seen.add(m[1]);
        out.push(m[1]);
      }
    }
    return out;
  }

  function parseToken(text) {
    const all = [...text.matchAll(/"continuationCommand":\{"token":"([^"]+)"/g)];
    if (all.length) return all[all.length - 1][1];
    const next = [...text.matchAll(/"nextContinuationData":\{"continuation":"([^"]+)"/g)];
    return next.length ? next[next.length - 1][1] : "";
  }

  // ---------- 1. Watch History & Watched Badges ----------
  const HISTORY_KEY = "historyIds";
  const HISTORY_MAX_PAGES = 40;
  const HISTORY_REFRESH_MS = 3 * 60 * 1000;
  const HISTORY_FORCE_MIN_MS = 20 * 1000;
  const HISTORY_PAGE_GAP_MS = 700;

  let historySaved = storeGet(HISTORY_KEY, { ids: {}, syncedAt: 0 });
  let watched = historySaved.ids || {};
  let syncedAt = historySaved.syncedAt || 0;
  let syncing = false;

  async function syncHistory(force = false) {
    if (syncing) return;
    if (!force && Date.now() - syncedAt < HISTORY_REFRESH_MS) return;
    syncing = true;
    try {
      const firstSync = Object.keys(watched).length === 0;
      const found = {};
      let body = { browseId: "FEhistory" };
      for (let page = 0; page < HISTORY_MAX_PAGES && body; page++) {
        if (page) await new Promise((r) => setTimeout(r, HISTORY_PAGE_GAP_MS));
        const text = await browse(body);
        let added = 0;
        for (const m of text.matchAll(/"videoId":"([\w-]{11})"/g)) {
          if (!found[m[1]]) {
            found[m[1]] = 1;
            if (!watched[m[1]]) added++;
          }
        }
        const token = parseToken(text);
        body = token ? { continuation: token } : null;
        if (!firstSync && added === 0) break;
      }
      watched = { ...watched, ...found };
      syncedAt = Date.now();
      storeSet(HISTORY_KEY, { ids: watched, syncedAt });
      if (force) toast(`История обновлена (${Object.keys(watched).length} роликов)`);
    } catch (e) {
      syncedAt = Date.now();
    } finally {
      syncing = false;
      schedule();
    }
  }

  const NOT_CARDS =
    "ytm-pivot-bar-renderer, ytd-guide-renderer, ytd-mini-guide-renderer, #movie_player, " +
    "#player-container-id, .player-container, #video-preview, ytm-macro-markers-list-renderer, " +
    "ytd-macro-markers-list-renderer, ytm-engagement-panel-section-list-renderer, " +
    "ytd-engagement-panel-section-list-renderer";

  function markWatched(link) {
    const cs = getComputedStyle(link);
    let radius = cs.borderRadius;
    if (!parseFloat(radius)) {
      for (let el = link.querySelector("img"); el && el !== link; el = el.parentElement) {
        const r = getComputedStyle(el).borderRadius;
        if (parseFloat(r)) {
          radius = r;
          break;
        }
      }
    }
    link.style.setProperty("--ytx-watched-radius", radius || "10px");
    const fix = (cs.position === "static" ? "p" : "") + (cs.display === "inline" ? "d" : "");
    link.setAttribute(WATCHED_MARK, fix);
  }

  function markWatchedCards() {
    const links = document.querySelectorAll('a[href*="/shorts/"], a[href*="/watch?"]');
    if (links.length) syncHistory();
    const current = location.pathname === "/watch" ? new URLSearchParams(location.search).get("v") : null;
    for (const link of links) {
      const id = linkVideoId(link.getAttribute("href"));
      if (!id || id === current || link.closest(NOT_CARDS)) {
        if (link.hasAttribute(WATCHED_MARK)) link.removeAttribute(WATCHED_MARK);
        continue;
      }
      const isThumb = !!link.querySelector("img, yt-image, .yt-core-image, .video-thumbnail-img");
      if (!isThumb) continue;
      if (watched[id]) {
        if (!link.hasAttribute(WATCHED_MARK)) markWatched(link);
      } else if (link.hasAttribute(WATCHED_MARK)) {
        link.removeAttribute(WATCHED_MARK);
      }
    }
  }

  // ---------- 2. Local Lists: Watch Later & Not Interested ----------
  const LATER_KEY = "watchLater";
  const NOPE_KEY = "notInterested";
  const NOPE_MAX = 5000;
  let later = storeGet(LATER_KEY, {});
  let nope = storeGet(NOPE_KEY, {});

  const ICON_LATER =
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14.97 16.95 10 13.87V7h2v5.76l4.03 2.49-1.06 1.7zM12 3c-4.96 0-9 4.04-9 9s4.04 9 9 9 9-4.04 9-9-4.04-9-9-9m0-1c5.52 0 10 4.48 10 10s-4.48 10-10 10S2 17.52 2 12 6.48 2 12 2z"/></svg>';
  const ICON_DONE =
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 16.17 4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z"/></svg>';
  const ICON_NOPE =
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm0 1c2.2 0 4.2.8 5.76 2.12L5.12 17.76A8.96 8.96 0 0 1 3 12c0-4.96 4.04-9 9-9zm0 18c-2.2 0-4.2-.8-5.76-2.12L18.88 6.24A8.96 8.96 0 0 1 21 12c0 4.96-4.04 9-9 9z"/></svg>';

  const VIDEO_CARD_SEL =
    "ytm-rich-item-renderer, ytm-video-with-context-renderer, ytd-rich-item-renderer";

  function itemVideoId(item) {
    const a = item.querySelector('a[href*="/watch?v="]');
    if (!a) return null;
    try {
      return new URL(a.getAttribute("href"), location.origin).searchParams.get("v");
    } catch {
      return null;
    }
  }

  function extractItemMetaLines(item) {
    const nodes = item.querySelectorAll(
      'span[class*="MetadataText"], span[class*="metadata-text"], .ytm-badge-and-byline-item-byline, ' +
        ".subhead, ytm-badge-and-byline-renderer span, #metadata-line span"
    );
    const out = [];
    const seen = new Set();
    for (const s of nodes) {
      const t = (s.textContent || "").trim();
      if (t && t !== "•" && t !== "·" && !seen.has(t)) {
        seen.add(t);
        out.push(t);
      }
    }
    return out;
  }

  function extractItemTitle(item) {
    return (
      item.querySelector(
        "h3, h4, .media-item-headline, [class*='Title'] span, [class*='title'] span"
      )?.textContent || ""
    ).trim();
  }

  function decorateLater(item, id) {
    let row = item.querySelector(":scope > .ytx-actions, .ytx-actions");
    if (!row) {
      row = document.createElement("div");
      row.className = "ytx-actions";
      row.innerHTML =
        '<button type="button" class="ytx-act ytx-later-btn"></button>' +
        `<button type="button" class="ytx-act ytx-nope-btn">${ICON_NOPE}<span>Не хочу смотреть</span></button>`;
      item.appendChild(row);
    }
    const nopeBtn = row.querySelector(".ytx-nope-btn");
    if (nopeBtn.dataset.id !== id) nopeBtn.dataset.id = id;
    const btn = row.querySelector(".ytx-later-btn");
    const on = !!later[id];
    if (btn.dataset.id !== id) btn.dataset.id = id;
    btn.classList.toggle("ytx-on", on);
    const state = on ? "on" : "off";
    if (btn.dataset.state !== state) {
      btn.dataset.state = state;
      btn.innerHTML = on ? `${ICON_DONE}<span>Отложено</span>` : `${ICON_LATER}<span>Позже</span>`;
      btn.setAttribute("aria-pressed", String(on));
    }
  }

  function toggleLater(btn) {
    const id = btn.dataset.id;
    const item = btn.closest(VIDEO_CARD_SEL);
    if (!id) return;
    const next = { ...later };
    if (next[id]) {
      delete next[id];
    } else {
      const meta = item ? extractItemMetaLines(item) : [];
      const age = ageHours(meta);
      next[id] = {
        title: item ? extractItemTitle(item) : "",
        channel: meta[0] || "",
        at: Date.now(),
        pub: Date.now() - (age || 0) * 3600e3,
      };
    }
    later = next;
    storeSet(LATER_KEY, next);
    schedule();
    if (next[id] && item && isSubscriptions()) {
      toast("Перенесено в «Отложенные»", {
        label: "Отменить",
        run: () => {
          later = { ...later };
          delete later[id];
          storeSet(LATER_KEY, later);
          schedule();
        },
      });
    }
  }

  function hideVideo(btn) {
    const id = btn.dataset.id;
    if (!id || nope[id]) return;
    const item = btn.closest(VIDEO_CARD_SEL);
    const wasLater = later[id];
    const next = { ...nope, [id]: { title: item ? extractItemTitle(item) : "", at: Date.now() } };
    const ids = Object.keys(next);
    if (ids.length > NOPE_MAX) {
      ids.sort((a, b) => next[a].at - next[b].at);
      for (const old of ids.slice(0, ids.length - NOPE_MAX)) delete next[old];
    }
    nope = next;
    storeSet(NOPE_KEY, next);
    if (wasLater) {
      later = { ...later };
      delete later[id];
      storeSet(LATER_KEY, later);
    }
    schedule();
    toast("Видео скрыто", {
      label: "Отменить",
      run: () => {
        nope = { ...nope };
        delete nope[id];
        storeSet(NOPE_KEY, nope);
        if (wasLater) {
          later = { ...later, [id]: wasLater };
          storeSet(LATER_KEY, later);
        }
        schedule();
      },
    });
  }

  window.addEventListener(
    "click",
    (e) => {
      const laterBtn = e.target.closest?.(".ytx-later-btn");
      const hideBtn = !laterBtn && e.target.closest?.(".ytx-nope-btn");
      if (!laterBtn && !hideBtn) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (laterBtn) toggleLater(laterBtn);
      else hideVideo(hideBtn);
    },
    true
  );

  // ---------- 3. Channel Preferences (Всё · Видео · Shorts) ----------
  const CHPREF_KEY = "channelPrefs";
  let chPrefs = storeGet(CHPREF_KEY, {});

  function chPref({ handle, id, name }) {
    const h = handle && normHandle(handle);
    if (h && chPrefs[h]) return chPrefs[h].mode;
    const n = (name || "").trim().toLowerCase();
    for (const p of Object.values(chPrefs)) {
      if ((id && p.id === id) || (n && p.name && p.name.toLowerCase() === n)) return p.mode;
    }
    return null;
  }
  const hasVideosOnly = () => Object.values(chPrefs).some((p) => p.mode === "videos");

  function itemChannel(item) {
    let handle = "",
      id = "";
    for (const a of item.querySelectorAll('a[href^="/@"], a[href^="/channel/"]')) {
      const href = a.getAttribute("href");
      handle = handle || handleOf(href);
      id = id || href.match(/^\/channel\/(UC[\w-]{22})/)?.[1] || "";
    }
    const meta = extractItemMetaLines(item);
    const name = meta[0] || "";
    return { handle, id, name };
  }

  function setChPref(info, mode) {
    const key = normHandle(info.handle) || "id:" + (info.id || info.name);
    const next = { ...chPrefs };
    if (mode === "all") delete next[key];
    else next[key] = { mode, name: info.name, id: info.id };
    chPrefs = next;
    storeSet(CHPREF_KEY, next);
    schedule();
  }

  function chPrefControl(info) {
    const el = document.createElement("div");
    el.className = "ytx-chpref";
    el.innerHTML =
      '<span class="ytx-chpref-label">В подписках:</span>' +
      '<button type="button" data-m="all">Всё</button>' +
      '<button type="button" data-m="videos">Видео</button>' +
      '<button type="button" data-m="shorts">Shorts</button>';
    el._info = info;
    el.addEventListener("click", (e) => {
      const b = e.target.closest("button[data-m]");
      if (!b) return;
      e.preventDefault();
      e.stopPropagation();
      setChPref(el._info, b.dataset.m);
    });
    return el;
  }

  function syncChPrefControl(el, info) {
    el._info = info;
    const mode = chPref(info) || "all";
    for (const b of el.querySelectorAll("button")) {
      const on = b.dataset.m === mode;
      b.classList.toggle("ytx-sel", on);
      b.setAttribute("aria-pressed", String(on));
    }
  }

  function applyChannelPrefsUI() {
    const path = location.pathname;
    const handle = handleOf(path);
    const cid = path.match(/^\/channel\/(UC[\w-]{22})/)?.[1] || "";
    if (handle || cid) {
      const header = document.querySelector(
        "ytm-page-header-renderer, yt-page-header-view-model, ytm-c4-tabbed-header-renderer, #channel-header"
      );
      if (header) {
        let ctl = header.querySelector(".ytx-chpref");
        if (!ctl) {
          ctl = chPrefControl({});
          header.appendChild(ctl);
        }
        const name = (
          header.querySelector("h1, .page-header-view-model-wiz__page-header-title, #text")?.textContent || ""
        ).trim();
        syncChPrefControl(ctl, { handle, id: cid, name });
      }
    }
    if (isChannelsPage()) {
      for (const row of document.querySelectorAll(
        "ytm-channel-renderer, ytm-compact-channel-renderer, ytd-channel-renderer"
      )) {
        const href = row.querySelector('a[href^="/@"], a[href^="/channel/"]')?.getAttribute("href") || "";
        const name = (
          row.querySelector("h4, h3, .compact-media-item-headline, #channel-title #text")?.textContent || ""
        )
          .trim()
          .split("\n")[0]
          .trim();
        if (!href && !name) continue;
        const info = {
          handle: handleOf(href),
          id: href.match(/^\/channel\/(UC[\w-]{22})/)?.[1] || "",
          name,
        };
        let ctl = row.querySelector(".ytx-chpref");
        if (!ctl) {
          ctl = chPrefControl(info);
          row.appendChild(ctl);
        }
        syncChPrefControl(ctl, info);
      }
    }
  }

  // ---------- 4. Subscribed Channels & Shorts Caches ----------
  const SUBS_CH_KEY = "subsChannels";
  const SUBS_CH_TTL = 6 * 3600e3;
  let subsCh = storeGet(SUBS_CH_KEY, { ids: [], handles: [], names: [], at: 0 });
  let subsChSet = { ids: new Set(), handles: new Set(), names: new Set() };
  function setSubsCh(v) {
    subsCh = v || subsCh;
    subsChSet = {
      ids: new Set(subsCh.ids || []),
      handles: new Set((subsCh.handles || []).map(normHandle)),
      names: new Set((subsCh.names || []).map((n) => n.toLowerCase())),
    };
  }
  setSubsCh(subsCh);

  function parseChannels(text, acc) {
    const markers = [
      '"channelRenderer":{',
      '"compactChannelRenderer":{',
      '"gridChannelRenderer":{',
      '"channelListItemRenderer":{',
    ];
    for (const marker of markers) {
      for (const chunk of text.split(marker).slice(1)) {
        const s = chunk.slice(0, 4000);
        const id = s.match(/"channelId":"(UC[\w-]{22})"/)?.[1];
        const handle = s.match(/"canonicalBaseUrl":"(\/[^"]+)"/)?.[1];
        const name =
          s.match(/"title":\{"simpleText":"((?:[^"\\]|\\.)+)"/)?.[1] ||
          s.match(/"title":\{"runs":\[\{"text":"((?:[^"\\]|\\.)+)"/)?.[1];
        if (id) acc.ids.add(id);
        if (handle) acc.handles.add(handle);
        if (name) acc.names.add(name.replace(/\\"/g, '"'));
      }
    }
  }

  let subsChLoading = false;
  async function refreshSubsChannels() {
    if (subsChLoading || Date.now() - (subsCh.at || 0) < SUBS_CH_TTL) return;
    subsChLoading = true;
    try {
      const acc = { ids: new Set(), handles: new Set(), names: new Set() };
      let text = await fetch("/feed/channels", { credentials: "include" }).then((r) => r.text());
      parseChannels(text, acc);
      for (let page = 0; page < 10; page++) {
        const token = parseToken(text);
        if (!token) break;
        await new Promise((r) => setTimeout(r, 900));
        text = await browse({ continuation: token });
        const before = acc.ids.size;
        parseChannels(text, acc);
        if (acc.ids.size === before) break;
      }
      if (acc.ids.size || acc.handles.size || acc.names.size) {
        const v = {
          ids: [...acc.ids],
          handles: [...acc.handles],
          names: [...acc.names],
          at: Date.now(),
        };
        setSubsCh(v);
        storeSet(SUBS_CH_KEY, v);
      }
    } catch {} finally {
      subsChLoading = false;
      schedule();
    }
  }

  function isSubscribedItem(item) {
    for (const a of item.querySelectorAll('a[href^="/@"], a[href^="/channel/"]')) {
      const href = a.getAttribute("href").split("?")[0];
      const cid = href.match(/^\/channel\/(UC[\w-]{22})/)?.[1];
      if (cid && subsChSet.ids.has(cid)) return true;
      if (subsChSet.handles.has(normHandle(href))) return true;
    }
    const meta = extractItemMetaLines(item);
    for (const line of meta.slice(0, 2)) {
      if (subsChSet.names.has(line.toLowerCase())) return true;
    }
    return false;
  }

  // Shorts oEmbed metadata cache (shared by Home Shorts & Channel Prefs)
  const SMETA_KEY = "shortsMeta";
  let smeta = storeGet(SMETA_KEY, {});
  const smetaQueue = [];
  let smetaBusy = 0;
  let smetaSaveTimer = 0;
  function needMeta(id) {
    if (smeta[id] || smetaQueue.includes(id)) return;
    smetaQueue.push(id);
    pumpMeta();
  }
  function pumpMeta() {
    while (smetaBusy < 3 && smetaQueue.length) {
      const id = smetaQueue.shift();
      smetaBusy++;
      fetch(`/oembed?url=${encodeURIComponent("https://www.youtube.com/shorts/" + id)}&format=json`)
        .then((r) => (r.ok ? r.json() : null))
        .then((j) => {
          let h = "";
          try {
            h = new URL(j?.author_url || "").pathname;
          } catch {}
          smeta[id] = { t: j?.title || "", a: j?.author_name || "", h };
        })
        .catch(() => {
          smeta[id] = { t: "", a: "", h: "" };
        })
        .finally(() => {
          smetaBusy--;
          clearTimeout(smetaSaveTimer);
          smetaSaveTimer = setTimeout(() => {
            const ids = Object.keys(smeta);
            if (ids.length > 3000) ids.slice(0, ids.length - 3000).forEach((k) => delete smeta[k]);
            storeSet(SMETA_KEY, smeta);
          }, 1000);
          schedule();
          setTimeout(pumpMeta, 140);
        });
    }
  }

  function shortHiddenByPref(id) {
    if (!hasVideosOnly()) return false;
    const m = smeta[id];
    if (!m) {
      needMeta(id);
      return false;
    }
    return chPref({ handle: m.h, name: m.a }) === "videos";
  }

  // Subscribed Shorts IDs cache (for filtering Home Shorts)
  const SUBS_SHORTS_KEY = "subsShortsCache";
  let subsShortsCache = storeGet(SUBS_SHORTS_KEY, { ids: [], at: 0 });
  let subsShortsIds = new Set(subsShortsCache.ids || []);
  let subsShortsAt = subsShortsCache.at || 0;
  let subsShortsLoading = false;

  async function refreshSubsShorts() {
    if (subsShortsLoading || Date.now() - subsShortsAt < 30 * 60e3) return;
    subsShortsLoading = true;
    try {
      const ids = new Set();
      let text = await fetch("/feed/subscriptions/shorts", { credentials: "include" }).then((r) =>
        r.text()
      );
      parseShortsIds(text).forEach((id) => ids.add(id));
      for (let page = 0; page < 3; page++) {
        const token = parseToken(text);
        if (!token) break;
        await new Promise((r) => setTimeout(r, 900));
        text = await browse({ continuation: token });
        parseShortsIds(text).forEach((id) => ids.add(id));
      }
      subsShortsIds = ids;
      subsShortsAt = Date.now();
      storeSet(SUBS_SHORTS_KEY, { ids: [...ids], at: subsShortsAt });
    } catch {
      subsShortsAt = Date.now() - 25 * 60e3;
    } finally {
      subsShortsLoading = false;
      schedule();
    }
  }

  // ---------- 5. Subscriptions Feed Filters & Shelf Hiding ----------
  const FEED_TITLES = new Set([
    "shorts",
    "самые актуальные",
    "найактуальніші",
    "most relevant",
    "am relevantesten",
    "les plus pertinentes",
    "más relevantes",
    "mais relevantes",
    "più pertinenti",
    "najtrafniejsze",
  ]);
  const SHELF_CONTAINERS = [
    "ytm-reel-shelf-renderer",
    "ytm-rich-section-renderer",
    "ytm-shelf-renderer",
    "ytm-item-section-renderer",
    "ytd-rich-section-renderer",
    "ytd-shelf-renderer",
    "ytd-item-section-renderer",
  ].join(",");

  function hideFeedBlocks() {
    if (!isSubscriptions()) return;
    const root = document.querySelector("ytm-browse, ytd-browse[page-subtype='subscriptions']") || document;
    for (const shelf of root.querySelectorAll(
      "ytm-reel-shelf-renderer, ytd-rich-shelf-renderer[is-shorts]"
    )) {
      const box = shelf.closest("ytm-rich-section-renderer, ytm-item-section-renderer, ytd-rich-section-renderer") || shelf;
      box.setAttribute(MARK, "");
    }
    const heads = root.querySelectorAll("h2, h3, .reel-shelf-title, .shelf-title, #title, span");
    for (const el of heads) {
      if (el.children.length > 0) continue;
      const text = (el.textContent || "").trim().toLowerCase();
      if (!FEED_TITLES.has(text)) continue;
      const box = el.closest(SHELF_CONTAINERS);
      if (box && !box.querySelector("#ytx-feed-filters")) {
        // Don't hide the entire main video section if it contains regular videos
        const hasRegularVideos = box.querySelectorAll('a[href*="/watch?v="]').length > 3;
        if (!hasRegularVideos || text !== "shorts") {
          box.setAttribute(MARK, "");
        }
      }
    }
  }

  const FILTER_KEY = "subsFeedFilters";
  const FILTER_BAR_ID = "ytx-feed-filters";
  const SUBS_LATER_ID = "ytx-subs-later";
  let feedFilters = {
    noStreams: false,
    last24h: false,
    noWatched: false,
    onlyLater: false,
    ...storeGet(FILTER_KEY, {}),
  };

  const AGE_UNITS = [
    [/^(сек|second)/i, 1 / 3600],
    [/^(мин|minute)/i, 1 / 60],
    [/^(ч|час|hour)/i, 1],
    [/^(дн|день|дня|day)/i, 24],
    [/^(нед|week)/i, 24 * 7],
    [/^(мес|month)/i, 24 * 30],
    [/^(г\.|год|лет|year)/i, 24 * 365],
  ];
  function ageHours(lines) {
    for (const line of lines) {
      if (!/назад|ago/i.test(line)) continue;
      const m = line.match(/(\d+)\s*([^\s\d]+)/);
      if (!m) continue;
      for (const [re, h] of AGE_UNITS) if (re.test(m[2])) return Number(m[1]) * h;
    }
    return null;
  }

  function classifyItem(item) {
    const lines = extractItemMetaLines(item);
    const badges = [...item.querySelectorAll("badge-shape, ytm-thumbnail-overlay-time-status-renderer, .badge-style-type-live-now")]
      .map((b) => (b.textContent || "").trim().toUpperCase());
    const live = badges.some((b) => b === "В ЭФИРЕ" || b === "LIVE");
    const premiere = badges.some((b) => b === "ПРЕМЬЕРА" || b === "PREMIERE" || b === "PREMIERING");
    const upcoming =
      badges.some((b) => /ПРЕДСТОЯЩ|UPCOMING/.test(b)) ||
      lines.some((l) => /Запланирован|Ожидается|Начн[её]тся|Scheduled for|Premieres/i.test(l));
    const pastStream = lines.some((l) =>
      /^(Трансляция закончилась|Был в эфире|Streamed)(\s|$)/i.test(l)
    );
    const age = live || premiere ? 0 : ageHours(lines);
    return { stream: live || pastStream || (upcoming && !premiere), upcoming, age };
  }

  function findActiveFeedContainer() {
    // Works for both mobile m.youtube.com and desktop ytd
    const browseEl = document.querySelector("ytm-browse, ytd-browse:not([hidden])");
    if (!browseEl) return null;
    const contents =
      browseEl.querySelector("ytm-rich-grid-renderer > .rich-grid-renderer-contents") ||
      browseEl.querySelector("ytm-section-list-renderer > lazy-list") ||
      browseEl.querySelector("ytd-rich-grid-renderer > #contents") ||
      browseEl.querySelector("ytm-section-list-renderer");
    if (!contents) return null;
    return { parent: contents.parentElement, contents };
  }

  function ensureFilterBar(parent, contents) {
    let bar = document.getElementById(FILTER_BAR_ID);
    if (!bar) {
      bar = document.createElement("div");
      bar.id = FILTER_BAR_ID;
      bar.innerHTML =
        '<label><input type="checkbox" data-f="noStreams"><span>Без трансляций</span></label>' +
        '<label><input type="checkbox" data-f="last24h"><span>За 24 часа</span></label>' +
        '<label><input type="checkbox" data-f="noWatched"><span>Без просмотренных</span></label>' +
        '<span class="ytx-chip-sep"></span>' +
        '<label class="ytx-later-toggle">' +
        '<input type="checkbox" class="ytx-switch" role="switch" data-f="onlyLater">' +
        '<span>Отложенные</span><b class="ytx-later-count"></b></label>' +
        '<span class="ytx-count"></span>';
      bar.addEventListener("change", (e) => {
        const f = e.target.dataset?.f;
        if (!f) return;
        feedFilters = { ...feedFilters, [f]: e.target.checked };
        storeSet(FILTER_KEY, feedFilters);
        schedule();
      });
    }
    const box = document.getElementById(SUBS_LATER_ID);
    const anchor = box?.parentElement === parent ? box : contents;
    if (bar.parentElement !== parent || bar.nextElementSibling !== anchor) {
      parent.insertBefore(bar, anchor);
    }
    const laterMode = !!feedFilters.onlyLater;
    for (const input of bar.querySelectorAll("input")) {
      const v = !!feedFilters[input.dataset.f];
      if (input.checked !== v) input.checked = v;
      const off = laterMode && input.dataset.f !== "onlyLater";
      if (input.disabled !== off) {
        input.disabled = off;
        input.parentElement.classList.toggle("ytx-off", off);
      }
    }
    return bar;
  }

  function applyFeedFilters() {
    if (!isSubscriptions()) {
      removeEl(FILTER_BAR_ID);
      removeEl(SUBS_LATER_ID);
      return;
    }
    const host = findActiveFeedContainer();
    if (!host) return;
    const { parent, contents } = host;
    const bar = ensureFilterBar(parent, contents);
    const lc = bar.querySelector(".ytx-later-count");
    const laterN = Object.keys(later).length;
    lc.textContent = laterN ? String(laterN) : "";
    const count = bar.querySelector(".ytx-count");

    const laterMode = !!feedFilters.onlyLater;
    contents.toggleAttribute(FILTERED_MARK, laterMode);
    if (laterMode) {
      renderGrid(parent, contents, SUBS_LATER_ID, laterCards(), LATER_EMPTY);
      count.textContent = "";
      return;
    }
    removeEl(SUBS_LATER_ID);

    const items = contents.querySelectorAll(VIDEO_CARD_SEL);
    let hidden = 0;
    let sawOlder = false;
    for (const item of items) {
      if (item.closest(`[${MARK}]`)) continue;
      const id = itemVideoId(item);
      if (!id) continue;
      const c = classifyItem(item);
      const older = c.age != null && c.age >= 24;
      if (older) sawOlder = true;
      decorateLater(item, id);
      const hide =
        (feedFilters.noStreams && c.stream) ||
        (feedFilters.last24h && (c.upcoming || older)) ||
        (feedFilters.noWatched && !!watched[id]) ||
        !!nope[id] ||
        !!later[id] ||
        chPref(itemChannel(item)) === "shorts";
      if (hide) hidden++;
      item.toggleAttribute(FILTERED_MARK, hide);
    }
    for (const cont of contents.querySelectorAll(
      "c3-next-continuation, ytm-continuation-item-renderer, ytd-continuation-item-renderer"
    )) {
      cont.toggleAttribute(FILTERED_MARK, feedFilters.last24h && sawOlder);
    }
    count.textContent = hidden ? `скрыто: ${hidden}` : "";
  }

  // ---------- 6. Home Page (Видео / Shorts / Отложенные) ----------
  const HOME_KEY = "homeView";
  const HOME_BAR_ID = "ytx-home-bar";
  const HOME_SHORTS_ID = "ytx-home-shorts";
  const HOME_LATER_ID = "ytx-home-later";
  let homeView = { mode: "videos", onlyLater: false, ...storeGet(HOME_KEY, {}) };

  const homeShorts = new Map();
  function harvestHomeShorts(contents) {
    for (const a of contents.querySelectorAll('a[href*="/shorts/"]')) {
      const id = shortsId(a.getAttribute("href"));
      if (!id) continue;
      const box =
        a.closest(
          "ytm-shorts-lockup-view-model-v2, ytm-shorts-lockup-view-model, ytm-reel-item-renderer, ytm-rich-item-renderer"
        ) || a;
      const img = box.querySelector("img");
      const src = img?.currentSrc || img?.src || "";
      const prev = homeShorts.get(id);
      const title =
        box.querySelector('h3, h4, [class*="MetadataTitle"], [class*="metadata-title"], .reel-item-endpoint')?.textContent?.trim() ||
        prev?.title ||
        "";
      const views =
        box.querySelector('[class*="Subhead"], [class*="subhead"]')?.textContent?.trim() ||
        prev?.views ||
        "";
      homeShorts.set(id, {
        title,
        views,
        thumb: /^https?:/.test(src) ? src : prev?.thumb || `https://i.ytimg.com/vi/${id}/frame0.jpg`,
      });
    }
  }

  const SFEED_KEY = "shortsFeedCache";
  const SFEED_TTL = 30 * 60e3;
  let sfeed = storeGet(SFEED_KEY, { items: [], token: "", at: 0 });
  if (Date.now() - (sfeed.at || 0) >= SFEED_TTL) sfeed = { items: [], token: "", at: 0 };
  let sfeedLoading = false;
  let sfeedLastAt = 0;

  const compactViews = (n) => {
    const v = Number(n);
    if (!isFinite(v) || !n) return "";
    return new Intl.NumberFormat("ru", { notation: "compact", maximumFractionDigits: 1 }).format(v) + " просм.";
  };

  function parseReelEntry(entry) {
    const id = entry?.command?.reelWatchEndpoint?.videoId;
    if (!id) return null;
    const s = JSON.stringify(entry);
    const i = s.indexOf('"videoDetails":{');
    const vd = i >= 0 ? s.slice(i, i + 20000) : "";
    const str = (k) => {
      const m = vd.match(new RegExp(`"${k}":"((?:[^"\\\\]|\\\\.)*)"`));
      if (!m) return "";
      try {
        return JSON.parse(`"${m[1]}"`);
      } catch {
        return m[1];
      }
    };
    return {
      id,
      title: str("title"),
      author: str("author"),
      channelId: str("channelId"),
      views: compactViews(str("viewCount")),
    };
  }

  async function loadShortsFeed() {
    if (sfeedLoading || Date.now() - sfeedLastAt < 2000) return;
    sfeedLoading = true;
    sfeedLastAt = Date.now();
    try {
      let body;
      const fresh = !sfeed.token || Date.now() - sfeed.at > SFEED_TTL;
      if (fresh) {
        const html = await fetch("/shorts/", { credentials: "include" }).then((r) => r.text());
        const seq = html.match(/"sequenceContinuation":"([^"]+)"/)?.[1];
        if (!seq) throw new Error("no sequenceContinuation");
        sfeed = { items: [], token: "", at: Date.now() };
        body = { sequenceParams: seq };
      } else {
        body = { continuation: sfeed.token };
      }
      const j = JSON.parse(await browse(body, "/youtubei/v1/reel/reel_watch_sequence"));
      const have = new Set(sfeed.items.map((x) => x.id));
      const items = sfeed.items.slice();
      for (const e of j.entries || []) {
        const it = parseReelEntry(e);
        if (it && !have.has(it.id)) {
          have.add(it.id);
          items.push(it);
        }
      }
      sfeed = {
        items: items.slice(-400),
        token: j.continuationEndpoint?.continuationCommand?.token || "",
        at: fresh ? Date.now() : sfeed.at,
      };
      storeSet(SFEED_KEY, sfeed);
    } catch {} finally {
      sfeedLoading = false;
      schedule();
    }
  }

  function ensureHomeBar(parent, contents) {
    let bar = document.getElementById(HOME_BAR_ID);
    if (!bar) {
      bar = document.createElement("div");
      bar.id = HOME_BAR_ID;
      bar.className = "ytx-chipbar";
      bar.innerHTML =
        '<button type="button" data-mode="videos">Видео</button>' +
        '<button type="button" data-mode="shorts">Shorts</button>' +
        '<span class="ytx-chip-sep"></span>' +
        '<label class="ytx-later-toggle">' +
        '<input type="checkbox" class="ytx-switch" role="switch" data-f="onlyLater">' +
        '<span>Отложенные</span><b class="ytx-later-count"></b></label>' +
        '<span class="ytx-count"></span>';
      bar.addEventListener("click", (e) => {
        const b = e.target.closest("button[data-mode]");
        if (!b || b.disabled) return;
        homeView = { ...homeView, mode: b.dataset.mode };
        storeSet(HOME_KEY, homeView);
        window.scrollTo(0, 0);
        schedule();
      });
      bar.addEventListener("change", (e) => {
        if (e.target.dataset?.f !== "onlyLater") return;
        homeView = { ...homeView, onlyLater: e.target.checked };
        storeSet(HOME_KEY, homeView);
        window.scrollTo(0, 0);
        schedule();
      });
    }
    const anchor =
      document.getElementById(HOME_SHORTS_ID) ||
      document.getElementById(HOME_LATER_ID) ||
      contents;
    if (bar.parentElement !== parent) {
      parent.insertBefore(bar, anchor.parentElement === parent ? anchor : contents);
    }
    for (const b of bar.querySelectorAll("button[data-mode]")) {
      const on = b.dataset.mode === homeView.mode;
      b.classList.toggle("ytx-sel", on);
      b.setAttribute("aria-pressed", String(on));
      const off = !!homeView.onlyLater;
      b.disabled = off;
      b.classList.toggle("ytx-off", off);
    }
    const sw = bar.querySelector('input[data-f="onlyLater"]');
    if (sw.checked !== !!homeView.onlyLater) sw.checked = !!homeView.onlyLater;
    const n = Object.keys(later).length;
    bar.querySelector(".ytx-later-count").textContent = n ? String(n) : "";
    return bar;
  }

  function renderGrid(parent, contents, gridId, cards, empty) {
    let box = document.getElementById(gridId);
    if (!box) {
      box = document.createElement("div");
      box.id = gridId;
      box.className = "ytx-grid";
    }
    if (box.parentElement !== parent || box.nextElementSibling !== contents) {
      parent.insertBefore(box, contents);
    }
    const key = cards.map((c) => c.key).join("|");
    const old = box.dataset.key || "";
    if (old === key) return;
    box.dataset.key = key;
    if (old && cards.length && key.startsWith(old + "|")) {
      const have = old.split("|").length;
      box.insertAdjacentHTML("beforeend", cards.slice(have).map((c) => c.html).join(""));
    } else {
      box.innerHTML = cards.length
        ? cards.map((c) => c.html).join("")
        : `<div class="ytx-empty">${empty}</div>`;
    }
  }

  const LATER_EMPTY = "Пока ничего не отложено — нажми «Позже» на карточке видео";
  function laterCards() {
    const ids = Object.keys(later).sort((a, b) => (later[b].at || 0) - (later[a].at || 0));
    return ids.map((id) => ({
      key: id,
      html:
        `<div class="ytx-card ytx-video" data-id="${id}">` +
        `<a class="ytx-thumb" href="/watch?v=${id}"><img loading="lazy" src="https://i.ytimg.com/vi/${id}/mqdefault.jpg" alt=""></a>` +
        `<a class="ytx-title" href="/watch?v=${id}">${esc(later[id].title || "Видео")}</a>` +
        `<div class="ytx-card-footer"><div class="ytx-sub">${esc(later[id].channel)}</div>` +
        `<button type="button" class="ytx-act ytx-later-btn ytx-on" data-id="${id}">` +
        `${ICON_DONE}<span>Отложено</span></button></div></div>`,
    }));
  }

  function applyHome() {
    if (!isHome()) {
      for (const id of [HOME_BAR_ID, HOME_SHORTS_ID, HOME_LATER_ID]) removeEl(id);
      return;
    }
    const host = findActiveFeedContainer();
    if (!host) return;
    const { parent, contents } = host;
    refreshSubsChannels();
    refreshSubsShorts();
    const bar = ensureHomeBar(parent, contents);
    const mode = homeView.onlyLater ? "later" : homeView.mode;
    let hidden = 0;
    const seen = new Set();

    // In shorts or later mode, hide entire native feed contents cleanly
    if (mode !== "videos") {
      harvestHomeShorts(contents);
      contents.toggleAttribute(FILTERED_MARK, true);
    } else {
      contents.toggleAttribute(FILTERED_MARK, false);
      // Hide Shorts shelves & non-video shelves inside Home
      for (const shelf of contents.querySelectorAll(
        "ytm-reel-shelf-renderer, ytm-rich-section-renderer, ytd-rich-section-renderer"
      )) {
        shelf.toggleAttribute(FILTERED_MARK, true);
      }
      for (const el of contents.querySelectorAll(VIDEO_CARD_SEL)) {
        const a = el.querySelector('a[href*="/watch?"]');
        const id = a && linkVideoId(a.getAttribute("href"));
        const isShort = !!el.querySelector('a[href*="/shorts/"]');
        const isList = /[?&]list=/.test(a?.getAttribute("href") || "");
        let hide = true;
        if (id && !isShort && !isList && !seen.has(id) && !nope[id] && !isSubscribedItem(el)) {
          hide = false;
          seen.add(id);
          decorateLater(el, id);
        }
        if (hide) hidden++;
        el.toggleAttribute(FILTERED_MARK, hide);
      }
    }

    if (mode === "shorts") {
      const cards = [];
      const used = new Set();
      const card = (id, title, sub, thumb) => {
        used.add(id);
        cards.push({
          key: id,
          html:
            `<div class="ytx-card ytx-short" data-id="${id}">` +
            `<a class="ytx-thumb" href="/shorts/${id}"><img loading="lazy" src="${esc(thumb)}" alt=""></a>` +
            `<a class="ytx-title" href="/shorts/${id}">${esc(title)}</a>` +
            `<div class="ytx-sub">${esc(sub)}</div></div>`,
        });
      };
      for (const [id, s] of homeShorts) {
        if (used.has(id) || subsShortsIds.has(id)) continue;
        card(id, s.title, s.views, s.thumb);
      }
      for (const s of sfeed.items) {
        if (used.has(s.id) || subsShortsIds.has(s.id) || subsChSet.ids.has(s.channelId)) continue;
        let { title, author } = s;
        if (!title) {
          const m = smeta[s.id];
          if (!m) {
            needMeta(s.id);
            continue;
          }
          if (subsChSet.handles.has(normHandle(m.h)) || subsChSet.names.has(m.a.toLowerCase())) continue;
          title = m.t;
          author = m.a;
        }
        card(
          s.id,
          title,
          [author, s.views].filter(Boolean).join(" · "),
          `https://i.ytimg.com/vi/${s.id}/frame0.jpg`
        );
      }
      renderGrid(parent, contents, HOME_SHORTS_ID, cards, "Загружаю Shorts…");
      const box = document.getElementById(HOME_SHORTS_ID);
      if (box && box.getBoundingClientRect().bottom < innerHeight + 700 && !smetaQueue.length && !smetaBusy) {
        loadShortsFeed();
      }
    } else {
      removeEl(HOME_SHORTS_ID);
    }

    if (mode === "later") {
      renderGrid(parent, contents, HOME_LATER_ID, laterCards(), LATER_EMPTY);
    } else {
      removeEl(HOME_LATER_ID);
    }

    bar.querySelector(".ytx-count").textContent = mode === "videos" && hidden ? `скрыто: ${hidden}` : "";
  }

  window.addEventListener(
    "scroll",
    () => {
      if ((isHome() && homeView.mode === "shorts") || isSubsShortsPage()) schedule();
    },
    { passive: true }
  );

  // ---------- 7. Bottom Navigation ("Shorts" -> "Shorts подписок") & Subs Shorts Page ----------
  function patchBottomShortsTab() {
    const tabs = document.querySelectorAll("ytm-pivot-bar-item-renderer");
    for (const tab of tabs) {
      const textEl = tab.querySelector(".pivot-bar-item-title, span");
      const text = (textEl?.textContent || "").trim().toLowerCase();
      const isShorts =
        tab.hasAttribute(SHORTS_MARK) ||
        text === "shorts" ||
        !!tab.querySelector(".pivot-shorts");
      if (!isShorts) continue;
      tab.setAttribute(SHORTS_MARK, "");
      if (textEl && textEl.textContent.trim() !== "Shorts подп.") {
        textEl.textContent = "Shorts подп.";
      }
    }
  }

  document.addEventListener(
    "click",
    (e) => {
      const tab = e.target.closest?.(`[${SHORTS_MARK}]`);
      if (!tab) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      window.ytxNavigate(SHORTS_URL);
    },
    true
  );

  // ---------- 8. Shorts Subscriptions List + Strict Player & Skip Watched ----------
  const SKIP_KEY = "skipWatchedShorts";
  let skipEnabled = !!storeGet(SKIP_KEY, false);

  const SS_LIST = "ytxSubsList";
  const SS_TOKEN = "ytxSubsToken";
  const SS_MODE = "ytxSubsMode";
  const ssGet = (k) => {
    try {
      return sessionStorage.getItem(k);
    } catch {
      return null;
    }
  };
  const ssSet = (k, v) => {
    try {
      sessionStorage.setItem(k, v);
    } catch {}
  };
  const subsList = () => {
    try {
      return JSON.parse(ssGet(SS_LIST) || "[]");
    } catch {
      return [];
    }
  };
  const subsMode = () => ssGet(SS_MODE) === "1";

  function appendToList(ids) {
    const list = subsList();
    const have = new Set(list);
    let added = 0;
    for (const id of ids) {
      if (!have.has(id)) {
        have.add(id);
        list.push(id);
        added++;
      }
    }
    if (added) ssSet(SS_LIST, JSON.stringify(list));
    return added;
  }

  const SUBS_MIN_GAP_MS = 1400;
  const SUBS_MAX_PAGES = 5;
  let subsLoading = null;
  let lastSubsRequestAt = 0;
  let pageFetchedThisVisit = false;

  async function politeWait() {
    const wait = lastSubsRequestAt + SUBS_MIN_GAP_MS - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    lastSubsRequestAt = Date.now();
  }

  function loadSubs() {
    if (subsLoading) return subsLoading;
    subsLoading = (async () => {
      try {
        if (!ssGet(SS_TOKEN) && !pageFetchedThisVisit) {
          pageFetchedThisVisit = true;
          await politeWait();
          // Fetch WEB subscriptions/shorts endpoint (guaranteed Shorts shelf feed)
          const text = await fetch("/feed/subscriptions/shorts", { credentials: "include" }).then(
            (r) => r.text()
          );
          const tok = parseToken(text);
          if (tok) ssSet(SS_TOKEN, tok);
          const added = appendToList(parseShortsIds(text));
          if (added) return added;
        }
        for (let page = 0; page < SUBS_MAX_PAGES; page++) {
          const token = ssGet(SS_TOKEN);
          if (!token) return 0;
          await politeWait();
          const text = await browse({ continuation: token });
          ssSet(SS_TOKEN, parseToken(text));
          const added = appendToList(parseShortsIds(text));
          if (added) return added;
        }
        return 0;
      } catch {
        return 0;
      } finally {
        subsLoading = null;
        schedule();
      }
    })();
    return subsLoading;
  }

  // Render & enhance /feed/subscriptions/shorts (native grid if present, else our 2-col fallback grid!)
  const SUBS_SHORTS_BAR_ID = "ytx-subs-shorts-bar";
  const SUBS_SHORTS_GRID_ID = "ytx-subs-shorts-grid";
  let subsPageLoadedFor = null;

  function applySubsShortsPage() {
    if (!isSubsShortsPage()) {
      subsPageLoadedFor = null;
      removeEl(SUBS_SHORTS_BAR_ID);
      removeEl(SUBS_SHORTS_GRID_ID);
      return;
    }
    const browseEl = document.querySelector("ytm-browse, ytd-browse:not([hidden])") || document.body;
    if (!browseEl) return;

    if (subsPageLoadedFor !== location.href) {
      subsPageLoadedFor = location.href;
      ssSet(SS_LIST, "[]");
      ssSet(SS_TOKEN, "");
      pageFetchedThisVisit = false;
      if (Date.now() - syncedAt > HISTORY_FORCE_MIN_MS) syncHistory(true);
    }

    // Ensure top bar with "Без просмотренных" toggle
    let bar = document.getElementById(SUBS_SHORTS_BAR_ID);
    if (!bar) {
      bar = document.createElement("div");
      bar.id = SUBS_SHORTS_BAR_ID;
      bar.innerHTML =
        '<span>Shorts подписок</span>' +
        '<label><input type="checkbox" class="ytx-switch"><span>Без просмотренных</span></label>';
      bar.querySelector("input").addEventListener("change", (e) => {
        skipEnabled = e.target.checked;
        storeSet(SKIP_KEY, skipEnabled);
        schedule();
      });
      browseEl.prepend(bar);
    }
    const sw = bar.querySelector("input");
    if (sw.checked !== skipEnabled) sw.checked = skipEnabled;

    // Collect native Shorts links if YouTube rendered them natively
    const nativeLinks = [...browseEl.querySelectorAll('a[href*="/shorts/"]')].filter(
      (a) => !a.closest(`#${SUBS_SHORTS_GRID_ID}, ytm-pivot-bar-renderer`)
    );
    if (nativeLinks.length > 0) {
      removeEl(SUBS_SHORTS_GRID_ID);
      const domIds = [];
      const seen = new Set();
      for (const a of nativeLinks) {
        const id = shortsId(a.getAttribute("href"));
        if (!id) continue;
        if (!seen.has(id)) {
          seen.add(id);
          domIds.push(id);
        }
        const item = a.closest(
          "ytm-rich-item-renderer, ytm-reel-item-renderer, ytm-shorts-lockup-view-model, ytd-rich-item-renderer"
        );
        if (item) {
          const hide = shortHiddenByPref(id) || (skipEnabled && !!watched[id]);
          item.toggleAttribute(FILTERED_MARK, hide);
        }
      }
      const rest = subsList().filter((id) => !seen.has(id));
      ssSet(SS_LIST, JSON.stringify(domIds.concat(rest)));
    } else {
      // Mobile web didn't render native /feed/subscriptions/shorts grid -> render our own!
      const list = subsList();
      if (!list.length && !subsLoading && !pageFetchedThisVisit) {
        loadSubs();
      }
      const cards = [];
      for (const id of list) {
        if (shortHiddenByPref(id)) continue;
        if (skipEnabled && watched[id]) continue;
        const m = smeta[id];
        if (!m) needMeta(id);
        cards.push({
          key: id,
          html:
            `<div class="ytx-card ytx-short" data-id="${id}" data-subs="1">` +
            `<a class="ytx-thumb" href="/shorts/${id}"><img loading="lazy" src="https://i.ytimg.com/vi/${id}/frame0.jpg" alt=""></a>` +
            `<a class="ytx-title" href="/shorts/${id}">${esc(m?.t || "Short")}</a>` +
            `<div class="ytx-sub">${esc(m?.a || "")}</div></div>`,
        });
      }
      let box = document.getElementById(SUBS_SHORTS_GRID_ID);
      if (!box) {
        box = document.createElement("div");
        box.id = SUBS_SHORTS_GRID_ID;
        box.className = "ytx-grid";
        bar.after(box);
      }
      const key = cards.map((c) => c.key).join("|");
      if (box.dataset.key !== key) {
        box.dataset.key = key;
        box.innerHTML = cards.length
          ? cards.map((c) => c.html).join("")
          : `<div class="ytx-empty">${subsLoading ? "Загружаю Shorts подписок…" : "Shorts подписок не найдены"}</div>`;
      }
      if (box.getBoundingClientRect().bottom < innerHeight + 600 && !subsLoading && ssGet(SS_TOKEN)) {
        loadSubs();
      }
    }
  }

  // Click on any Short on /feed/subscriptions/shorts enters strict subsMode
  document.addEventListener(
    "click",
    (e) => {
      if (!isSubsShortsPage()) return;
      const link = e.target.closest?.('a[href*="/shorts/"]');
      if (!link) return;
      ssSet(SS_MODE, "1");
    },
    true
  );

  // Click on our custom cards
  window.addEventListener(
    "click",
    (e) => {
      const a = e.target.closest?.(".ytx-card a");
      if (!a) return;
      const card = a.closest(".ytx-card");
      e.preventDefault();
      e.stopImmediatePropagation();
      if (card.dataset.subs === "1") ssSet(SS_MODE, "1");
      if (card.classList.contains("ytx-short")) {
        window.ytxNavigate(`/shorts/${card.dataset.id}`);
      } else {
        window.ytxNavigate(`/watch?v=${card.dataset.id}`);
      }
    },
    true
  );

  // Floating Shorts player toggle ("Без просмотренных")
  const SHORTS_FLOAT_ID = "ytx-shorts-float";
  function ensureShortsFloat() {
    if (!location.pathname.startsWith("/shorts/")) {
      removeEl(SHORTS_FLOAT_ID);
      return;
    }
    let el = document.getElementById(SHORTS_FLOAT_ID);
    if (!el) {
      el = document.createElement("label");
      el.id = SHORTS_FLOAT_ID;
      el.innerHTML =
        '<input type="checkbox" class="ytx-switch"><span>Без просмотренных</span><span class="ytx-mode-tag"></span>';
      el.querySelector("input").addEventListener("change", (e) => {
        skipEnabled = e.target.checked;
        storeSet(SKIP_KEY, skipEnabled);
      });
      (document.body || document.documentElement).appendChild(el);
    }
    const sw = el.querySelector("input");
    if (sw.checked !== skipEnabled) sw.checked = skipEnabled;
    const tag = el.querySelector(".ytx-mode-tag");
    const inSubs = subsMode();
    tag.textContent = inSubs ? "Подписки" : "";
    tag.style.display = inSubs ? "" : "none";
  }

  // Shorts Player Controller (touch swipe + strict subs order + skip watched)
  const gotoShort = (id) => window.ytxNavigate(`/shorts/${id}`);
  let direction = 1;
  let lastUserNavAt = 0;
  let prevPath = location.pathname;
  let subsCur = null;
  let pendingTarget = null;
  let pendingAt = 0;
  let searching = false;
  let skipId = null;
  let skipAt = 0;
  let skipsInRow = 0;
  const MAX_SKIPS_IN_ROW = 15;
  const keepThisVisit = new Set();
  let mutedByUs = false;

  function setSkipping(on) {
    document.documentElement.classList.toggle("ytx-skipping", on);
    const videos = document.querySelectorAll("video");
    if (on) {
      for (const v of videos) {
        if (!v.muted) {
          v.muted = true;
          mutedByUs = true;
        }
      }
    } else if (mutedByUs) {
      for (const v of videos) v.muted = false;
      mutedByUs = false;
    }
  }

  function neighbour(from, dir) {
    const list = subsList();
    const pos = list.indexOf(from);
    if (pos < 0) return null;
    for (let i = pos + dir; i >= 0 && i < list.length; i += dir) {
      const cand = list[i];
      if (skipEnabled && watched[cand] && !keepThisVisit.has(cand)) continue;
      if (shortHiddenByPref(cand)) continue;
      return cand;
    }
    return null;
  }

  async function navigateSubsFrom(from, dir) {
    if (searching) return;
    let target = neighbour(from, dir);
    if (!target && dir > 0) {
      searching = true;
      setSkipping(true);
      const slow = setTimeout(() => toast("Ищу непросмотренные Shorts в подписках…"), 800);
      try {
        for (let i = 0; !target && i < SUBS_MAX_PAGES; i++) {
          const added = await loadSubs();
          if (!added) break;
          target = neighbour(from, dir);
        }
      } finally {
        clearTimeout(slow);
        searching = false;
      }
      if (from !== subsCur || pendingTarget) return;
    }
    if (target) {
      pendingTarget = target;
      pendingAt = Date.now();
      setSkipping(true);
      gotoShort(target);
    } else {
      setSkipping(false);
      toast(dir > 0 ? "Непросмотренные Shorts из подписок закончились" : "Это первый Shorts в списке");
    }
  }

  // Touch swipe detection for Shorts player
  let touchStartY = null;
  let touchStartX = null;
  window.addEventListener(
    "touchstart",
    (e) => {
      if (!location.pathname.startsWith("/shorts/")) return;
      if (e.target.closest?.("ytm-engagement-panel-section-list-renderer, #ytx-shorts-float, #ytx-settings-modal")) {
        touchStartY = null;
        return;
      }
      touchStartY = e.touches[0]?.clientY ?? null;
      touchStartX = e.touches[0]?.clientX ?? null;
    },
    { passive: true, capture: true }
  );
  window.addEventListener(
    "touchend",
    (e) => {
      if (touchStartY == null || !location.pathname.startsWith("/shorts/")) return;
      const y = e.changedTouches[0]?.clientY;
      const x = e.changedTouches[0]?.clientX;
      const dy = touchStartY - (y ?? touchStartY);
      const dx = Math.abs((x ?? touchStartX) - touchStartX);
      touchStartY = null;
      if (Math.abs(dy) > 45 && Math.abs(dy) > dx) {
        const dir = dy > 0 ? 1 : -1;
        direction = dir;
        lastUserNavAt = Date.now();
        if (subsMode() && subsList().length && subsCur && !pendingTarget && !searching) {
          navigateSubsFrom(subsCur, dir);
        }
      }
    },
    { passive: true, capture: true }
  );

  function advanceNativeShort(dir) {
    const btn = document.querySelector(
      dir > 0 ? "#navigation-button-down button, .navigation-button-down" : "#navigation-button-up button, .navigation-button-up"
    );
    if (btn && !btn.disabled) {
      btn.click();
      return;
    }
    const key = dir > 0 ? "ArrowDown" : "ArrowUp";
    document.dispatchEvent(
      new KeyboardEvent("keydown", { key, code: key, keyCode: dir > 0 ? 40 : 38, bubbles: true })
    );
  }

  function tickShorts() {
    const path = location.pathname;
    const inPlayer = path.startsWith("/shorts/");
    const cameFromPlayer = prevPath.startsWith("/shorts/");
    const urlId = inPlayer ? shortsId(path) : null;
    const prev = prevPath;
    prevPath = path;

    if (!inPlayer) {
      keepThisVisit.clear();
      subsCur = null;
      pendingTarget = null;
      skipId = null;
      skipsInRow = 0;
      setSkipping(false);
      if (!isSubsShortsPage() && subsMode()) ssSet(SS_MODE, "0");
      return;
    }

    if (!cameFromPlayer) {
      if (SUBS_SHORTS_PAGE.test(prev)) ssSet(SS_MODE, "1");
      else if (!subsMode()) ssSet(SS_MODE, "0");
    }

    syncHistory();
    if (!urlId) return;

    if (subsMode() && subsList().length) {
      if (!cameFromPlayer || !subsCur) {
        subsCur = urlId;
        pendingTarget = null;
        keepThisVisit.add(urlId);
        setSkipping(false);
        return;
      }
      if (pendingTarget) {
        if (urlId === pendingTarget) {
          subsCur = urlId;
          pendingTarget = null;
          keepThisVisit.add(urlId);
          setSkipping(false);
        } else if (Date.now() - pendingAt > 2500) {
          pendingTarget = null;
          setSkipping(false);
        }
        return;
      }
      if (urlId !== subsCur && !searching) {
        const expected = neighbour(subsCur, direction);
        if (urlId === expected) {
          subsCur = urlId;
          keepThisVisit.add(urlId);
          setSkipping(false);
        } else {
          navigateSubsFrom(subsCur, direction);
        }
      }
      return;
    }

    // Standard Shorts mode with skipEnabled
    if (keepThisVisit.has(urlId)) {
      setSkipping(false);
      return;
    }
    if (!cameFromPlayer || !(skipEnabled && watched[urlId]) || skipsInRow >= MAX_SKIPS_IN_ROW) {
      keepThisVisit.add(urlId);
      skipsInRow = 0;
      setSkipping(false);
      return;
    }
    setSkipping(true);
    if (urlId === skipId && Date.now() - skipAt < 900) return;
    if (urlId !== skipId) skipsInRow++;
    skipId = urlId;
    skipAt = Date.now();
    advanceNativeShort(direction);
  }
  setInterval(tickShorts, 80);

  // ---------- 9. Video Ad Auto-Skipper ----------
  setInterval(() => {
    const cfg = window.__ytxAppSettings || { adBlock: true };
    if (cfg.adBlock === false) return;
    const player = document.querySelector(".html5-video-player, #movie_player");
    if (!player) return;
    if (player.classList.contains("ad-showing") || player.classList.contains("ad-interrupting")) {
      const video = player.querySelector("video");
      if (video && isFinite(video.duration) && video.duration > 0) {
        video.muted = true;
        try {
          video.currentTime = video.duration;
        } catch {}
      }
      const skipBtn = document.querySelector(
        ".ytp-ad-skip-button, .ytp-skip-ad-button, .ytp-ad-skip-button-modern"
      );
      if (skipBtn) skipBtn.click();
    }
  }, 300);

  // ---------- 10. Settings Button & Bottom Sheet ----------
  const SETTINGS_BTN_ID = "ytx-settings-btn";
  const SETTINGS_MODAL_ID = "ytx-settings-modal";
  const ICON_SLIDERS =
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 17v2h6v-2H3zM3 5v2h10V5H3zm10 16v-2h8v-2h-8v-2h-2v6h2zM7 9v2H3v2h4v2h2V9H7zm14 4v-2H11v2h10zm-6-4h2V7h4V5h-4V3h-2v6z"/></svg>';

  function openSettingsModal() {
    let modal = document.getElementById(SETTINGS_MODAL_ID);
    if (!modal) {
      modal = document.createElement("div");
      modal.id = SETTINGS_MODAL_ID;
      modal.innerHTML =
        '<div class="ytx-sheet">' +
        '<div class="ytx-sheet-head"><h3>YouTube Custom</h3><button type="button" class="ytx-sheet-close">×</button></div>' +
        '<label class="ytx-sheet-row"><span>Фоновое воспроизведение<small>Звук продолжает играть при сворачивании и выключенном экране</small></span><input type="checkbox" class="ytx-switch" data-cfg="bgPlay"></label>' +
        '<label class="ytx-sheet-row"><span>Блокировка рекламы<small>Скрывает рекламные карточки и проматывает видеорекламу</small></span><input type="checkbox" class="ytx-switch" data-cfg="adBlock"></label>' +
        '<label class="ytx-sheet-row"><span>Картинка в картинке (PiP)<small>Сворачивать видео в мини-окно при выходе на рабочий стол</small></span><input type="checkbox" class="ytx-switch" data-cfg="pip"></label>' +
        '<label class="ytx-sheet-row"><span>Пропускать просмотренные Shorts<small>Автоматически перелистывать ролики из истории</small></span><input type="checkbox" class="ytx-switch" data-cfg="skipWatched"></label>' +
        '<div class="ytx-sheet-actions">' +
        '<button type="button" class="ytx-sheet-btn" data-act="sync">Обновить историю</button>' +
        '<button type="button" class="ytx-sheet-btn" data-act="export">Экспорт в буфер</button>' +
        '<button type="button" class="ytx-sheet-btn" data-act="import">Импорт из буфера</button>' +
        '</div>' +
        '<div class="ytx-sheet-stats"></div>' +
        '</div>';
      modal.addEventListener("click", (e) => {
        if (e.target === modal || e.target.closest(".ytx-sheet-close")) {
          modal.classList.remove("ytx-open");
          return;
        }
        const actBtn = e.target.closest("button[data-act]");
        if (!actBtn) return;
        const act = actBtn.dataset.act;
        if (act === "sync") {
          modal.classList.remove("ytx-open");
          toast("Обновляю историю просмотров…");
          syncHistory(true);
        } else if (act === "export") {
          try {
            const json = window.YtxBridge?.exportUserData?.() || "";
            if (json) {
              window.YtxBridge?.copyToClipboard?.(json);
              toast("Настройки и списки скопированы в буфер");
            }
          } catch {
            toast("Ошибка экспорта");
          }
        } else if (act === "import") {
          try {
            const json = window.YtxBridge?.readClipboard?.() || "";
            const ok = json && window.YtxBridge?.importUserData?.(json);
            if (ok) {
              later = storeGet(LATER_KEY, {});
              nope = storeGet(NOPE_KEY, {});
              chPrefs = storeGet(CHPREF_KEY, {});
              feedFilters = { ...feedFilters, ...storeGet(FILTER_KEY, {}) };
              homeView = { ...homeView, ...storeGet(HOME_KEY, {}) };
              skipEnabled = !!storeGet(SKIP_KEY, false);
              window.__ytxApplyAppSettings?.(window.__ytxReadAppSettings?.() || {});
              modal.classList.remove("ytx-open");
              schedule();
              toast("Данные импортированы");
            } else {
              toast("В буфере нет корректного JSON");
            }
          } catch {
            toast("Ошибка импорта");
          }
        }
      });
      modal.addEventListener("change", (e) => {
        const key = e.target.dataset?.cfg;
        if (!key) return;
        if (key === "skipWatched") {
          skipEnabled = e.target.checked;
          storeSet(SKIP_KEY, skipEnabled);
          schedule();
          return;
        }
        const next = { ...(window.__ytxAppSettings || { bgPlay: true, adBlock: true, pip: true }), [key]: e.target.checked };
        window.__ytxApplyAppSettings?.(next);
        try {
          window.YtxBridge?.setAppSettings?.(JSON.stringify(next));
        } catch {}
      });
      (document.body || document.documentElement).appendChild(modal);
    }

    const cfg = window.__ytxAppSettings || { bgPlay: true, adBlock: true, pip: true };
    modal.querySelector('[data-cfg="bgPlay"]').checked = cfg.bgPlay !== false;
    modal.querySelector('[data-cfg="adBlock"]').checked = cfg.adBlock !== false;
    modal.querySelector('[data-cfg="pip"]').checked = cfg.pip !== false;
    modal.querySelector('[data-cfg="skipWatched"]').checked = !!skipEnabled;
    modal.querySelector(".ytx-sheet-stats").textContent =
      `История: ${Object.keys(watched).length} · Отложено: ${Object.keys(later).length} · Скрыто: ${Object.keys(nope).length} · Каналы: ${Object.keys(chPrefs).length}`;
    modal.classList.add("ytx-open");
  }

  function ensureSettingsButton() {
    const topbar = document.querySelector("ytm-mobile-topbar-renderer .mobile-topbar-header-content, ytm-mobile-topbar-renderer");
    if (!topbar) return;
    let btn = document.getElementById(SETTINGS_BTN_ID);
    if (!btn) {
      btn = document.createElement("button");
      btn.id = SETTINGS_BTN_ID;
      btn.type = "button";
      btn.title = "Настройки YouTube Custom";
      btn.innerHTML = ICON_SLIDERS;
      btn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        openSettingsModal();
      });
    }
    if (!topbar.contains(btn)) {
      const searchBtn = topbar.querySelector("button, ytm-topbar-menu-button-renderer");
      if (searchBtn && searchBtn.parentElement) {
        searchBtn.parentElement.insertBefore(btn, searchBtn);
      } else {
        topbar.appendChild(btn);
      }
    }
  }

  // ---------- Main scheduler ----------
  let scheduled = false;
  function schedule() {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(() => {
      scheduled = false;
      hideFeedBlocks();
      patchBottomShortsTab();
      markWatchedCards();
      applyFeedFilters();
      applyHome();
      applySubsShortsPage();
      applyChannelPrefsUI();
      ensureShortsFloat();
      ensureSettingsButton();
    });
  }

  const mo = new MutationObserver(schedule);
  mo.observe(document.documentElement, { childList: true, subtree: true });
  window.addEventListener("ytx-url-change", () => {
    schedule();
    tickShorts();
  });
  document.addEventListener("DOMContentLoaded", schedule);
  schedule();
})();
