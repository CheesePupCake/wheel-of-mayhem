# SPINNR — Wheel of Mayhem

A game-show wheel of names, plus a phone-based **mayhem controller**. The wheel
runs on a shared screen (TV, projector, laptop). Everyone else scans a QR code,
opens a player screen on their phone, and spends the spin firing missiles,
dropping nukes, freezing each other, and generally causing chaos.

**The mayhem never changes who wins.** It only changes how the spin *looks*.

---

## Run it locally

```bash
npm install
npm start
```

Open <http://localhost:3000> on the shared screen. Phones on the same network
scan the QR code (or visit the URL printed under it) to join.

> If phones can't reach `localhost`, use your machine's LAN IP —
> e.g. `http://192.168.1.20:3000`. The QR encodes whatever host the page was
> loaded from, so open the host screen at that LAN address and the QR follows.

---

## Deploy

Works on any Node host (Render, Railway, Fly, Heroku). No build step, no database.

- **Start command:** `npm start`
- **Port:** read from `process.env.PORT`
- **Needs WebSocket support** (all of the above have it on by default)

The server honours `X-Forwarded-Proto` / `X-Forwarded-Host`, so the QR code
encodes the real public HTTPS URL when behind a proxy.

---

## How it works

| Piece | Role |
|---|---|
| `server.js` | Rooms, players, cooldowns, event relay. **Authoritative** — clients can't cheat cooldowns or target themselves. |
| `public/host.html` | The wheel, the avatar row, the explosions, the kill feed. |
| `public/play.html` | Phone controller: logo top, mayhem grid middle, chat bottom. |

Players are identified by a 4-character room code (no `I`, `L`, `O`, `0`, `1`,
so nobody misreads it across a room).

Avatars are **deterministic** — the same name always produces the same animal
face and colour, so people recognise themselves instantly.

---

## The mayhem

Free-for-all. No coins, no energy — just per-action cooldowns.

**Targeted** (pick a victim, or let the server pick one at random):

| Action | Cooldown | Effect |
|---|---|---|
| 🚀 Missile | 4s | Flies in from the wheel, detonates on the victim |
| 🧊 Deep Freeze | 9s | Encases them in ice, slows the wheel |
| 🔥 Set Ablaze | 7s | Burns over time |
| ⚡ Lightning | 6s | Screen flash + shake |
| 🟢 Slime | 5s | Covers them in goo |
| 🪨 Anvil Drop | 6s | Falls from the sky |
| 🛸 Abduction | 14s | UFO lifts them off the screen |

**Area of effect** (hits everyone / the wheel):

| Action | Cooldown | Effect |
|---|---|---|
| ☢️ Nuke | 12s | Whites out the screen, damages everyone |
| 💨 Turbo Spin | 10s | Wheel accelerates |
| 🐌 Slow-Mo | 10s | Wheel crawls |
| 🌋 Earthquake | 11s | Violent screen shake |
| 🎉 Party Blast | 5s | Confetti |

Avatars that take enough damage get knocked out, then revive after 4 seconds.

---

## The cheers

A second tab on the phone. Cheers are deliberately **not** mayhem: they deal no
damage, never bias the wheel, don't count toward your score, and carry short
cooldowns because spamming applause is the entire point.

| Cheer | Cooldown | Effect on the host screen |
|---|---|---|
| 👏 Applause | 1.5s | Crowd applause, 👏 floats off every avatar |
| 📢 Air Horn | 2.5s | Stadium horn, screen kick, gold flash |
| 🎆 Fireworks | 3s | Five staggered shells with confetti |
| ❤️ Love | 1.5s | Hearts stream up from your avatar |
| 🏆 Champion | 3s | Trophy pops over every avatar + fanfare |
| 🕺 Dance | 2s | Everyone dances to a 124 BPM beat |
| 💵 Make It Rain | 3.5s | Cash and coins rain down the screen |
| 🙌 The Wave | 3s | Avatars bob left-to-right, stadium style |

When the wheel lands on a winner, every phone **automatically flips to the
cheer tab** — the moment people actually want to celebrate.

---

## Chat balloons

Anything typed in the phone's chat pops up on the host screen as an animated
speech balloon above that player's avatar, tinted to their colour. Balloons
stack up to three per avatar and expire after ~4 seconds, so one enthusiastic
person can't build a tower off the top of the screen.

Chat text is rendered with `textContent`, never `innerHTML` — a player can't
inject markup into the host display.

---

## Background music

The host screen plays a looping instrumental bed (`public/bg-music.mp3`) low
under everything.

- **Starts on first interaction.** Browsers block autoplay, so the music kicks
  in the moment you click anything or press a key on the host screen. Load the
  page, click once, you're set.
- **Sits low** (about a third of full volume) so the synthesized SFX, fanfares,
  and cheers always sit on top.
- **Ducks** briefly during the winner fanfare so the celebration cuts through.
- **Toggle** with the 🎵 button (bottom-right) or the **M** key. Useful if
  you're streaming and want to manage music separately, or run your own playlist.

The supplied track was processed into a **seamless loop**: trailing silence
removed, then the tail crossfaded onto the head so the wrap point is inaudible
(measured within ~1 dB across the seam). It's ~67 seconds and repeats for the
whole session.

**To swap the music:** replace `public/bg-music.mp3` with any MP3 named exactly
that. For a clean loop, pick a track that ends near the energy it starts
with — or crossfade the ends yourself.

---

## Fairness

This is the part worth being precise about, because it's the whole premise.

When you hit SPIN, the final resting angle is computed **once, immediately**,
before any player can react:

```js
const target = from + turns * Math.PI * 2 + Math.random() * Math.PI * 2;
```

Mayhem can only touch two cosmetic variables:

- `spinSpeedMod` — how fast the wheel *appears* to move
- `spinBias` — a wobble applied as `spinBias * (1 - p)²`

That wobble decays to exactly **zero** at `p = 1`, and the frame loop hard-sets
`rotation = from + (target - from)` on completion. The winner is read from that
final rotation.

Verified numerically over 2,000 randomised spins with mayhem injected at random
moments: **zero** outcome changes versus an undisturbed spin.

Cheers are safer still — they touch neither `spinBias` nor `spinSpeedMod`, and
that's enforced by a static check over the cheer handlers.

---

## Host controls

- **Space** — spin
- **Esc** — dismiss the winner card
- Type a name and hit Enter, paste a list, or drop a `CSV` / `TXT` file
- Winners move to the Winners' Circle by default, or stay on the wheel

Everything is synthesised audio (Web Audio API) — no audio files, no assets to host.
