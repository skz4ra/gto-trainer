import test from 'node:test';
import assert from 'node:assert/strict';
import { loadSpots } from './helpers.mjs';
import { getActions } from '../docs/core.js';

const profiles = await loadSpots();
const post = profiles[0];

test('every decision node carries per-action EV and per-hand EV/equity', () => {
  let checked = 0;
  for (const p of profiles) for (const [key, node] of Object.entries(p.nodes)) {
    if (node.terminal || node.chance) continue;
    assert.ok(Array.isArray(node.actionEv), `${p.id}/${key}: missing actionEv`);
    assert.equal(node.actionEv.length, node.actions.length, `${p.id}/${key}: actionEv length`);
    assert.ok(node.actionEv.every(Number.isFinite), `${p.id}/${key}: actionEv has non-finite value`);
    assert.equal(node.ev.length, node.hands.length, `${p.id}/${key}: ev length`);
    assert.equal(node.evByAction.length, node.actions.length * node.hands.length, `${p.id}/${key}: evByAction length`);
    assert.ok(node.evByAction.every(v => v === null || Number.isFinite(v)), `${p.id}/${key}: evByAction has non-finite value`);
    assert.equal(node.equity.length, node.hands.length, `${p.id}/${key}: equity length`);
    assert.ok(node.equity.every(v => v >= -1e-6 && v <= 1.0001), `${p.id}/${key}: equity out of range`);
    checked++;
  }
  assert.ok(checked > 100, `only ${checked} decision nodes checked`);
});

test('EV and equity are stored in big blinds, not chips', () => {
  const node = post.nodes[post.starts.oop];
  // 底池最大 24.5BB，EV 应在同一量级（BB），不是 245 这种筹码单位
  assert.ok(node.pot <= 30, `pot ${node.pot} looks like chips`);
  assert.ok(node.actionEv.every(v => Math.abs(v) < 30), `actionEv ${node.actionEv} looks like chips`);
  // 翻牌根节点：双方本街投入为 0，剩余筹码等于翻前行动线结束后的有效筹码。
  assert.deepEqual(node.invested, [0, 0]);
  // 起始筹码 100BB，翻前投入是整数 BB；底池里还留着弃牌方的盲注（0.5 或 1.5BB），
  // 所以 剩余筹码 + 底池一半 比 100 略大。
  assert.ok(Number.isInteger(post.remainingBB), `remainingBB ${post.remainingBB}`);
  assert.ok(post.remainingBB + post.potBB / 2 > 100 && post.remainingBB + post.potBB / 2 <= 100.75);
});

test('getActions exposes EV loss and equity for the chosen hand', () => {
  const hand = post.handPool.ip[0];
  const actions = getActions(post, post.starts.ip, hand);
  assert.ok(actions.length > 0);
  for (const a of actions) {
    assert.ok(Number.isFinite(a.ev), `${a.type}: missing action EV`);
    assert.ok(Number.isFinite(a.evLoss), `${a.type}: missing EV loss`);
    assert.ok(a.evLoss >= -1e-6, `${a.type}: negative EV loss ${a.evLoss}`);
  }
  const best = actions.reduce((m, a) => (a.ev > m.ev ? a : m));
  assert.ok(Math.abs(best.evLoss) < 1e-4, 'best action should have zero EV loss');
});

test('卡片上的 EV 是这手牌自己的，不是范围 EV', () => {
  const node = post.nodes[post.starts.ip];
  const hand = post.handPool.ip[0];
  const i = node.hands.indexOf(hand);
  const actions = getActions(post, post.starts.ip, hand);
  for (const a of actions) {
    assert.equal(a.ev, node.evByAction[a.i * node.hands.length + i], `${a.type}: EV 不是这手牌的`);
    assert.equal(a.rangeEv, node.actionEv[a.i], `${a.type}: rangeEv 不是范围 EV`);
  }
  // 这手牌按自己的混合策略加权，等于题库里这手牌的总 EV。
  const mixed = actions.reduce((sum, a) => sum + a.frequency * a.ev, 0);
  assert.ok(Math.abs(mixed - node.ev[i]) < 0.03, `混合 EV ${mixed} 与题库 ${node.ev[i]} 差太多`);
});

