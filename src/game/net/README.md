# Multiplayer

Multiplayer for Echoes of Dawn: several devices - computers, phones, VR headsets - in one
match, on one Wi-Fi ("LAN") or anywhere on the internet ("global"). This folder is the
machinery (who talks to whom, and what they say); what a match is *about* is a game mode in
`../modes/` (today two: the evacuation - a battle royale - and conquest; a room's `mode` says
which, a quick match is asked for by mode, and the host of a room among friends may change it).

The two kinds differ only in how a room is found (see "Rooms" below). Names in the code say
"Lan" throughout because LAN play came first.

## How a match is wired

```
            lobby server (.NET, SignalR)            only before and between matches:
           /            |             \             rooms, who is ready, WebRTC signalling,
      device A ----- device B ----- device C        and which device hosts
      (host)   \_______ WebRTC _______/             (every device is linked to every other)
   MatchServer
   + ClientMatch    ClientMatch     ClientMatch
```

* **The lobby server** (`3D_Tim_backend`, `EchoesLanHub`) finds players a room (the rooms on
  the caller's network, quick match, or a code), keeps the room (names, devices, ships,
  readiness), says who each connection is (account or guest) and relays WebRTC offers /
  answers / candidates. It never sees match traffic, and a match does not need it: a device
  whose connection to it drops is taken off the room's list, but keeps its links and its
  place in a match being played (`LanMultiplayer.syncLinks`); only back in the lobby does the
  list count again. `lobby/LobbyClient.js` is the game's end of it.
* **The devices talk to each other directly** over WebRTC data channels
  (`transport/PeerLink.js`): on one Wi-Fi that is a few milliseconds, which a detour through
  a server on the internet could never be. Across the internet it is still direct wherever
  the two networks allow it, and through a relay where they do not. Two channels per link: `state` (unordered, never
  retransmitted - snapshots and inputs, where late is worthless) and `events` (reliable).
* **One device, the host, runs the one real simulation**: `server/MatchServer.js`, with one
  `World` per zone (`server/Zone.js`). It has no screen and no player of its own. Which
  device that is, and what happens when it is lost, is "The host" below.
* **Every device, the host's included, runs a `match/ClientMatch.js`**: a copy of the zone
  its player is in. The host's own client reaches the server through an in-memory link
  (`match/HostSeat.js`), so there is one way of showing a match and the host sees nothing
  the others do not.
* A game mode may take a device's picture for itself (`ClientMatch.takeStage`): the world is
  emptied and from then on nothing the host sends about ships and shots is drawn, only the
  match's own word (state, cues) is heard. The battle royale does this for its ending, which
  every device plays at the stargate wherever its player was.
* `lobby/LanMultiplayer.js` is the conductor the menus talk to: lobby, links, starting and
  ending matches on the `GameSession` (`session.beginMatch`). `lobby/lanStore.js` is the only
  file that knows the browser (SignalR, WebRTC, the site's sign-in, the hub's address).

## Rooms: one Wi-Fi, or anywhere

A room is where players gather before a match and between matches. There are three kinds
(`ROOM_VISIBILITY` in `lobby/LanMultiplayer.js`, `LanRoomVisibility` in the backend), and
whatever its kind a room can be joined from anywhere by typing its five-letter code:

* **Network** - listed to the devices that reach the lobby server from the same network (the
  same public address). This is LAN play: open the lobby, see the room, join. The host sets
  the options and presses start.
* **Public** - found by **quick match** from the global lobby. The server picks the best
  room that is gathering players: same match protocol version and mode, a host in the
  player's country if there is one, else on their continent, else anywhere (the backend
  reads the country from the reverse proxy's header, `Lan:CountryHeader`); the fullest room
  first. If there is none it opens one and the player waits in it as host. Players say when
  they are ready, as in any room - here the host too, who is host only by having come first -
  but nobody presses start: the server starts the match 10 s after everybody is ready, 5 s
  once the room is full (`LanAutoStartService`). One player nobody has joined is a match too
  - the computer-flown players take every other seat (`BATTLE_ROYALE.bots`) - 20 s after they
  said they were ready, to give somebody the time to turn up, or as soon as they then say so
  (`LanMultiplayer.canStartAlone`). A device that cannot reach a room's host leaves by itself and asks
  for another room (`LanMultiplayer.tryAnotherRoom`); a room whose host leaves before the
  start sends its players looking again.
