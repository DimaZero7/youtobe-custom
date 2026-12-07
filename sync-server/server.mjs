#!/usr/bin/env node
// YouTube Custom LAN/VPN Sync Server (zero dependencies, Node 18+)
// HTTP sync on 0.0.0.0:18765 + UDP LAN discovery on 0.0.0.0:18766
import http from "node:http";
import dgram from "node:dgram";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const DIR = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.YTX_SYNC_PORT || 18765);
const DISCOVERY_PORT = Number(process.env.YTX_DISCOVERY_PORT || 18766);
const STATE_FILE = path.join(DIR, "sync-state.json");
const KEY_FILE = path.join(DIR, "sync-key.txt");
const TOMBSTONE_TTL_MS = 30 * 24 * 3600 * 1000;
const NOPE_MAX = 5000;

function loadOrCreateKey() {
  try {
    if (fs.existsSync(KEY_FILE)) {
      const k = fs.readFileSync(KEY_FILE, "utf8").trim();
      if (k) return k;
    }
  } catch {}
  const pin = String(crypto.randomInt(100000, 999999));
  try {
    fs.writeFileSync(KEY_FILE, pin + "\n", "utf8");
  } catch {}
  return pin;
}

const SYNC_KEY = loadOrCreateKey();

function emptyState() {
  return {
    watchLater: {},
    notInterested: {},
    channelPrefs: {},
    tombstones: { watchLater: {}, notInterested: {}, channelPrefs: {} },
    skipWatchedShorts: { value: false, at: 0 },
    updatedAt: 0,
  };
}

function loadState() {
  try {
    if (fs.existsSync(STATE_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(STATE_FILE, "utf8"));
      return {
        ...emptyState(),
        ...parsed,
        tombstones: {
          watchLater: {},
          notInterested: {},
          channelPrefs: {},
          ...(parsed.tombstones || {}),
        },
      };
    }
  } catch {}
  return emptyState();
}

let state = loadState();

function saveState() {
  const tmp = STATE_FILE + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(state), "utf8");
  fs.renameSync(tmp, STATE_FILE);
}

function mergeMap(serverMap = {}, clientMap = {}, serverTomb = {}, clientTomb = {}, maxItems = 0) {
  const now = Date.now();
  const keys = new Set([
    ...Object.keys(serverMap || {}),
    ...Object.keys(clientMap || {}),
    ...Object.keys(serverTomb || {}),
    ...Object.keys(clientTomb || {}),
  ]);
  const outMap = {};
  const outTomb = {};

  for (const k of keys) {
    const sItem = serverMap?.[k];
    const cItem = clientMap?.[k];
    const sAt = sItem ? Number(sItem.at || 1) : 0;
    const cAt = cItem ? Number(cItem.at || 1) : 0;
    const bestItem = cAt > sAt ? cItem : sItem || cItem;
    const itemAt = Math.max(sAt, cAt);
    const delAt = Math.max(Number(serverTomb?.[k] || 0), Number(clientTomb?.[k] || 0));

    if (bestItem && itemAt >= delAt) {
      outMap[k] = { ...bestItem, at: itemAt };
      if (delAt > 0 && now - delAt < TOMBSTONE_TTL_MS && itemAt === delAt) {
        outTomb[k] = delAt;
      }
    } else if (delAt > 0 && now - delAt < TOMBSTONE_TTL_MS) {
      outTomb[k] = delAt;
    }
  }

  if (maxItems > 0) {
    const ids = Object.keys(outMap);
    if (ids.length > maxItems) {
      ids.sort((a, b) => (outMap[a].at || 0) - (outMap[b].at || 0));
      for (const old of ids.slice(0, ids.length - maxItems)) {
        delete outMap[old];
      }
    }
  }

  return { map: outMap, tomb: outTomb };
}

function mergeStates(srv, cli) {
  const wl = mergeMap(srv.watchLater, cli.watchLater, srv.tombstones?.watchLater, cli.tombstones?.watchLater);
  const ni = mergeMap(
    srv.notInterested,
    cli.notInterested,
    srv.tombstones?.notInterested,
    cli.tombstones?.notInterested,
    NOPE_MAX
  );
  const cp = mergeMap(
    srv.channelPrefs,
    cli.channelPrefs,
    srv.tombstones?.channelPrefs,
    cli.tombstones?.channelPrefs
  );

  const sSkip = srv.skipWatchedShorts || { value: false, at: 0 };
  const cSkip = cli.skipWatchedShorts || { value: false, at: 0 };
  const skipWatchedShorts = (cSkip.at || 0) > (sSkip.at || 0) ? cSkip : sSkip;

  return {
    watchLater: wl.map,
    notInterested: ni.map,
    channelPrefs: cp.map,
    tombstones: {
      watchLater: wl.tomb,
      notInterested: ni.tomb,
      channelPrefs: cp.tomb,
    },
    skipWatchedShorts,
    updatedAt: Date.now(),
  };
}

