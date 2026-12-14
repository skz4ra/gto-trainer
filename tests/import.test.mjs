import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { manifest, loadSpots } from './helpers.mjs';
import { parseHandHistory, matchHand, buildManualHand, reviewHand, practiceStart, actualText, buildAskPrompt, boardText, percent } from '../docs/core.js';

const profiles = await loadSpots();
const profileOf = id => profiles.find(p => p.id === id);
const text = fs.readFileSync(new URL('./fixtures/hands.txt', import.meta.url), 'utf8');
const [first, second, third, fourth, fifth] = parseHandHistory(text);

test('parses seats, positions, pot and stacks from a hand history', () => {
  assert.equal(first.id, '1001');
  assert.equal(first.hero.position, 'CO');
  assert.equal(first.hero.cards, '3h3d');
  assert.equal(first.flop, 'As7d2c');
  assert.equal(first.turn, '9s');
  assert.equal(first.river, '9d');
  assert.equal(first.potBB, 6.5);
  const villain = first.players.find(p => p.name === 'Villain');
  assert.equal(villain.position, 'BB');
  assert.equal(villain.flopStackBB, 97);
  assert.equal(first.players.find(p => p.name === 'Hero').flopStackBB, 97);
  assert.deepEqual(first.postflop.map(a => `${a.street}${a.position}:${a.type}`),
    ['0BB:check', '0CO:bet', '0BB:call', '1BB:check', '1CO:check', '2BB:bet', '2CO:call']);
});

test('a hand on a library line and flop maps to the spot and seat', () => {
  const m = matchHand(first, manifest);
  assert.equal(m.ok, true);
  assert.equal(m.spot.id, 'co-bb-srp__As7d2c');
  assert.equal(m.side, 'ip');
  assert.equal(m.effStackBB, 97);
  const three = matchHand(third, manifest);
  assert.equal(three.ok, true);
  assert.equal(three.spot.id, 'btn-bb-3bet__Kh9h4s');
  assert.equal(three.side, 'ip');
  assert.equal(three.effStackBB, 88);
});

test('lines are recognized by position, not by a fixed list', () => {
  // UTG 开池、BB 跟注：位置推出 utg-bb-srp，题库里有这个翻牌就能匹配。
  assert.equal(fifth.hero.position, 'UTG');
  const m = matchHand(fifth, manifest);
  if (!manifest.lines.some(l => l.id === 'utg-bb-srp')) { assert.equal(m.ok, false); assert.match(m.reason, /没有这条行动线/); return; }
  if (!manifest.spots.some(s => s.line === 'utg-bb-srp' && s.flop === 'As7d2c')) { assert.equal(m.ok, false); assert.match(m.reason, /没有这个翻牌/); return; }
  assert.equal(m.ok, true);
  assert.equal(m.spot.id, 'utg-bb-srp__As7d2c');
  assert.equal(m.side, 'ip');
});

test('hands outside the library are rejected with a reason', () => {
  assert.equal(matchHand(second, manifest).reason, '题库没有三张同花的翻牌（KdJdTd）');
  assert.equal(matchHand(fourth, manifest).reason, '多人底池');
  assert.equal(matchHand({ id: 'x', error: '不是无限注德州' }, manifest).reason, '不是无限注德州');
});

test('review walks the real line and records every hero decision', () => {
  const r = reviewHand(profileOf('co-bb-srp__As7d2c'), 'ip', first);
  assert.equal(r.note, '');
  assert.equal(r.items.length, 3);
  assert.deepEqual(r.items.map(i => i.actual.type), ['bet', 'check', 'call']);
  assert.equal(r.items[0].approx, true); // 实际 2BB，题库最接近 2.15BB
  assert.equal(r.items[1].matched.type, 'check');
  assert.equal(r.items[2].matched.type, 'call');
  assert.ok(r.items.every(i => i.actions.length > 0));
  assert.deepEqual(r.warnings, []);
  assert.ok(r.loss >= 0);
});