* **Private** - listed nowhere. For friends anywhere: one opens it and passes the code on.

In every kind of room the host can put a player out while it is a lobby (`KickPlayer`): one
who will not ready up, say, and is holding up a public room's countdown. They are told, and
are neither let nor matched back into that room.

### Reaching each other across the internet

On one Wi-Fi two devices find each other with their local addresses. Across the internet
they need help, and the lobby server says which (`GetIceServers`, the backend's
`IceServerProvider`, configuration section `Lan:Ice`):

* **STUN** servers tell a device its public address. That is enough for most home networks.
* A **TURN** relay carries the traffic where it is not: strict NATs, some mobile and office
  networks. Without one, those players cannot reach a host outside their own network.
  Configure one of: `Lan:Ice:Cloudflare` (`TurnKeyId`, `ApiToken` - Cloudflare Realtime TURN)
  or `Lan:Ice:Turn` (`Urls`, `SharedSecret` - an own coturn with `use-auth-secret`). Both are
  secrets: environment variables or user secrets, never the repository.

The match still runs on the host's device, so everybody's delay is their distance to the
host - which is why quick match looks for a near one - and other ships are drawn 100 ms
behind the host's word instead of the LAN's 45 (`NET.internetInterpolationDelay`).

A match is given to the best-placed device and survives losing it (see "The host"). What
is not there: a public room's host can cheat like any host (see "Cheating"). That needs the
match to run on a server instead; the `MatchServer` was written so that it can.

### Computer-flown players

A match that starts short of players is made up with bots (`modes/battleRoyale/bots.js`,
`BATTLE_ROYALE.bots`; a room's `bots: 'none'` setting leaves the seats empty). A bot has a
pilot's seat on the match server like a person's (`MatchServer.addBot`): the same ships, the
same flight model and weapons, the same rules, a side dealt with everybody's. The only
difference is where its controls come from - a small program on the host's device writes
them every frame instead of a packet from a player's device - so the other devices carry
nothing extra but one more ship in their snapshots.

Which planet a bot is at, and where the reinforcements a pilot has called go, is decided on
the host too: each side's war council (`modes/battleRoyale/strategy.js`, `BATTLE_ROYALE.strategy`)
plans every couple of seconds from what the side can see and what it remembers of where it
has been - a station of its being taken, a comrade in trouble or clamped on to a station,
stations to take (the least defended first), one ship on watch at each it holds - by how the
side stands against the others: behind, it leaves the fights it has no edge in and goes for
what nobody is minding; ahead, it presses. Its units jump by a pilot's rules. All of it is the
host's own reckoning: none of it is in a snapshot, a match state or a checkpoint (a device
that takes the match over plans afresh), so no device needs to know of it. A squad of reinforcements (`squads.js`) jumps as ships leaving one place
in a flash and dropping out of warp at the next, the ordinary remove and spawn events, so
nothing new travels; its ships are tagged, so a checkpoint finds the squad again.

## What travels

| | Channel | From | Content |
| --- | --- | --- | --- |
| input | state | client, every frame | 11 bytes: stick, throttle, buttons (`codec/inputPacket.js`) |
| snapshot | state | server, 30 / s | every ship's pose, hull, shield, flags (boosting, cloaked, shield held down ...); beams; the receiver's own ship in full, with where its ability stands - or, while the receiver has no ship and watches another pilot fly, that pilot's ship in its place, for the HUD (`codec/snapshotPacket.js`) |
| hello / action / req / chat / voice / ping | events | client | "send me the world", a pilot action, a request to the game mode, something said to the other players, "I am speaking aloud" (`protocol.js`) |
| sound | the link's line for sound | a speaking player's device, to each listener's | the microphone, as the browser encodes it - never through the host (`transport/PeerLink.js`, `voice/VoiceRadio.js`) |
| welcome / batch | events | server | the whole zone; then what happened each frame: spawns, hits, kills, abilities starting, ending and going off, the match state, lines for the message feed. A meteor shower crossing the zone travels as its seed, its middle and when its alarm went - every device builds the same rocks from that (`core/systems/meteors.js`) - and after that only which rock broke on what |