function getLocalIps() {
  const nets = os.networkInterfaces();
  const out = [];
  for (const [name, list] of Object.entries(nets)) {
    if (/vEthernet|WSL|Default Switch|Loopback/i.test(name)) continue;
    for (const addr of list || []) {
      if (addr.family === "IPv4" && !addr.internal && !addr.address.startsWith("169.254.")) {
        out.push({ name, ip: addr.address });
      }
    }
  }
  return out;
}

function isLoopback(addr = "") {
  return addr === "127.0.0.1" || addr === "::1" || addr === "::ffff:127.0.0.1";
}

function readJsonBody(req, limitBytes = 8 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > limitBytes) {
        reject(new Error("BODY_TOO_LARGE"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      try {
        const raw = Buffer.concat(chunks).toString("utf8");
        resolve(raw ? JSON.parse(raw) : {});
      } catch (e) {
        reject(e);
      }
    });
    req.on("error", reject);
  });
}

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Content-Type, X-Ytx-Key",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  });
  res.end(body);
}

const server = http.createServer(async (req, res) => {
  if (req.method === "OPTIONS") {
    res.writeHead(204, {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Headers": "Content-Type, X-Ytx-Key",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    });
    return res.end();
  }

  const url = (req.url || "/").split("?")[0];
  const remote = req.socket.remoteAddress || "";

  if (req.method === "GET" && url === "/health") {
    return sendJson(res, 200, {
      ok: true,
      app: "ytx-sync",
      port: PORT,
      host: os.hostname(),
      ips: getLocalIps(),
      counts: {
        watchLater: Object.keys(state.watchLater).length,
        notInterested: Object.keys(state.notInterested).length,
        channelPrefs: Object.keys(state.channelPrefs).length,
      },
      updatedAt: state.updatedAt,
    });
  }

  // Loopback-only auto-pairing for the local PC Chrome extension
  if (req.method === "GET" && url === "/local-key") {
    if (!isLoopback(remote)) return sendJson(res, 403, { ok: false, error: "loopback_only" });
    return sendJson(res, 200, { ok: true, key: SYNC_KEY });
  }

  if (req.method === "POST" && url === "/sync") {
    const provided = String(req.headers["x-ytx-key"] || "").trim();
    if (!isLoopback(remote) && SYNC_KEY && provided !== SYNC_KEY) {
      return sendJson(res, 401, { ok: false, error: "invalid_key" });
    }
    try {
      const clientPayload = await readJsonBody(req);
      const prevJson = JSON.stringify({
        w: state.watchLater,
        n: state.notInterested,
        c: state.channelPrefs,
        t: state.tombstones,
        s: state.skipWatchedShorts,
      });
      state = mergeStates(state, clientPayload || {});
      const nextJson = JSON.stringify({
        w: state.watchLater,
        n: state.notInterested,
        c: state.channelPrefs,
        t: state.tombstones,
        s: state.skipWatchedShorts,
      });
      if (prevJson !== nextJson) {
        saveState();
        console.log(
          `[${new Date().toLocaleTimeString()}] Sync from ${remote} -> watchLater=${Object.keys(state.watchLater).length}, nope=${Object.keys(state.notInterested).length}, chPrefs=${Object.keys(state.channelPrefs).length}`
        );
      }
      return sendJson(res, 200, { ok: true, state });
    } catch (e) {
      return sendJson(res, 400, { ok: false, error: String(e?.message || e) });
    }
  }

  sendJson(res, 404, { ok: false, error: "not_found" });
});

server.listen(PORT, "0.0.0.0", () => {
  console.log("=== YouTube Custom LAN/VPN Sync Server ===");
  console.log(`Port: ${PORT} (UDP discovery: ${DISCOVERY_PORT})`);
  console.log(`PIN (Sync Key): ${SYNC_KEY}`);
  for (const { name, ip } of getLocalIps()) {
    console.log(`  ${name}: http://${ip}:${PORT}`);
  }
});

// UDP LAN auto-discovery responder (Android sends "YTX_DISCOVER", PC replies with JSON)
const udp = dgram.createSocket({ type: "udp4", reuseAddr: true });
udp.on("message", (msg, rinfo) => {
  if (msg.toString("utf8").trim() !== "YTX_DISCOVER") return;
  const reply = Buffer.from(
    JSON.stringify({
      app: "ytx-sync",
      port: PORT,
      host: os.hostname(),
      ips: getLocalIps().map((x) => x.ip),
    }),
    "utf8"
  );
  udp.send(reply, rinfo.port, rinfo.address);
});
udp.on("error", (err) => {
  console.warn("UDP discovery warning:", err.message);
});
udp.bind(DISCOVERY_PORT, "0.0.0.0");
