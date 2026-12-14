// 端到端自测：两名玩家 创建房间→加入→开始→派兵→军队移动→到达结算
// 使用“顺序消费”避免匹配到队列中的旧状态。
'use strict';
const WebSocket = require('ws');
const URL = 'ws://127.0.0.1:3000/ws';

function client() {
  const ws = new WebSocket(URL);
  const inbox = [];
  let seen = 0;
  const waiters = [];

  function pump() {
    for (let i = 0; i < waiters.length; i++) {
      const w = waiters[i];
      for (let j = seen; j < inbox.length; j++) {
        if (w.pred(inbox[j])) {
          waiters.splice(i, 1);
          seen = j + 1;
          w.resolve(inbox[j]);
          pump();
          return;
        }
      }
    }
  }

  ws.on('message', (d) => { inbox.push(JSON.parse(d.toString())); pump(); });

  const waitFor = (pred, timeout = 8000) => new Promise((resolve, reject) => {
    const w = { pred, resolve };
    waiters.push(w);
    setTimeout(() => {
      const i = waiters.indexOf(w);
      if (i >= 0) { waiters.splice(i, 1); reject(new Error('waitFor timeout')); }
    }, timeout);
    pump();
  });

  const last = () => inbox[inbox.length - 1];
  return { ws, inbox, waitFor, last, send: (o) => ws.send(JSON.stringify(o)) };
}

(async () => {
  const A = client();
  const B = client();
  await Promise.all([
    new Promise((r) => A.ws.on('open', r)),
    new Promise((r) => B.ws.on('open', r)),
  ]);
  console.log('[1] 两个客户端已连接');

  A.send({ type: 'create', name: 'Alice' });
  const created = await A.waitFor((m) => m.type === 'created');
  console.log('[2] 房间已创建，房间号 =', created.code);

  B.send({ type: 'join', code: created.code, name: 'Bob' });
  await B.waitFor((m) => m.type === 'joined');
  await A.waitFor((m) => m.type === 'room' && m.players.length === 2);
  console.log('[3] Bob 已加入，当前 2 名玩家');

  A.send({ type: 'start' });
  await A.waitFor((m) => m.type === 'started');
  const st = await A.waitFor((m) => m.type === 'state');
  console.log('[4] 游戏已开始，领土数 =', st.territories.length);
  if (st.territories.length !== 37) throw new Error('领土数应为 37');

  const mine = st.territories.find((t) => t.owner === created.playerId);
  if (!mine) throw new Error('Alice 未获得出生点');
  console.log('[5] Alice 出生领土 id=', mine.id, '兵力=', mine.troops, '邻接=', mine.neighbors.length);

  const targetId = mine.neighbors[0];
  const before = st.territories[targetId];
  console.log('[6] 目标领土', targetId, '初始：中立, 兵力', before.troops);

  A.send({ type: 'dispatch', from: mine.id, to: targetId });
  const withArmy = await A.waitFor((m) => m.type === 'state' && m.armies.length > 0);
  const army = withArmy.armies[0];
  console.log('[7] 军队已派出：兵力=', army.troops, ', from', army.from, '→ to', army.to);
  const expect = Math.round(mine.troops * 0.5);
  if (army.troops !== expect) throw new Error(`派出兵力应为 ${expect}，实际 ${army.troops}`);

  // 等待到达：军队清空后的第一条 state
  const arrived = await A.waitFor((m) => m.type === 'state' && m.armies.length === 0);
  const after = arrived.territories[targetId];
  console.log('[8] 军队到达结算后：owner=',
    after.owner === created.playerId ? 'Alice' : (after.owner == null ? '中立' : 'Bob'),
    ', 兵力=', after.troops);

  // 校验结算数学：5 < before.troops 时应减少，等于/大于时被占领
  const expectedAfter = (army.troops > before.troops)
    ? { owner: created.playerId, troops: army.troops - before.troops }
    : (army.troops === before.troops)
      ? { owner: before.owner, troops: 0 }
      : { owner: before.owner, troops: before.troops - army.troops };
  if (after.troops !== expectedAfter.troops || after.owner !== expectedAfter.owner) {
    throw new Error(`结算错误：期望 owner=${expectedAfter.owner} troops=${expectedAfter.troops}，实际 owner=${after.owner} troops=${after.troops}`);
  }
  console.log('   ✓ 结算数学正确');

  // 非法派兵：自己→自己、非己方起点、非邻接，均不应产生军队
  const startArmies = A.last().armies.length;
  A.send({ type: 'dispatch', from: mine.id, to: mine.id });
  A.send({ type: 'dispatch', from: targetId, to: mine.id });
  const farId = st.territories.find((t) => !mine.neighbors.includes(t.id) && t.id !== mine.id).id;
  A.send({ type: 'dispatch', from: mine.id, to: farId });
  await new Promise((r) => setTimeout(r, 400));
  const illegalArmies = A.last().armies.length;
  if (illegalArmies !== startArmies) throw new Error('非法派兵不应产生军队');
  console.log('[9] 非法派兵（自己→自己 / 非己方起点 / 非邻接）均被拒绝 ✓');

  console.log('\n✅ 自测通过：房间/加入/开始/派兵/移动/结算 全部正常');
  A.ws.close();
  B.ws.close();
  process.exit(0);
})().catch((e) => {
  console.error('❌ 自测失败：', e.message || e);
  process.exit(1);
});