Remote ships are drawn a moment (45 ms) behind the newest snapshot, blended between two
(`match/SnapshotTimeline.js`). The player's own ship does not wait: it is flown at once with
the same flight model the server uses and corrected when the server's answer arrives
(`match/ShipPredictor.js`). Tuning: `netConfig.js`.

### The death replay

Nothing travels for it. While a pilot has a ship their own device keeps the last ten seconds
of what the host told it anyway (`match/FlightTape.js`): the snapshot packets as they came,
the batch entries that change the picture of the place (ships arriving and lost, hits, shots,
abilities...), and twice a second a "keyframe" - the place as the device shows it, described
the way a welcome describes it, with the host's ids (`ClientMatch.describePlace`). The tape
starts with the ship, is wiped when the place is left (a welcome), and when the ship is
destroyed runs on for two and a half seconds - the blast - and then stands still until the
pilot has a ship again. It costs a few hundred kilobytes and one small description of the
place twice a second.

`ClientMatch.beginReplay()` builds the place from the tape's first keyframe and plays the
rest through the same code that showed it the first time - `applyEvent`, `SnapshotTimeline`
- at the pace it came, so it is the same picture again; the pilot's ship is a copy like the
others (`world.spectating` follows it, `world.spectatingFoe` is the ship that destroys it).
Meanwhile the match goes on: its state, its cues, the message feed and the talk are heard as
ever, the device keeps sending its idle input and its pings, and the host knows nothing of
it. What happens in the place itself is not kept while the tape plays, so when it is over
(`endReplay`: it ran out, the pilot ended it, or a snapshot shows the host flying a ship for
them again) the device asks for the place as it is now - one more `hello`, answered by a
welcome like any. A welcome that puts the pilot in a ship elsewhere ends the replay by
itself; so does a new host, and the match being decided. What the mode shows of it - the
button, the bar, the planet's fall as far along as it was - is its presenter's
(`modes/battleRoyale/BattleRoyalePresenter.js` `startReplay`, `publishReplay`). Tests:
`deathReplay.test.js`.

### The message feed

Short lines every device shows at the side of the screen for a few seconds: who shot whom
down, wherever in the match it happened. The host says one with `MatchServer.announce(type,
data)`; it travels as a batch entry `['feed', type, data]` to every player (or to the pilots
named), whatever place they are in. `type` says what kind of line it is and so what `data`
holds; `match/feed.js` has the kinds, builds a kill's line on the host (`describeKill`) and
checks every line on arrival (`sanitizeFeedMessage`). The device keeps the lines and takes
them down again (`state/MessageFeed.js`); the page and the headset draw the same words
(`ui/feedText.js`, `ui/MessageFeed.jsx`, `xr/vrMessageFeed.js`).

There are two kinds: `kill`, and `chat` (below). A new kind needs a name, a check and its
words (the list is at the top of `match/feed.js`), and - for something a player sends - a
client message of its own, checked like the others (`protocol.js`). A device drops a type it
does not know, and an older build ignores `feed` entries altogether, so a new kind of line by
itself needs no new protocol version; a new client message does (an older host counts it as a
malformed packet).

### What players say to each other

In writing, on one of two channels: to their own side, or to everybody in the system
(`match/chat.js` has the rules both ends go by). A device sends `chat { c, x | p }` - the
channel and a text, or the id of one of a few ready phrases, which every reader gets in their
own language (a headset has no keyboard: there the phrases are all there is). It says
nothing about who it is or who should hear: `MatchServer.say` takes the speaker from the link
the words came in on and the audience from the side the game mode says that speaker is on
now (`sideOf`; a pilot who turns pirate changes channel with it), and puts the line on those
players' message feeds, the speaker's own included - which is how a device knows it was
said. So no device can speak in another's name or on another side's channel. Computer-flown
players are told nothing.

A text is tidied at both ends (`cleanChatText`: one line, no control or direction marks, 120
characters). A player may say five things in any ten seconds (`ChatLimiter`); the host drops
the rest without a strike, and a device does not send what would be dropped.

