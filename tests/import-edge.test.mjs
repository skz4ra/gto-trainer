// 牌谱解析和匹配的边界情况：各种桌型、盲注结构、行动线和畸形输入都不能抛错，且给出合理的结论。
import test from 'node:test';
import assert from 'node:assert/strict';
import { manifest } from './helpers.mjs';
import { parseHandHistory, matchHand, buildManualHand } from '../docs/core.js';

function hand({ header = "PokerStars Hand #1: Hold'em No Limit ($0.05/$0.10 USD) - 2026/12/01 12:00:00 ET", table = "Table 'T' 6-max Seat #3 is the button", seats = [], dealt = 'Dealt to Hero [Ah Kh]', lines = [] }) {
  return [header, table, ...seats, dealt, ...lines, '*** SUMMARY ***'].join('\n');
}
const SIX = ['Seat 1: P1 ($10.00 in chips)', 'Seat 2: Hero ($10.00 in chips)', 'Seat 3: P3 ($10.00 in chips)', 'Seat 4: P4 ($10.00 in chips)', 'Seat 5: Villain ($10.00 in chips)', 'Seat 6: P6 ($10.00 in chips)'];
const BLINDS = ['P4: posts small blind $0.05', 'Villain: posts big blind $0.10'];
const FOLDS = ['P6: folds', 'P1: folds', 'P3: folds', 'P4: folds'];
const parse1 = text => { const h = parseHandHistory(text); return h; };

test('empty, garbage and non-NLHE input never throws', () => {
  assert.deepEqual(parseHandHistory(''), []);
  assert.deepEqual(parseHandHistory('hello\nworld'), []);
  assert.deepEqual(parseHandHistory('PokerStars Hand #1: Omaha Hold’em No Limit ($0.05/$0.10) - 2026/12/01 12:00:00 ET'), [{ id: '1', error: '不是无限注德州' }]);
  // 没有「Dealt to」行：解析不出手牌
  assert.equal(parseHandHistory(hand({ dealt: '', seats: SIX, lines: [...BLINDS, ...FOLDS, 'Villain: calls $0.20'] }))[0].hero, null);
});

test('a 9-max table maps seats to positions', () => {
  const nine = ['Seat 1: P1 ($10.00 in chips)', 'Seat 2: P2 ($10.00 in chips)', 'Seat 3: Hero ($10.00 in chips)', 'Seat 4: P4 ($10.00 in chips)', 'Seat 5: P5 ($10.00 in chips)',
    'Seat 6: P6 ($10.00 in chips)', 'Seat 7: P7 ($10.00 in chips)', 'Seat 8: P8 ($10.00 in chips)', 'Seat 9: Villain ($10.00 in chips)'];
  // 按钮是 5 号位：5=BTN、6=SB、7=BB、8=UTG、9=UTG+1、1=UTG+2、2=LJ、3=HJ、4=CO
  const h = parse1(hand({ table: "Table 'N' 9-max Seat #5 is the button", seats: nine,
    lines: ['P6: posts small blind $0.05', 'P7: posts big blind $0.10', 'P8: folds', 'P9: folds', 'P1: folds', 'P2: folds', 'Hero: folds', 'P4: raises $0.30 to $0.30', 'P5: folds', 'P6: folds', 'Villain: calls $0.20',
      '*** FLOP *** [As 7d 2c]', 'Villain: checks', 'P4: bets $0.20', 'Villain: folds'] }))[0];
  assert.equal(h.hero.position, 'HJ');
  assert.equal(h.players.find(p => p.name === 'P4').position, 'CO');
  assert.equal(h.players.find(p => p.name === 'Villain').position, 'UTG+1');
  assert.equal(h.potBB, 6.5);
  // HJ 面对 UTG+1 的 3bet：题库没有这条线
  assert.equal(matchHand(h, manifest).ok, false);
});

test('tournament, all-in preflop, multiway, limp, 4bet and no-flop hands are rejected with reasons', () => {
  const base = seats => hand({ seats, lines: [...BLINDS, 'P6: folds', 'P1: folds', 'Hero: raises $0.30 to $0.30', 'P3: folds', 'P4: folds', 'Villain: calls $0.20', '*** FLOP *** [As 7d 2c]', 'Villain: checks', 'Hero: checks'] });
  const tourney = hand({ header: "PokerStars Hand #2: Tournament #123, $5+$0.50 USD Hold'em No Limit - Level I (10/20) - 2026/12/01 12:00:00 ET", seats: SIX, lines: [...BLINDS, ...FOLDS, 'Villain: calls $0.20'] });
  assert.equal(matchHand(parse1(tourney)[0], manifest).reason, '锦标赛牌局');
  const allin = hand({ seats: SIX, lines: [...BLINDS, ...FOLDS, 'Hero: raises $10 to $10 and is all-in', 'Villain: calls $9.90 and is all-in', '*** FLOP *** [As 7d 2c]'] });
  assert.equal(matchHand(parse1(allin)[0], manifest).reason, '翻前全下');
  const multi = hand({ seats: SIX, lines: [...BLINDS, 'P6: folds', 'P1: folds', 'Hero: raises $0.30 to $0.30', 'P3: calls $0.30', 'P4: folds', 'Villain: calls $0.20', '*** FLOP *** [As 7d 2c]', 'Villain: checks'] });
  assert.equal(matchHand(parse1(multi)[0], manifest).reason, '多人底池');
  const limp = hand({ seats: SIX, lines: [...BLINDS, ...FOLDS, 'Hero: calls $0.10', 'Villain: checks', '*** FLOP *** [As 7d 2c]', 'Villain: checks'] });
  assert.equal(matchHand(parse1(limp)[0], manifest).reason, '翻前没有加注（平跟底池）');
  const fourbet = hand({ seats: SIX, lines: [...BLINDS, ...FOLDS, 'Hero: raises $0.30 to $0.30', 'Villain: raises $0.90 to $1.00', 'Hero: raises $2.50 to $3.00', 'Villain: calls $2.00', '*** FLOP *** [As 7d 2c]'] });
  assert.equal(matchHand(parse1(fourbet)[0], manifest).reason, '翻前有 4bet 或更多加注');
  const noflop = hand({ seats: SIX, lines: [...BLINDS, ...FOLDS, 'Hero: raises $0.30 to $0.30', 'Villain: folds'] });
  assert.equal(matchHand(parse1(noflop)[0], manifest).reason, '翻牌前就结束了');
  assert.equal(matchHand(parse1(base(SIX))[0], manifest).ok, true);
});

