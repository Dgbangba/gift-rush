// Engine unit tests — deterministic clock + seeded RNG, no network.
import { Engine, ROUND_MS } from "../netlify/server/engine.mjs";

let passed = 0, failed = 0;
function check(name, cond) {
  if (cond) { passed++; console.log(`  ok ${name}`); }
  else { failed++; console.log(`  FAIL ${name}`); }
}
// Seeded RNG (mulberry32) for determinism
function seeded(seed) {
  return function () {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const engine = new Engine({ rng: seeded(42) });
const room = engine.createRoom();
check("room code is 4 letters", /^[A-Z]{4}$/.test(room.code));

const a = engine.addPlayer(room, { name: "Ada" }).player;
const b = engine.addPlayer(room, { name: "Bola" }).player;
check("two humans joined", engine.humanCount(room) === 2);

const rejoin = engine.addPlayer(room, { name: "Ada", token: a.token });
check("rejoin by token restores seat", rejoin.rejoined && rejoin.player.id === a.id);
check("rejoin does not duplicate", engine.humanCount(room) === 2);

check("cannot start until ready", engine.canStart(room) === false);
engine.setReady(room, a.id); engine.setReady(room, b.id);
check("can start when all ready", engine.canStart(room) === true);

let now = 1_000_000;
engine.startRound(room, now);
check("countdown phase", room.phase === "countdown");
engine.tickRoom(room, now + 3000);
check("playing after countdown", room.phase === "playing");
check("round length 75s", room.roundEndsAt - (now + 3000) === ROUND_MS);

// Gifts spawn
now += 4000;
engine.tickRoom(room, now);
check("gifts spawn", room.gifts.size > 0);

// Claim arbitration: first claim wins, second gets "gone"
const gift = [...room.gifts.values()][0];
const r1 = engine.claimGift(room, a.id, gift.id, now + 200);
check("first claim succeeds", r1.ok === true);
const r2 = engine.claimGift(room, b.id, gift.id, now + 400);
check("second claim on same gift fails", r2.ok === false && r2.reason === "gone");
check("score applied", a.score === Math.max(0, gift.value));

// Anti-autoclicker gap
const g2 = engine.spawnGift(room, now + 500);
const r3 = engine.claimGift(room, a.id, g2.id, now + 250);
check("claim inside 120ms gap rejected", r3.ok === false && r3.reason === "too-fast");

// Coal resets streak, score floors at 0
a.score = 5; a.streak = 2;
let coal = null;
for (let i = 0; i < 200 && !coal; i++) {
  const g = engine.spawnGift(room, now + 1000 + i);
  if (g.kind === "coal") coal = g;
}
check("coal spawns eventually", !!coal);
const rc = engine.claimGift(room, a.id, coal.id, now + 2000);
check("coal claim ok", rc.ok === true);
check("coal resets streak", a.streak === 0);
check("score floors at 0", a.score >= 0);

// Combo bonus: 3rd consecutive non-coal claim gets +5
const c = engine.addPlayer(room, { name: "Chidi" }).player;
let t = now + 5000, comboSeen = false, claims = 0;
while (claims < 3) {
  let g = engine.spawnGift(room, t);
  if (g.kind === "coal") { room.gifts.delete(g.id); continue; }
  const r = engine.claimGift(room, c.id, g.id, t + 200);
  if (r.ok) { claims++; if (r.bonus === 5) comboSeen = true; }
  t += 500;
}
check("3rd consecutive claim earns +5 combo", comboSeen);

// Bots fill and play
engine.fillWithBots(room, 6);
check("bots fill room", room.players.size >= 6);
const botScoresBefore = [...room.players.values()].filter(p => p.isBot).reduce((s, p) => s + p.score, 0);
for (let i = 0; i < 300; i++) engine.tickRoom(room, now + 6000 + i * 100);
const botScoresAfter = [...room.players.values()].filter(p => p.isBot).reduce((s, p) => s + p.score, 0);
check("bots score points", botScoresAfter > botScoresBefore);

// Surge event fires
const events = [];
const e2 = new Engine({ rng: seeded(7) });
const r2room = e2.createRoom();
const p1 = e2.addPlayer(r2room, { name: "P1" }).player;
e2.setReady(r2room, p1.id);
e2.startRound(r2room, 0);
for (let t2 = 0; t2 < 80_000; t2 += 100) events.push(...e2.tickRoom(r2room, t2));
check("surge event fired", events.some(e => e.type === "surge"));
check("podium reached", r2room.phase === "podium" || events.some(e => e.type === "podium"));
check("winner set", !!r2room.winnerId);

// Snapshot shape
const snap = engine.snapshot(room, now);
check("snapshot has players+gifts+phase", Array.isArray(snap.players) && Array.isArray(snap.gifts) && snap.phase === "playing");

// Room GC: empty idle rooms are collected
const e3 = new Engine({ rng: seeded(1) });
const gr = e3.createRoom();
gr.lastActivityAt = 0;
e3.tickAll(200_000);
check("idle empty room collected", e3.rooms.size === 0);

console.log(`\nengine tests: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