test('review flags sizes that differ from the library and stops on unexported runouts', () => {
  // 这手在翻牌下注被跟注后，题库没有收录后续街：复盘在翻牌后停下并说明。
  const r = reviewHand(profileOf('btn-bb-3bet__Kh9h4s'), 'ip', third);
  assert.match(r.note, /未收录这条线路的后续街/);
  assert.equal(r.items.length, 1);
  // 翻牌过牌到底的线路是收录的：三街都能复盘。
  const checked = reviewHand(profileOf('btn-bb-3bet__Kh9h4s'), 'ip', { ...third, postflop: third.postflop.map(a => (a.street === 0 && a.position === 'BTN' ? { ...a, type: 'check', amount: 0 } : a)).filter(a => a.street > 0 || a.type === 'check') });
  assert.equal(checked.note, '');
  assert.equal(checked.items.length, 3);
  assert.equal(actualText(checked.items[2].actual), '下注 16 BB');
  // 转牌没收录时按「和翻牌的关系」挑最接近的一张继续复盘，并记下替换。
  const other = reviewHand(profileOf('co-bb-srp__As7d2c'), 'ip', { ...first, turn: '2d' });
  assert.equal(other.note, '');
  assert.ok(other.substitutions.some(x => x.street === 1 && x.real === '2d' && x.used));
  assert.ok(other.items.length > 1);
  const short = reviewHand(profileOf('co-bb-srp__As7d2c'), 'ip', { ...first, potBB: 5.5 });
  assert.equal(short.warnings.length, 1);
});

test('practice starts at the first hero decision after the opponent line', () => {
  const p = profileOf('co-bb-srp__As7d2c');
  const ip = practiceStart(p, 'ip', first);
  assert.deepEqual(ip.events, [{ street: 'flop', actor: 'BB', text: '过牌', key: p.starts.oop, index: p.nodes[p.starts.oop].actions.indexOf('Check') }]);
  assert.equal(ip.key, p.starts.ip);
  const oop = practiceStart(p, 'oop', first);
  assert.deepEqual(oop.events, []);
  assert.equal(oop.key, p.starts.oop);
});

test('the ask-AI prompt carries the spot, the hand, the frequencies and the question', () => {
  const r = reviewHand(profileOf('co-bb-srp__As7d2c'), 'ip', first);
  const item = r.items[0];
  const ctx = {
    lineName: 'CO 开池，BB 跟注', preflopText: 'CO 开池 3 BB，BB 跟注', streetLabel: '翻牌', board: item.board, pot: item.pot, stack: 97,
    hero: 'CO', hand: item.hand, actions: item.actions, chosenText: `${actualText(item.actual)}（GTO 频率 ${percent(item.matched.frequency)}）`, eventsText: item.events.join('，'),
  };
  const text = buildAskPrompt(ctx, '为什么不下注 75%？');
  assert.equal(boardText(item.board), 'A♠ 7♦ 2♣');
  assert.ok(text.includes('CO 开池，BB 跟注（CO 开池 3 BB，BB 跟注）'));
  assert.ok(text.includes('翻牌公共牌 A♠ 7♦ 2♣，底池 6.5BB，有效筹码 97BB'));
  assert.ok(text.includes('【行动】BB 过牌，轮到我（CO）行动'));
  assert.ok(text.includes('【我的手牌】3h 3d'));
  assert.ok(text.includes('【求解器给的频率】过牌 '));
  assert.ok(text.includes('【各动作的 EV（我这手牌选这个动作）】'));
  assert.ok(text.includes('【我的选择】下注 2 BB（GTO 频率 '));
  assert.ok(text.includes('【我的疑问】为什么不下注 75%？'));
  assert.ok(text.includes('不需要你重新计算'));
  assert.ok(buildAskPrompt(ctx, '').includes('（请在这里写下你的疑问）'));
  assert.ok(r.items[2].events.includes('BB 下注 5 BB') && r.items[2].events.includes('CO 过牌'));
});

test('manual entry builds the same structure and validates the cards', () => {
  const ok = buildManualHand({ line: 'co-bb-srp', seat: 'BB', cards: 'QdJc', flop: 'As7d2c', turn: '', river: '', actions: [{ street: 0, who: 'hero', type: 'bet', amount: 2.15 }] }, manifest);
  assert.equal(ok.match.spot.id, 'co-bb-srp__As7d2c');
  assert.equal(ok.match.side, 'oop');
  assert.equal(ok.match.line, 'co-bb-srp');
  const r = reviewHand(profileOf('co-bb-srp__As7d2c'), 'oop', ok.hand);
  assert.equal(r.note, '');
  assert.equal(r.items.length, 1);
  assert.equal(r.items[0].matched.type, 'bet');
  assert.equal(r.items[0].approx, false);
  assert.deepEqual(r.warnings, []);
  assert.equal(buildManualHand({ line: 'co-bb-srp', seat: 'BB', cards: 'AsKc', flop: 'As7d2c', actions: [] }, manifest).error, '有重复的牌');
  assert.match(buildManualHand({ line: 'co-bb-srp', seat: 'BB', cards: 'QdJc', flop: 'KdJdTd', actions: [] }, manifest).error, /没有三张同花的翻牌/);
  assert.equal(buildManualHand({ line: 'co-bb-srp', seat: 'BTN', cards: 'QdJc', flop: 'As7d2c', actions: [] }, manifest).error, '请选择你的位置');
});

