// Gift Rush — Netlify Server entry.
//
// This is a long-lived Node.js server (Netlify Server primitive): it keeps
// authoritative game rooms in memory, runs a 10 Hz game tick, arbitrates
// every gift claim, plays server-side bots, and pushes live state to
// browsers over WebSockets. None of that fits request/response functions —
// the game needs a process that stays alive between requests.

import { createServer } from "node:http";
import { WebSocketServer } from "ws";
import { Engine } from "./engine.mjs";

const engine = new Engine();
const socketsByRoom = new Map(); // code -> Set<ws>
const socketInfo = new WeakMap(); // ws -> { code, playerId }

function roomSockets(code) {
  if (!socketsByRoom.has(code)) socketsByRoom.set(code, new Set());
  return socketsByRoom.get(code);
}

function send(ws, msg) {
  if (ws.readyState === 1) ws.send(JSON.stringify(msg));
}

function broadcast(room, msg) {
  for (const ws of roomSockets(room.code)) send(ws, msg);
}

function broadcastState(room, events = []) {
  broadcast(room, { type: "state", state: engine.snapshot(room, Date.now()), events });
}

// ---------------------------------------------------------------- HTTP ---

function readJson(req) {
  return new Promise((resolve) => {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
      if (body.length > 16_384) req.destroy();
    });
    req.on("end", () => {
      try {
        resolve(body ? JSON.parse(body) : {});
      } catch {
        resolve({});
      }
    });
    req.on("error", () => resolve({}));
  });
}

function json(res, status, data) {
  const payload = JSON.stringify(data);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  });
  res.end(payload);
}

async function handleHttp(req, res) {
  const url = new URL(req.url, "http://localhost");
  const path = url.pathname;

  if (path === "/healthz") {
    return json(res, 200, { ok: true, rooms: engine.rooms.size, uptime: process.uptime() });
  }

  // Create a private room
  if (path === "/api/rooms" && req.method === "POST") {
    const room = engine.createRoom();
    return json(res, 201, { code: room.code });
  }

  // Quick play: join (or create) a public room
  if (path === "/api/quickplay" && req.method === "POST") {
    const room = engine.quickPlayRoom();
    return json(res, 200, { code: room.code });
  }

  const roomMatch = path.match(/^\/api\/rooms\/([A-Za-z]{4})(\/(join|claim|ready|start|state))?$/);
  if (roomMatch) {
    const room = engine.getRoom(roomMatch[1]);
    if (!room) return json(res, 404, { error: "Room not found" });
    const action = roomMatch[3] || "state";

    if (action === "state" && req.method === "GET") {
      return json(res, 200, { state: engine.snapshot(room, Date.now()) });
    }
    if (action === "join" && req.method === "POST") {
      const { name, token } = await readJson(req);
      const result = engine.addPlayer(room, { name, token });
      if (result.error) return json(res, 409, { error: result.error });
      if (room.isPublic) engine.fillWithBots(room, 5);
      broadcastState(room);
      return json(res, 200, {
        playerId: result.player.id,
        token: result.player.token,
        rejoined: result.rejoined,
        state: engine.snapshot(room, Date.now()),
      });
    }
    if (action === "ready" && req.method === "POST") {
      const { playerId } = await readJson(req);
      engine.setReady(room, playerId, true);
      if (engine.canStart(room)) engine.startRound(room, Date.now());
      broadcastState(room);
      return json(res, 200, { state: engine.snapshot(room, Date.now()) });
    }
    if (action === "start" && req.method === "POST") {
      const result = engine.startRound(room, Date.now());
      broadcastState(room);
      return json(res, result.error ? 409 : 200, {
        ...result,
        state: engine.snapshot(room, Date.now()),
      });
    }
    if (action === "claim" && req.method === "POST") {
      const { playerId, giftId } = await readJson(req);
      const result = engine.claimGift(room, playerId, giftId, Date.now());
      if (result.ok) broadcastState(room);
      return json(res, 200, result);
    }
  }

  return json(res, 404, { error: "Not found" });
}

// ------------------------------------------------------------- WebSocket ---

const server = createServer((req, res) => {
  handleHttp(req, res).catch((err) => {
    console.error("http error", err);
    if (!res.headersSent) json(res, 500, { error: "Server error" });
  });
});

const wss = new WebSocketServer({ noServer: true });

server.on("upgrade", (req, socket, head) => {
  const url = new URL(req.url, "http://localhost");
  if (url.pathname !== "/ws") {
    socket.destroy();
    return;
  }
  wss.handleUpgrade(req, socket, head, (ws) => {
    wss.emit("connection", ws, req);
  });
});

wss.on("connection", (ws, req) => {
  const url = new URL(req.url, "http://localhost");
  const code = (url.searchParams.get("room") || "").toUpperCase();
  const room = engine.getRoom(code);
  if (!room) {
    send(ws, { type: "error", error: "Room not found" });
    ws.close(1008, "Room not found");
    return;
  }
  const name = url.searchParams.get("name") || "Player";
  const token = url.searchParams.get("token") || null;
  const result = engine.addPlayer(room, { name, token });
  if (result.error) {
    send(ws, { type: "error", error: result.error });
    ws.close(1008, result.error);
    return;
  }
  const player = result.player;
  if (room.isPublic) engine.fillWithBots(room, 5);
  socketInfo.set(ws, { code, playerId: player.id });
  roomSockets(code).add(ws);

  send(ws, {
    type: "welcome",
    playerId: player.id,
    token: player.token,
    rejoined: result.rejoined,
    state: engine.snapshot(room, Date.now()),
  });
  broadcastState(room);

  ws.on("message", (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }
    const now = Date.now();
    if (msg.type === "claim") {
      const r = engine.claimGift(room, player.id, msg.giftId, now);
      send(ws, { type: "claimResult", giftId: msg.giftId, ...r });
      if (r.ok) broadcastState(room);
    } else if (msg.type === "ready") {
      engine.setReady(room, player.id, true);
      if (engine.canStart(room)) engine.startRound(room, now);
      broadcastState(room);
    } else if (msg.type === "start") {
      engine.startRound(room, now);
      broadcastState(room);
    } else if (msg.type === "emote") {
      const emote = ["🎄", "🔥", "😱", "🎅", "❄️", "🏆"].includes(msg.emote) ? msg.emote : "🎄";
      broadcast(room, { type: "emote", playerId: player.id, name: player.name, emote });
    } else if (msg.type === "ping") {
      send(ws, { type: "pong", t: msg.t });
    }
  });

  ws.on("close", () => {
    roomSockets(code).delete(ws);
    // Keep the seat briefly for reconnects; mark disconnected.
    engine.setConnected(room, player.id, false);
    broadcastState(room);
  });

  ws.on("error", () => {
    roomSockets(code).delete(ws);
  });
});

// -------------------------------------------------------------- Game loop ---

// 10 Hz authoritative tick: spawns, expiries, bots, phase changes, and a
// live state broadcast to every connected player. This loop is the reason
// Gift Rush runs on Netlify Server — it needs a process that stays alive.
const tickTimer = setInterval(() => {
  const now = Date.now();
  const updates = engine.tickAll(now);
  for (const [code, events] of updates) {
    const room = engine.getRoom(code);
    if (room) broadcastState(room, events);
  }
}, 100);
tickTimer.unref?.();

console.log("Gift Rush server ready");

export default server;

export const config = {
  // One authoritative instance: game rooms live in this process's memory.
  // (The free plan runs a single instance anyway; this makes it explicit.)
  scale: { min: 0, max: 1 },
  size: "small",
};
