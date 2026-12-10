# Eclipse Stream

A unified catalog and tracker for movies, TV series, anime, manhwa and K-dramas.
The app uses live data from TMDB, AniList and MangaDex, and plays video through
embed sources.

## Single-line hosting

**Prerequisites:** Git and Node.js 20 or newer.

- **Windows (PowerShell):**
  ```powershell
  irm https://raw.githubusercontent.com/prashanth-karanam/eclipse-stream/main/host.ps1 | iex
  ```
- **macOS / Linux:**
  ```bash
  curl -fsSL https://raw.githubusercontent.com/prashanth-karanam/eclipse-stream/main/host.sh | bash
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
