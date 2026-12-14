// 题库逻辑一致性检查：把每个局面的整棵树和两种座位各走一遍，
// 核对行动顺序、底池与投入、公共牌衔接、范围显示是否自洽。
//
// 用法：node tools/consistency-check.mjs
import fs from 'node:fs';
import { manifest, loadSpots } from '../tests/helpers.mjs';
import { getActions, walkToHero, sampleIndex, streetOf } from '../docs/core.js';

const profiles = await loadSpots();
const lineById = Object.fromEntries(manifest.lines.map(l => [l.id, l]));
const lineDefs = Object.fromEntries(JSON.parse(fs.readFileSync(new URL('./spots/lines.json', import.meta.url), 'utf8')).map(l => [l.id, l]));
const problems = [];
const note = (where, msg) => problems.push(`${where}: ${msg}`);
const near = (a, b, eps = 0.011) => Math.abs(a - b) <= eps;
const RANK = '23456789TJQKA', SUIT = 'cdhs';
const cardId = c => RANK.indexOf(c[0]) * 4 + SUIT.indexOf(c[1]);
let seed = 12345;
const rng = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
const stats = { nodes: 0, hands: 0, decisions: 0, lines: 0, ended: {} };

for (const p of profiles) {
  const [lineId, flop] = p.id.split('__');
  const line = lineById[lineId];
  const rootKey = `${flop}-root`;
  const root = p.nodes[rootKey];

  // 翻前行动线：最后一步必须是跟注（双方投入拉平）；翻牌后的行动顺序按座位，
  // 不在位一方必须是在位一方之前的座位（SB < BB < UTG … < CO < BTN）。
  const last = line.preflop.at(-1);
  if (!last[1].startsWith('跟注')) note(p.id, `翻前行动线最后一步不是跟注：${last}`);
  const postflopOrder = { SB: 0, BB: 1, UTG: 2, 'UTG+1': 3, 'UTG+2': 4, LJ: 5, HJ: 6, CO: 7, BTN: 8 };
  if (!(postflopOrder[p.oop] < postflopOrder[p.ip])) note(p.id, `不在位 ${p.oop} 并不在在位 ${p.ip} 之前行动`);
  if (!line.preflop.every(([actor]) => actor === p.oop || actor === p.ip)) note(p.id, '翻前行动线里有本线之外的位置');
  // 底池 = 双方翻前投入 × 2 + 弃牌方留下的盲注；剩余筹码 = 100 − 翻前投入。
  const def = lineDefs[lineId];
  if (!def) note(p.id, '行动线没有登记在 lines.json 里');
  else {
    if (!near(p.potBB, def.put * 2 + def.dead)) note(p.id, `底池 ${p.potBB} 应为 ${def.put * 2 + def.dead}`);
    if (!near(p.remainingBB, 100 - def.put)) note(p.id, `剩余筹码 ${p.remainingBB} 应为 ${100 - def.put}`);
  }

  // 整棵树的结构检查
  for (const [key, node] of Object.entries(p.nodes)) {
    stats.nodes++;
    const where = `${p.id}/${key}`;
    if (new Set(node.board).size !== node.board.length) note(where, '公共牌重复');
    if (node.chance) {
      if (node.children.length !== node.actions.length) note(where, '发牌节点分支数与牌数不一致');
      node.children.forEach((childKey, i) => {
        const child = p.nodes[childKey];
        if (!child) return note(where, '发牌分支悬空');
        if (child.board.length !== node.board.length + 1 || !node.board.every(c => child.board.includes(c))) return note(where, `发牌后公共牌不是多一张：${node.board} -> ${child.board}`);
        const added = child.board.find(c => !node.board.includes(c));
        if (node.actions[i] !== `Card(${cardId(added)})`) note(where, `发牌动作 ${node.actions[i]} 与实际发出的 ${added} 不一致`);
        if (node.pot !== child.pot || node.invested.join() !== child.invested.join()) note(where, '发牌前后底池或投入变了');
      });
      continue;
    }
    if (node.terminal) continue;
    if (node.player !== 0 && node.player !== 1) note(where, '行动方不是 0/1');
    // 至少两个动作：只剩「过牌」的节点是反主动下注尺度没配造成的。
    if (node.actions.length < 2) note(where, `只有 ${node.actions.length} 个动作：${node.actions.join('/')}`);
    if (node.hands.some(h => node.board.some(c => h.includes(c)))) note(where, '手牌与公共牌冲突');
    if (!near(node.pot, p.potBB + node.invested[0] + node.invested[1])) note(where, `底池 ${node.pot} 与投入 ${node.invested} 对不上（起始底池 ${p.potBB}）`);
    if (node.invested.some(v => v < -1e-9 || v > p.remainingBB + 1e-9)) note(where, `投入超出剩余筹码：${node.invested}`);
    if (!near(node.invested[0], node.invested[1]) && node.board.length === 5 && node.children.some(c => p.nodes[c]?.chance)) note(where, '河牌行动后还有发牌节点');
    node.actions.forEach((label, i) => {
      const child = p.nodes[node.children[i]];
      if (!child) return note(where, `动作 ${label} 的子节点悬空`);
      const dPot = child.pot - node.pot;
      const dInv = (child.invested[0] - node.invested[0]) + (child.invested[1] - node.invested[1]);
      if (!near(dPot, dInv)) note(where, `动作 ${label} 后底池增量 ${dPot.toFixed(3)} 与投入增量 ${dInv.toFixed(3)} 不一致`);
      if (child.chance && !near(child.invested[0], child.invested[1])) note(where, `动作 ${label} 后本街结束，但双方投入不等：${child.invested}`);
      if (!child.chance && !child.terminal && child.player === node.player) note(where, `动作 ${label} 之后还是同一行动方`);
      if (child.terminal && child.invested[node.player] < node.invested[node.player] - 1e-9) note(where, `动作 ${label} 的终局节点投入减少`);
    });
  }

  // 两种座位各走一遍
  for (const side of ['oop', 'ip']) {
    const heroPlayer = side === 'oop' ? 0 : 1;
    const hero = side === 'oop' ? p.oop : p.ip, villain = side === 'oop' ? p.ip : p.oop;
    const start = p.starts[side];
    const startNode = p.nodes[start];
    if (!startNode || startNode.player !== heroPlayer) note(p.id, `${side} 起始节点行动方不对`);
    if (side === 'ip') {
      const check = root.actions.indexOf('Check');
      if (root.children[check] !== start) note(p.id, '在位起始节点不是对手过牌之后的节点');
      if (!(root.overall[check] > 0)) note(p.id, '对手过牌的整体频率为 0，在位却从过牌后开始');
    } else if (start !== rootKey) note(p.id, '不在位起始节点不是翻牌根节点');
    if (Math.abs(startNode.invested[0]) > 1e-9 || Math.abs(startNode.invested[1]) > 1e-9) note(p.id, `${side} 起始节点已有投入：${startNode.invested}`);

    const pool = p.handPool[side];
    for (let n = 0; n < Math.min(60, pool.length); n++) {
      const hand = pool[(n * 13) % pool.length];
      stats.hands++;
      let key = start;
      for (let step = 0; step < 16; step++) {
        const node = p.nodes[key];
        const where = `${p.id} ${hero}(${side}) ${hand} ${key}`;
        if (!node || node.terminal || node.chance) { note(where, '走到了非决策节点'); break; }
        if (node.player !== heroPlayer) { note(where, '轮到玩家时行动方不是玩家'); break; }
        const acts = getActions(p, key, hand);
        if (!acts.length) { note(where, '玩家没有可用动作'); break; }
        if (Math.abs(acts.reduce((s, a) => s + a.frequency, 0) - 1) > 2e-3) note(where, '动作频率之和不为 1');
        const chosen = acts[sampleIndex(acts.map(a => a.frequency), rng)];
        stats.decisions++;
        if (chosen.frequency <= 0) { note(where, '抽到了零频率动作'); break; }
        const walk = walkToHero(p, chosen.next, heroPlayer, rng, hand);
        let prevActor = hero, prevStreet = streetOf(node.board);
        for (const e of walk.events) {
          if (e.actor !== villain) note(where, `行动线里出现玩家自己的动作：${e.actor} ${e.text}`);
          if (e.street === prevStreet && e.actor === prevActor) note(where, `同一街同一方连续行动：${e.actor} ${e.text}`);
          if (e.street !== prevStreet && e.actor !== p.oop) note(where, `新的一街不是不在位一方先行动：${e.actor} ${e.text}`);
          prevActor = e.actor; prevStreet = e.street;
        }
        key = walk.key;
        if (walk.ended) {
          const reason = walk.reason || '(空)';
          stats.ended[reason] = (stats.ended[reason] || 0) + 1;
          if (!walk.reason) note(where, '结束原因为空');
          if (!['对手弃牌，本手结束', '摊牌，本手结束', '这条行动线出现概率很低，后续街未收录'].includes(walk.reason) && !/^题库这条线的(转牌|河牌)只收录了 .+，(正好|都)在你手里，发不出\1，本手结束$/.test(walk.reason)) note(where, `未知的结束原因：${walk.reason}`);
          break;
        }
      }
      stats.lines++;
    }
  }
}

console.log(`检查 ${profiles.length} 个局面、${stats.nodes} 个节点、${stats.hands} 手牌、${stats.decisions} 个玩家决策、${stats.lines} 条行动线`);
console.log('结束原因分布：', stats.ended);
for (const natural of ['对手弃牌，本手结束', '摊牌，本手结束']) {
  if (!stats.ended[natural]) problems.push(`没有任何一手牌以「${natural}」结束`);
}
if (problems.length) {
  console.log(`\n发现 ${problems.length} 个问题：`);
  const seen = new Map();
  for (const msg of problems) { const k = msg.replace(/[^:]+: /, '').replace(/\d+/g, '#'); seen.set(k, (seen.get(k) || 0) + 1); }
  for (const [k, n] of seen) console.log(`  ${n} × ${k}`);
  console.log('\n前 15 条原文：');
  for (const msg of problems.slice(0, 15)) console.log('  ' + msg);
  process.exit(1);
}
console.log('全部一致');