On the device `state/MatchChat.js` keeps the player's end: the channel, whether the window
is open, the last thirty lines to read back, and the players this one has muted - a muted
player's lines are dropped there, on that device only, before they reach the feed. Nothing
said is kept anywhere else, and nothing outlasts the match. The window is
`ui/multiplayer/ChatPanel.jsx` on the page (Enter; a bar along the top edge on a phone) and a
menu of phrases in the headset (`xr/VRMatchMenu.js`, from the star map). A game mode may shut
it while it has the screen to itself (`canChat`).

### ...and aloud

By holding a key (`match/voice.js` has the rules): Z for the player's side and X for
everybody on a keyboard, a button among the match's on a phone, the left stick's click in the
headset - the last two on the channel the chat is set to.

The sound goes from device to device and never through the host. Every `PeerLink` has a line
for sound from its first handshake, with nothing on it (the caller adds an audio transceiver,
the answerer takes it up both ways before answering), so a microphone goes on it and comes off
it (`setMicrophone`: `replaceTrack`) without another handshake and without the lobby server.
`voice/VoiceRadio.js` is the one place that touches the browser's media: it asks for the
microphone the first time the player wants to speak (echo cancelling, noise suppression and
automatic gain on), gives it back when the match ends, and plays each other device's line
through an element that is silent until it is told otherwise.

Who speaks to whom is the host's to say. A device asks (`voice { c }`, again every two
seconds while the key is down, `c: null` when it comes up); `MatchServer.talk` refuses a pilot
the game mode says may not talk (`mayTalk`: in the battle royale, one who is down - shot down
mid-sentence, they are cut off), works out the listeners as for what is written, and tells
the speaker's device whom to send to and each listener's that this player is speaking to them
(`['voice', playerId, channel, extra]`). On a device `state/MatchVoice.js` opens the
microphone only to the devices the host named, and plays a device only while the host says
its player is speaking to this one - less those the player has muted, the open channel if they
do not listen to it, and everybody if they switched voice off. A speaker nothing is heard of
for five seconds is taken to have stopped, at both ends. So a pilot who is down is not heard
whatever their device does, and nobody is heard on a side's channel they are not of.

Nothing spoken is recorded or kept anywhere. With ten people speaking to everybody a device
sends its microphone nine times (about 30 kbit/s each); across the internet a pair of devices
that cannot reach each other directly sends it through the TURN relay like the rest of their
link. Two devices with no link at all (the mesh is not always whole) do not hear each other,
though what they write still arrives.

## Accounts and the record

A pilot is an account or a guest. The account is the site's own (the ship casino's: the
backend's `Users`, `hooks/useAuthStore.jsx`); the game has a sign-in form of its own for it
(`ui/multiplayer/AccountGate.jsx`, asked on the way in to multiplayer; in a headset
`xr/VRAccountMenu.js`, which sends whoever wants to sign in back to the page - there is no
keyboard there). The lobby connection carries the account's token, so the lobby server knows
whose device is whose. A guest plays the same matches and nothing is kept.

For an account every match goes on record: level and experience, a rank by season (tiers and
divisions over a hidden rating), and the match itself with everybody who flew in it. The lobby
server keeps all of it (the backend's `Services/Echoes`); the game reads it back
(`account/accountApi.js`, `account/accountStore.js`) for the pilot's record page
(`ui/multiplayer/CareerPage.jsx`) and the results screen.

**How a match gets there.** The server did not see the match - it ran on a player's device -
so it is told, and by more than one mouth:

* the moment the match is decided the host takes its **record** (`BattleRoyaleMode.matchRecord`):
  the winner, and every pilot's part - ships and pilots shot down, assists, deaths, score,
  and for those who left whether their side was still in it. It is taken once, so nothing that
  happens while the ending plays changes it, and it travels in the match state, so every
  device is told the same;
* **every device** reports it to the lobby server (`LanMultiplayer.reportResult`, the hub's
  `ReportMatchResult`). The server waits a few seconds for all of them and settles the match
  on what more than half of them say, with what it knows itself: who was in the room when the
  match started (and so whose account is whose), what kind of room, and how long it took by
  its own clock;
* the server answers the room with what each account gained (`MatchSettled`; the store's
  `settlement`), which the results screen shows.

A match moves the **ladder** only out of a public room (quick match) with at least two people
in it and two reports that agree; anything else - a LAN room, a private room, a pilot alone
with the computer - gives experience and goes in the history. Experience comes mostly from the
minutes the server counted, so a result somebody made up is worth little. Reports that do not
agree leave the match "disputed": play time and nothing else. Leaving while one's side is
still in the match is a loss with no experience. What this cannot see is a host that plays a
false match and tells every device the same lie (see "Cheating"): for that an admin can make a
match void, which takes back what it gave (`POST /echoes/admin/matches/{id}/void`).

The rules and their numbers are the backend's: `Domain/Echoes/EchoesProgression.cs` (levels)
and `EchoesLadder.cs` (rating, tiers, seasons), with the reasons written there.

## Cheating

A client can only send **controls and requests**. It never reports a position, damage, a
kill or a score, so there is nothing of that kind to forge:

* the stick is stored as signed bytes: it cannot leave -1..1 whatever is sent;
* every packet from a client passes `ClientGuard.js`: exact size and type, sequence numbers,
  a rate budget; reliable messages must be one of four kinds with fields of the right type.
  Rubbish is dropped and counted, and a client that keeps sending it is disconnected;
* requests to the game mode carry no "who": the server knows which link they came in on.
  The mode checks every field (jump only to a neighbouring planet, with a charged drive...);
* who a link belongs to is the lobby server's word (it stamps the sender on every relayed
  signal), and a link from someone not in the match is refused;
