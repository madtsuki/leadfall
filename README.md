# Leadfall

A third-person stick-figure shooter where lead is your ammo, your guns, your cover and your healing.
Against bots or online: duel, free-for-all (4 to 10 players) and teams (2 to 4 teams of 2 to 5). There is a practice range too, and a two-minute guided
first run on it. Plays with mouse and keyboard or a controller.
Teams play to survive rounds, for kills (with or without limited lives), to hold a point that moves, to take and keep several points at once (domination), or to capture each other's flags. Guns: pistol, SMG, shotgun and sniper.

```bash
pnpm install
pnpm run dev     # http://localhost:5173
pnpm run server  # match server for online play, on ws://localhost:8787
pnpm test        # movement, lead economy, full matches, and online play over bad connections
pnpm run build
pnpm run simulate ffa crucible normal  # bot matches without a screen, and how they played
```

Press F3 for the frame rate on one line, again for input delay, processor and graphics time and what is
limiting it, and once more to hide it.

Refresh the page after changing code; hot reload is off so a save never interrupts a match.

## Putting it online

`pnpm run release` builds the game and packs it as `release/leadfall-web.zip`, with `index.html` at the top. It is all
static files with relative paths, so it works at the top of a site, in a folder, or inside a game portal's frame.

- **itch.io:** upload the zip, tick "This file will be played in the browser", and turn on the fullscreen button.
- **Any static host:** serve the contents of `dist/`.
- **Link previews:** set the final address when building, such as `SITE_URL=https://example.com/leadfall/ pnpm run build`
  (PowerShell: `$env:SITE_URL='https://example.com/leadfall/'; pnpm run build`). Without it, shared links have no picture.

### Releases

