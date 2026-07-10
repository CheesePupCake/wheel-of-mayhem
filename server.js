/* ============================================================
   SPINNR — Wheel of Mayhem
   Express + WebSocket server
   - Host opens /  -> creates a room, shows QR
   - Players open /play?r=CODE -> mayhem controller
============================================================ */
'use strict';

const path = require('path');
const http = require('http');
const express = require('express');
const QRCode = require('qrcode');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 3000;

/* ---------- mayhem catalogue (server is the authority) ---------- */
const ACTIONS = {
  missile:  { label: 'Missile',      cooldown: 4000,  targeted: true  },
  bomb:     { label: 'Nuke',         cooldown: 12000, targeted: false },
  freeze:   { label: 'Deep Freeze',  cooldown: 9000,  targeted: true  },
  fire:     { label: 'Set Ablaze',   cooldown: 7000,  targeted: true  },
  lightning:{ label: 'Lightning',    cooldown: 6000,  targeted: true  },
  slime:    { label: 'Slime',        cooldown: 5000,  targeted: true  },
  anvil:    { label: 'Anvil Drop',   cooldown: 6000,  targeted: true  },
  boost:    { label: 'Turbo Spin',   cooldown: 10000, targeted: false },
  brake:    { label: 'Slow-Mo',      cooldown: 10000, targeted: false },
  quake:    { label: 'Earthquake',   cooldown: 11000, targeted: false },
  ufo:      { label: 'Abduction',    cooldown: 14000, targeted: true  },
  confetti: { label: 'Party Blast',  cooldown: 5000,  targeted: false }
};

/* ---------- cheers (celebration, not mayhem) ----------
   Deliberately separate from ACTIONS: cheers deal no damage, never bias the
   wheel, and carry short cooldowns because spamming applause is the point. */
const CHEERS = {
  applause:  { label: 'Applause',   cooldown: 1500 },
  airhorn:   { label: 'Air Horn',   cooldown: 2500 },
  fireworks: { label: 'Fireworks',  cooldown: 3000 },
  hearts:    { label: 'Love',       cooldown: 1500 },
  trophy:    { label: 'Champion',   cooldown: 3000 },
  dance:     { label: 'Dance',      cooldown: 2000 },
  moneyrain: { label: 'Make It Rain', cooldown: 3500 },
  wave:      { label: 'The Wave',   cooldown: 3000 }
};

const CHAT_COOLDOWN = 900;
const MAX_CHAT = 140;
const MAX_NAME = 18;
const IDLE_ROOM_MS = 1000 * 60 * 60 * 3; // reap empty rooms after 3h

/* ---------- rooms ---------- */
/** @type {Map<string, {code:string, host:WebSocket|null, players:Map<string,any>, createdAt:number, lastSeen:number}>} */
const rooms = new Map();

function makeCode() {
  const alphabet = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no I/L/O/0/1
  let code;
  do {
    code = Array.from({ length: 4 }, () => alphabet[Math.floor(Math.random() * alphabet.length)]).join('');
  } while (rooms.has(code));
  return code;
}

function makeRoom() {
  const code = makeCode();
  const room = { code, host: null, players: new Map(), createdAt: Date.now(), lastSeen: Date.now() };
  rooms.set(code, room);
  return room;
}

/* Deterministic avatar from the name — same name always gets the same face. */
const FACES = ['🐶','🐱','🦊','🐻','🐼','🐨','🦁','🐯','🐸','🐵','🦄','🐧','🦉','🐢','🦖','🐙','🦀','🐝','🦋','🐺','🦝','🦡','🐹','🐰','🦔','🐤','🦩','🐳'];
const HUES  = [345, 12, 34, 48, 96, 152, 190, 212, 260, 292, 318];

function avatarFor(name) {
  let h = 5381;
  for (let i = 0; i < name.length; i++) h = ((h << 5) + h + name.charCodeAt(i)) >>> 0;
  return {
    face: FACES[h % FACES.length],
    hue: HUES[(h >>> 7) % HUES.length]
  };
}

function sanitizeName(raw) {
  return String(raw || '')
    .replace(/[\u0000-\u001F\u007F]/g, '')
    .trim()
    .slice(0, MAX_NAME) || 'Player';
}

function uniqueName(room, base) {
  const taken = new Set([...room.players.values()].map(p => p.name.toLowerCase()));
  if (!taken.has(base.toLowerCase())) return base;
  for (let i = 2; i < 100; i++) {
    const cand = `${base} ${i}`.slice(0, MAX_NAME + 4);
    if (!taken.has(cand.toLowerCase())) return cand;
  }
  return base + Math.floor(Math.random() * 999);
}