test('a flop that only differs by suit order maps exactly, and a nearby flop maps approximately', () => {
  const { flopDistance } = require_core();
  // 花色换个名字：策略完全一样，手牌跟着换花色。
  const swapped = structuredClone(first);
  const swap = c => c[0] + ({ s: 'h', h: 's', d: 'c', c: 'd' })[c[1]];
  const conv = s => (s.match(/.{2}/g) || []).map(swap).join('');
  swapped.flop = conv(first.flop); swapped.hero = { ...first.hero, cards: conv(first.hero.cards) };
  if (swapped.turn) swapped.turn = swap(swapped.turn); if (swapped.river) swapped.river = swap(swapped.river);
  const m = matchHand(swapped, manifest);
  assert.equal(m.ok, true);
  assert.equal(m.exact, true);
  assert.equal(m.distance, 0);
  assert.equal(m.spot.id, 'co-bb-srp__As7d2c');
  assert.equal(m.hand.hero.cards, first.hero.cards);
  // 只换顺序：同一组牌，直接匹配，不换算。
  const reordered = structuredClone(first); reordered.flop = '7dAs2c';
  const m2 = matchHand(reordered, manifest);
  assert.equal(m2.ok, true);
  assert.equal(m2.exact, true);
  assert.equal(m2.hand.flop, 'As7d2c');
  assert.equal(m2.hand.hero.cards, first.hero.cards);
  // 点数接近的翻牌：近似对照，手牌按和公共牌的关系换算。
  const near = structuredClone(first); near.flop = 'Qs9d3c'; near.hero = { ...first.hero, cards: 'Qc9c' };
  const m3 = matchHand(near, manifest);
  assert.equal(m3.ok, true);
  assert.equal(m3.exact, false);
  assert.equal(m3.spot.flop, 'As7d2c');
  assert.ok(m3.distance > 0 && m3.distance <= 8);
  assert.equal(m3.hand.hero.cards, 'Ac7c');
  // 差太远的不对照。
  const far = structuredClone(first); far.flop = '2c2d2h';
  assert.match(matchHand(far, manifest).reason, /没有对子面的翻牌/);
});

function require_core() { return { flopDistance: (a, b) => { /* 占位，下面用动态导入 */ return 0; } }; }

test('pickSpot draws each line equally and each flop by its real share', async () => {
  const { pickSpot } = await import('../docs/core.js');
  const spots = manifest.spots.filter(s => s.stackBB === 100);
  let seed = 11;
  const rng = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
  const counts = new Map();
  const N = 60000;
  for (let i = 0; i < N; i++) { const s = pickSpot(spots, rng); counts.set(s.id, (counts.get(s.id) || 0) + 1); }
  const lines = [...new Set(spots.map(s => s.line))];
  const lineCount = line => spots.filter(s => s.line === line).reduce((a, s) => a + (counts.get(s.id) || 0), 0);
  const avg = N / lines.length;
  for (const line of lines) assert.ok(Math.abs(lineCount(line) - avg) / avg < 0.15, `${line}: ${lineCount(line)} 次，期望约 ${avg.toFixed(0)}`);
  // 同一条线里，占比高的翻牌抽到得更多。
  const line = lines[0];
  const mine = spots.filter(s => s.line === line).sort((a, b) => b.flopShare - a.flopShare);
  const hi = counts.get(mine[0].id) / N, lo = counts.get(mine.at(-1).id) / N;
  assert.ok(hi > lo, `${mine[0].flop}（${mine[0].flopShare}）应比 ${mine.at(-1).flop}（${mine.at(-1).flopShare}）抽到更多`);
});