* what a client receives is checked too (`sanitize...`), so a broken host cannot crash it.

What this does **not** cover: the host. The simulation runs on the host's own device, so a
host who modifies their game can cheat, as in any LAN game. Closing that needs the server to
run somewhere neutral - `MatchServer` has no browser in it for exactly that reason.

What is done is to keep a player from *making* their device the host. A link's round trip is
measured at both ends, and where the two disagree the longer one counts (the lobby server's
`RankHosts`, `MatchServer.rankSuccessors`); a device that claims to simulate faster than any
device does is taken to be as fast as the fastest, no faster; and only the device next in
line is believed when it says it took a quiet host's match over - anybody else can only
report the host lost, and the next in line is given the match from the host's own snapshot.

## The host

One device runs the match for everybody. It is not whoever owns the room: the room's owner
sets the options, starts it and can put players out, and that is all.

**Choosing it.** In the lobby every device links to every other (the one that joined later
calls), pings each link every couple of seconds, and times a small standard simulation once
(`lobby/hostFitness.js`). It reports both to the lobby server (`ReportFitness`). When the
match starts the server ranks the players (`LanRoomManager.RankHosts`): devices linked to
everybody first, then the lower "average round trip + 40 x milliseconds per simulation
step". The best one hosts; the whole ranking comes with the match as the order of
succession. With nothing reported the owner hosts, as it used to.

**Keeping a way on.** While it hosts, a device keeps ranking the others the same way from
what they report to it (`MSG.LINKS`, with every ping) and every three seconds
(`NET.checkpointInterval`):

* tells every device the order of succession and its own term (`MSG.SUCCESSION`; the term
  is 0 for the first host and one more for every takeover);
* sends the first two in line a **checkpoint** (`MSG.CHECKPOINT`, in pieces): the whole
  match as plain data - `MatchServer.capture()`: every zone's ships (`server/checkpoint.js`)
  and the game mode's own state (`saveState`).

**Losing it.** A client that hears nothing from its host for `NET.hostLostTimeout` (or
whose link to it closes) stands still and asks its controller (`LanMultiplayer.onHostLost`),
which walks the order of succession. Across the internet the wait is
`NET.internetHostLostTimeout`, and for the host's very first word `NET.firstContactTimeout`
(it may still be setting the match up). Only time this device itself was running counts:
a page that was not drawn for a while does not hold that against its host, and what arrived
meanwhile counts from when it arrived. Guessing wrong is dear - the match goes back to a
checkpoint, or ends for a device that has none - and the start of a match, when every device
is busy with a new scene, is where it was easiest to guess wrong.

* the first device in it that this one is still linked to becomes its host: the client is
  given that link (`ClientMatch.switchLink`) and asks it for the world until it answers;
* if the first one is this device itself, it takes over (`takeOver`): a new `MatchServer`
  from its last checkpoint (`MatchServer`'s `checkpoint`; the mode's `restoreState`), every
  link it has attached to it, and a notice to everybody (`MSG.TAKEOVER` with the new term);