function send(ws, obj) {
  if (ws && ws.readyState === 1) {
    try { ws.send(JSON.stringify(obj)); } catch (_) {}
  }
}
function toHost(room, obj) { send(room.host, obj); }
function toAllPlayers(room, obj) {
  for (const p of room.players.values()) send(p.ws, obj);
}
function broadcast(room, obj) { toHost(room, obj); toAllPlayers(room, obj); }

function roster(room) {
  return [...room.players.values()].map(p => ({
    id: p.id, name: p.name, face: p.face, hue: p.hue, score: p.score
  }));
}
function pushRoster(room) {
  const list = roster(room);
  broadcast(room, { t: 'roster', players: list });
}

/* ---------- http ---------- */
const app = express();
app.set('trust proxy', true);
app.use(express.static(path.join(__dirname, 'public'), { maxAge: '1h' }));

/* Build the public-facing join URL, honouring reverse proxies (Render/Railway/Fly). */
function joinUrl(req, code) {
  const proto = (req.headers['x-forwarded-proto'] || req.protocol || 'http').split(',')[0].trim();
  const host = (req.headers['x-forwarded-host'] || req.headers.host || `localhost:${PORT}`).split(',')[0].trim();
  return `${proto}://${host}/play?r=${encodeURIComponent(code)}`;
}

/* QR is rendered server-side by the `qrcode` lib — verified to decode cleanly. */
app.get('/qr/:code.svg', async (req, res) => {
  const code = String(req.params.code || '').toUpperCase().slice(0, 8);
  if (!/^[A-Z0-9]{2,8}$/.test(code)) return res.status(400).send('bad code');
  try {
    const svg = await QRCode.toString(joinUrl(req, code), {
      type: 'svg',
      errorCorrectionLevel: 'M',
      margin: 2,
      color: { dark: '#0A0620', light: '#FFF6E5' }
    });
    res.type('image/svg+xml').set('Cache-Control', 'no-store').send(svg);
  } catch (e) {
    res.status(500).send('qr error');
  }
});

/* The host page asks for the exact URL to print under the QR. */
app.get('/api/joinurl/:code', (req, res) => {
  const code = String(req.params.code || '').toUpperCase().slice(0, 8);
  res.json({ url: joinUrl(req, code) });
});

app.get('/health', (_req, res) => {
  res.json({ ok: true, rooms: rooms.size, uptime: process.uptime() });
});
app.get('/api/actions', (_req, res) => res.json({ actions: ACTIONS, cheers: CHEERS }));
app.get('/play', (_req, res) => res.sendFile(path.join(__dirname, 'public', 'play.html')));
app.get('/', (_req, res) => res.sendFile(path.join(__dirname, 'public', 'host.html')));

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });

