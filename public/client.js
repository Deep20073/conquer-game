/* ============================================================================
 *  征服城邦 · 联机版 —— 客户端
 * ==========================================================================*/
(() => {
  'use strict';

  // 与服务端保持一致
  const HEX_SIZE = 44;
  const TICK_MS = 100;
  const NEUTRAL_COLOR = '#3f4a63';
  const DISPATCH_FRACTION = 0.5;

  const canvas = document.getElementById('game-canvas');
  const ctx = canvas.getContext('2d');
  const stage = document.getElementById('stage');

  const startScreen = document.getElementById('start-screen');
  const lobbyScreen = document.getElementById('lobby-screen');
  const overScreen = document.getElementById('over-screen');
  const roomInfo = document.getElementById('room-info');
  const roomCodeEl = document.getElementById('room-code');
  const lobbyCodeEl = document.getElementById('lobby-code');
  const lobbyPlayersEl = document.getElementById('lobby-players');
  const startBtn = document.getElementById('start-btn');
  const lobbyWaitEl = document.getElementById('lobby-wait');
  const playersEl = document.getElementById('players');
  const toastEl = document.getElementById('toast');
  const overTitle = document.getElementById('over-title');
  const overDetail = document.getElementById('over-detail');

  const nameInput = document.getElementById('name-input');
  const createBtn = document.getElementById('create-btn');
  const joinBtn = document.getElementById('join-btn');
  const joinCode = document.getElementById('join-code');
  const copyBtn = document.getElementById('copy-btn');
  const leaveBtn = document.getElementById('leave-btn');

  // ---------------- 状态 ----------------
  let ws = null;
  let me = { id: null, color: null };
  let room = { code: null, hostId: null, players: [] };
  let phase = 'start'; // start | lobby | playing | over

  let territories = [];
  let armies = [];
  let prevArmies = new Map();
  let lastStateTime = 0;

  let mapW = 800, mapH = 600, viewScale = 1, dpr = 1, sized = false;

  let drag = null; // { sourceId, x, y }
  const chipRefs = new Map();
  let lastStatsRender = 0;

  // ---------------- 连接 ----------------
  function connect() {
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    ws = new WebSocket(`${proto}://${location.host}/ws`);

    ws.onopen = () => {};

    ws.onmessage = (ev) => {
      let msg;
      try { msg = JSON.parse(ev.data); } catch { return; }
      onMessage(msg);
    };

    ws.onclose = () => {
      if (phase !== 'start') {
        showToast('与服务器的连接已断开');
        resetToStart();
      }
    };
  }

  function onMessage(msg) {
    switch (msg.type) {
      case 'created':
        me.id = msg.playerId;
        me.color = msg.color;
        room.code = msg.code;
        showLobby();
        break;

      case 'joined':
        me.id = msg.playerId;
        me.color = msg.color;
        room.code = msg.code;
        showLobby();
        break;

      case 'room':
        room.code = msg.code;
        room.hostId = msg.hostId;
        room.players = msg.players || [];
        renderRoomInfo();
        renderLobby();
        renderPlayers();
        break;

      case 'started':
        prevArmies.clear();
        lastStateTime = 0;
        drag = null;
        phase = 'playing';
        showPlaying();
        break;

      case 'state':
        onState(msg);
        break;

      case 'gameover': {
        phase = 'over';
        drag = null;
        const winner = room.players.find((p) => p.id === msg.winner);
        const name = winner ? winner.name : '未知玩家';
        if (msg.winner === me.id) {
          overTitle.textContent = '🎉 你获胜了！';
          overDetail.textContent = '你占领了全部领土';
        } else {
          overTitle.textContent = '🏆 对战结束';
          overDetail.textContent = `${name} 占领了全部领土`;
        }
        overScreen.classList.remove('hidden');
        break;
      }

      case 'error':
        showToast(msg.message || '出错了');
        break;

      default:
        break;
    }
  }

  function onState(msg) {
    prevArmies = new Map(armies.map((a) => [a.id, { x: a.x, y: a.y }]));
    armies = msg.armies || [];
    territories = msg.territories || [];
    lastStateTime = performance.now();

    if (!sized && territories.length) {
      computeMapSize();
      layout();
      sized = true;
    }

    const now = performance.now();
    if (now - lastStatsRender > 300) {
      lastStatsRender = now;
      renderPlayers();
    }
  }

  function resetToStart() {
    phase = 'start';
    room = { code: null, hostId: null, players: [] };
    territories = [];
    armies = [];
    prevArmies.clear();
    startScreen.classList.remove('hidden');
    lobbyScreen.classList.add('hidden');
    overScreen.classList.add('hidden');
    roomInfo.classList.add('hidden');
    playersEl.innerHTML = '';
    chipRefs.clear();
  }

  // ---------------- 界面 ----------------
  function showLobby() {
    phase = 'lobby';
    startScreen.classList.add('hidden');
    lobbyScreen.classList.remove('hidden');
    overScreen.classList.add('hidden');
    roomInfo.classList.remove('hidden');
    renderRoomInfo();
    renderLobby();
  }

  function showPlaying() {
    startScreen.classList.add('hidden');
    lobbyScreen.classList.add('hidden');
    overScreen.classList.add('hidden');
    roomInfo.classList.remove('hidden');
    renderPlayers();
  }

  function renderRoomInfo() {
    roomCodeEl.textContent = room.code || '----';
    lobbyCodeEl.textContent = room.code || '----';
  }

  function renderLobby() {
    lobbyPlayersEl.innerHTML = '';
    for (const p of room.players) {
      const li = document.createElement('li');
      const dot = document.createElement('span');
      dot.className = 'dot';
      dot.style.background = p.color;
      const name = document.createElement('span');
      name.textContent = p.name;
      li.appendChild(dot);
      li.appendChild(name);
      if (p.id === room.hostId) {
        const tag = document.createElement('span');
        tag.className = 'host-tag';
        tag.textContent = '房主';
        li.appendChild(tag);
      }
      lobbyPlayersEl.appendChild(li);
    }

    const isHost = me.id === room.hostId;
    startBtn.classList.toggle('hidden', !isHost);
    lobbyWaitEl.classList.toggle('hidden', isHost);
  }

  function renderPlayers() {
    if (!room.players.length) { playersEl.innerHTML = ''; chipRefs.clear(); return; }

    const stats = new Map();
    for (const p of room.players) stats.set(p.id, { n: 0, troops: 0 });
    for (const t of territories) {
      const s = stats.get(t.owner);
      if (s) { s.n++; s.troops += t.troops; }
    }

    // 结构变了就重建
    let needRebuild = chipRefs.size !== room.players.length;
    if (!needRebuild) {
      for (const p of room.players) {
        if (!chipRefs.has(p.id) || chipRefs.get(p.id).dataset.name !== p.name) {
          needRebuild = true;
          break;
        }
      }
    }

    if (needRebuild) {
      playersEl.innerHTML = '';
      chipRefs.clear();
      for (const p of room.players) {
        const chip = document.createElement('div');
        chip.className = 'player-chip' + (p.id === me.id ? ' me' : '');
        chip.dataset.name = p.name;
        const dot = document.createElement('span');
        dot.className = 'dot';
        dot.style.background = p.color;
        const name = document.createElement('span');
        name.className = 'pname';
        name.textContent = p.name;
        const stat = document.createElement('span');
        stat.className = 'pstat';
        chip.appendChild(dot);
        chip.appendChild(name);
        chip.appendChild(stat);
        playersEl.appendChild(chip);
        chipRefs.set(p.id, chip);
      }
    }

    for (const p of room.players) {
      const chip = chipRefs.get(p.id);
      if (!chip) continue;
      const stat = chip.querySelector('.pstat');
      const s = stats.get(p.id);
      stat.textContent = territories.length ? `${s.n}地 · ${s.troops}兵` : '';
    }
  }

  let toastTimer = null;
  function showToast(text) {
    toastEl.textContent = text;
    toastEl.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.add('hidden'), 2600);
  }

  // ---------------- 画布布局 ----------------
  function computeMapSize() {
    let maxX = 0, maxY = 0;
    for (const t of territories) {
      maxX = Math.max(maxX, t.x);
      maxY = Math.max(maxY, t.y);
    }
    mapW = maxX + HEX_SIZE * 1.6;
    mapH = maxY + HEX_SIZE * 1.6;
  }

  function layout() {
    const w = stage.clientWidth || 600;
    const h = stage.clientHeight || 400;
    viewScale = Math.min(w / mapW, h / mapH) * 0.96;
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.max(1, Math.round(mapW * dpr));
    canvas.height = Math.max(1, Math.round(mapH * dpr));
    canvas.style.width = Math.round(mapW * viewScale) + 'px';
    canvas.style.height = Math.round(mapH * viewScale) + 'px';
  }

  // ---------------- 坐标 / 命中 ----------------
  function toLogical(e) {
    const rect = canvas.getBoundingClientRect();
    return {
      x: (e.clientX - rect.left) / viewScale,
      y: (e.clientY - rect.top) / viewScale,
    };
  }

  function territoryAt(x, y) {
    const rr = HEX_SIZE * 0.95;
    for (const t of territories) {
      const dx = t.x - x, dy = t.y - y;
      if (dx * dx + dy * dy <= rr * rr) return t;
    }
    return null;
  }

  function playerColor(id) {
    const p = room.players.find((x) => x.id === id);
    return p ? p.color : '#94a3b8';
  }

  // ---------------- 渲染 ----------------
  function hexPath(cx, cy, r) {
    ctx.beginPath();
    for (let i = 0; i < 6; i++) {
      const a = (Math.PI / 180) * (60 * i - 90);
      const x = cx + r * Math.cos(a);
      const y = cy + r * Math.sin(a);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.closePath();
  }

  function draw() {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, mapW, mapH);

    // 连接线
    ctx.strokeStyle = 'rgba(120,135,170,0.18)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    const seen = new Set();
    for (const t of territories) {
      for (const n of t.neighbors) {
        const key = n < t.id ? `${n}-${t.id}` : `${t.id}-${n}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const o = territories[n];
        if (!o) continue;
        ctx.moveTo(t.x, t.y);
        ctx.lineTo(o.x, o.y);
      }
    }
    ctx.stroke();

    // 领土
    for (const t of territories) {
      const color = t.owner == null ? NEUTRAL_COLOR : playerColor(t.owner);
      hexPath(t.x, t.y, HEX_SIZE);
      ctx.fillStyle = color;
      ctx.fill();

      if (t.owner != null) {
        ctx.lineWidth = t.owner === me.id ? 2.6 : 1.4;
        ctx.strokeStyle = t.owner === me.id ? '#ffffff' : 'rgba(255,255,255,0.28)';
        ctx.stroke();
      } else {
        ctx.lineWidth = 1.2;
        ctx.strokeStyle = 'rgba(0,0,0,0.35)';
        ctx.stroke();
      }

      // 兵力数字
      const size = t.troops >= 100 ? 13 : 15;
      ctx.fillStyle = '#ffffff';
      ctx.font = `700 ${size}px system-ui, "PingFang SC", sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.shadowColor = 'rgba(0,0,0,0.75)';
      ctx.shadowBlur = 3;
      ctx.fillText(String(t.troops), t.x, t.y + 0.5);
      ctx.shadowBlur = 0;
    }

    // 军队（插值平滑移动）
    const alpha = lastStateTime ? Math.min(1, (performance.now() - lastStateTime) / TICK_MS) : 1;
    for (const a of armies) {
      const prev = prevArmies.get(a.id);
      let x = a.x, y = a.y;
      if (prev) {
        x = prev.x + (a.x - prev.x) * alpha;
        y = prev.y + (a.y - prev.y) * alpha;
      }
      const color = playerColor(a.owner);
      ctx.beginPath();
      ctx.arc(x, y, 9, 0, Math.PI * 2);
      ctx.fillStyle = color;
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = '#ffffff';
      ctx.stroke();

      ctx.fillStyle = '#ffffff';
      ctx.font = '700 11px system-ui, "PingFang SC", sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.shadowColor = 'rgba(0,0,0,0.8)';
      ctx.shadowBlur = 2;
      ctx.fillText(String(a.troops), x, y + 0.5);
      ctx.shadowBlur = 0;
    }

    // 拖拽线
    if (drag) {
      const src = territories[drag.sourceId];
      if (src) {
        const target = territoryAt(drag.x, drag.y);
        const valid = target && target.id !== drag.sourceId && src.neighbors.includes(target.id);
        const amount = Math.max(1, Math.round(src.troops * DISPATCH_FRACTION));

        ctx.strokeStyle = 'rgba(255,255,255,0.85)';
        ctx.lineWidth = 2;
        ctx.setLineDash([6, 6]);
        ctx.beginPath();
        ctx.moveTo(src.x, src.y);
        ctx.lineTo(drag.x, drag.y);
        ctx.stroke();
        ctx.setLineDash([]);

        if (valid) {
          hexPath(target.x, target.y, HEX_SIZE + 4);
          ctx.lineWidth = 3;
          ctx.strokeStyle = '#ffffff';
          ctx.stroke();
        }

        ctx.fillStyle = '#ffffff';
        ctx.font = '700 13px system-ui, "PingFang SC", sans-serif';
        ctx.textAlign = 'left';
        ctx.shadowColor = 'rgba(0,0,0,0.9)';
        ctx.shadowBlur = 3;
        ctx.fillText(`→ ${amount}`, drag.x + 12, drag.y + 4);
        ctx.shadowBlur = 0;
      }
    }
  }

  function loop() {
    draw();
    requestAnimationFrame(loop);
  }

  // ---------------- 输入 ----------------
  function onPointerDown(e) {
    if (phase !== 'playing') return;
    const p = toLogical(e);
    const t = territoryAt(p.x, p.y);
    if (!t || t.owner !== me.id) return;
    if (t.troops < 2) {
      showToast('兵力不足（至少 2 兵才能派兵）');
      return;
    }
    drag = { sourceId: t.id, x: p.x, y: p.y };
    e.preventDefault();
  }

  function onPointerMove(e) {
    if (!drag) return;
    const p = toLogical(e);
    drag.x = p.x;
    drag.y = p.y;
    e.preventDefault();
  }

  function onPointerUp(e) {
    if (!drag) return;
    const p = toLogical(e);
    const src = territories[drag.sourceId];
    const target = territoryAt(p.x, p.y);
    if (src && target && target.id !== drag.sourceId && src.neighbors.includes(target.id)) {
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'dispatch', from: drag.sourceId, to: target.id }));
      }
    }
    drag = null;
  }

  canvas.addEventListener('pointerdown', onPointerDown);
  canvas.addEventListener('pointermove', onPointerMove);
  canvas.addEventListener('pointerup', onPointerUp);
  canvas.addEventListener('pointercancel', () => { drag = null; });

  // ---------------- 按钮 ----------------
  const savedName = localStorage.getItem('conquer-name') || '';
  nameInput.value = savedName;

  function currentName() {
    const n = nameInput.value.trim() || '玩家' + Math.floor(Math.random() * 1000);
    localStorage.setItem('conquer-name', n);
    return n;
  }

  createBtn.addEventListener('click', () => {
    if (!ws || ws.readyState !== WebSocket.OPEN) { showToast('正在连接服务器…'); return; }
    ws.send(JSON.stringify({ type: 'create', name: currentName() }));
  });

  joinBtn.addEventListener('click', () => {
    const code = joinCode.value.trim().toUpperCase();
    if (!code) { showToast('请输入房间号'); return; }
    if (!ws || ws.readyState !== WebSocket.OPEN) { showToast('正在连接服务器…'); return; }
    ws.send(JSON.stringify({ type: 'join', code, name: currentName() }));
  });

  startBtn.addEventListener('click', () => {
    if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'start' }));
  });

  leaveBtn.addEventListener('click', () => {
    if (ws) ws.close();
    resetToStart();
  });

  copyBtn.addEventListener('click', () => {
    const code = room.code || '';
    if (!code) return;
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(code).then(() => showToast('已复制房间号 ' + code));
    } else {
      showToast('房间号：' + code);
    }
  });

  nameInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') createBtn.click();
  });
  joinCode.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') joinBtn.click();
  });

  window.addEventListener('resize', () => { if (sized) layout(); });

  // ---------------- 启动 ----------------
  connect();
  loop();
})();