* a device that does not answer within `NET.takeoverTimeout` is passed over.

The match goes on from the checkpoint - a few seconds back - without the player whose
device was lost, and without shots that were in flight. A device that hears of a takeover
with a later term than it knows follows it at once; if it was hosting itself (it had only
stalled, or was cut off from the others) it stands down and plays on as a client. If two
devices take over in the same term (each noticed before hearing of the other), the one
whose player id sorts first is the host - the same choice on every device.

What this does not do on one Wi-Fi: two groups of devices that can no longer reach each
other at all each go on with their own match (across the internet the lobby server settles
that: see the next section); and a device that never got a checkpoint (it was third in
line or further, and both ahead of it are gone as well) cannot take over - the match ends
for those it would have served, as it used to for everybody.

The checkpoint holds everything, including what the map hides from a player. The two
devices next in line could read it. That is the price of not running the match on a server.

### The server as referee (across the internet)

Across the internet a device cannot tell a host that is gone from a link to it that broke,
and guessing differently on two devices made two matches - in each of which the other side
had left, so this side won on the spot. There the lobby server rules who runs the match:

* **The host's sign of life.** Every `NET.serverSnapshotInterval` (1 s) the host sends the
  server a snapshot of the whole match - `MatchServer.capture()`, gzip, base64
  (`lobby/matchSnapshot.js`): about 3 kB of 35 kB - with its line of succession
  (`PutMatchSnapshot`). The server keeps the last one of the current host, in the current
  term, and nothing from anybody else.
* **A lost host is reported, not guessed at.** A client that hears nothing for
  `NET.internetHostLostTimeout` (or whose link closes) asks the server (`ReportHostLost`). If
  the host sent within the last 4 seconds only this client's link to it is broken: the client
  makes it again (any device may call during a match; of two calls at once the one who joined
  later wins) and the match goes on with nobody taking over. If the host is silent - or most
  players have lost it - the server gives the match to the next in the host's line who is
  still connected, in a new term, and tells the room (`MatchHostChanged`) with its snapshot.
  That device goes on from the snapshot or its own checkpoint, whichever is newer; everybody
  else turns to it at once. The server decides under the room's lock: one host per term.
* **The old host stands down.** A host that was replaced (it had stalled, or was cut off)
  hears it in the answer to its next snapshot, or when it gets back to the lobby: it throws
  its copy of the match away and joins the new host as a client, in its own ship. The match
  is not handed back: that would cost a second rollback and a second pause for nothing.