/* ---------- websocket ---------- */
wss.on('connection', (ws) => {
  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });

  /** @type {{role:'host'|'player'|null, room:any, id:string|null}} */
  const meta = { role: null, room: null, id: null };
  ws._meta = meta;

  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(String(raw)); } catch { return; }
    if (!msg || typeof msg.t !== 'string') return;

    /* --- host boots a room --- */
    if (msg.t === 'host') {
      let room = msg.code && rooms.get(String(msg.code).toUpperCase());
      if (!room) room = makeRoom();
      if (room.host && room.host !== ws && room.host.readyState === 1) {
        send(room.host, { t: 'replaced' });
        try { room.host.close(); } catch (_) {}
      }
      room.host = ws;
      room.lastSeen = Date.now();
      meta.role = 'host';
      meta.room = room;
      send(ws, { t: 'hosted', code: room.code, actions: ACTIONS, cheers: CHEERS });
      pushRoster(room);
      return;
    }

    /* --- player joins --- */
    if (msg.t === 'join') {
      const code = String(msg.code || '').toUpperCase().trim();
      const room = rooms.get(code);
      if (!room) { send(ws, { t: 'error', msg: 'No room with that code.' }); return; }
      if (room.players.size >= 60) { send(ws, { t: 'error', msg: 'Room is full.' }); return; }

      const name = uniqueName(room, sanitizeName(msg.name));
      const { face, hue } = avatarFor(name);
      const id = 'p' + Math.random().toString(36).slice(2, 9);

      const player = { id, name, face, hue, ws, score: 0, cd: Object.create(null), lastChat: 0, alive: true };
      room.players.set(id, player);
      room.lastSeen = Date.now();
      meta.role = 'player'; meta.room = room; meta.id = id;

      send(ws, { t: 'joined', id, name, face, hue, code: room.code, actions: ACTIONS, cheers: CHEERS });
      toHost(room, { t: 'playerJoin', player: { id, name, face, hue } });
      broadcast(room, { t: 'chat', from: 'system', text: `${face} ${name} joined the mayhem` });
      pushRoster(room);
      return;
    }

    const room = meta.room;
    if (!room) return;
    room.lastSeen = Date.now();

    /* --- host relays wheel state to phones --- */
    if (meta.role === 'host') {
      if (msg.t === 'wheel') {
        toAllPlayers(room, { t: 'wheel', phase: msg.phase, names: msg.names, winner: msg.winner });
      } else if (msg.t === 'kick' && msg.id) {
        const p = room.players.get(msg.id);
        if (p) { send(p.ws, { t: 'error', msg: 'The host removed you.' }); try { p.ws.close(); } catch (_) {} }
      }
      return;
    }

    /* --- player actions --- */
    if (meta.role !== 'player') return;
    const me = room.players.get(meta.id);
    if (!me) return;

    if (msg.t === 'chat') {
      const now = Date.now();
      if (now - me.lastChat < CHAT_COOLDOWN) return;
      me.lastChat = now;
      const text = String(msg.text || '').replace(/[\u0000-\u001F\u007F]/g, '').trim().slice(0, MAX_CHAT);
      if (!text) return;
      broadcast(room, { t: 'chat', id: me.id, from: me.name, face: me.face, hue: me.hue, text });
      return;
    }

    if (msg.t === 'cheer') {
      const kind = String(msg.kind || '');
      const spec = CHEERS[kind];
      if (!spec) return;

      const now = Date.now();
      const key = 'cheer:' + kind;                 // separate namespace from mayhem cooldowns
      const ready = me.cd[key] || 0;
      if (now < ready) {
        send(ws, { t: 'cheerCooldown', kind, until: ready });
        return;
      }
      me.cd[key] = now + spec.cooldown;

      const evt = {
        kind,
        label: spec.label,
        from: me.id,
        fromName: me.name,
        fromFace: me.face,
        hue: me.hue,
        at: now,
        seed: Math.random()
      };

      /* Cheers deal no damage, never bias the wheel, and don't score. */
      toHost(room, { ...evt, t: 'cheer' });
      send(ws, { t: 'cheerCooldown', kind, until: me.cd[key] });
      toAllPlayers(room, { ...evt, t: 'cheerFeed' });
      return;
    }

    if (msg.t === 'mayhem') {
      const kind = String(msg.kind || '');
      const spec = ACTIONS[kind];
      if (!spec) return;

      const now = Date.now();
      const ready = me.cd[kind] || 0;
      if (now < ready) {
        send(ws, { t: 'cooldown', kind, until: ready });
        return;
      }
      me.cd[kind] = now + spec.cooldown;

      // Resolve target. Never allow self-target; unknown target => random other player.
      let target = null;
      if (spec.targeted) {
        const wanted = String(msg.target || '');
        if (wanted && wanted !== me.id && room.players.has(wanted)) {
          target = wanted;
        } else {
          const others = [...room.players.keys()].filter(id => id !== me.id);
          target = others.length ? others[Math.floor(Math.random() * others.length)] : null;
        }
      }

      me.score += 1;

      const targetPlayer = target ? room.players.get(target) : null;
      const evt = {
        t: 'mayhem',
        kind,
        label: spec.label,
        from: me.id,
        fromName: me.name,
        fromFace: me.face,
        target,
        targetName: targetPlayer ? targetPlayer.name : null,
        at: now,
        seed: Math.random()
      };

      toHost(room, evt);                                   // host renders the chaos
      send(ws, { t: 'cooldown', kind, until: me.cd[kind] }); // confirm the cooldown
      toAllPlayers(room, { ...evt, t: 'feed' });           // everyone sees the kill feed
      return;
    }
  });

  ws.on('close', () => {
    const room = meta.room;
    if (!room) return;
    if (meta.role === 'host' && room.host === ws) {
      room.host = null;
      toAllPlayers(room, { t: 'hostGone' });
    } else if (meta.role === 'player' && meta.id) {
      const p = room.players.get(meta.id);
      room.players.delete(meta.id);
      if (p) {
        toHost(room, { t: 'playerLeave', id: meta.id });
        broadcast(room, { t: 'chat', from: 'system', text: `${p.face} ${p.name} left` });
      }
      pushRoster(room);
    }
  });
});

/* keepalive — proxies love to kill idle sockets */
setInterval(() => {
  wss.clients.forEach(ws => {
    if (ws.isAlive === false) return ws.terminate();
    ws.isAlive = false;
    try { ws.ping(); } catch (_) {}
  });
}, 30000);

/* reap dead rooms */
setInterval(() => {
  const now = Date.now();
  for (const [code, room] of rooms) {
    if (!room.host && room.players.size === 0 && now - room.lastSeen > IDLE_ROOM_MS) {
      rooms.delete(code);
    }
  }
}, 1000 * 60 * 10);

server.listen(PORT, () => {
  console.log(`\n  🎡  SPINNR — Wheel of Mayhem`);
  console.log(`  Host screen : http://localhost:${PORT}/`);
  console.log(`  Players join via the QR code on the host screen.\n`);
});
