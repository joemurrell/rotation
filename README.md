# 🏀 Sub Rotation

A phone-friendly web app for youth basketball coaches to generate **fair, rules-compliant
substitution rotations** on game day — when you don't know until tip-off whether you'll
have 10 players, 9, or fewer.

It runs entirely in your browser. **All data stays on your phone** (no account, no server),
and it **works offline** at the gym once it's loaded.

## What it does

- **Multiple teams**, each in its own division with its own sub rules:
  - **Pee Wee** — four 6-minute quarters, sub at the end of each quarter (4 periods). No
    player plays more than 2 quarters in a row when avoidable; exactly 10 present → two
    platoons of 5 alternate.
  - **Mighty Mite** — four 10-minute quarters split at the midpoint (8 five-minute periods).
    Everyone sits at least one period unless 6 or fewer are present.
  - **Junior Girls** — same period model as Mighty Mite (four 10-minute quarters, subs at the
    midpoint and end of each quarter, whole bench emptied each time). Running score.
    5 on court.
- **Check who's present** at a game and **auto-generate** a balanced rotation.
- **Adjust for real life:** a player who leaves at halftime or arrives late (availability
  window), or **front-load** a kid's minutes earlier in the game. The court is always
  re-filled around them.
- **Positions (1=PG, 2=SG, 3=SF, 4=PF, 5=C)** — pick a mode per game on the rotation screen:
  - **Off** — no auto positions; tap a cell to tag one by hand.
  - **Spread** — rotates each player through as many different positions as possible, no
    repeats until they've cycled. Maximum variety.
  - **Fixed** — assign each kid 1–2 spots they stick to that game (e.g. a guard at 1/2, a post
    swapping 4/5). Less confusing for the kids, and the app alternates within their group.
    Entering Fixed mode pre-fills each player's group from your previous game so you only
    tweak what changed week to week.
- **Tweak by hand:** tap any cell to sub a player on/off or pin a specific position (a pinned
  spot overrides auto-assignment).
- **Live mode:** big courtside view showing who subs **IN / OUT** at each break.
- **Season tracking:** cumulative minutes, periods, and games per player (and time by
  position if you tag them). Mark a game "final" to add it to the totals.
- **Retire a team** when its season ends (Edit team → Retire team). It leaves the active list but
  keeps its roster, games and season totals, and can be restored.
- **Backup / restore:** export everything to a JSON file and import it on another device.

When a rule can't be satisfied (e.g. only 6–7 players, so someone *must* play 3 in a row),
the app generates the fairest option and shows a **warning** instead of silently breaking it.

## Run it on your phone

It's hosted on **GitHub Pages**:

1. In this repo: **Settings → Pages → Build and deployment → Source: "Deploy from a branch"**,
   branch **`main`**, folder **`/ (root)`**, then **Save**.
2. After a minute it's live at **`https://joemurrell.github.io/rotation/`**.
3. Open that on your phone, then **Add to Home Screen** (Share menu on iPhone) so it opens
   like an app and works without signal.

> Because data lives in the browser, use the same browser each game. Use **Backup → Download**
> now and then, and **Import** it if you switch phones.

## Develop / run locally

No build step. Serve the folder over HTTP (ES modules need it) and open it:

```sh
python3 -m http.server 8765
# then open http://localhost:8765/
```

## Tests

`tests/*.test.html` are plain ES-module pages (no framework) covering the rotation
generator, position assignment, season stats, and the localStorage-backed store.
Each one prints pass/fail to the page and sets `window.__TESTS__ = { passed, failed }`.

Run them all headlessly:

```sh
npm install
npm test
```

Or open any `tests/*.test.html` directly in a browser (via the local server above).

CI runs `npm test` on every push and pull request (see `.github/workflows/tests.yml`).

## Development setup

The service worker is cache-first, so its `CACHE` name has to change whenever a cached
file changes — otherwise returning users keep getting the old assets. This is handled
automatically:

- **Server-side (no setup):** the `Sync service worker cache` GitHub Action runs on every
  push to `main`, sets `CACHE` to a hash of the cached assets via
  `scripts/bump-sw-cache.mjs`, and commits the result back if it changed. The Pages build
  then deploys the corrected service worker.
- **Locally (optional):** enable the same check as a pre-commit hook so the name is right
  before you even push:

  ```
  git config core.hooksPath .githooks
  ```

You can also run it by hand: `node scripts/bump-sw-cache.mjs` (requires Node).

## How it's built

Plain HTML + CSS + vanilla JavaScript (ES modules) — no framework, no dependencies, no CDNs.

| File | Purpose |
|---|---|
| `js/rules.js` | Per-division config (periods, minutes, constraints) |
| `js/rotation.js` | The rotation generator + validator (pure functions) |
| `js/store.js` | localStorage persistence, teams/roster/games CRUD, export/import |
| `js/stats.js` | Season aggregation from finalized games |
| `js/ui.js` | Screens and event wiring |
| `js/app.js` | Entry point + service-worker registration |
| `service-worker.js` | Offline app-shell cache (cache name auto-bumped on commit) |
| `scripts/bump-sw-cache.mjs` | Derives the SW cache name from a hash of cached assets |

### Replacing the app icon
`icons/icon.svg` is a simple placeholder. Swap it for your own (or add PNG sizes and list
them in `manifest.webmanifest`) for a nicer home-screen icon.
