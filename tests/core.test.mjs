import test from 'node:test';
import assert from 'node:assert/strict';
import { manifest, loadSpots, BASE_FILTER } from './helpers.mjs';
import { validateProfile, getActions, grade, EPSILON, sampleIndex, walkToHero, findSpots, pickSide } from '../docs/core.js';

const profiles = await loadSpots();

test('every spot passes physical and frequency validation', () => {
  assert.ok(profiles.length > 0, '题库为空');
  for (const p of profiles) assert.equal(validateProfile(p), true);
  assert.ok(profiles.every(p => p.quality.exploitabilityPct <= 1), '收敛精度超过 1% 底池');
});
test('filters never substitute a different line, stack or position', () => {
  assert.equal(findSpots(manifest, BASE_FILTER).length, manifest.spots.length);
  assert.equal(findSpots(manifest, { ...BASE_FILTER, table: '9' }).length, 0, '9 人桌已不收录');
  for (const line of manifest.lines) {
    const found = findSpots(manifest, { ...BASE_FILTER, line: line.id });
    assert.ok(found.length > 0, `${line.id} 没有局面`);
    assert.ok(found.every(s => s.line === line.id));
  }
  for (const pos of ['BTN', 'CO', 'BB']) {
    const found = findSpots(manifest, { ...BASE_FILTER, position: pos });
    assert.ok(found.length > 0, `${pos} 没有局面`);
    assert.ok(found.every(s => s.oop === pos || s.ip === pos));
  }
  assert.equal(findSpots(manifest, { ...BASE_FILTER, stack: '200' }).length, 0);
  assert.equal(findSpots(manifest, { ...BASE_FILTER, mode: 'mtt' }).length, 0);
});
test('a fixed position picks that seat; random picks either side', () => {
  const spot = manifest.spots.find(s => s.oop === 'BB') || manifest.spots[0];
  assert.equal(pickSide(spot, spot.oop), 0);
  assert.equal(pickSide(spot, spot.ip), 1);
  assert.equal(pickSide(spot, 'any', () => 0.1), 0);
  assert.equal(pickSide(spot, 'any', () => 0.9), 1);
});
test('grade: mixed actions are correct, zero-frequency actions are graded by EV loss against the pot', () => {
  assert.equal(grade({ frequency: 0.2, evLoss: 0 }, 24.5), 'ok');
  assert.equal(grade({ frequency: 0.8, evLoss: 3 }, 24.5), 'ok');
  assert.equal(grade({ frequency: 0, evLoss: 0.2 }, 24.5), 'ok');
  assert.equal(grade({ frequency: 1e-8, evLoss: 0.75 }, 24.5), 'warn');
  assert.equal(grade({ frequency: 0, evLoss: 1.2 }, 24.5), 'warn');
  assert.equal(grade({ frequency: 0, evLoss: 1.3 }, 24.5), 'bad');
  assert.equal(grade({ frequency: 0, evLoss: NaN }, 24.5), 'bad');
});
test('every eligible starting hand is physically valid and has a normalized answer', () => {
  for (const p of profiles) for (const side of ['oop', 'ip']) for (const hand of p.handPool[side]) {
    const node = p.nodes[p.starts[side]];
    assert.equal(hand.length, 4);
    assert.notEqual(hand.slice(0, 2), hand.slice(2, 4));
    assert.ok(!node.board.includes(hand.slice(0, 2)) && !node.board.includes(hand.slice(2, 4)), `${p.id} ${side} ${hand}`);
    const actions = getActions(p, p.starts[side], hand);
    assert.ok(actions.length > 0, `${p.id} ${side} ${hand}`);
    assert.ok(Math.abs(actions.reduce((sum, a) => sum + a.frequency, 0) - 1) < 1e-5);
    assert.ok(actions.some(a => a.frequency > EPSILON));
  }
});
test('supported choices continue through valid same-hand nodes without card collisions', () => {
  let decisions = 0;
  for (const p of profiles) for (const side of [0, 1]) {
    const name = side === 0 ? 'oop' : 'ip';
    for (let i = 0; i < p.handPool[name].length; i += 7) {
      const hand = p.handPool[name][i];
      let key = p.starts[name];
      for (let step = 0; step < 12; step++) {
        const node = p.nodes[key];
        assert.ok(!node.board.includes(hand.slice(0, 2)) && !node.board.includes(hand.slice(2, 4)), `${p.id}/${key}/${hand}`);
        const actions = getActions(p, key, hand).filter(a => a.frequency > EPSILON);
        if (!actions.length) break;
        const chosen = actions[sampleIndex(actions.map(a => a.frequency), () => 0.5)];
        decisions++;
        const next = walkToHero(p, chosen.next, side, () => 0.5, hand);
        assert.ok(p.nodes[next.key]);
        if (next.ended) break;
        key = next.key;
      }
    }
  }
  assert.ok(decisions > 100, `只走了 ${decisions} 个决策`);
});