test('策略只落在 EV 接近最高的动作上（导入时已按 EV 收敛）', () => {
  let checked = 0;
  for (const p of profiles) for (const [key, node] of Object.entries(p.nodes)) {
    if (node.terminal || node.chance || node.actions.length < 2) continue;
    const H = node.hands.length, A = node.actions.length;
    // 导入时的容差是底池的 5%（至少 0.05BB），这里给 EV 和频率的四舍五入留一点余量。
    const tol = Math.max(0.05 * node.pot, 0.05) + 0.011;
    for (let i = 0; i < H; i++) {
      if (node.weights[i] <= 0) continue;
      const evs = [];
      for (let a = 0; a < A; a++) evs.push(node.evByAction[a * H + i]);
      if (evs.some(v => !Number.isFinite(v))) continue;
      const maxEv = Math.max(...evs);
      for (let a = 0; a < A; a++) {
        const f = node.strategy[a * H + i];
        if (f <= 0) continue;
        assert.ok(maxEv - evs[a] <= tol, `${p.id}/${key} ${node.hands[i]}: ${node.actions[a]} 频率 ${f}，但 EV 比最优低 ${(maxEv - evs[a]).toFixed(2)} BB`);
      }
      checked++;
    }
  }
  assert.ok(checked > 1000, `只检查了 ${checked} 个手牌节点`);
});

test('范围总频率等于按到达概率加权的策略频率', () => {
  let checked = 0, worst = 0;
  for (const p of profiles) for (const [key, node] of Object.entries(p.nodes)) {
    if (node.terminal || node.chance) continue;
    const H = node.hands.length, mass = node.weights.reduce((s, w) => s + w, 0);
    // 行动方在这里一手牌都没有的节点（对手几乎不会走到的线）：没有策略，范围总频率全为 0。
    // 页面走到这里会提示「这条线路没有当前手牌的有效策略」并结束本手。
    if (H === 0) { assert.ok(node.overall.every(v => v === 0), `${p.id}/${key}: 空范围节点的范围总频率不为 0`); continue; }
    assert.ok(mass > 0, `${p.id}/${key}: 权重全为 0`);
    node.actions.forEach((_, a) => {
      let m = 0;
      for (let i = 0; i < H; i++) m += node.weights[i] * node.strategy[a * H + i];
      const err = Math.abs(m / mass - node.overall[a]);
      worst = Math.max(worst, err);
      assert.ok(err < 2e-3, `${p.id}/${key} ${node.actions[a]}: 加权频率 ${(m / mass).toFixed(4)} 与范围总频率 ${node.overall[a]} 不一致`);
    });
    checked++;
  }
  assert.ok(checked > 1000, `只检查了 ${checked} 个节点`);
});

test('per-hand equity and EV are attached to the hand', () => {
  const hand = post.handPool.ip[0];
  const node = post.nodes[post.starts.ip];
  const i = node.hands.indexOf(hand);
  assert.ok(i >= 0, 'hand not in node');
  assert.ok(Number.isFinite(node.ev[i]));
  assert.ok(node.equity[i] >= 0 && node.equity[i] <= 1);
});

test('folding is worth zero from the current node', () => {
  let checked = 0;
  for (const p of profiles) for (const node of Object.values(p.nodes)) {
    if (node.terminal || node.chance) continue;
    const fold = node.actions.indexOf('Fold');
    if (fold < 0) continue;
    assert.ok(Math.abs(node.actionEv[fold]) < 0.02, `${p.id}: fold EV ${node.actionEv[fold]}`);
    const H = node.hands.length;
    node.hands.forEach((_, i) => {
      if (node.weights[i] > 0) assert.ok(Math.abs(node.evByAction[fold * H + i]) < 0.02, `${p.id}: 这手牌弃牌 EV ${node.evByAction[fold * H + i]}`);
    });
    checked++;
  }
  assert.ok(checked > 0, '没有任何带弃牌选项的节点');
});
