// ============================================================================
//  征服城邦 · 联机版 —— 服务端（Node.js + WebSocket）
//
//  核心规则（按你的需求实现）：
//   1. 地图为六边形蜂窝领土，每块领土持续增长兵力，到上限为止（中立领土不增长）。
//   2. 按住己方领土拖向相邻领土，松手即派出一支军队（一次性派出 50% 兵力）。
//      松手后再次点击该领土不会重复派兵；可以向自己的领土派兵（增援）。
//   3. 派出的军队是独立实体，途中相遇不会互相抵消，只在到达目的地后结算战斗。
//   4. 占领全部领土（含所有中立地）的玩家获胜。
// ============================================================================

'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 3000;
const PUBLIC_DIR = path.join(__dirname, 'public');

// ---------------------------------------------------------------------------
// 游戏参数
// ---------------------------------------------------------------------------
const GROWTH_PER_SEC = 1;        // 每块己方领土每秒增长的兵力
const TROOP_CAP = 99;            // 兵力上限
const DISPATCH_FRACTION = 0.5;   // 松手时一次性派出的兵力比例（向上取整，至少 1）
const ARMY_SPEED = 100;          // 军队移动速度（像素/秒）
const TICK_MS = 100;             // 服务端逻辑/广播频率（10 Hz）
const NEUTRAL_MIN = 5;           // 中立领土初始兵力下限
const NEUTRAL_MAX = 15;          // 中立领土初始兵力上限
const START_TROOPS = 10;         // 玩家出生领土初始兵力
const MAX_PLAYERS = 6;           // 单房间最大人数
const REMATCH_DELAY_MS = 8000;   // 一局结束后的自动重开等待

// ---------------------------------------------------------------------------
// 地图：六边形蜂窝（轴向坐标），半径 3 → 共 37 块领土
// ---------------------------------------------------------------------------
const RADIUS = 3;
const HEX_SIZE = 44;
const SQRT3 = Math.sqrt(3);

const PLAYER_COLORS = [
  '#3b82f6', // 蓝
  '#ef4444', // 红
  '#22c55e', // 绿
  '#f59e0b', // 橙
  '#a855f7', // 紫
  '#14b8a6', // 青
];

// 六方向邻居（轴向坐标）
const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, -1], [-1, 1]];
// 出生点（六边形六个角，尽量分散）
const START_SLOTS = [[3, 0], [0, 3], [-3, 3], [-3, 0], [0, -3], [3, -3]];

function randInt(min, max) {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

function buildTerritories() {
  const cells = [];
  for (let q = -RADIUS; q <= RADIUS; q++) {
    for (let r = -RADIUS; r <= RADIUS; r++) {
      const s = -q - r;
      if (Math.abs(s) > RADIUS) continue;
      cells.push({ q, r });
    }
  }

  const raw = cells.map((c) => ({
    q: c.q,
    r: c.r,
    x: HEX_SIZE * SQRT3 * (c.q + c.r / 2),
    y: HEX_SIZE * 1.5 * c.r,
  }));

  const minX = Math.min(...raw.map((c) => c.x));
  const minY = Math.min(...raw.map((c) => c.y));
  const pad = HEX_SIZE * 1.7;
  const ox = pad - minX;
  const oy = pad - minY;

  const territories = raw.map((c, i) => ({
    id: i,
    q: c.q,
    r: c.r,
    x: Math.round(c.x + ox),
    y: Math.round(c.y + oy),
    neighbors: [],
  }));

  const byKey = new Map();
  territories.forEach((t) => byKey.set(`${t.q},${t.r}`, t));

  territories.forEach((t) => {
    for (const [dq, dr] of DIRS) {
      const n = byKey.get(`${t.q + dq},${t.r + dr}`);
      if (n) t.neighbors.push(n.id);
    }
  });

  return territories;
}

// ---------------------------------------------------------------------------
// 房间 & 玩家
// ---------------------------------------------------------------------------
const rooms = new Map();

function genCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code;
  do {
    code = '';
    for (let i = 0; i < 4; i++) code += chars[Math.floor(Math.random() * chars.length)];
  } while (rooms.has(code));
  return code;
}

function makePlayer(ws, name, colorIndex) {
  return {
    id: crypto.randomUUID(),
    name: String(name || '玩家').slice(0, 12),
    color: PLAYER_COLORS[colorIndex % PLAYER_COLORS.length],
    ws,
  };
}

