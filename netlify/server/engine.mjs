// Gift Rush — authoritative game engine (pure logic, no I/O).
// The Netlify Server process owns one Engine instance; rooms live in memory
// for the life of the (single, free-plan) server instance. All timing is
// driven by tick(now) so tests can run a full round deterministically.

export const ROUND_MS = 75_000;
export const COUNTDOWN_MS = 3_000;
export const PODIUM_MS = 20_000;
export const MAX_PLAYERS = 8;
export const MIN_CLAIM_GAP_MS = 120; // anti-autoclicker: min gap between a player's claims

const GIFT_TYPES = [
  { kind: "gift", emoji: "🎁", value: 10, weight: 62, ttlMs: 4200 },
  { kind: "star", emoji: "⭐", value: 25, weight: 22, ttlMs: 3400 },
  { kind: "golden", emoji: "🏆", value: 50, weight: 6, ttlMs: 2400 },
  { kind: "coal", emoji: "🪨", value: -15, weight: 10, ttlMs: 4200 },
];

const BOT_NAMES = [
  "Blitzen", "Dasher", "Comet", "Vixen", "Prancer", "Cupid", "Donner", "Dancer",
];

let nextId = 1;
const uid = (prefix) => `${prefix}${(nextId++).toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`;

export function makeRoomCode(rng = Math.random) {
  const letters = "ABCDEFGHJKMNPQRSTUVWXYZ"; // no I/L/O lookalikes
  let code = "";
  for (let i = 0; i < 4; i++) code += letters[Math.floor(rng() * letters.length)];
  return code;
}

export class Engine {
  constructor({ rng = Math.random } = {}) {
    this.rng = rng;
    this.rooms = new Map(); // code -> room
  }

  createRoom({ isPublic = false } = {}) {
    let code = makeRoomCode(this.rng);
    while (this.rooms.has(code)) code = makeRoomCode(this.rng);
    const room = {
      code,
      isPublic,
      phase: "lobby", // lobby | countdown | playing | podium
      phaseEndsAt: 0,
      roundEndsAt: 0,
      surgeAt: 0,
      surgeEndsAt: 0,
      nextSpawnAt: 0,
      players: new Map(), // id -> player
      gifts: new Map(), // id -> gift
      events: [],
      createdAt: Date.now(),
      lastActivityAt: Date.now(),
      roundNumber: 0,
      winnerId: null,
    };
    this.rooms.set(code, room);
    return room;
  }

  getRoom(code) {
    return this.rooms.get(String(code || "").toUpperCase()) || null;
  }

  /** Find a public room with space, or create one. Returns the room. */
  quickPlayRoom() {
    for (const room of this.rooms.values()) {
      if (room.isPublic && room.phase === "lobby" && this.humanCount(room) < MAX_PLAYERS) {
        return room;
      }
    }
    return this.createRoom({ isPublic: true });
  }

  humanCount(room) {
    let n = 0;
    for (const p of room.players.values()) if (!p.isBot) n++;
    return n;
  }

  addPlayer(room, { name, isBot = false, token = null } = {}) {
    // Rejoin by token restores the same seat (reconnect support).
    if (token) {
      for (const p of room.players.values()) {
        if (p.token === token) {
          p.connected = true;
          room.lastActivityAt = Date.now();
          return { player: p, rejoined: true };
        }
      }
    }
    if (room.players.size >= MAX_PLAYERS) return { error: "Room is full" };
    const cleanName = String(name || "Player").trim().slice(0, 16) || "Player";
    const player = {
      id: uid("p"),
      token: token || uid("t"),
      name: cleanName,
      isBot,
      connected: true,
      score: 0,
      streak: 0,
      claims: 0,
      goldenClaims: 0,
      coalHits: 0,
      lastClaimAt: 0,
      ready: isBot,
      botSkill: isBot ? 0.35 + this.rng() * 0.5 : 0, // 0.35..0.85
      botNextThinkAt: 0,
    };
    room.players.set(player.id, player);
    room.lastActivityAt = Date.now();
    this.pushEvent(room, { type: "join", playerId: player.id, name: player.name, isBot });
    return { player, rejoined: false };
  }

  removePlayer(room, playerId) {
    const p = room.players.get(playerId);
    if (!p) return;
    room.players.delete(playerId);
    this.pushEvent(room, { type: "leave", playerId, name: p.name });
    room.lastActivityAt = Date.now();
  }

  setConnected(room, playerId, connected) {
    const p = room.players.get(playerId);
    if (p) p.connected = connected;
  }

