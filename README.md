# Quiz Board

A static Jeopardy-style quiz board with mobile host controls, player joining, and a desktop display.

## Enable multiplayer in Supabase

1. Open the Supabase project used by this site.
2. In **Authentication → Sign In / Providers**, enable anonymous sign-ins.
3. Open **SQL Editor**, paste the entire updated `supabase-setup.sql`, and run it. Run it again even if you installed the previous version. It upgrades the existing tables and adds player registration with avatars, host actions, display roles, room cleanup, and private buzzer records in one transaction. Reopen the display link after upgrading so existing display sessions register their display role.
4. Reload the site, choose **Host game**, pick a board, and create a lobby. Share the 8-digit numeric code with players.
5. Players open the site on their devices, choose **Join game**, enter their name and code, choose an avatar from the dropdown, and confirm. They see their avatar, name, code, join status, and score. The host can also add players and choose avatars in the lobby.
6. The host copies the display link to a computer or TV browser. The display shows the lobby until the host presses **Start game**.
7. On the host's phone, choose clues by category and value, reveal answers, adjust scores, and return to the board. The desktop display follows these actions.

## Player buzzers

The host chooses **Player buzzers: On / Off** in the lobby (Off by default). When enabled, opening a question activates a large red button on each joined player's phone. Each player can buzz once for that question; other players can still buzz afterward. The button is gray while inactive or after the player has buzzed. Players see only their own buzz status, with no response time or position.

The host question screen lists buzzed players in server acceptance order, followed by players who have not buzzed. It shows each buzzed player's elapsed seconds from the server opening the question. Network and display delays affect timing; these are server measurements rather than precise reaction times to the display appearing. The host can change scores before or after revealing the answer.

Revealing the answer or returning to the board closes the buzzers, clears all buzz records, and resets statuses. The next question opens a fresh round. Timing and order are stored in `game_buzzes`, protected by a host-only read policy. Player buzz calls are restricted to the caller's identity and current question token, so duplicate or delayed presses cannot become another player's buzz or count toward a different question. Ending the room also deletes its buzz records.

New players can join during the lobby. Existing players can reconnect after the game starts. Reloading a tab restores its room using that browser's anonymous session. To test different identities on one computer, use separate browser profiles or a private window. A phone cannot open another computer's localhost address; use the published site or the computer's LAN address for testing on the same network.

When the host or a display clicks **Leave room**, the room and all its membership records are deleted, including names, scores, used clues, and answer state. Other connected screens detect the deletion within the next refresh (normally five seconds) and return home with a game-ended message. An individual player leaving only disconnects that screen. A failed deletion keeps the host/display in the room and shows an error so they can retry.

Closing a browser tab or losing the network does not delete the room; use **Leave room** to end it. This change does not retroactively delete rooms from older games. Supabase anonymous authentication accounts are separate from game records and are not deleted by ending a room.

The browser uses the Supabase project URL and publishable key in `script.js`. A publishable key is intended for browser use. Never put a database password, secret key, or service-role key in this site.

## Local avatars and lobby

The display lobby places named avatars around a central game title with the room code above it. Avatars stay attached to the player's shared state and appear beside names in scoreboards and host scoring controls. A returning player can update their avatar by joining again during the lobby. Older players with no avatar, removed image choices, or invalid filenames use the Fox fallback. The local player's avatar has a **You** badge.

The eight sample SVG characters in `public/avatars` are original local artwork. Add more choices by copying a PNG, JPG, JPEG, SVG, or WebP file into that folder and adding an entry to `public/avatars/avatars.json`:

```json
{ "file": "new-character.webp", "name": "New character" }
```

Add the entry inside the existing array, separated by a comma. Use a unique filename, starting with a letter or number, containing only letters, numbers, spaces, periods, underscores, or hyphens. Reload the site after editing the manifest. The app builds both avatar dropdowns from this file; no build step is required. GitHub Pages cannot discover newly added files automatically, so the manifest entry is required. Deploy the image and manifest together, keeping the exact filename and extension capitalization.

## Run locally

From this folder, start a local static server:

```powershell
py -m http.server 8000
```

Open <http://localhost:8000>. The JSON board list is loaded with `fetch`, so opening `index.html` directly as a file will not work.

## Publish

Push these files to a public GitHub repository and enable GitHub Pages in the repository settings. Supabase handles room state and realtime updates; GitHub Pages serves the front end.
