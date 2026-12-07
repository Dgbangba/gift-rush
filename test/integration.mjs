// Integration test: boots the real Netlify Server entry on ONE fixed port,
// connects two WebSocket clients, plays a scripted round end-to-end, and
// exercises the HTTP polling-fallback endpoints. Single process, exits clean.
import WebSocket from "ws";
import server from "../netlify/server/index.mjs";

const PORT = 8791;
const BASE = `http://127.0.0.1:${PORT}`;
let passed = 0, failed = 0;
function check(name, cond) {
  if (cond) { passed++; console.log(`  ok ${name}`); }
  else { failed++; console.log(`  FAIL ${name}`); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function connectClient(room, name) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws?room=${room}&name=${encodeURIComponent(name)}`);
    const client = { ws, name, id: null, token: null, state: null, events: [], claimResults: [] };
    ws.on("message", (raw) => {
      const msg = JSON.parse(raw.toString());
      if (msg.type === "welcome") {
        client.id = msg.playerId; client.token = msg.token; client.state = msg.state;
        resolve(client);
      } else if (msg.type === "state") {
        client.state = msg.state;
        client.events.push(...(msg.events || []));
      } else if (msg.type === "claimResult") {
        client.claimResults.push(msg);
      }
    });
    ws.on("error", reject);
    setTimeout(() => reject(new Error("connect timeout")), 5000);
  });
}

async function main() {
  await new Promise((r) => server.listen(PORT, "127.0.0.1", r));
  console.log(`server up on ${PORT}`);

  // Health + room creation over HTTP
  const health = await (await fetch(`${BASE}/healthz`)).json();
  check("healthz ok", health.ok === true);
  const created = await (await fetch(`${BASE}/api/rooms`, { method: "POST" })).json();
  check("room created via HTTP", /^[A-Z]{4}$/.test(created.code));
  const code = created.code;

  // Two WS clients join
  const ada = await connectClient(code, "Ada");
  const bola = await connectClient(code, "Bola");
  check("both clients welcomed", !!ada.id && !!bola.id && ada.id !== bola.id);
  await sleep(250);
  check("lobby shows 2 players", ada.state.players.length === 2);

  // Ready up -> countdown -> playing
  ada.ws.send(JSON.stringify({ type: "ready" }));
  bola.ws.send(JSON.stringify({ type: "ready" }));
  await sleep(600);
  check("countdown started", ada.state.phase === "countdown");
  await sleep(3400);
  check("playing phase", ada.state.phase === "playing");

  // Wait for gifts, both race for the same gift
  let gift = null;
  for (let i = 0; i < 40 && !gift; i++) {
    await sleep(200);
    gift = ada.state.gifts[0];
  }
  check("gifts appear on board", !!gift);
  ada.ws.send(JSON.stringify({ type: "claim", giftId: gift.id }));
  bola.ws.send(JSON.stringify({ type: "claim", giftId: gift.id }));
  await sleep(400);
  const winners = [ada, bola].filter((c) => c.claimResults.some((r) => r.ok));
  check("exactly one racer wins the gift", winners.length === 1);
  const loser = [ada, bola].find((c) => c !== winners[0]);
  check("loser told gift is gone", loser.claimResults.some((r) => !r.ok));

  // Score visible in state
  await sleep(300);
  const winnerState = ada.state.players.find((p) => p.id === winners[0].id);
  check("winner score > 0 (or coal-floored)", winnerState.score >= 0 && winnerState.claims + winnerState.coalHits >= 1);

  // Emote broadcast
  let emoteSeen = false;
  bola.ws.on("message", (raw) => {
    const m = JSON.parse(raw.toString());
    if (m.type === "emote" && m.emote === "🔥") emoteSeen = true;
  });
  ada.ws.send(JSON.stringify({ type: "emote", emote: "🔥" }));
  await sleep(300);
  check("emote broadcast to room", emoteSeen);

  // HTTP polling fallback: join + state + claim
  const joinRes = await (await fetch(`${BASE}/api/rooms/${code}/join`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "Poller" }),
  })).json();
  check("HTTP join works", !!joinRes.playerId);
  const stateRes = await (await fetch(`${BASE}/api/rooms/${code}/state`)).json();
  check("HTTP state works", stateRes.state.code === code && stateRes.state.phase === "playing");
  let claimOk = false;
  for (let i = 0; i < 30 && !claimOk; i++) {
    const s = await (await fetch(`${BASE}/api/rooms/${code}/state`)).json();
    const g = s.state.gifts.find((x) => x.kind !== "coal");
    if (g) {
      const r = await (await fetch(`${BASE}/api/rooms/${code}/claim`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ playerId: joinRes.playerId, giftId: g.id }),
      })).json();
      claimOk = r.ok === true;
    }
    if (!claimOk) await sleep(250);
  }
  check("HTTP claim works (polling fallback)", claimOk);

  // Quick play creates a public room with bots
  const qp = await (await fetch(`${BASE}/api/quickplay`, { method: "POST" })).json();
  const qpJoin = await (await fetch(`${BASE}/api/rooms/${qp.code}/join`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "Solo" }),
  })).json();
  check("quick play fills bots", qpJoin.state.players.some((p) => p.isBot));

  // Reconnect with token restores seat
  const rejoin = await (await fetch(`${BASE}/api/rooms/${code}/join`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "Ada", token: ada.token }),
  })).json();
  check("token rejoin restores seat", rejoin.rejoined === true && rejoin.playerId === ada.id);

  ada.ws.close(); bola.ws.close();
  console.log(`\nintegration tests: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

main().catch((err) => {
  console.error("integration test crashed:", err);
  process.exit(1);
});
