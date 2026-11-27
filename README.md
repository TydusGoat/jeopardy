# Quiz Board

A static Jeopardy-style quiz board with mobile host controls, player joining, and a desktop display.

## Enable multiplayer in Supabase

1. Open the Supabase project used by this site.
2. In **Authentication → Sign In / Providers**, enable anonymous sign-ins.
3. Open **SQL Editor**, paste the entire updated `supabase-setup.sql`, and run it. Run it again even if you installed the previous version. It upgrades the existing tables and adds player registration, host actions, display roles, and room cleanup in one transaction. Reopen the display link after upgrading so existing display sessions register their display role.
4. Reload the site, choose **Host game**, pick a board, and create a lobby. Share the 8-digit numeric code with players.
5. Players open the site on their devices, choose **Join game**, and enter their name and code. They see their name, code, join status, and score. The host can also add players in the lobby.
6. The host copies the display link to a computer or TV browser. The display shows the lobby until the host presses **Start game**.
7. On the host's phone, choose clues by category and value, reveal answers, adjust scores, and return to the board. The desktop display follows these actions.

New players can join during the lobby. Existing players can reconnect after the game starts. Reloading a tab restores its room using that browser's anonymous session. To test different identities on one computer, use separate browser profiles or a private window. A phone cannot open another computer's localhost address; use the published site or the computer's LAN address for testing on the same network.

When the host or a display clicks **Leave room**, the room and all its membership records are deleted, including names, scores, used clues, and answer state. Other connected screens detect the deletion within the next refresh (normally five seconds) and return home with a game-ended message. An individual player leaving only disconnects that screen. A failed deletion keeps the host/display in the room and shows an error so they can retry.

Closing a browser tab or losing the network does not delete the room; use **Leave room** to end it. This change does not retroactively delete rooms from older games. Supabase anonymous authentication accounts are separate from game records and are not deleted by ending a room.

The browser uses the Supabase project URL and publishable key in `script.js`. A publishable key is intended for browser use. Never put a database password, secret key, or service-role key in this site.

## Run locally

From this folder, start a local static server:

```powershell
py -m http.server 8000
```

Open <http://localhost:8000>. The JSON board list is loaded with `fetch`, so opening `index.html` directly as a file will not work.

## Publish

Push these files to a public GitHub repository and enable GitHub Pages in the repository settings. Supabase handles room state and realtime updates; GitHub Pages serves the front end.
