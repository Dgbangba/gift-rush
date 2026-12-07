# Gift Rush — Netlify Unwrapped Track 1 submission pack

**Deadline: Tuesday 8 Dec 2026, 08:59 Lagos** (Mon 7 Dec 11:59pm PT). Submit well before — aim for tonight.

## The app

**Gift Rush** — a real-time multiplayer holiday gift-grab game. 75-second rounds: gifts drop on a shared board, tap one before anyone else to claim it. Stars are worth 25, golden gifts 50, coal costs 15, every 3rd grab in a row earns a combo bonus, and a mid-round "Sleigh Surge" rains gifts down. Room codes let friends play together live; reindeer bots fill empty seats so it's fun solo too.

**Featured primitive: Netlify Server** (Track 1). The whole game runs on one long-lived Netlify Server process (`netlify/server/index.mjs`): it holds every room in memory, ticks the game 10× per second, spawns gifts, arbitrates every claim so the fastest tap truly wins, plays the server-side bots, and streams live state to browsers over WebSockets (with an HTTP polling fallback). A request/response function can't hold a game between clicks — this needs a server that stays awake, which is exactly what Netlify Server is.

## Deploy steps (about 5 minutes)

You need a free Netlify account (sign up at netlify.com — new accounts are on the credit-based free plan automatically, which is what Server needs).

**Route A — GitHub import (recommended, fewest steps):**
1. Sign in to Netlify → **Add new site → Import an existing project → GitHub**.
2. Pick the **gift-rush** repository. Netlify reads `netlify.toml` automatically (publish dir `public`, Node 24) — change nothing.
3. Click **Deploy**. Wait ~1–2 minutes for the build.
4. Open the site URL Netlify gives you (e.g. `https://gift-rush-xyz.netlify.app`). You should see the Gift Rush home screen with a green "Live" pill after you join a room.
5. Quick smoke test: tap **Quick play**, tap **I'm ready**, and confirm gifts start dropping and tapping them scores points.

**Route B — Netlify CLI (if the repo route hits a snag):**
1. Install Node 24+ and the CLI: `npm install -g netlify-cli@latest`
2. In the `track1` folder: `netlify login`, then `netlify deploy --prod` and follow the prompts (create a new site, publish dir `public`).
3. Open the production URL and smoke-test as above.

**Important rules notes:**
- After you submit, **do not deploy again** until winners are announced on Fri 18 Dec (Netlify judges your last production deploy before the deadline; later deploys can disqualify).
- Keep the site live and free through 31 Dec. No login is needed to play, so no test credentials are required.
- If the first page load feels slow, that's the server waking from scale-to-zero — normal. It stays warm while anyone is playing.

## Submission form text (paste-ready)

Submit at **netlify.com/unwrapped/submit** while signed in to Netlify.

- **App name:** Gift Rush
- **One-line description:** A real-time multiplayer holiday gift-grab game — tap gifts before your friends do, with live rooms, reindeer bots, and a mid-round Sleigh Surge.
- **Live site URL:** (paste your Netlify URL)
- **Track / theme:** Track 1 — Holiday games
- **Featured primitive:** Netlify Server
- **How your app uses the primitive:** Gift Rush runs entirely on a long-lived Netlify Server process. The server holds authoritative game rooms in memory, runs a 10 Hz game tick that spawns gifts and expires them, arbitrates every gift claim in arrival order so the fastest tap wins (with anti-autoclicker rate limits), plays the server-side reindeer bots, and pushes live state to all players over WebSockets, with an HTTP polling fallback. The game state lives between requests, so it genuinely needs a persistent server rather than request/response functions.
- **Netlify team slug:** (your team slug, shown in the Netlify dashboard URL)
- **Code link (optional but recommended):** (paste the GitHub repo URL)

## Test evidence (local, 7 Dec 2026)

- Engine unit tests: 26/26 pass (room lifecycle, claim arbitration, combo scoring, coal/streak rules, bots, surge, podium, room GC).
- Integration tests against the real server entry: 16/16 pass (two WebSocket clients race for a gift — exactly one wins; emotes broadcast; HTTP polling fallback join/state/claim; quick-play bot fill; token reconnect).
- Run them yourself: `npm test` in the track1 folder.
