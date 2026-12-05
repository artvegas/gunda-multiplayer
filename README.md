# Gunda — Online Multiplayer Social Deduction Game

A real-time, **human-only** multiplayer web game built with a single Node.js (`Express` + `ws` WebSockets) server and automatic **PostgreSQL** (`DATABASE_URL`) or local JSON (`./data/gunda-db.json`) persistence.

---

## Gameplay & Multiplayer Rules

- **No AI Bots — Human Players Only:** Every seat in a match is filled by a real human player. Minimum required players scale automatically from the room's configured role counts:
  `minPlayers = Math.max(4, gundaCount + detectiveCount + medicCount, gundaCount * 2 + 1)`.
- **Create or Join by Room ID:**
  - **Create Game:** Set your display name, configurable **Gundas (Mafia)**, **Detectives**, **Medics**, and **Night Timeout** (default **60s / 1 minute**), and receive a 6-character **Room ID** plus shareable invite link (`/?room=CODE` or `/join/CODE`).
  - **Join Game:** Enter a display name and Room ID (or open the invite link directly) to enter the Waiting Room.
- **Zero-Signup IP + Session Identity:**
  - Players do not need accounts or passwords.
  - On first visit, the server records the client IP (`X-Forwarded-For` behind reverse proxies) alongside a browser `sessionToken` (`localStorage` + `gunda_token` cookie), keeping roommates on the same Wi-Fi distinct while restoring names, stats, and active matches across refreshes.
- **Unanimous Night Consensus + Timeout Random Fallback:**
  - At night, **Gundas**, **Detectives**, and **Medics** must each reach **unanimous agreement** on 1 target before locking in.
  - If a faction does not reach unanimity within the night timer (default `60s`), the server **randomly picks an eligible player** for that faction and advances to dawn.
- **Role Privacy (Authoritative Server):**
  - The server strips opponent secret roles and covered traits (`Hat`, `Sunglasses`, `Mouth Mask`) per viewer in every WebSocket snapshot.
- **All Cabin Mechanics Preserved:**
  - Town Disguise Removal Vote every 2 rounds (executing a Gunda cuts countdown by 1 round).
  - Detective hits publicly leak Gunda weapons; Medic saves leak Witness Clue traits.
  - Gundas get a 1-time random trait mutation right after locking their unanimous night target.

---

## Easiest Cloud Deployment: Render (1-Click Blueprint)

This repo includes [render.yaml](render.yaml), which provisions both the Node.js Web Service (with WebSockets enabled automatically) and a managed PostgreSQL database (`gunda-db`) in one step:

1. Push the `gunda-game` directory to a GitHub/GitLab repository.
2. Open [Render Dashboard](https://dashboard.render.com/) -> **New +** -> **Blueprint**.
3. Connect your repository (`render.yaml` is detected automatically).
4. Click **Apply** — Render installs dependencies, runs `node server.js`, monitors `/healthz`, and injects `DATABASE_URL`.
5. Share your live `https://<service>.onrender.com` URL with friends!

> [!NOTE]
> On Render's free Web Service tier, idle services spin down after 15 minutes of inactivity and wake in ~30–60s on the next visit. Room snapshots stored in PostgreSQL persist across restarts.

---

## Alternative Cloud Providers

### Railway (2-Minute Deploy)
1. Create a new Railway project -> **Deploy from GitHub repo** (Node 18+ detected from `package.json`).
2. Add a **PostgreSQL** service inside the same project and link `DATABASE_URL` to the web service.
3. Railway sets `PORT` automatically and proxies WebSockets (`wss://`) out of the box.

### Fly.io / Any Docker Host
A production [Dockerfile](Dockerfile) (`node:20-alpine`) is included:

```bash
docker build -t gunda-multiplayer .
docker run -p 3000:3000 -e DATABASE_URL="postgres://..." gunda-multiplayer
```

Or on Fly.io:

```bash
fly launch
fly postgres create
fly postgres attach <postgres-app-name>
fly deploy
```

---

## Local Development

Requires **Node.js 18+** (`>= 18.0.0`). Leave `DATABASE_URL` unset to store state locally in `./data/gunda-db.json`, or configure PostgreSQL via `.env` (see `.env.example`).

```bash
npm install
npm start
```

Open multiple browser tabs at `http://localhost:3000` (each normal tab shares cookies, so use incognito/private windows or separate browsers if testing distinct seats from the same machine).