Releases use [changesets](https://github.com/changesets/changesets) ([.changeset/README.md](.changeset/README.md)):

1. Every change a player would notice adds a changeset: `pnpm run changeset`. Pull requests are checked for one.
2. On main, the `version` workflow keeps a **Release** pull request open that bumps `package.json` and writes
   `CHANGELOG.md`.
3. Merging it tags `vX.Y.Z`, and the `release` workflow builds the game, checks that it serves, and creates the GitHub
   release with `leadfall-web.zip`.

Set the repository variables `VITE_SERVER_URL` and `SITE_URL` to build them into the released zip. Starting the
`release` workflow by hand on a branch only builds and tests. Uploading to itch.io and deploying the match server are
separate steps.

### The match server

Sites like itch.io only host files, so online play needs one Node server running somewhere else:
`pnpm install --frozen-lockfile`, `pnpm run build`, `pnpm run build:server`, then `pnpm start`. It also serves the game
itself from `dist/`.

All of its settings are environment variables, read and checked once in `server/config.ts`. Each is optional. One that
makes no sense stops the server from starting, and the log names every such setting. On your own machine, copy
`.env.example` to `.env` for `pnpm run server`; `pnpm start` only reads the real environment.

| Setting            | Where              | What it does                                                                                               |
| ------------------ | ------------------ | ---------------------------------------------------------------------------------------------------------- |
| `VITE_SERVER_URL`  | building the game  | Where the match server is, such as `wss://play.example.com`. Needed when the game is hosted somewhere else |
| `PORT`             | running the server | Web port (8787). Most hosts set it themselves                                                              |
| `STATIC`           | running the server | Folder with the built game (`dist`)                                                                        |
| `LOG_LEVEL`        | running the server | The least that is logged: `debug`, `info`, `warn` or `error` (`info`)                                      |
| `UDP_PORT`         | running the server | Turns UDP on, through this one port, which must be open to the internet. Without it, WebSocket only        |
| `UDP_IP`           | running the server | The server's public IP address, if the machine doesn't have it itself. Most cloud machines don't           |
| `MAX_PER_IP`       | running the server | Connections allowed from one address (240). Each player uses six                                           |
| `MAX_ROOMS`        | running the server | Rooms at once (500)                                                                                        |
| `MAX_ROOMS_PER_IP` | running the server | Rooms one address may open (8)                                                                             |
| `MATCH_THREADS`    | running the server | Threads that play the matches. One fewer than the processor has, up to 8 (2 on Windows)                    |
| `TRUST_PROXY`      | running the server | Whether to take a player's address from the proxy in front: `1` always, `0` never. Worked out if left out  |
| `ALLOWED_ORIGINS`  | running the server | Sites whose pages may connect, separated by commas. Any, if left out                                       |
| `DRAIN_SECONDS`    | running the server | How long matches get to finish when the server is told to stop (600, or just inside what Railway allows)   |

A page on `https` can only reach a server on `wss`, and browsers only allow the microphone on `https` or `localhost`.

`/health` says how many rooms, players and matches there are and how busy the match threads are. When they are full, new
matches are refused and running ones stay smooth.

Told to stop (`SIGTERM`), the server takes no new matches, tells everyone, and lets running ones finish. The host has to
wait for that: on Railway set
`RAILWAY_DEPLOYMENT_DRAINING_SECONDS`, and the server finishes just inside it.

The log goes to standard output, one line of JSON for each event with `time`, `level`, `message` and details, for the host
to collect. `debug` adds each match and every refused connection.

Rooms and matches live in the memory of one server, and nothing is kept on disk. Two servers don't know each other's
rooms, so grow with `MATCH_THREADS` and a bigger machine, not with more copies behind one address.

Crashes in a player's browser are sent to `/report` and written to the server's log: the error and the browser, no names.
With Sentry on, they go there instead.

### Sentry

Off until it is given a DSN, one for the page and one for the server. They can be the same project or two.

| Setting                                             | Where              | What it does                                                                                       |
| --------------------------------------------------- | ------------------ | -------------------------------------------------------------------------------------------------- |
| `VITE_SENTRY_DSN`                                   | building the game  | Turns it on in the page, and brings up the Feedback button                                         |
| `SENTRY_DSN`                                        | running the server | Turns it on in the server                                                                          |
| `VITE_SENTRY_ENVIRONMENT`, `SENTRY_ENVIRONMENT`     | both               | `production`, or on Railway the server uses the environment's name                                 |
| `SENTRY_RELEASE`                                    | both               | Names the version. On Railway it is the commit                                                     |
| `VITE_SENTRY_TRACES`, `SENTRY_TRACES`               | both               | Share that is timed, 0 to 1 (1)                                                                    |
| `VITE_SENTRY_PROFILES`, `SENTRY_PROFILES`           | both               | Share of visits (0.25) and of servers (1) that are profiled                                        |
| `SENTRY_AUTH_TOKEN`, `SENTRY_ORG`, `SENTRY_PROJECT` | building the game  | Uploads source maps, so crashes show our code instead of the packed one. The maps are never served |

- **Spans:** the server makes them with OpenTelemetry, which Sentry picks up. In the page Sentry makes them itself, and
  connecting to a match is one trace across both. `server/telemetry.ts` and `src/telemetry.ts` hold all of it.
- **Metrics:** players, rooms, matches and load on the server; frame, processor and graphics times and ping in the page,
  every 30 s of play.
- **Profiles:** in the page only in Chrome and Edge, and only from a server that sends `Document-Policy: js-profiling`, as
  this one does and itch.io doesn't. On the server, 10 s of each minute somebody is on, and only the main thread: Sentry
  can't profile the threads that play matches. They need a pay-as-you-go budget in Sentry: without one it turns them
  away, and the rest still works.
- **Feedback:** the button in the corner of every menu. What is written goes to Sentry's User Feedback with the kind of
  match and how the game was running. An email address is optional. What Sentry takes
  for spam goes to the Spam folder there, without an alert.
- **Left out:** IP addresses, names, room codes and chat. Sentry itself adds the rough place (city) a message came from.

It needs a mouse and keyboard or a controller, and a browser with WebGL 2.

## Layout

| Folder          | Holds                                                                                                                                                                                                  |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `src/sim/`      | The game itself: seeded, 120 ticks a second, no rendering or browser code. `config.ts` has every number worth tuning, `maps.ts` holds the hand-made maps, `mapgen.ts` builds new ones to fit the lobby |
| `src/ai/`       | Bots. They produce the same `Input` a player does                                                                                                                                                      |
| `src/render/`   | Arena, procedural stick-figure animation, camera, effects. Reads the sim, never changes it                                                                                                             |
| `src/net/`      | Online play: packing, prediction, lag compensation, the lanes, and speech packets                                                                                                                      |
| `server/`       | The match server: rooms, maps and matches on their own threads, WebSocket and UDP, name filter                                                                                                         |
| `src/audio.ts`  | Synthesised, positional sound. No audio files                                                                                                                                                          |
| `data/strings/` | All on-screen text                                                                                                                                                                                     |

## Technical choices

- **Online play:** the server runs `src/sim/` and decides everything. Your own movement and shots show at once and are
  corrected if the server disagrees. Hits are judged by what you saw, up to 300 ms back.
- **Connection:** every match message can be lost without harm. Each player has six WebSockets, so a lost packet only
  holds up one of them, and UDP through WebRTC on top when the server offers it.
- **Voice chat:** speech goes through the server. In a fight it is passed on within 32 m, and between the two sides of a
  kill for 10 s wherever they are. In the lobby, between rounds and after the match everyone in the room hears everyone.
  Players never see each other's addresses. The listener's side levels every voice, so nobody can blare. See `src/net/voice.ts`.
- **Quick match:** you tick the games you would play, all of them at first, and land in the fullest public match of
  those, or a new one with bots. After each match the room goes on to another game that everyone in it ticked, or moves
  into a fuller room if all of them fit there. Every public game but the duel has 8 places, so nobody is dropped.
- **Special rules:** one public match in three (`TWIST_EVERY`) is rolled the fog of war or nightfall, never both. Each can
  be unticked under the games. Nobody is put in a match with a rule they unticked, and a roll that somebody in the room
  turned down becomes a plain match. In a party the leader's ticks count.
- **Parties:** a party has a code and a room of its own, which it keeps while it is out in a public match. Up to 4 go in
  together, always on the same side, and only the leader takes them in or back. Whoever joins later follows as soon as
  there is a place. Bigger parties can play private matches. `tests/party.test.ts` holds the rules.
- **Text chat:** Enter opens it in online matches, Enter again sends and closes, Esc drops what was typed. Lines go to the
  whole room through the server, which stars out offensive words and stops floods. Muting someone hides what they write
  too. See `src/chat.ts`.
- **Determinism:** same seed and inputs replay the same match on one machine. The sim uses ordinary floating-point
  maths, so results are not guaranteed identical across different platforms.

- **Out of sight:** the server doesn't send where somebody is while walls hide them and they can't be heard, so a changed
  game can't show them either. Spread is the one thing both sides know in advance: keeping it secret cost a quarter of
  the hits their immediate mark.

## Maps

| Map        | For                                   | Shape                                                          |
| ---------- | ------------------------------------- | -------------------------------------------------------------- |
| Foundry    | Duel, practice                        | High middle with a walled-off passage, a ledge on each side    |
| Anvil      | Duel                                  | Small and flat in the middle, a ledge on each side             |
| Crucible   | Free-for-all, up to 6                 | Raised middle with stairs on all sides, lookout in each corner |
| Smelter    | Free-for-all, 8 and 10                | Open hub inside four halls, yards in the corners               |
| Causeway   | Two teams, up to 3 each               | A bridge to fight over or run under                            |
| Railyard   | Two teams of 4 or 5                   | Rows of wagons that make lanes                                 |
| Quarry     | Three or four teams, up to 12 players | A walled start on each side around a stepped middle            |
| Sluice     | Flags, 2 teams, up to 3 each          | Two channels split by a wall, each under a ledge               |
| Drydock    | Flags, 2 teams, 4 or 5 each           | A hull across the middle, flags up on decks                    |
| Trivet     | Flags, 3 teams, up to 3 each          | A hexagon with a deck between every two stands                 |
| Trefoil    | Flags, 3 teams, 4 or 5 each           | A bigger hexagon round a six-sided tower                       |
| Bastion    | Flags, 4 teams, up to 3 each          | A walled stand in every corner                                 |
| Citadel    | Flags, 4 teams, 4 or 5 each           | A keep in the middle, flags on decks by each wall              |
| Breakfloor | Any size                              | A floor of blocks that break, split by a steel wall            |

**Breakfloor** is always played in rounds with one life each. The ground is five layers of blocks over a pool of melt. Shot
blocks break and drop lead, and digging under the steel wall is the only way to the other side. Free-for-all and games of
three or four teams get two crossed walls. After 75 seconds the edges start to fall away. See `TILE` and `CRUMBLE` in
`src/sim/config.ts`.

**Breakable patches** are the orange pieces in the middle of Foundry: a thin wall at each end of a passage, and two
pieces of its roof. They drop lead and are back each round. Any map can have them: list them in the arena's `tiles` and
leave out `melt`. Mark a thin wall `plug` and bots will shoot their way through it.

Everything else, and the Random choice, gets a generated map. `tests/maps.test.ts` checks that each is symmetric, open
enough, and that every start and pile of lead can be walked to.

`pnpm run simulate` is how the numbers were tuned. `--set=WEAPONS.sniper.forge=90` tries a change without editing,
`--fog` plays them in the fog of war, `--nightfall` into the night and `--alloys` with alloys,
`--save=a.json` and `--with=a.json` compare two runs. It shows how bots play, which isn't always how people do.

## Rendering

- `src/render/surface.ts` lights the map. Its own shadows are drawn once per map and kept. Only people, guns and lead near you are drawn into a second, small shadow picture each frame. Anything new that moves and should cast a shadow needs `layers.enable(CASTER)`.
- The map is cut into 14 m squares, so what is out of view is skipped. The sky is drawn last.
- Automatic quality lowers the drawn resolution, never the interface, when frames run late.
- Without a graphics card the game switches to simpler materials and a lower resolution, and the menu says how to get the card back.
- You are drawn one step ahead of the simulation, everyone else between their last two steps.

## Health, heat and melee

- Bodies thin to 77% of full width as health drops, and so does the area bullets hit. The head never shrinks. See `THIN` in `src/sim/config.ts`.
- G (or the right stick pressed in) hits with the gun in hand: no lead, 30 damage, 2.2 m, and a blow that lands from arm's length carries you in. It waits a moment after a shot, and the gun waits after it, so the two never land as one. See `MELEE`.
- Long SMG bursts heat the barrel and widen the spread. It never locks. See `HEAT`.

## Fog of war

A rule for any match, off by default. Public matches sometimes have it. You are only shown who you, or a teammate, could really see: within 20 m (`FOG` in
`src/sim/config.ts`), with a clear line from the eyes of the body, not of the camera behind it. So looking round a corner
without stepping out shows the place, never who is there. Firing gives you away from any distance to whoever has a clear
line, and a sniper's scope sees twice as far. Footsteps, gunfire and the marks for them still come through.

- `World.spotted` decides, bots go by the same distances, and online the server doesn't send who is too far off.
- `src/render/mist.ts` draws it: fog through the whole place, thin round you and solid past where you can see. It is
  added up at half size and laid over the finished picture. People you are shown stand out from it. Ground behind cover
  is only a little duller, found with a picture of distances all round from the eye, as a lamp there would for shadows.
- Lead, cast walls and broken floor still show in the fog. Replays have the
  fog the killer was looking through, and only whoever they could see.

## Nightfall

A rule for any match, off by default. Public matches sometimes have it. The sun goes down as the match gets on, by the clock or the score, whichever is
further, and by rounds where there are rounds. By day you see all of a map, by night 18 m, or twice that down a sniper's
scope (`NIGHT` in `src/sim/config.ts`). Firing gives you away from any distance. So does standing by a pile of lead or a
wall cast in the last 8 seconds, as both give light.

- `World.hour` is worked out from the score and the clock, so it is the same for everyone online and nothing is sent for
  it. `World.reaches` decides who can be seen, for people, bots and the server alike. It goes with the fog of war, and
  then whichever is nearer counts.
- `src/render/hour.ts` has the light and the air for each hour. The map's kept shadows are drawn again each time the sun
  has moved 0.15 degrees.
- Once it is dark the interface and everyone's colors turn to those of the dark theme, and bodies get a little light of
  their own, so nobody is lost in a shadow.

## Alloys

A rule for any match, off by default. Damage, kills, badges, holding the point and flags earn ore, and ore buys alloys
that last the match. There are six with three tiers each, and only one can be taken to the top. Each has a catch.

| Alloy       | Tiers                                                                   | Catch                                              |
| ----------- | ----------------------------------------------------------------------- | -------------------------------------------------- |
| Quicksilver | faster; slides and climbs sooner; a burst of speed after a kill         | loud steps                                         |
| Glass       | silent steps; see-through while slow or aiming; nearly gone while still | headshots hurt more, and nothing hides it up close |
| Lodestone   | pulls in lead; damage gives lead; and health                            | nothing from a shield                              |
| Plate       | heals on into a shield; a bigger one; a helmet for one headshot         | heavy, and melee breaks it twice as fast           |
| Furnace     | guns cool sooner; shoot faster; free shots after a kill                 | shots show for longer in fog and dark              |
| Mason       | cheap walls and fast digging; stronger walls; shoots through its own    | walls are worth digging out                        |

- T opens the panel and the number keys choose. On a controller hold the D-pad up. While you are out or waiting for a
  round it is at once, in a fight it takes both hands for 1.6 seconds and can be broken off for nothing.
- Every number is in `src/sim/alloys.ts`. Somebody's tiers are one plain number, two bits for each alloy.
- Beating someone with more alloys pays extra, so whoever is behind catches up.
- What kills pay goes by how many the match leads to (`killPay`, from the mode, teams, score to win, lives and time), and
  ore comes slower the more somebody has had (`taper`), so nobody ever buys everything. The average player ends with
  30 to 45% of it in any mode: see `tree` in `pnpm run simulate --alloys`.
- Everyone can see what others wear: on the body (`src/render/kit.ts`), by their name, on the scoreboard and in replays.
- Online, whoever is too far gone to see is not sent, as with fog. Only the server hands out ore and alloys.
- On the practice range everything is free, and pressing a full one takes it off.

## Themes

Light, dark or whatever the device is set to, in Settings under Picture. It is only looks: `src/render/palette.ts` has
both sets of colors for the map and the people, and the top of `src/style.css` those for the page. Dark is a dim map with
light people on it, so everyone is as easy to see as by day. Use the variables there, never a plain color, for anything
new, unless it lies on something that is the same in both.

## Bots

`src/ai/bot.ts` splits bots in two: `SKILLS` is how well one plays (aim, reaction, and `tech`, how often it crouches mid-fight and slides, and how well it times a blow: `jab` and `gauge`), and `STYLES` is how it likes to play.

- **Rusher**: mostly shotgun, sprints and slides in, heals late.
- **Marksman**: keeps far away, ducks between shots, saves for a sniper.
- **Builder**: casts walls early and often, heals behind them.
- **Skirmisher**: middle distance, always turning, jumping and sliding.

Running somewhere, a bot only backs away from whoever hit it or was just in view. At any other noise it looks round as
far as it can and runs on. With a flag and badly hurt it heals only somewhere sheltered, or keeps going.

Any of them hits out at someone within arm's reach, unless a loaded shotgun is in hand.

Each match deals every style before repeating one. `tests/styles.test.ts` plays them against each other and fails if one wins under 30% or over 70%.

Two more numbers decide how they think: `wits` in `SKILLS` is how much of the following a bot makes use of, and `patient` in
`STYLES` is whether it would rather wait or go in.

- **What they know** (`src/ai/intel.ts`): only what somebody on their side saw or heard, and that goes stale. Gunfire and
  running are heard roughly, teammates hear of it 0.6 s later, and nobody is ever told where an unseen enemy is. With no
  news they search where nobody has looked. Each side also studies its enemies over a match: who comes after people, from
  how far they fight, and where they tend to be.
- **The map** (`src/ai/ground.ts`): places to stand on any map, generated ones too, and what can be seen from each. Bots use it to
  find better ground in a fight, somewhere to wait, and ways round that keep out of sight. Nothing is set up per map.
- **Plans** (`Play` in `bot.ts`): with an enemy out of sight, go in, go round, or wait where they will come from, by health,
  numbers, style and what the enemy tends to do. They keep to a plan for some seconds.
- **The side** (`src/ai/squad.ts`): shares out jobs once a second, and keeps them where they are unless somebody is much
  better placed. People are never given any, but what they are already doing isn't given to a bot as well.
  - Flags: take, guard when somebody is coming, escort the carrier, chase a thief (some ahead of them), fetch a dropped flag.
  - The point: everybody on it, then some early to the next.
  - Domination: one at a time, whoever is best placed for a point gets it. Those to be taken or saved come before quiet ones.
  - Team fights: some press, some go round, some anchor, and more hold back when ahead on score.

To see whether a change makes them better, play it against the old bots, not itself, and over a hundred matches: thirty can be
off by nearly 20 points either way.

On Breakfloor bots also choose a plan (`Scheme`): guard their side, flank under the wall, come up beneath you, drop you
through your own roof, or wait where you're about to surface. They keep to it, and bend it as they hear more. Below ground the harder ones also aim steadier (`keen`). They hear digging, and teammates plan together and pass on
what they hear. `src/ai/habits.ts` learns over a match where each player crosses and whether they wait or attack, and bots
plan around it. Harder bots make more of it, and it starts afresh each match.

Crouching cuts everyone's spread by 30% (`CROUCH_SPREAD`), and the crosshair shows it. Sliding doesn't.

## Stats and direction marks

- `src/sim/stats.ts` holds what is counted. `World.stats` has one record per player for the whole match, filled in where things happen, so online play can trust it. Only the fight counts: shots fired between rounds don't lower accuracy, and overkill isn't damage.
- Your totals live in the browser under `leadfall-stats`. The practice range is left out. A match left early adds to the totals but isn't a match played.
- `src/cues.ts` draws the thin marks at the screen edges (top is ahead, bottom is behind): dark for enemy gunfire within 48 m, orange when a bullet passed close to you, red for whoever hit you.

## Badges and the kill feed

- Each line of the feed shows the killer's current run, the gun, and a mark for a headshot finish.
- Badges are decided in `src/sim/badges.ts` by the sim (online, by the server) and count for one match only.

## Hats, emotes, replays and the wheel

- Hats are in Settings, under Hat. They are only for looks, and can be worn facing any of four ways. Seasonal ones show up by date: party (New Year), clover (St. Patrick's Day), bunny (Easter), pumpkin (Halloween) and Santa (December). `src/hats.ts` has the list and dates, `src/render/hats.ts` the shapes.
- Hold B (or d-pad down) and point to pick an emote. Tap it to repeat the last one. Moving, shooting or getting hit ends it. `src/sim/emotes.ts` has the list, `src/render/dances.ts` the moves. Twerking and push-ups lower the body that bullets hit.
- When you die, the last few seconds play back over your killer's shoulder until you respawn or press R (it can be changed in Settings). `src/replay.ts` keeps the recording.
- After every match comes the play of the game, then the results, where everyone's own best moment can be played back.
  `src/sim/plays.ts` scores what each player does (kills, headshots, badges, damage, flags, points, winning while
  outnumbered) and keeps their best 7 seconds; `WORTH` says what counts for how much. `src/net/reel.ts` keeps the last
  seconds of poses and cuts the clips from them. Online the server does this, as no one else has seen everybody. It sends
  the play of the game about a second after the match ends, and only makes any other when somebody asks for it. Recording takes
  a little over 1% of the time a match step does, and a clip is 8 to 16 kB.
- The Recap tab of the match stats gives everyone a title with its reason, people before bots and nobody the same one, and
  says whether people got better or worse as the match went on. `src/sim/recap.ts` has the rules. It compares damage,
  flags and points against damage taken and deaths, first half against second.
- Replays show names over the heads of everyone the camera can see, never through walls.
- Out for the round, you watch a teammate, or anyone still in it once your whole team is out. Fire goes to the next player and
  aim to the one before, and so do the keys that change guns. See `src/render/onlooker.ts`.
- On a controller, hold both sticks in to melt the gun in hand.
- Z (or heal and dig held together on a controller) dumps lead at your feet, for a teammate or to shed weight. Settings,
  under Keys, sets how much: 10 to 100% of what you carry. 10 to 15% of what you dump is gone for good, and you can't take
  the rest back until you have stepped away from it. See `dump` in `src/sim/world.ts`.
- The wheel goes through the guns you own. Running out of lead switches you to the pistol, unless you turn that off in Settings.
- Short of lead, the game says what was short and by how much, under the crosshair and on the gun's slot. The last shots in a gun tick higher as it runs dry.
- The menu asks for a game, then its size, map, bots and rules, each deciding what the next one offers. `src/games.ts` says which
  maps and rules go with which game. Behind it bots play a match of whatever is picked, and a random map shown there is the
  one Play starts.
- Rules that go on top of any game (fog, nightfall, alloys) are listed once, as `EXTRAS` in `src/settings.ts`. The menu, the
  banner at the start and feedback all read that list, and `tests/games.test.ts` checks that each has its texts.
- Kills, points or rounds to win, lives, respawn time and the time limit are set under Rules in the menu.
- Tap F for a wall square to where you look. Hold it to aim one, turn it with the wheel, let go to build, or right click to
  cancel. A wall being dug out only stops what is still standing.
- The point scores a second at a time for one team alone on it. With three or four teams it goes to whoever has the most
  people on it, because somebody else nearly always is. Spots come with their turned copies, so over a full round
  no team has the shorter walk (three teams on a square map come close).
- Domination: a point is taken by a team alone on it for 6 s, faster with more of them, and stays theirs after they
  leave. Each scores one a second for whoever holds it. There are three with two teams and five with more: one in the
  middle, and a place with its turned copies that can't be shot at from the others. See `src/sim/posts.ts`, `stepPosts`
  in `src/sim/world.ts`, and `POST` in `src/sim/config.ts`.
- Flags: touch another team's to take it, and bring it to your own stand while yours is on it to score. Your own, lying
  where somebody fell, goes back when one of you touches it or after 20 s. Everyone is always told where every flag is,
  whoever is carrying it, so nobody can sit in a corner with one.
- Flag maps are in `src/sim/maps.ts`, a small and a big one for each number of teams: Sluice and Drydock (2), Trivet and
  Trefoil (3), Bastion and Citadel (4). The ones for three teams are hexagons, so every team has the same walk. Maps
  made on the spot get stands from `standsOf` in `src/sim/world.ts`.
- Rival colors in `src/render/palette.ts`, one set for each theme, are tuned to stand out equally against the map. Measure again after changing one, or the map colors.
