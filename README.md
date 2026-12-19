# Voxel Sandbox

A small 3D voxel sandbox game built with Three.js. Inspired by Minecraft, not affiliated with or endorsed by Mojang/Microsoft.

**Putting it online for other people: see [DEPLOY.md](DEPLOY.md)** (Docker, HTTPS, backups).

## Run it

```bash
cd D:\work\minecraft-clone
npm install
npm start
```

Then open http://localhost:3000 in a modern browser (Chrome/Edge/Firefox).

Click the **Start** button to capture the mouse and start playing.

## Multiplayer

There's an authoritative Node.js server that lets multiple players share one
persistent world - see each other move, and dig/build together in real time.

```bash
cd server
npm install
npm start
```

This starts a WebSocket server on `ws://localhost:8081` (override with the
`PORT` env var, or `--port=`). Back on the start screen, check **"Join a
multiplayer server"**, enter the server address (defaults to
`ws://localhost:8081`) and a name, then click **Start Game**. Playing solo
(the checkbox unchecked) is unaffected and still saves to your browser's
localStorage as before.

### Landing page: accounts + a live server browser

The page you actually land on first is a login/register screen backed by a
small account server (`server/registry.js`), with a live-updating list of
whichever game servers happen to be running (a "Join" button fills in the
address/username above for you) - or you can skip it entirely with **"Play
Solo - No Account"**, which behaves exactly like unchecking the multiplayer
box always did.

To see more than one server in the browser, run the registry plus as many
named game server instances as you want, each in its own terminal:

```bash
cd server
npm install
docker compose up -d   # Postgres - required for accounts, see below
npm run registry                                     # http://localhost:8090
npm run world:alpha                                   # ws://localhost:8083
npm run world:beta                                    # ws://localhost:8082
```

Each `--name`/`--id`/`--port` combination is a fully independent server: its
own connected players, its own world (block edits, arcade leaderboard,
player profiles are all isolated per server, even when they share the same
Postgres database). Add more the same way:
`node index.js --name="My World" --id=myworld --port=8084`. A server that
can't reach the registry (or the registry not running at all) just doesn't
show up in the browser - it's still fully reachable the old way, by typing
its `ws://` address in manually.

Accounts (usernames + scrypt-hashed passwords, no plaintext ever stored) live
in the same Postgres database as everything else, in a `users` table - so
the registry needs Postgres running to register/log in at all; the server
list itself works regardless.

### Database (optional)