  setReady(room, playerId, ready = true) {
    const p = room.players.get(playerId);
    if (p) p.ready = ready;
  }

  /** Fill empty seats with bots up to `target` total players (quick play). */
  fillWithBots(room, target = 5) {
    const used = new Set([...room.players.values()].map((p) => p.name));
    while (room.players.size < Math.min(target, MAX_PLAYERS)) {
      const name = BOT_NAMES.find((n) => !used.has(n)) || `Elf ${room.players.size}`;
      used.add(name);
      this.addPlayer(room, { name, isBot: true });
    }
  }

  canStart(room) {
    if (room.phase !== "lobby") return false;
    const humans = [...room.players.values()].filter((p) => !p.isBot);
    if (humans.length === 0) return false;
    return humans.every((p) => p.ready);
  }

  startRound(room, now) {
    if (room.phase !== "lobby") return { error: "Round already in progress" };
    if (room.players.size < 2) this.fillWithBots(room, 4);
    room.phase = "countdown";
    room.phaseEndsAt = now + COUNTDOWN_MS;
    room.roundNumber++;
    room.gifts.clear();
    room.winnerId = null;
    for (const p of room.players.values()) {
      p.score = 0;
      p.streak = 0;
      p.claims = 0;
      p.goldenClaims = 0;
      p.coalHits = 0;
      p.lastClaimAt = 0;
    }
    this.pushEvent(room, { type: "countdown", round: room.roundNumber });
    return { ok: true };
  }

  beginPlay(room, now) {
    room.phase = "playing";
    room.roundEndsAt = now + ROUND_MS;
    room.surgeAt = now + Math.floor(ROUND_MS * 0.45);
    room.surgeEndsAt = room.surgeAt + 10_000;
    room.nextSpawnAt = now + 300;
    this.pushEvent(room, { type: "play", roundEndsAt: room.roundEndsAt });
  }

  endRound(room, now) {
    room.phase = "podium";
    room.phaseEndsAt = now + PODIUM_MS;
    room.gifts.clear();
    const standings = this.standings(room);
    room.winnerId = standings[0]?.id || null;
    this.pushEvent(room, { type: "podium", winnerId: room.winnerId, standings });
    for (const p of room.players.values()) p.ready = p.isBot;
  }

  standings(room) {
    return [...room.players.values()]
      .map((p) => ({
        id: p.id,
        name: p.name,
        isBot: p.isBot,
        score: p.score,
        claims: p.claims,
        goldenClaims: p.goldenClaims,
        coalHits: p.coalHits,
      }))
      .sort((a, b) => b.score - a.score || b.claims - a.claims);
  }

  spawnGift(room, now) {
    const totalWeight = GIFT_TYPES.reduce((s, g) => s + g.weight, 0);
    let roll = this.rng() * totalWeight;
    let type = GIFT_TYPES[0];
    for (const g of GIFT_TYPES) {
      roll -= g.weight;
      if (roll <= 0) {
        type = g;
        break;
      }
    }
    const gift = {
      id: uid("g"),
      kind: type.kind,
      emoji: type.emoji,
      value: type.value,
      x: 4 + this.rng() * 88, // % positions, kept off the edges
      y: 6 + this.rng() * 84,
      spawnedAt: now,
      expiresAt: now + type.ttlMs,
    };
    room.gifts.set(gift.id, gift);
    this.pushEvent(room, { type: "spawn", gift: publicGift(gift) });
    return gift;
  }

  claimGift(room, playerId, giftId, now) {
    if (room.phase !== "playing") return { ok: false, reason: "not-playing" };
    const player = room.players.get(playerId);
    if (!player) return { ok: false, reason: "no-player" };
    if (now - player.lastClaimAt < MIN_CLAIM_GAP_MS) return { ok: false, reason: "too-fast" };
    const gift = room.gifts.get(giftId);
    if (!gift) return { ok: false, reason: "gone" };
    if (now > gift.expiresAt) {
      room.gifts.delete(giftId);
      return { ok: false, reason: "expired" };
    }
    room.gifts.delete(giftId);
    player.lastClaimAt = now;
    let points = gift.value;
    let bonus = 0;
    if (gift.kind === "coal") {
      player.streak = 0;
      player.coalHits++;
    } else {
      player.streak++;
      player.claims++;
      if (gift.kind === "golden") player.goldenClaims++;
      if (player.streak % 3 === 0) bonus = 5; // every 3rd consecutive claim: +5 combo
    }
    points += bonus;
    player.score = Math.max(0, player.score + points);
    room.lastActivityAt = now;
    this.pushEvent(room, {
      type: "claim",
      giftId,
      playerId,
      kind: gift.kind,
      points,
      bonus,
      streak: player.streak,
      score: player.score,
    });
    return { ok: true, points, bonus, score: player.score };
  }