// ---------------------------------------------------------------------------
// 游戏流程
// ---------------------------------------------------------------------------
function startGame(room) {
  const territories = buildTerritories();
  territories.forEach((t) => {
    t.owner = null;
    t.troops = randInt(NEUTRAL_MIN, NEUTRAL_MAX);
  });

  // 按加入顺序分配出生点
  let slotIdx = 0;
  for (const p of room.players) {
    if (slotIdx >= START_SLOTS.length) break;
    const [q, r] = START_SLOTS[slotIdx++];
    const t = territories.find((x) => x.q === q && x.r === r);
    t.owner = p.id;
    t.troops = START_TROOPS;
  }

  room.game = {
    territories,
    armies: [],
    over: false,
    winner: null,
    overAt: null,
    armySeq: 1,
  };
  room.state = 'playing';
  broadcast(room, { type: 'started' });
}

// 派兵：从 from 向 to 派出一支军队（一次性，50% 兵力）
function dispatch(room, playerId, fromId, toId) {
  const g = room.game;
  const from = g.territories[fromId];
  const to = g.territories[toId];
  if (!from || !to || fromId === toId) return false;
  if (from.owner !== playerId) return false;
  if (!from.neighbors.includes(toId)) return false;

  const amount = Math.max(1, Math.round(from.troops * DISPATCH_FRACTION));
  if (amount < 1 || amount >= from.troops) return false; // 至少留 1 兵守家

  from.troops -= amount;

  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const dist = Math.hypot(dx, dy) || 1;

  g.armies.push({
    id: g.armySeq++,
    owner: playerId,
    from: fromId,
    to: toId,
    troops: amount,
    progress: 0,
    dist,
    sx: from.x,
    sy: from.y,
    ex: to.x,
    ey: to.y,
    x: from.x,
    y: from.y,
  });
  return true;
}

function resolveArrival(room, a) {
  const t = room.game.territories[a.to];

  if (t.owner === a.owner) {
    // 增援自己：直接合并
    t.troops += a.troops;
    return;
  }

  // 攻击（敌方或中立）
  if (a.troops > t.troops) {
    t.owner = a.owner;
    t.troops = a.troops - t.troops;
  } else if (a.troops === t.troops) {
    // 平局：守方获胜，但兵力清零（军队被消灭）
    t.troops = 0;
  } else {
    t.troops -= a.troops;
  }
}

function checkWin(room) {
  const g = room.game;
  if (g.over) return;
  const anyNeutral = g.territories.some((t) => t.owner == null);
  if (anyNeutral) return;

  const owners = new Set(g.territories.map((t) => t.owner));
  if (owners.size === 1) {
    g.over = true;
    g.winner = [...owners][0];
    g.overAt = Date.now() + REMATCH_DELAY_MS;
    broadcast(room, { type: 'gameover', winner: g.winner });
  }
}

function update(room, dt) {
  const g = room.game;
  if (g.over) {
    if (Date.now() >= g.overAt) startGame(room);
    return;
  }

  // 领土增长
  for (const t of g.territories) {
    if (t.owner != null) {
      t.troops = Math.min(TROOP_CAP, t.troops + GROWTH_PER_SEC * dt);
    }
  }

  // 军队移动 & 到达结算（军队之间互不影响、不抵消）
  for (let i = g.armies.length - 1; i >= 0; i--) {
    const a = g.armies[i];
    a.progress += (ARMY_SPEED * dt) / a.dist;
    if (a.progress >= 1) {
      resolveArrival(room, a);
      g.armies.splice(i, 1);
    } else {
      a.x = a.sx + (a.ex - a.sx) * a.progress;
      a.y = a.sy + (a.ey - a.sy) * a.progress;
    }
  }

  checkWin(room);
}

// ---------------------------------------------------------------------------
// 消息 / 广播
// ---------------------------------------------------------------------------
function send(ws, obj) {
  if (ws && ws.readyState === ws.OPEN) {
    ws.send(JSON.stringify(obj));
  }
}

function broadcast(room, obj) {
  const data = JSON.stringify(obj);
  for (const p of room.players) {
    if (p.ws && p.ws.readyState === p.ws.OPEN) {
      p.ws.send(data);
    }
  }
}

function roomPayload(room) {
  return {
    type: 'room',
    code: room.code,
    hostId: room.hostId,
    state: room.state,
    players: room.players.map((p) => ({ id: p.id, name: p.name, color: p.color })),
  };
}

function statePayload(room) {
  const g = room.game;
  return {
    type: 'state',
    territories: g.territories.map((t) => ({
      id: t.id,
      x: t.x,
      y: t.y,
      owner: t.owner,
      troops: Math.floor(t.troops),
      neighbors: t.neighbors,
    })),
    armies: g.armies.map((a) => ({
      id: a.id,
      owner: a.owner,
      troops: a.troops,
      x: a.x,
      y: a.y,
      from: a.from,
      to: a.to,
    })),
    over: g.over,
    winner: g.winner,
  };
}

