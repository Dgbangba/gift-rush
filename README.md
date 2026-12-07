# 🎁 Gift Rush

A real-time multiplayer holiday gift-grab game, built for **Netlify Unwrapped** (Track 1: holiday games) and powered by **Netlify Server**.

75-second rounds. Gifts drop on a shared board — tap one before anyone else to claim it. ⭐ stars are worth 25, 🏆 golden gifts 50, 🪨 coal costs you 15. Every 3rd grab in a row earns a combo bonus, and mid-round the **Sleigh Surge** rains gifts down. Share a 4-letter room code to play with friends live; reindeer bots fill empty seats so it's fun solo too.

## Why Netlify Server?

Gift Rush is not a request/response app. One long-lived Netlify Server process (`netlify/server/index.mjs`):

- holds authoritative game rooms in memory,
- ticks the game 10× per second (spawns, expiries, phase changes),
- arbitrates every gift claim in arrival order — the fastest tap wins, with anti-autoclicker rate limits,
- plays the server-side reindeer bots,
- streams live state to every browser over WebSockets (HTTP polling fallback included).

## Run it

```bash
npm install
npm test          # engine + integration tests (42 checks)
npx netlify dev   # local dev with the real Netlify runtime
```

## Deploy

Import this repo in Netlify (it reads `netlify.toml`: publish dir `public`, Node 24), or `netlify deploy --prod`. The server is pinned to a single instance (`scale.max = 1`) because rooms live in process memory.

## Layout

- `public/index.html` — the game client (single file, no build step)
- `netlify/server/index.mjs` — HTTP + WebSocket server, game loop
- `netlify/server/engine.mjs` — pure game logic (rooms, claims, bots, scoring)
- `test/` — engine unit tests + full WebSocket integration test