test('antes, straddles, uncalled bets, chips currency and names with spaces', () => {
  const seats = SIX.map(s => s.replace('Hero', 'John Doe'));
  const h = parse1(hand({ header: "PokerStars Hand #3: Hold'em No Limit (5/10) - 2026/12/01 12:00:00 ET", seats: seats.map(s => s.replace('$10.00', '1000')),
    dealt: 'Dealt to John Doe [Ah Kh]',
    lines: ['P4: posts the ante 1', 'Villain: posts the ante 1', 'P4: posts small blind 5', 'Villain: posts big blind 10', 'P6: folds', 'P1: folds', 'John Doe: raises 30 to 30', 'P3: folds', 'P4: folds',
      'Villain: raises 90 to 100', 'John Doe: calls 70', '*** FLOP *** [As 7d 2c]', 'Villain: checks', 'John Doe: bets 200 and is all-in', 'Villain: calls 200 and is all-in'] }))[0];
  assert.equal(h.bb, 10);
  assert.equal(h.hero.name, 'John Doe');
  // 翻牌前底池：两人各 100；小盲弃牌留下的 5 和两个前注各 1 留在底池里（大盲的 10 已算在 Villain 的 100 里）
  assert.equal(h.potBB, 20.6);
  assert.equal(h.postflop.at(-1).type, 'allin');
  assert.equal(h.players.find(p => p.name === 'John Doe').flopStackBB, 90);
  // 被弃牌方拿回的下注不计入底池
  const uncalled = parse1(hand({ seats: SIX, lines: [...BLINDS, ...FOLDS, 'Hero: raises $0.30 to $0.30', 'Villain: raises $1.00 to $1.10', 'Hero: folds', 'Uncalled bet ($0.80) returned to Villain', '*** FLOP *** [As 7d 2c]'] }))[0];
  // 小盲 0.05 + 双方各 0.30（大盲 0.10 已算在 Villain 的 1.10 里，退回 0.80 后净投入 0.30）= 0.65
  assert.equal(uncalled.potBB, 6.5);
});

test('cards conflicting with the board and a hero who never saw the flop are rejected', () => {
  const conflict = hand({ seats: SIX, dealt: 'Dealt to Hero [As Kh]', lines: [...BLINDS, ...FOLDS, 'Villain: calls $0.20', '*** FLOP *** [As 7d 2c]', 'Villain: checks'] });
  assert.equal(matchHand(parse1(conflict)[0], manifest).reason, '手牌与公共牌冲突');
  const folded = hand({ seats: SIX, lines: [...BLINDS, 'P6: folds', 'P1: folds', 'Hero: folds', 'P3: raises $0.30 to $0.30', 'P4: folds', 'Villain: calls $0.20', '*** FLOP *** [As 7d 2c]', 'Villain: checks'] });
  assert.equal(matchHand(parse1(folded)[0], manifest).reason, '你没有看到翻牌');
});

test('several hands in one text, with CRLF line endings', () => {
  const one = hand({ seats: SIX, lines: [...BLINDS, ...FOLDS, 'Villain: calls $0.20', '*** FLOP *** [As 7d 2c]', 'Villain: checks', 'Hero: checks'] });
  const two = hand({ header: "PokerStars Hand #9: Hold'em No Limit ($0.05/$0.10 USD) - 2026/12/01 12:05:00 ET", seats: SIX, lines: [...BLINDS, ...FOLDS, 'Villain: calls $0.20', '*** FLOP *** [Kh 9h 4s]', 'Villain: checks', 'Hero: bets $0.20', 'Villain: folds'] });
  const hands = parseHandHistory(one + '\r\n\r\n' + two + '\r\n');
  assert.deepEqual(hands.map(h => h.id), ['1', '9']);
  assert.deepEqual(hands.map(h => h.flop), ['As7d2c', 'Kh9h4s']);
  for (const h of hands) {
    assert.equal(new Set(h.players.map(p => p.position)).size, h.players.length, '位置不能重复');
    assert.ok(h.postflop.every((a, i) => i === 0 || a.street >= h.postflop[i - 1].street), '行动按街递增');
    assert.ok(h.potBB > 0);
  }
});
test('hole cards in any order map to the library order (high rank first, then s > h > d > c)', () => {
  const cardsOf = cards => buildManualHand({ line: 'btn-bb-3bet', seat: 'BB', cards, flop: 'QsJs7d', actions: [] }, manifest).match.hand.hero.cards;
  assert.equal(cardsOf('8sTs'), 'Ts8s');
  assert.equal(cardsOf('Ts8s'), 'Ts8s');
  assert.equal(cardsOf('AcAd'), 'AdAc');
  assert.equal(cardsOf('AhAs'), 'AsAh');
});