* **Nobody is out for a broken link.** `MatchServer` keeps a player whose link closed away
  for `NET.rejoinGrace` (two minutes): their ship flies on with nobody at the helm - it can be
  shot at, so dropping out is no way out of a fight - and their device's new link puts them
  back in it. (On one Wi-Fi too. A player who *leaves* is another matter: see "Back on a page
  loaded afresh".)
* **Nor for a dropped lobby connection.** During a match the server keeps the place of a
  player whose connection dropped for two minutes (shown as not connected); the device
  reconnects (`NET.lobbyRetryDelays`) and takes it back with the resume token its last
  connection was given (`LobbyClient.resume`, the hub's `ResumeSession`): the same player id,
  so the others can link to it again and the server can be asked. That works even before the
  server has noticed the old connection go (a phone that moved from Wi-Fi to mobile data
  sees its end close at once; the server may take its keep-alive timeout): the token proves
  it is the same device, and the old connection is replaced. The device tries every few
  seconds, and at once when the browser says the network is back (`online`).
* **The server's word stands.** While it can be asked, a device's own news that it took the
  match over (`MSG.TAKEOVER`) is only a claim and changes nothing; and a device that went on
  alone while it could not ask - so its own term ran ahead of the server's - stands down
  when the server names another host. A device that can reach nobody at all (no lobby, no
  link heard from lately) takes itself to be the one cut off: it does not start a match of
  its own, but waits to hear from the server again.
* **Links that went quiet are made again.** A link can die without closing (the network
  under it changed). A device turns to a new host over the link it has only if that was
  heard from lately; otherwise it calls for a new one (none can be made without the lobby,
  which carries the offers: it waits for that). A device that takes over lets go of a link to
  the old host that has gone quiet, so what waited on it - the old host's own traffic among
  it - never reaches the new match. And a link back from a silence delivers all that waited
  at once: the host's `ClientGuard` counts going over its message budget as one strike a
  second, not one a message.

A device that cannot reach the server falls back on the devices' own succession above. The
server never reads a snapshot; the devices check it like any checkpoint.

### Back on a page loaded afresh

All of the above is for a device whose page lived through the trouble. A page that is
reloaded, put away by a phone and brought back, or closed by mistake and opened again has
nothing of the match left in it - and to the lobby server its connection is a new player.
What says otherwise is a **ticket** the device keeps outside the page while it is in a match
(`lobby/matchTicket.js`): the resume tokens the lobby server gave it, and which match they are
for. It is kept in the tab's own storage (it outlasts a reload) and in the storage the game's
tabs share (it outlasts the tab); a new tab takes a ticket only from a tab that is gone - a
tab says it is alive by holding a Web Lock - so two tabs are never one player.

A page that finds a ticket when the game has loaded goes back in by itself
(`LanMultiplayer.resumeMatch`, `lobby/MatchRejoin.js`; the screen says so, and offers to give
the match up instead):

1. it connects to the lobby server and takes its place back with a token (`ResumeSession`):
   the same player id, in the same room. The answer holds the match as it was announced when
   it started, and who runs it now;
2. it starts the match on this device again - a client with no host yet, standing still;
3. it calls every other device in the room (their links to it died with the old page) and
   turns to the one that runs the match, whose welcome puts the player back: in the ship that
   waited, where it is now, with the score, the equipment and the refit they had. None of
   that was ever kept on the player's device, so none of it can be lost with the page.

The device that ran the match comes back the same way, as a player of whoever took the match
over. If nobody did - the server noticed nothing yet, or the player was the only person in it
- the match is still its own to run: the server hands it its last snapshot, and it goes on from
that or from the checkpoint it kept beside its ticket (`MatchServer.onCheckpoint`), whichever
is newer, in the same term. On one Wi-Fi, where the lobby server is not told of a takeover,
the devices say who runs the match on every link that opens in the middle of one.

How long there is: the lobby server keeps the place for two minutes (`ResumeGrace`), the
match's host keeps the ship as long (`NET.rejoinGrace`), and the ticket is thrown away unasked
after five without a sign of its page (`NET.ticketMaxAge`). The server's word comes first: a
player whose place it has given up, or who left the room (the menu's "leave": the ticket is
torn up with it), is out on the host at once (`MatchServer.dropAwayUnless`) - nobody looks at
an empty ship for two minutes because its pilot has gone home. A page that comes too late is
told there is no way back.

### The host's page in the background

The game advances once per drawn frame, and browsers stop drawing hidden pages.
`lobby/hostHeartbeat.js` keeps a hosted match going from a Web Worker's timer when that
happens. It cannot help when the system suspends the page altogether (a phone whose browser
is put away): the others then lose the host, and the next in line takes over.

## Adding a game mode

See `../modes/index.js`: a mode is a *rules* class (runs in the server) and a *presenter*
(runs beside every client). The lobby server needs no change: a room's options are a mode
id plus a small map of settings it passes through untouched.

## Tests

```
npm run game:test
```

`tests/game/`: the codecs, the guard, whole matches over in-memory links (`support/
matchHarness.js`), a modified client against the server (`hostSecurity.test.js`), the battle
royale's rules, the lobby flow against stand-ins for the lobby server and WebRTC, and
`PeerLink` against a fake WebRTC. The backend's rules are tested there (`UnitTests/Lan`).

## Trying it on one machine

1. Start the backend (`dotnet run` in `3D_Tim_backend/Main`; it listens on 5133).
2. `npm run dev`, with `stageOfENV = "dev"`: the dev server passes `/connect/echoes-lan` on
   to the backend, so phones and headsets on the Wi-Fi can use `https://<this-machine>:5173`.
3. Open the game in two tabs (or two devices), *Multiplayer* on the title menu and then
   *LAN*, create a room in one, join in the other. "Quick" match length makes the collapse
   and the jump drive about three times as fast.