function handleMessage(ws, msg) {
  switch (msg.type) {
    case 'create': {
      const code = genCode();
      const player = makePlayer(ws, msg.name, 0);
      const room = { code, hostId: player.id, players: [player], state: 'lobby', game: null };
      rooms.set(code, room);
      ws.roomCode = code;
      ws.playerId = player.id;
      send(ws, { type: 'created', code, playerId: player.id, color: player.color });
      broadcast(room, roomPayload(room));
      break;
    }

    case 'join': {
      const room = rooms.get(String(msg.code || '').toUpperCase().trim());
      if (!room) return send(ws, { type: 'error', message: '房间不存在，请检查房间号' });
      if (room.state !== 'lobby') return send(ws, { type: 'error', message: '游戏已开始，无法加入' });
      if (room.players.length >= MAX_PLAYERS) return send(ws, { type: 'error', message: '房间已满' });

      const player = makePlayer(ws, msg.name, room.players.length);
      room.players.push(player);
      ws.roomCode = room.code;
      ws.playerId = player.id;
      send(ws, { type: 'joined', code: room.code, playerId: player.id, color: player.color });
      broadcast(room, roomPayload(room));
      break;
    }

    case 'start': {
      const room = rooms.get(ws.roomCode);
      if (!room) return;
      if (ws.playerId !== room.hostId) return send(ws, { type: 'error', message: '只有房主可以开始游戏' });
      if (room.state !== 'lobby') return;
      if (room.players.length < 2) return send(ws, { type: 'error', message: '至少需要 2 名玩家才能开始' });
      startGame(room);
      break;
    }

    case 'dispatch': {
      const room = rooms.get(ws.roomCode);
      if (!room || room.state !== 'playing' || !room.game || room.game.over) return;
      dispatch(room, ws.playerId, Number(msg.from), Number(msg.to));
      break;
    }

    default:
      break;
  }
}

// ---------------------------------------------------------------------------
// HTTP 静态文件 + WebSocket
// ---------------------------------------------------------------------------
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

const server = http.createServer((req, res) => {
  let urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
  if (urlPath === '/') urlPath = '/index.html';
  const filePath = path.normalize(path.join(PUBLIC_DIR, urlPath));
  if (!filePath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }
  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('404 Not Found');
      return;
    }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream' });
    res.end(data);
  });
});

const wss = new WebSocketServer({ server, path: '/ws' });

wss.on('connection', (ws) => {
  ws.on('message', (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }
    handleMessage(ws, msg);
  });

  ws.on('close', () => {
    const room = rooms.get(ws.roomCode);
    if (!room) return;
    const idx = room.players.findIndex((p) => p.id === ws.playerId);
    if (idx === -1) return;
    const player = room.players[idx];
    room.players.splice(idx, 1);

    if (room.game) {
      for (const t of room.game.territories) {
        if (t.owner === player.id) t.owner = null; // 离开后领土变中立
      }
      room.game.armies = room.game.armies.filter((a) => a.owner !== player.id);
      checkWin(room);
    }

    if (room.players.length === 0) {
      rooms.delete(room.code);
      return;
    }
    if (room.hostId === player.id) room.hostId = room.players[0].id;
    broadcast(room, roomPayload(room));
  });
});

// 主循环
setInterval(() => {
  for (const room of rooms.values()) {
    if (room.state === 'playing' && room.game) {
      update(room, TICK_MS / 1000);
      broadcast(room, statePayload(room));
    }
  }
}, TICK_MS);

// 心跳：定期 ping 以清理死连接
setInterval(() => {
  for (const client of wss.clients) {
    if (client.isAlive === false) {
      client.terminate();
      continue;
    }
    client.isAlive = false;
    client.ping();
  }
}, 30000);
wss.on('connection', (ws) => {
  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });
});

server.listen(PORT, '0.0.0.0', () => {
  console.log('======================================================');
  console.log('  征服城邦 · 联机版 已启动');
  console.log(`  本机访问:   http://127.0.0.1:${PORT}`);
  const nets = os.networkInterfaces();
  for (const name of Object.keys(nets)) {
    for (const net of nets[name] || []) {
      if (net.family === 'IPv4' && !net.internal) {
        console.log(`  局域网访问: http://${net.address}:${PORT}`);
      }
    }
  }
  console.log('======================================================');
});