test('发转牌时往后看一步：任何手牌都不会因为河牌在自己手里而提前结束', () => {
  let seed = 11, rivers = 0;
  const rng = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
  for (const p of profiles) for (const side of [0, 1]) {
    const name = side === 0 ? 'oop' : 'ip';
    for (const hand of p.handPool[name]) for (let round = 0; round < 3; round++) {
      let key = p.starts[name];
      for (let step = 0; step < 12; step++) {
        const actions = getActions(p, key, hand).filter(a => a.type !== 'fold');
        if (!actions.length) break;
        const walk = walkToHero(p, actions[Math.floor(rng() * actions.length)].next, side, rng, hand);
        assert.ok(!walk.reason?.startsWith('题库这条线的'), `${p.id}/${hand}: ${walk.reason}`);
        if (walk.ended) break;
        key = walk.key;
        if (p.nodes[key].board.length === 5) rivers++;
      }
    }
  }
  assert.ok(rivers > 1000, `只打到 ${rivers} 次河牌`);
});

test('出题抽手牌按到达概率加权：只抽可出题的手牌，高频牌抽到的次数和权重成比例', async () => {
  const { pickHand } = await import('../docs/core.js');
  const p = profiles.find(x => x.id.startsWith('btn-bb-srp__')) || profiles[0];
  const side = 'ip';
  const node = p.nodes[p.starts[side]];
  const pool = new Set(p.handPool[side]);
  let seed = 7;
  const rng = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
  const counts = new Map();
  const N = 40000;
  for (let i = 0; i < N; i++) { const h = pickHand(p, side, rng); assert.ok(pool.has(h), `抽到了题库外的手牌 ${h}`); counts.set(h, (counts.get(h) || 0) + 1); }
  const weight = h => node.weights[node.hands.indexOf(h)];
  const total = p.handPool[side].reduce((s, h) => s + weight(h), 0);
  // 权重最高的一成手牌合计：抽中比例和权重比例相差不超过 10%（单手样本太小，按一档合计看）。
  const top = [...p.handPool[side]].sort((a, b) => weight(b) - weight(a)).slice(0, Math.max(5, Math.floor(p.handPool[side].length / 10)));
  const want = top.reduce((s, h) => s + weight(h), 0) / total, got = top.reduce((s, h) => s + (counts.get(h) || 0), 0) / N;
  assert.ok(Math.abs(got - want) / want < 0.1, `权重最高的 ${top.length} 手：期望 ${want.toFixed(4)}，实际 ${got.toFixed(4)}`);
  // 权重低的牌抽到得少：最低一档的平均抽中次数明显少于最高一档。
  const sorted = [...p.handPool[side]].sort((a, b) => weight(a) - weight(b));
  const avg = list => list.reduce((s, h) => s + (counts.get(h) || 0), 0) / list.length;
  const tenth = Math.max(1, Math.floor(sorted.length / 10));
  if (weight(sorted[0]) < weight(sorted.at(-1)) * 0.5) assert.ok(avg(sorted.slice(0, tenth)) < avg(sorted.slice(-tenth)), '低权重牌没有抽得更少');
});
