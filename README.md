# Eclipse Stream

A unified catalog and tracker for movies, TV series, anime, manhwa and K-dramas.
The app uses live data from TMDB, AniList and MangaDex, and plays video through
embed sources.

## Single-line hosting (Paste & Enter)

Just paste one line and press Enter — no manual setup required. If Git or Node.js 20+ isn't installed yet, the launcher automatically sets up portable copies locally (without admin rights) and leaves any existing system installs untouched.

- **Windows (PowerShell):**
  ```powershell
  irm https://raw.githubusercontent.com/prashanth-karanam/eclipse-stream/main/host.ps1 | iex
  ```
- **macOS / Linux:**
  ```bash
  curl -fsSL https://raw.githubusercontent.com/prashanth-karanam/eclipse-stream/main/host.sh | bash
  ```

This installs/updates `~/.eclipse-stream`, builds the app, starts a persistent background sync server (accessible locally and on your Wi-Fi network), creates the **Eclipse Stream** Desktop app shortcut with logo, keeps local sync running across reboots, and opens Eclipse Stream in standalone app mode.

After the initial install, launching from the Desktop shortcut starts instantly and checks for updates quietly in-app — click the **Update** button in the top bar whenever you choose to apply an on-air update and relaunch.

To stop the background server on Windows:
```powershell
powershell -ExecutionPolicy Bypass -File "$env:USERPROFILE\.eclipse-stream\stop.ps1"
```

## Run locally

**Prerequisites:** Node.js 20 or newer.

1. Install dependencies: `npm install`
2. Optional: copy `.env.example` to `.env` and set `TMDB_API_KEY`.
   The server works without a key but has a lower rate limit.
3. Start the app: `npm run dev`
4. Open http://127.0.0.1:3000

## Production build

1. `npm run build`
2. `NODE_ENV=production npm start`

## Notes

- The tracker data (watchlist, theme, streak) is saved in the browser with
  `localStorage`. If the browser blocks storage, for example inside a sandboxed
  iframe, the app falls back to memory and keeps working.
- The server sends `Access-Control-Allow-Origin` headers so the app also works
  inside a cross-origin or sandboxed preview frame.
- Video sources are third-party sites. If one source shows no video, use the
  "Source" selector or the "Open Tab" button in the player.
- If **every** video source shows "no video found" on a particular Wi-Fi/ISP
  (common on networks that DNS-block TMDB or streaming embed domains), enable
  **Secure DNS (1.1.1.1 / 8.8.8.8)** in Chrome/Edge settings or use Cloudflare WARP.
