// Runs at document_start in MAIN world inside Android WebView.
// 1) Injects ytx-style.css before first paint.
// 2) Spoofs Page Visibility API when background playback is enabled.
// 3) Tracks active <video> playback state for Android PlaybackService & PiP.
// 4) Tracks currently playing Shorts video_id & SPA URL changes.
(() => {
  if (window.__ytxEarlyInstalled) return;
  window.__ytxEarlyInstalled = true;

  // --- 1. Persistent CSS injection ---
  function ensureStyle() {
    const css = window.__ytxCssText;
    if (!css) return;
    let st = document.getElementById("ytx-styles");
    if (!st) {
      st = document.createElement("style");
      st.id = "ytx-styles";
      st.textContent = css;
      (document.head || document.documentElement).appendChild(st);
    }
  }
  ensureStyle();
  document.addEventListener("DOMContentLoaded", ensureStyle);
  setInterval(ensureStyle, 1500);

  // --- 2. Read native app settings ---
  window.__ytxReadAppSettings = function () {
    try {
      if (window.YtxBridge && typeof window.YtxBridge.getAppSettings === "function") {
        return JSON.parse(window.YtxBridge.getAppSettings() || "{}");
      }
    } catch {}
    return { bgPlay: true, adBlock: true, pip: true };
  };

  let appCfg = window.__ytxReadAppSettings();
  window.__ytxAppSettings = appCfg;
  window.__ytxApplyAppSettings = function (next) {
    appCfg = { ...appCfg, ...next };
    window.__ytxAppSettings = appCfg;
    document.documentElement.classList.toggle("ytx-adblock", appCfg.adBlock !== false);
  };
  window.__ytxApplyAppSettings(appCfg);

  // --- 3. Spoof Visibility API for background audio playback ---
  try {
    const origHidden = Object.getOwnPropertyDescriptor(Document.prototype, "hidden")?.get;
    const origVisState = Object.getOwnPropertyDescriptor(Document.prototype, "visibilityState")?.get;
    Object.defineProperty(document, "hidden", {
      configurable: true,
      get: () => (appCfg.bgPlay !== false ? false : origHidden ? origHidden.call(document) : false),
    });
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => (appCfg.bgPlay !== false ? "visible" : origVisState ? origVisState.call(document) : "visible"),
    });
    Object.defineProperty(document, "webkitHidden", {
      configurable: true,
      get: () => (appCfg.bgPlay !== false ? false : origHidden ? origHidden.call(document) : false),
    });
    Object.defineProperty(document, "webkitVisibilityState", {
      configurable: true,
      get: () => (appCfg.bgPlay !== false ? "visible" : origVisState ? origVisState.call(document) : "visible"),
    });
  } catch {}

  const blockVisibilityEvent = (e) => {
    if (appCfg.bgPlay !== false) {
      e.stopImmediatePropagation();
    }
  };
  document.addEventListener("visibilitychange", blockVisibilityEvent, true);
  document.addEventListener("webkitvisibilitychange", blockVisibilityEvent, true);
  window.addEventListener("visibilitychange", blockVisibilityEvent, true);

  // --- 4. Track SPA navigation (pushState / replaceState / popstate) ---
  let lastUrl = location.href;
  function emitUrlChange() {
    if (location.href === lastUrl) return;
    const prev = lastUrl;
    lastUrl = location.href;
    window.dispatchEvent(new CustomEvent("ytx-url-change", { detail: { prev, href: lastUrl } }));
  }
  for (const fn of ["pushState", "replaceState"]) {
    const orig = history[fn];
    if (typeof orig === "function") {
      history[fn] = function (...args) {
        const res = orig.apply(this, args);
        setTimeout(emitUrlChange, 0);
        return res;
      };
    }
  }
  window.addEventListener("popstate", emitUrlChange);
  window.addEventListener("yt-navigate-finish", emitUrlChange);
  window.addEventListener("state-navigateend", emitUrlChange);
  setInterval(emitUrlChange, 250);

  // --- 5. Track active Shorts video ID & media playing state ---
  let lastPlayingSent = null;
  let lastMetaKey = "";

  function readCurrentShortId() {
    if (!location.pathname.startsWith("/shorts/")) return "";
    try {
      const sp = document.querySelector("#shorts-player") || document.querySelector("#movie_player");
      const vid = sp?.getVideoData?.()?.video_id;
      if (vid && /^[\w-]{11}$/.test(vid)) return vid;
    } catch {}
    return location.pathname.match(/\/shorts\/([\w-]{11})/)?.[1] || "";
  }

  function reportPlaybackState() {
    const videos = document.querySelectorAll("video");
    let playing = false;
    for (const v of videos) {
      if (!v.paused && !v.ended && v.readyState >= 2) {
        playing = true;
        break;
      }
    }
    const title =
      document.querySelector(
        "h2.slim-video-information-title, .slim-video-information-title, .reel-player-header-renderer h2, h1.ytd-watch-metadata"
      )?.textContent?.trim() ||
      document.title.replace(/\s*-\s*YouTube$/i, "").trim() ||
      "YouTube Custom";
    const author =
      document.querySelector(
        ".slim-owner-channel-name, ytm-slim-owner-renderer .slim-owner-bylines, ytm-reel-channel-bar-renderer a"
      )?.textContent?.trim() || "";
    const metaKey = `${playing}|${title}|${author}`;
    if (playing !== lastPlayingSent || (playing && metaKey !== lastMetaKey)) {
      lastPlayingSent = playing;
      lastMetaKey = metaKey;
      try {
        window.YtxBridge?.setPlaybackState?.(playing, title, author);
      } catch {}
    }
  }

  setInterval(() => {
    const id = readCurrentShortId();
    const root = document.documentElement;
    if (root.dataset.ytxPlaying !== id) root.dataset.ytxPlaying = id;
  }, 50);

  setInterval(reportPlaybackState, 800);
  document.addEventListener("play", reportPlaybackState, true);
  document.addEventListener("pause", reportPlaybackState, true);
  document.addEventListener("ended", reportPlaybackState, true);

  // --- 6. In-app SPA navigation helper (m.youtube.com + desktop fallback) ---
  window.ytxNavigate = function (url) {
    if (!url) return;
    const shortMatch = url.match(/^\/shorts\/([\w-]{11})/);
    const watchMatch = url.match(/^\/watch\?v=([\w-]{11})/);

    // 1) Try desktop ytd-app if present
    const ytdApp = document.querySelector("ytd-app");
    if (ytdApp) {
      if (shortMatch) {
        ytdApp.dispatchEvent(
          new CustomEvent("yt-navigate", {
            bubbles: true,
            composed: true,
            detail: {
              endpoint: {
                commandMetadata: { webCommandMetadata: { url, webPageType: "WEB_PAGE_TYPE_SHORTS", rootVe: 37414 } },
                reelWatchEndpoint: { videoId: shortMatch[1] },
              },
            },
          })
        );
        return;
      }
      if (watchMatch) {
        ytdApp.dispatchEvent(
          new CustomEvent("yt-navigate", {
            bubbles: true,
            composed: true,
            detail: {
              endpoint: {
                commandMetadata: { webCommandMetadata: { url, webPageType: "WEB_PAGE_TYPE_WATCH", rootVe: 3832 } },
                watchEndpoint: { videoId: watchMatch[1] },
              },
            },
          })
        );
        return;
      }
    }

    // 2) Try m.youtube.com SPA navigation via ytm-app internal event or link dispatch
    const ytmApp = document.querySelector("ytm-app");
    if (ytmApp) {
      let endpoint = null;
      if (shortMatch) {
        endpoint = {
          commandMetadata: { webCommandMetadata: { url, webPageType: "WEB_PAGE_TYPE_SHORTS", rootVe: 37414 } },
          reelWatchEndpoint: { videoId: shortMatch[1] },
        };
      } else if (watchMatch) {
        endpoint = {
          commandMetadata: { webCommandMetadata: { url, webPageType: "WEB_PAGE_TYPE_WATCH", rootVe: 3832 } },
          watchEndpoint: { videoId: watchMatch[1] },
        };
      } else if (url === "/feed/subscriptions/shorts") {
        endpoint = {
          commandMetadata: { webCommandMetadata: { url, webPageType: "WEB_PAGE_TYPE_BROWSE", rootVe: 3832 } },
          browseEndpoint: { browseId: "FEsubscriptions", canonicalBaseUrl: url },
        };
      }
      if (endpoint) {
        const before = location.href;
        try {
          ytmApp.dispatchEvent(
            new CustomEvent("yt-navigate", {
              bubbles: true,
              composed: true,
              detail: { endpoint },
            })
          );
        } catch {}
        // Verify SPA took it within 180ms; otherwise fallback cleanly to location.assign
        setTimeout(() => {
          if (location.href === before) location.assign(url);
        }, 180);
        return;
      }
    }

    location.assign(url);
  };
})();
