# How to play with a friend

FIFOS puts two friends in a private football match. One computer runs the
game server. Both players need a browser and keyboard. WebGL 2 enables
the 3D stadium. If the browser cannot start WebGL 2, the game automatically
switches to an overhead pitch with numbered players. The same room,
keyboard controls, score and radar work in either view.

## 1. Host the game

Install Node.js 22 with npm on the host. Extract **FIFOS.zip**. Open a
terminal in the extracted **FIFOS** folder containing `package.json`.
Install once with internet access to the npm registry.

```sh
npm ci --omit=dev
```

**One computer** · For a local check, run the following command and open
[http://127.0.0.1:8080/](http://127.0.0.1:8080/) in two independent
browser profiles, such as a regular window and a private window.

```sh
npm start
```

**Two computers on one trusted LAN** · Use the host's Wi-Fi or Ethernet
IPv4 address from network settings. Replace `192.168.1.23` below with
that address. Stop a previous server with Ctrl+C. Run one of these commands.

On macOS or Linux

```sh
HOST=192.168.1.23 PORT=8080 npm start
```

On Windows PowerShell

```powershell
$env:HOST = "192.168.1.23"
$env:PORT = "8080"
npm start
```

Allow incoming TCP on port 8080 from the guest on the private network.
Keep the firewall enabled. Both players open the host URL, for example
`http://192.168.1.23:8080/`. On the guest, `localhost` and `127.0.0.1`
point back to the guest. If the page times out, check the address in the
server terminal and whether guest Wi-Fi isolates devices. Use a fresh
terminal to restore the defaults after setting PowerShell variables.

## 2. Create and join

**Start with Automatic.** Before kickoff, check **Settings → Graphics
quality**. If controls feel delayed, switch to **Overhead · 2D**.
Forcing **High · 3D** on a software renderer can cause long pauses and
missed key releases, even after the game lowers graphics quality.

1. **Host** · Keep the terminal running. Open the game URL, click **Create
   Room**, enter a nickname and click **Create Room** again.
2. **Host** · Read the six characters under **Room code** at the top of
   the waiting screen. Share the reachable URL and code privately.
   **Copy Invite Link**, when available, uses the address you opened.
   If your browser blocks clipboard access on a LAN, send the host URL
   and type the code by hand.
3. **Guest** · Open that URL. No installation or terminal is needed.
   Select **Join Room**, enter your nickname and the code, then click
   **Join Room**. An invite ending in `?room=…` fills in the code.
4. **Both** · Pick different clubs under **Your club**. The creator
   can change match settings before each player clicks **Ready**.
   After a settings or team change, check **Ready** again. Wait for both
   players to load. At kickoff, the team on the ball can tap J to pass.

One `npm start` serves the browser files and runs the authoritative match
server. Open the URL through that server. Opening a file from disk or
running a static web server omits the match connection. Rooms live in
memory and disappear when the server stops. A disconnected seat has a
45-second grace period. If a code has expired, create a fresh room.

## Controls

During a match, choose **Menu** to see **Controls**, open **Settings** or
leave the match. Online play continues while you have a menu open.
To pause, both players choose **Menu → Pause vote**. Choose **Lineup**
to manage your team.

| Key | In possession | Defending |
| --- | --- | --- |
| W A S D | Move | Move |
| Arrows | Aim independently | Aim independently |
| Left Shift / C | Sprint / shield | Sprint / jockey |
| J | Pass | Contain |
| K | Shoot | Tackle |
| L | Cross | Slide |
| I | Through ball | Rush keeper |
| Q | Call for a run | Switch player |
| Space | Cancel action | Cancel action |

Hold to charge and release to pass or shoot. Hold the modifier keys
before pressing the action key.

| Action | Keys |
| --- | --- |
| Driven pass / one-two | R + J / E + J |
| Lofted through ball / cutback | E + I / R + L |
| Placed shot / chip / power shot | R + K / E + K / R + E + K |
| Volley / header | F + K / R + F + K |
| Shoulder challenge when defending | R + K |

The standard gamepad mapping uses the sticks for movement and aim,
the triggers for sprint and shield, and the bottom, right, left and top
face buttons for J, K, L and I. See [input bindings](input/index.mjs).

## Graphics and practice

Choose **Practice**, pick **Training drill** or **Offline match**, then
choose **Start Practice** to play solo. **Reset** restarts the session.
Open **Settings** in the lobby or **Menu → Settings** during play.
Each player chooses their own **Graphics quality**.

- **Automatic** starts on Low when the game detects SwiftShader or
  llvmpipe software rendering, or the window is under 800 pixels wide.
  Otherwise it requests High.
- **High · 3D** requests stadium reflections, floodlight glow and richer
  shadows even in a small window. Effects depend on hardware support.
  If online play stays slow, the game first reduces the drawing width
  to at most 960 pixels. If delays continue, a notice tells you the game
  has switched to Low for this room. Leaving the room restores your
  selected setting.
- **Low · 3D** keeps the stadium, moving nets and animated players while
  reducing graphics work.
- **Overhead · 2D** shows the pitch from above. Camera height, zoom and
  tracking speed apply only in 3D.

After installation the game loads its models, materials and scripts
from the host. Players need no separate asset downloads or modelling tools.

### Pitchside replays

In **Settings**, use a 3D view, turn off **Reduced motion**, choose
**Replay angle → Pitchside** and click **Done**. High and Low both
support this closer view. It appears during automatic replays, such as
after a goal. **Broadcast** is the default and always determines live
control directions. Overhead and Reduced motion temporarily disable the
angle selector. Returning to 3D with Reduced motion off restores your choice.

**Skip replay** closes your replay. After an online goal, both players
must skip to shorten the wait before kickoff.

## Address and internet play

The sample [server configuration](distribution/server.env.example) binds
to loopback. For a repeatable custom address, copy it to `.env` in the
project root, edit `HOST` and `PORT`, then run this command in a fresh terminal.

```sh
node --env-file=.env server.mjs
```

Existing environment variables take precedence. Keep `FIFOS_TEST_MODE=0`.
Use the chosen port in the URL. A bind address of `0.0.0.0` listens on
all IPv4 interfaces. Always give players the reachable address. The game
uses the page's host and port for the same-origin `/ws` connection.
For direct HTTP play, leave `FIFOS_PUBLIC_ORIGIN` unset. Browser upgrades
must match the HTTP host and port. This check does not authenticate
non-browser clients, which can omit Origin. Keep network access
restricted to trusted players.

**Across the internet** · A room code alone cannot connect two networks.
No internet server or relay comes with this download.

1. Run the same install and `npm start` commands on a machine that can
   serve both players through a reachable HTTPS reverse proxy or private
   relay. With a proxy on that machine, keep Node on `127.0.0.1:8080`.
   Set `FIFOS_PUBLIC_ORIGIN=https://play.example.org` in the server
   environment before starting Node, replacing the example with the
   public page origin. Use a lowercase hostname, include a non-default
   port if needed, and omit paths, credentials and query strings.
   This setting replaces the direct HTTP origin for browser connections.
2. Configure a hostname and trusted TLS certificate at the proxy. Route
   the whole site from `/` to `http://127.0.0.1:8080` and forward
   [WebSocket upgrades](https://nginx.org/en/docs/http/websocket.html)
   on `/ws` to that same Node process. Preserve the browser’s `Origin`
   header. Node ignores forwarded host and protocol headers when checking
   the origin. Allow long-lived connections.
   Restrict access to your players and avoid recording invite URLs,
   WebSocket messages or credentials.
3. Allow the HTTPS endpoint through the firewall (normally TCP 443).
   Leave the Node port private. Both players open the same HTTPS URL,
   for example `https://play.example.org/`. The browser must use
   [secure WebSockets](https://developer.mozilla.org/en-US/docs/Web/API/WebSockets_API/Writing_WebSocket_client_applications)
   at `wss://play.example.org/ws`. If the page opens but the room fails,
   check the upgrade route and certificate. Keep Node and the proxy or
   relay running for the whole match.

## Limits

Multiplayer checks used one machine with separate browser processes and
a virtual LAN. Physical devices, internet play and TLS hosting remain
unverified. Career mode, card collecting, shops and public matchmaking
are outside this release.

**Browser rendering** missed the 60 fps target in a two-client test on
`ba1e068`. Chromium 159 with SwiftShader and Automatic quality rendered
13.37 fps at 960 × 540. Hardware GPU performance, including sustained
60 fps on a 60 Hz display, remains untested.

**Server simulation** uses 60 fixed steps per game second. In a separate
[isolated server test](distribution/TESTS.md#performance-on-ba1e068),
the server averaged 60.015 ticks per second over 1,200 ticks.

## What's included

- [Saved fictional squads](roster/index.mjs) and [asset and dependency credits](distribution/CREDITS.md)
- [Player geometry sources](athlete/MAKEHUMAN.md) and [3D rendering notes](camera/film.md)
- [Server](server.mjs), [browser entry](index.html), [client source](integration/main.mjs) and [match simulation](integration/simulation.mjs)
- [Shared v1 protocol](contracts/index.mjs), [module interfaces](contracts/interfaces.md) and [integration board with historical checkpoints](docs/board.md)
- [Feature status, release checks and reproduction steps](distribution/TESTS.md)