The server works with zero setup, persisting block edits to
`server/data/world.json`. If you want a real database instead - sturdier
storage, and (this is the part the file can't do) a survival player's last
position and the Arcade leaderboard actually surviving a server restart or
a reconnect - start a dedicated, fully local Postgres via Docker:

```bash
cd server
npm install        # pulls in the `pg` driver too
docker compose up -d
npm start
```

This Postgres is **completely separate from any other database on this
machine**: its own container (`minecraft-clone-postgres`), own named Docker
volume, own port (`55432`, not the standard `5432`), and its own throwaway
local-dev credentials defined in `server/docker-compose.yml`. Nothing here
reads from or writes to any pre-existing database - it's created fresh the
first time the container starts.

The server auto-detects it: if reachable, you'll see `[db] connected to
Postgres` in the server's log and it's used for everything; if not (Docker
Desktop not running, container not started), you'll see a `[db] Postgres
not reachable` warning and it transparently falls back to the JSON file -
the game works exactly the same either way, the database just makes it
sturdier. `docker compose down` stops it (data stays in the volume);
`docker compose down -v` also wipes the saved data.

## Arcade mode

A separate PvP gun-fight mode, picked on the start screen (not a setting
inside the survival game). It's always multiplayer - selecting it
automatically connects to a server. Everyone who chooses Arcade fights in
one shared arena (built at a fixed location far from the survival world, so
the two never overlap): pistols and rifles, hitscan, server-validated reach
*and* line-of-sight (you can't shoot through the arena's own cover/walls),
a live kill feed and scoreboard, and instant auto-respawn at a random
spawn point with a fresh loadout after each elimination - no round/lobby
system, just a continuous deathmatch. Requires the multiplayer server
below to be running.

## Controls

| Key                | Action                          |
|--------------------|---------------------------------|
| `W A S D`          | Move                            |
| `Mouse`            | Look around                     |
| `Space`            | Jump (or fly up when flying)    |
| `Shift`            | Sprint                          |
| `Control`          | Fly down (when flying)          |
| `1` - `9`          | Select block from hotbar        |
| `Left click`       | Break block (attack a mob/player, or fire your gun in Arcade) |
| `Right click`      | Place block                     |
| `R`                | Toggle fly mode                 |
| `F`                | Toggle fog                      |
| `[` / `]`          | Decrease / increase mouse sensitivity (also adjustable via a slider on the start screen) |
| `Esc`              | Release pointer                 |

## Features

- Procedural terrain (FBM + ridged noise, seed `1337`), with 3D-noise carved underground caves
- Biomes: ocean, beach, plains, forest, desert, mountains, snow, and taiga, each with biome-tinted grass/leaves
- Trees, cacti, flowers, and tall grass placed by biome
- Chunk-based world (16x16x48), with per-face culling, baked ambient occlusion, and a day/night-lit terrain material
- Wandering mobs (pigs, cows, sheep, chickens, and an "Emberfox"), plus a hostile "Wraith" that spawns at night, chases, and attacks
- Combat: melee attack (left-click a mob, or another player in multiplayer - PvP), mob health/death/knockback/loot drops, player damage/knockback, and a death/respawn screen naming what killed you
- Weapons: craft wooden/stone/iron/diamond swords (3x3 crafting table) for more damage than bare hands - previously every attack dealt the same flat damage no matter what was in your hand
- Furnace/smelting: craft a furnace (8 cobblestone), then smelt iron/gold ore into ingots or sand into glass over a fuel-burning fire (coal/wood/planks), tracked with a live burn-flame and smelt-progress bar
- Armor: craft leather/iron/diamond armor (3x3 crafting table) and shift-click to equip it for a flat percentage reduction on incoming combat damage (15/30/45%) - fall, drown, and void damage bypass armor
- **Arcade mode**: a separate multiplayer-only PvP gun-fight mode (see below) with pistols/rifles, a built arena, kill feed, scoreboard, and auto-respawn - picked on the start screen, distinct from the survival game
- Water rendering with Phong lighting/specular highlights, transparency, ice caps on cold-climate oceans
- A gradient sky dome (custom shader, height + sun-glow based) synced to the day/night cycle, in place of a flat background color
- Detailed 32x32 procedural block textures (up from 16x16) with per-block wood grain, brick/cobble mortar lines, and a directional bevel on every sub-unit so surfaces read as bumpy rather than flat-painted; terrain uses a subtle Phong specular sheen instead of matte Lambert shading
- Post-processing: ACES filmic tone mapping + bloom, so the sun (and only genuinely bright things) actually glows/flares instead of being a flat-colored disc; softer, wispier cloud silhouettes (feathered alpha texture) instead of hard-edged rectangles
- Basic physics: sand/gravel fall when unsupported (chain-reacts if something was stacked on top); fire (craft Flint and Steel from an Iron Ingot + Coal, then right-click a flammable block) spreads across wood/planks/leaves/tall grass, burns out after a random lifespan, is extinguished by adjacent water, and damages the player on contact (reduced by armor); water floods into dug-out spaces and flows down cliffs/shafts with a limited spread radius, matching vanilla's fixed source range rather than a full per-cell fluid simulation
- Villagers: one per house (Farmer/Armorer/Merchant, colored robe+hat per profession), spawned into each village and exempted from the usual wildlife despawn-by-distance so they stick around. Right-click one to trade fixed item-for-item barters (no currency item exists here). Attacking a villager lowers a global reputation counter; below a threshold, villagers refuse to trade until it recovers
- Bump-mapped terrain: every block texture's own grain/bevel/mortar detail (already painted into the color atlas) is reused as a heightmap, so surfaces catch light and shadow like they have real bumps instead of being flat-shaded - the same "no new geometry" trick real Minecraft shader packs use
- A dense grass-blade overlay near the player (out to ~14 blocks, invisible past that) - thin cross-billboard blades scattered over grass so it reads as an actual hairy grass field up close instead of a flat green top face
- Wind sway: leaves, tall grass, flowers, and the grass-blade overlay all gently sway (phase-offset per block/instance so a whole field doesn't move in lockstep) instead of holding perfectly still
- Mob leg animation now scales with actual movement speed (previously a fixed wall-clock rate regardless of speed) - a fleeing/chasing mob's legs cycle visibly faster than one ambling around, and stop when it's stationary
- Block place/break with hotbar selection and break-progress overlay
- Player physics: gravity, jumping, collision, sprint, head bob
- Day/night cycle with sun/moon, stars, and drifting clouds
- Fly mode (toggle with `R`)
- Fog draw-distance (toggle with `F`)
- A hand-built Taj Mahal landmark near spawn, plus several procedurally-sited villages (log-framed houses with pitched roofs, a central well, gravel paths) scattered around it
- Crafting (2x2/3x3 grids), tools, item drops with pickup/magnet physics, and hunger/health/oxygen survival stats
- World and player state saved to localStorage (solo) or a shared server (multiplayer, see below)
- Real-time multiplayer: shared world, synced block edits, other players rendered as avatars, a single server-simulated (and server-authoritative for combat/health) animal population every player sees in the same place, and a shared day/night clock; player position and Arcade kill/death stats persist across reconnects when the optional Postgres database (below) is running

## Project Structure

```
minecraft-clone/
  index.html        # Entry point + HUD
  style.css         # UI styling
  package.json      # Serves the static files via `npx serve`
  src/
    main.js         # Game loop, input, UI, chunk streaming
    world.js        # Chunk data, terrain generation, mesh building
    player.js       # Player physics, camera, raycasting for block targeting
    blocks.js       # Block type registry
    rng.js          # Seeded RNG + value noise + FBM
    inventory.js    # Hotbar, storage, crafting recipes
    items.js        # Item drop entities (pickup/magnet physics)
    mobs.js         # Wandering animals
    net.js          # Multiplayer WebSocket client
    remotePlayer.js # Other players' avatars
    storage.js      # Solo-mode localStorage persistence
    landing.js      # Landing page: login/register + live server browser (talks to server/registry.js)
  server/
    index.js            # Authoritative multiplayer server (WebSocket) - one instance per running world, see --name/--id/--port
    registry.js          # Accounts (register/login) + live server directory the landing page's browser reads
    persistence.js      # Server-side world save/load (Postgres, or JSON diff log fallback)
    db.js               # Optional Postgres persistence (world edits, arcade leaderboard, player profiles, user accounts)
    docker-compose.yml  # Fully separate local Postgres for the above - see "Database (optional)"
```

## Limitations

Not a full Minecraft clone: no redstone/circuits/automation (nothing you
build can "do" anything on its own), no enchanting, no nether/end, and
survival-mode PvP has no opt-out toggle (it's always on in multiplayer,
like a vanilla server with PvP enabled). No structural collapse either -
like vanilla Minecraft itself, floating blocks are fine; only sand/gravel
respond to gravity. The fire/fluid/falling-block physics and villagers (see
Features) are client-side only, same as villages/Taj Mahal - not mirrored
to the multiplayer server, so a burning building, a flood, or a villager's
exact position looks slightly different per player in multiplayer rather
than being server-authoritative. Villager trading is flat item-for-item
barter (no currency item, no per-use price escalation like vanilla's
emeralds), reputation is a single global counter rather than per-village,
and villagers don't have beds/jobs-site blocks/breeding - they just stand
near their house and trade. Content (blocks, tools, recipes) is a fixed
list baked into the code, not something a player can invent at runtime.
Arcade mode is a continuous respawning deathmatch, not a
battle-royale - no rounds, no last-player-standing win condition, no
shrinking safe zone, no loot spawns/pickups (guns are granted directly);
the arena is also flat (no ramps/multi-level platforms yet).

Accounts are real (scrypt-hashed passwords, never plaintext) but dev-scale:
sessions are an in-memory token on the registry process, not a database
table or JWT, so they reset if the registry restarts (you'd just log in
again - nothing else is lost); there's no email/password-reset, no "forgot
password", and no rate-limiting on login attempts. The server browser only
ever shows servers that are actually running and heartbeating right now -
there's no way to list a server that's offline, and nothing stops someone
from connecting to a game server directly by address without ever touching
an account (multiplayer usernames were never authenticated before this and
still aren't enforced at the WebSocket layer - the account system gates the
*landing page's* flow, not the protocol itself).

## License

MIT for the code in this folder. No Minecraft assets, textures, or sounds are used.
