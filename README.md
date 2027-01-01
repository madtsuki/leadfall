# Leadfall

A third-person stick-figure shooter where lead is your ammo, your guns, your cover and your healing.
Against bots or online: duel, free-for-all (4 to 10 players) and teams (2 to 4 teams of 2 to 5). There is a practice range too.
Teams play to survive rounds, for kills (with or without limited lives), or to hold a point that moves. Guns: pistol, SMG, shotgun and sniper.

```bash
npm install
npm run dev     # http://localhost:5173
npm run server  # match server for online play, on ws://localhost:8787
npm test        # movement, lead economy, full matches, and online play over bad connections
npm run build
```

Press F3 in a match for frame rate, input delay, processor and graphics time, and what is limiting it.

Refresh the page after changing code; hot reload is off so a save never interrupts a match.

## Putting it online

`npm run release` builds the game and packs it as `release/leadfall-web.zip`, with `index.html` at the top. It is all
static files with relative paths, so it works at the top of a site, in a folder, or inside a game portal's frame.

- **itch.io:** upload the zip, tick "This file will be played in the browser", and turn on the fullscreen button.
- **Any static host:** serve the contents of `dist/`.
- **Link previews:** set the final address when building, such as `SITE_URL=https://example.com/leadfall/ npm run build`
  (PowerShell: `$env:SITE_URL='https://example.com/leadfall/'; npm run build`). Without it, shared links have no picture.

### The match server

Sites like itch.io only host files, so online play needs one Node server running somewhere else:
`npm ci`, `npm run build`, `npm run build:server`, then `npm start`. It also serves the game itself from `dist/`.

| Setting           | Where              | What it does                                                                                               |
| ----------------- | ------------------ | ---------------------------------------------------------------------------------------------------------- |
| `VITE_SERVER_URL` | building the game  | Where the match server is, such as `wss://play.example.com`. Needed when the game is hosted somewhere else |
| `PORT`            | running the server | Web port. Most hosts set it themselves                                                                     |
| `UDP_PORT`        | running the server | Turns UDP on, through this one port, which must be open to the internet. Without it, WebSocket only        |
| `UDP_IP`          | running the server | The server's public IP address, if the machine doesn't have it itself. Most cloud machines don't           |
| `MAX_PER_IP`      | running the server | Connections allowed from one address (240). Each player uses six                                           |

A page on `https` can only reach a server on `wss`, and browsers only allow the microphone on `https` or `localhost`.

It needs a mouse and keyboard, and a browser with WebGL 2.

## Layout

| Folder          | Holds                                                                                                                                                          |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/sim/`      | The game itself: seeded, 120 ticks a second, no rendering or browser code. `config.ts` has every number worth tuning, `mapgen.ts` builds maps to fit the lobby |
| `src/ai/`       | Bots. They produce the same `Input` a player does                                                                                                              |
| `src/render/`   | Arena, procedural stick-figure animation, camera, effects. Reads the sim, never changes it                                                                     |
| `src/net/`      | Online play: packing, prediction, lag compensation, the lanes, and speech packets                                                                              |
| `server/`       | The match server: rooms, maps on their own thread, WebSocket and UDP, name filter                                                                              |
| `src/audio.ts`  | Synthesised, positional sound. No audio files                                                                                                                  |
| `data/strings/` | All on-screen text                                                                                                                                             |

## Technical choices

- **Online play:** the server runs `src/sim/` and decides everything. Your own movement and shots show at once and are
  corrected if the server disagrees. Hits are judged by what you saw, up to 300 ms back.
- **Connection:** every match message can be lost without harm. Each player has six WebSockets, so a lost packet only
  holds up one of them, and UDP through WebRTC on top when the server offers it.
- **Proximity chat:** speech goes through the server, which passes it on within 32 m. Players never see each other's
  addresses. The listener's side levels every voice, so nobody can blare. See `src/net/voice.ts`.
- **Determinism:** same seed and inputs replay the same match on one machine. The sim uses ordinary floating-point
  maths, so results are not guaranteed identical across different platforms.

## Rendering

- `src/render/surface.ts` lights the map. Its own shadows are drawn once per map and kept. Only people, guns and lead near you are drawn into a second, small shadow picture each frame. Anything new that moves and should cast a shadow needs `layers.enable(CASTER)`.
- The map is cut into 14 m squares, so what is out of view is skipped. The sky is drawn last.
- Automatic quality lowers the drawn resolution, never the interface, when frames run late.
- Without a graphics card the game switches to simpler materials and a lower resolution, and the menu says how to get the card back.
- You are drawn one step ahead of the simulation, everyone else between their last two steps.

## Health and heat

- Bodies thin to 77% of full width as health drops, and so does the area bullets hit. The head never shrinks. See `THIN` in `src/sim/config.ts`.
- Long SMG bursts heat the barrel and widen the spread. It never locks. See `HEAT`.

## Bots

`src/ai/bot.ts` splits bots in two: `SKILLS` is how well one plays (aim, reaction, and `tech`, how often it crouches mid-fight and slides), and `STYLES` is how it likes to play.

- **Rusher**: shotgun, sprints and slides in, heals late.
- **Marksman**: keeps far away, ducks between shots, saves for a sniper.
- **Builder**: casts walls early and often, heals behind them.
- **Skirmisher**: middle distance, always turning, jumping and sliding.

Each match deals every style before repeating one. `tests/styles.test.ts` plays them against each other and fails if one wins under 30% or over 70%.

Crouching cuts everyone's spread by 30% (`CROUCH_SPREAD`), and the crosshair shows it. Sliding doesn't.

## Stats and direction marks

- `src/sim/stats.ts` holds what is counted. `World.stats` has one record per player for the whole match, filled in where things happen, so online play can trust it. Only the fight counts: shots fired between rounds don't lower accuracy, and overkill isn't damage.
- Your totals live in the browser under `leadfall-stats`. The practice range is left out. A match left early adds to the totals but isn't a match played.
- `src/cues.ts` draws the thin marks at the screen edges (top is ahead, bottom is behind): dark for enemy gunfire within 48 m, orange when a bullet passed close to you, red for whoever hit you.

## Badges and the kill feed

- Each line of the feed shows the killer's current run, the gun, and a mark for a headshot finish.
- Badges are decided in `src/sim/badges.ts` by the sim (online, by the server) and count for one match only.

## Hats, replays and the wheel

- Hats are in Settings, under Hat. They are only for looks, and can be worn facing any of four ways. Seasonal ones show up by date: party (New Year), clover (St. Patrick's Day), bunny (Easter), pumpkin (Halloween) and Santa (December). `src/hats.ts` has the list and dates, `src/render/hats.ts` the shapes.
- When you die, the last few seconds play back over your killer's shoulder until you respawn or press R (it can be changed in Settings). `src/replay.ts` keeps the recording.
- The wheel goes through the guns you own. Running out of lead switches you to the pistol, unless you turn that off in Settings.
- Kills, points or rounds to win, lives, respawn time and the time limit are set under Rules in the menu.
- Tap F for a wall square to where you look. Hold it to aim one, turn it with the wheel, let go to build, or right click to
  cancel. A wall being dug out only stops what is still standing.
- The point scores a second at a time for one team alone on it. Spots come with their turned copies, so over a full round
  no team has the shorter walk (three teams on a square map come close).
- Rival colors in `src/main.ts` are tuned to stand out equally against the map. Measure again after changing one, or the map colors.