  /** Advance one room. Returns events generated since last tick. */
  tickRoom(room, now) {
    if (room.phase === "countdown" && now >= room.phaseEndsAt) {
      this.beginPlay(room, now);
    }
    if (room.phase === "playing") {
      if (now >= room.roundEndsAt) {
        this.endRound(room, now);
      } else {
        // Expire gifts
        for (const [id, gift] of room.gifts) {
          if (now > gift.expiresAt) {
            room.gifts.delete(id);
            this.pushEvent(room, { type: "expire", giftId: id });
          }
        }
        // Spawn gifts (faster + denser during Sleigh Surge)
        const surging = now >= room.surgeAt && now < room.surgeEndsAt;
        const maxOnBoard = surging ? 10 : 6;
        if (now >= room.nextSpawnAt && room.gifts.size < maxOnBoard) {
          this.spawnGift(room, now);
          const base = surging ? 260 : 620;
          room.nextSpawnAt = now + base + this.rng() * (surging ? 220 : 520);
        }
        if (now >= room.surgeAt && room.surgeAt > 0 && !room.surgeAnnounced) {
          room.surgeAnnounced = true;
          this.pushEvent(room, { type: "surge", endsAt: room.surgeEndsAt });
        }
        this.thinkBots(room, now);
      }
    }
    if (room.phase === "podium" && now >= room.phaseEndsAt) {
      room.phase = "lobby";
      room.surgeAnnounced = false;
      this.pushEvent(room, { type: "lobby" });
    }
    const events = room.events;
    room.events = [];
    return events;
  }

  thinkBots(room, now) {
    for (const p of room.players.values()) {
      if (!p.isBot || now < p.botNextThinkAt) continue;
      // Reaction time: skilled bots react in ~350ms, weak ones ~1400ms.
      p.botNextThinkAt = now + 300 + (1 - p.botSkill) * 900 + this.rng() * 250;
      if (room.gifts.size === 0) continue;
      // Bots prefer valuable gifts but sometimes grab coal by mistake.
      const gifts = [...room.gifts.values()];
      gifts.sort((a, b) => b.value - a.value);
      const pickRoll = this.rng();
      let target;
      if (pickRoll < p.botSkill) target = gifts[0];
      else target = gifts[Math.floor(this.rng() * gifts.length)];
      // Only claim if the gift has been visible long enough for this bot.
      const reactionMs = 320 + (1 - p.botSkill) * 1100;
      if (now - target.spawnedAt >= reactionMs) {
        this.claimGift(room, p.id, target.id, now);
      }
    }
  }

  tickAll(now) {
    const out = new Map();
    for (const room of this.rooms.values()) {
      const events = this.tickRoom(room, now);
      if (events.length || room.phase === "playing" || room.phase === "countdown") {
        out.set(room.code, events);
      }
    }
    // Garbage-collect empty, idle rooms.
    for (const [code, room] of this.rooms) {
      const anyHuman = [...room.players.values()].some((p) => !p.isBot && p.connected);
      if (!anyHuman && now - room.lastActivityAt > 90_000) this.rooms.delete(code);
    }
    return out;
  }

  pushEvent(room, event) {
    room.events.push(event);
  }

  /** Public snapshot for clients (WS broadcast + polling fallback). */
  snapshot(room, now) {
    return {
      code: room.code,
      phase: room.phase,
      round: room.roundNumber,
      now,
      phaseEndsAt: room.phaseEndsAt,
      roundEndsAt: room.roundEndsAt,
      surgeAt: room.surgeAt,
      surgeEndsAt: room.surgeEndsAt,
      surging: room.phase === "playing" && now >= room.surgeAt && now < room.surgeEndsAt,
      winnerId: room.winnerId,
      players: [...room.players.values()].map((p) => ({
        id: p.id,
        name: p.name,
        isBot: p.isBot,
        connected: p.connected,
        ready: p.ready,
        score: p.score,
        streak: p.streak,
        claims: p.claims,
        goldenClaims: p.goldenClaims,
        coalHits: p.coalHits,
      })),
      gifts: [...room.gifts.values()].map(publicGift),
    };
  }
}

function publicGift(g) {
  return {
    id: g.id,
    kind: g.kind,
    emoji: g.emoji,
    value: g.value,
    x: Math.round(g.x * 10) / 10,
    y: Math.round(g.y * 10) / 10,
    expiresAt: g.expiresAt,
  };
}
