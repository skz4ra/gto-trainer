export const EPSILON = 1e-6;
// 座位顺序固定：筛选里的位置选项和牌桌座位都按这个顺序排。
export const SEAT_ORDER = ['UTG', 'UTG+1', 'UTG+2', 'LJ', 'HJ', 'CO', 'BTN', 'SB', 'BB'];
export const streetOf = board => ({ 0: 'preflop', 3: 'flop', 4: 'turn', 5: 'river' })[board.length];
export const streetName = board => ({ 0: 'Preflop · 翻前', 3: 'Flop · 翻牌', 4: 'Turn · 转牌', 5: 'River · 河牌' })[board.length] || '';
export const bb = number => Number(number.toFixed(2)).toString();
export const percent = value => value > 0 && value < 0.001 ? '<0.1%' : `${Number((value * 100).toFixed(1))}%`;
// 题库清单里符合筛选条件的局面。位置选「随机」时不限；选了具体位置，
// 只留包含这个位置的局面。
export function findSpots(manifest, filter) {
  return manifest.spots.filter(s =>
    s.mode === filter.mode && s.tableSizes.includes(Number(filter.table)) &&
    (filter.stack === 'any' || s.stackBB === Number(filter.stack)) &&
    (filter.line === 'any' || s.line === filter.line) &&
    (filter.position === 'any' || s.oop === filter.position || s.ip === filter.position) &&
    (!filter.street || filter.street === 'any' || s.street === filter.street));
}
// 决定玩家坐哪一边：0 = 不在位，1 = 在位。位置选「随机」时两边等概率。
export function pickSide(spot, position, random = Math.random) {
  const options = [0, 1].filter(i => position === 'any' || (i === 0 ? spot.oop : spot.ip) === position);
  if (!options.length) return 0;
  return options[Math.floor(random() * options.length)];
}
export function getActions(profile, key, hand) {
  const node = profile.nodes[key];
  if (!node || node.terminal || node.chance) return [];
  const index = node.hands.indexOf(hand);
  // 到达概率按 4 位小数存，极小的概率会记成 0；这手牌有没有策略以频率行是否为空为准。
  if (index < 0) return [];
  const raw = node.actions.map((label, i) => ({ label, i, frequency: node.strategy[i * node.hands.length + index] }));
  const total = raw.reduce((sum, a) => sum + a.frequency, 0);
  if (!Number.isFinite(total) || total <= 0) return [];
  // EV 和频率必须是同一个口径：卡片上的频率是这手牌的，EV 也取这手牌选该动作的 EV（evByAction，按动作在前排）。
  // 旧题库没有逐动作的每手牌 EV 时，退回范围 EV（actionEv）。
  const actionEv = Array.isArray(node.actionEv) ? node.actionEv : [];
  const evByAction = Array.isArray(node.evByAction) && node.evByAction.length === node.actions.length * node.hands.length ? node.evByAction : [];
  const ownEv = a => (evByAction.length ? evByAction[a.i * node.hands.length + index] : actionEv[a.i]);
  const finiteEv = raw.map(ownEv).filter(Number.isFinite);
  const bestEv = finiteEv.length ? Math.max(...finiteEv) : null;
  return raw.map(a => {
    const type = a.label.replace(/\(.*/, '').toLowerCase();
    const amount = Number(a.label.match(/\((\d+)\)/)?.[1] || 0) / 100;
    const call = Math.abs(node.invested[0] - node.invested[1]);
    let text = { check: '过牌', fold: '弃牌', call: `跟注 ${bb(call)} BB` }[type];
    if (type === 'bet') {
      // 下注额在题库里精确到 0.01BB，除以底池会得到 33.08% 这种尾数；接近整数就按整数显示。
      const pct = amount / node.pot * 100;
      text = `下注 ${Math.abs(pct - Math.round(pct)) < 0.5 ? Math.round(pct) : Number(pct.toFixed(1))}%`;
    }
    if (type === 'raise') text = `加注到 ${bb(amount)} BB`;
    if (type === 'allin') text = '全下';
    const detail = type === 'bet' ? `${bb(amount)} BB` : type === 'allin' ? `${bb(profile.remainingBB-node.invested[node.player])} BB` : '';
    const ev = Number.isFinite(ownEv(a)) ? ownEv(a) : NaN;
    return {
      ...a, type, amount, text: text || a.label, detail,
      frequency: a.frequency / total, next: node.children[a.i],
      ev,
      // 范围 EV：整个范围都选这个动作时的平均期望。卡片不显示它，只在题库数据里保留。
      rangeEv: Number.isFinite(actionEv[a.i]) ? actionEv[a.i] : NaN,
      evLoss: Number.isFinite(ev) && bestEv !== null ? Math.max(0, bestEv - ev) : NaN,
      handEv: Array.isArray(node.ev) ? node.ev[index] : NaN,
      equity: Array.isArray(node.equity) ? node.equity[index] : NaN,
    };
  });
}
// 作答判定按这手牌的 EV 损失分三档：有频率、或比最优少不到底池 1% 算正确（ok）；
// 少底池 1%~5% 算小亏（warn）；超过 5% 算错（bad）。5% 和导入时收敛策略的容差一致。
export function grade(action, pot) {
  if (action.frequency > EPSILON) return 'ok';
  if (!Number.isFinite(action.evLoss) || !(pot > 0)) return 'bad';
  if (action.evLoss < pot * 0.01) return 'ok';
  return action.evLoss <= pot * 0.05 ? 'warn' : 'bad';
}
// 出题时抽局面：每个局面按 flopShare 加权（这张翻牌在本条线里代表的真实翻牌占比，由导入脚本算好）。
// 同一条线的 flopShare 合计为 1，所以每条行动线被抽到的机会一样，不再因为收了 5 张翻牌就多出题。
export function pickSpot(spots, random = Math.random) {
  if (!spots.length) return null;
  const index = sampleIndex(spots.map(s => (Number.isFinite(s.flopShare) ? s.flopShare : 1 / 3)), random);
  return spots[index < 0 ? Math.floor(random() * spots.length) : index];
}
// 每张真实翻牌（排除对子面和三张同花）对应到本条线点数最接近的已收录翻牌，按对应到的数量算占比。
export function flopShares(lineFlops) {
  const deck = [];
  for (const r of RANKS) for (const x of SUITS) deck.push(r + x);
  const count = new Map(lineFlops.map(f => [f, 0]));
  let total = 0;
  for (let i = 0; i < 52; i++) for (let j = i + 1; j < 52; j++) for (let k = j + 1; k < 52; k++) {
    const cs = [deck[i], deck[j], deck[k]];
    if (isPaired(cs) || flopPattern(cs) === 'mono') continue;
    const f = cs.join('');
    let best = null, bestD = Infinity;
    for (const lf of lineFlops) { const d = flopDistance(f, lf); if (d < bestD) { bestD = d; best = lf; } }
    if (bestD > FLOP_DIST_MAX) continue;
    count.set(best, count.get(best) + 1); total++;
  }
  return Object.fromEntries(lineFlops.map(f => [f, total ? count.get(f) / total : 1 / lineFlops.length]));
}
// 出题时抽你的手牌：按起始节点的到达概率加权（翻前范围里这手牌的频率），
// 不是每手牌等概率，练到的牌型分布接近真实对局。
export function pickHand(profile, side, random = Math.random) {
  const pool = profile.handPool[side];
  const node = profile.nodes[profile.starts[side]];
  const at = new Map(node.hands.map((h, i) => [h, i]));
  const index = sampleIndex(pool.map(h => (at.has(h) ? node.weights[at.get(h)] : 0)), random);
  return index < 0 ? pool[Math.floor(random() * pool.length)] : pool[index];
}
export function sampleIndex(weights, random = Math.random) {
  const total = weights.reduce((s, w) => s + Math.max(0, w), 0);
  if (total <= EPSILON) return -1;
  let point = random() * total;
  for (let i = 0; i < weights.length; i++) {
    if(weights[i]<=0) continue;
    point -= weights[i];
    if(point<=0) return i;
  }
  return weights.findLastIndex(w=>w>0);
}
export function handBlocksRunout(cards, street) {
  return `题库这条线的${street}只收录了 ${boardText(cards).replace(/ /g, '、')}，${cards.length > 1 ? '都' : '正好'}在你手里，发不出${street}，本手结束`;
}
// 这棵子树里有没有「收录的牌全在你手里」的发牌节点。
function runsIntoBlock(profile, key, held) {
  const stack = [key];
  while (stack.length) {
    const node = profile.nodes[stack.pop()];
    if (!node || node.terminal) continue;
    if (node.chance && node.children.every(c => held.includes(profile.nodes[c]?.board.at(-1)))) return true;
    stack.push(...node.children);
  }
  return false;
}
export function walkToHero(profile, key, heroPlayer, random = Math.random, heroHand = '') {
  const history = [], events = [];
  for (let step = 0; step < 40; step++) {
    const node = profile.nodes[key];
    if (!node || node.terminal) return { key, history, events, ended: true, reason: node?.reason || '这手练习已结束' };
    if (node.chance) {
      // 题库每街只收录几张牌：跳过和你手牌撞的那张；全都撞了就结束本手。
      // 每张转牌后只收录一张河牌，所以发转牌时再往后看一步，避开「之后河牌在你手里」的转牌。
      const held = heroHand ? [heroHand.slice(0, 2), heroHand.slice(2, 4)] : [];
      const open = node.children.filter(c => !held.includes(profile.nodes[c]?.board.at(-1)));
      if (!open.length) return { key, history, events, ended: true, reason: handBlocksRunout(node.children.map(c => profile.nodes[c].board.at(-1)), node.board.length === 3 ? '转牌' : '河牌') };
      const safe = held.length ? open.filter(c => !runsIntoBlock(profile, c, held)) : open;
      const pool = safe.length ? safe : open;
      key = pool[Math.min(pool.length - 1, Math.floor(random() * pool.length))];
      continue;
    }
    if (node.player === heroPlayer) return { key, history, events, ended: false };
    const weights = heroHand ? node.actions.map((_, actionIndex) => node.hands.reduce((sum, cards, handIndex) => {
      if ([heroHand.slice(0,2), heroHand.slice(2,4)].some(card => cards.includes(card))) return sum;
      return sum + node.weights[handIndex] * node.strategy[actionIndex * node.hands.length + handIndex];
    }, 0)) : node.overall;
    const index = sampleIndex(weights, random);
    if (index < 0) return { key, history, events, ended: true, reason: '该线路没有有效策略权重，换个局面继续练习' };
    const label = node.actions[index], actor = node.player === 0 ? profile.oop : profile.ip;
    const amount = Number(label.match(/\((\d+)\)/)?.[1] || 0) / 100;
    const type = label.replace(/\(.*/, '');
    const text = { Check: '过牌', Fold: '弃牌', Call: `跟注 ${bb(Math.abs(node.invested[0] - node.invested[1]))} BB`, Bet: `下注 ${bb(amount)} BB`, Raise: `加注到 ${bb(amount)} BB`, AllIn: '全下' }[type] || label;
    history.push(`${actor} ${text}`);
    events.push({street:streetOf(node.board),actor,text,key,index});
    key = node.children[index];
  }
  return { key, history, events, ended: true, reason: '线路过长，换个局面继续练习' };
}
export function validateProfile(p) {
  const hasStart = p.starts && p.nodes[p.starts.oop] && p.nodes[p.starts.ip];
  if (!hasStart || !p.handPool.oop?.length || !p.handPool.ip?.length) throw new Error(`${p.id}: missing roots or eligible hands`);
  for (const [key, node] of Object.entries(p.nodes)) {
    if ((node.board.length!==0&&node.board.length<3) || new Set(node.board).size !== node.board.length || node.pot < 0 || (node.board.length===0&&node.phase!=='preflop'&&!node.terminal)) throw new Error(`${p.id}/${key}: invalid board or pot`);
    for (const child of node.children) if (!p.nodes[child]) throw new Error(`${p.id}/${key}: dangling child`);
    if (!node.terminal && !node.chance) {
      if (node.strategy.length !== node.hands.length * node.actions.length) throw new Error(`${p.id}/${key}: invalid matrix`);
      if (node.strategy.some(v => !Number.isFinite(v) || v < -1e-6 || v > 1.0001)) throw new Error(`${p.id}/${key}: invalid frequency`);
    }
  }
  return true;
}

// ---------- 手牌导入、复盘、练习起点 ----------
const RANKS = '23456789TJQKA';
const SUITS = 'cdhs';
const cardIdOf = c => RANKS.indexOf(c[0]) * 4 + SUITS.indexOf(c[1]);
const isCard = c => /^[2-9TJQKA][cdhs]$/.test(c || '');
const SEATS_BY_MAX = {
  6: ['BTN', 'SB', 'BB', 'UTG', 'HJ', 'CO'],
  9: ['BTN', 'SB', 'BB', 'UTG', 'UTG+1', 'UTG+2', 'LJ', 'HJ', 'CO'],
};
const plainNumber = s => Number(String(s).replace(/,/g, ''));
const round2 = v => Math.round(v * 100) / 100;
const firstAmount = s => { const m = String(s).match(/([\d,]+(?:\.\d+)?)/); return m ? plainNumber(m[1]) : 0; };

// 解析 PokerStars 风格的文本牌谱，一段文本里可以有多手。
export function parseHandHistory(text) {
  const hands = [];
  let cur = null;
  const finish = () => { if (cur) { hands.push(finalizeHand(cur)); cur = null; } };
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const head = line.match(/^(.+?) Hand #(\d+):\s*(.*?)\s+-\s+\d{4}[\/-]\d{2}[\/-]\d{2}\s+\d{2}:\d{2}:\d{2}/);
    if (head) {
      finish();
      cur = { id: head[2], game: head[3], seats: new Map(), streets: [[]], street: 0, board: [], hero: null, button: null, maxSeats: 6, bb: 0, uncalled: 0, tournament: /Tournament/i.test(head[3]) || /Level \d+/i.test(head[3]) };
      const stakes = head[3].match(/\(\s*[^\d\s]*\s*([\d.]+)\s*\/\s*[^\d\s]*\s*([\d.]+)/);
      if (stakes) cur.bb = Number(stakes[2]);
      continue;
    }
    if (!cur) continue;
    let m;
    if ((m = line.match(/^Table '.*?' (\d+)-max Seat #(\d+) is the button/))) { cur.maxSeats = Number(m[1]); cur.button = Number(m[2]); continue; }
    if ((m = line.match(/^Seat (\d+): (.+?) \(\s*[^\d\s]*\s*([\d,]+(?:\.\d+)?)\s*(?:in chips)?\s*\)/))) { cur.seats.set(Number(m[1]), { name: m[2], stack: plainNumber(m[3]) }); continue; }
    if ((m = line.match(/^Dealt to (.+?) \[(\w{2})\s+(\w{2})\]/))) { cur.hero = { name: m[1], cards: m[2] + m[3] }; continue; }
    if ((m = line.match(/^\*\*\* (FLOP|TURN|RIVER) \*\*\* \[([^\]]+)\]/))) {
      cur.board = m[2].split(/\s+/);
      cur.street = { FLOP: 1, TURN: 2, RIVER: 3 }[m[1]];
      cur.streets[cur.street] = [];
      continue;
    }
    if (/^\*\*\* (SHOW DOWN|SUMMARY) \*\*\*/.test(line)) { cur.street = 4; continue; }
    if ((m = line.match(/^Uncalled bet \(\s*[^\d\s]*\s*([\d,]+(?:\.\d+)?)\) returned to (.+)$/))) { cur.uncalled += plainNumber(m[1]); continue; }
    if ((m = line.match(/^(.+?): (folds|checks|calls|bets|raises|is all-in|posts .*)(.*)$/))) {
      const [, name, verb, rest] = m;
      let action;
      if (verb === 'folds') action = { type: 'fold' };
      else if (verb === 'checks') action = { type: 'check' };
      else if (verb === 'calls') action = { type: 'call', amount: firstAmount(rest) };
      else if (verb === 'bets') action = { type: 'bet', amount: firstAmount(rest) };
      else if (verb === 'raises') {
        const to = rest.match(/to\s+[^\d\s]*\s*([\d,]+(?:\.\d+)?)/);
        action = { type: 'raise', amount: firstAmount(rest.split(/\s+to\s+/)[0]), to: to ? plainNumber(to[1]) : 0 };
      } else if (verb === 'is all-in') action = { type: 'allin' };
      else action = { type: 'post', amount: firstAmount(verb) };
      action.allIn = /is all-in/.test(rest);
      action.name = name;
      (cur.streets[cur.street] || []).push(action);
    }
  }
  finish();
  return hands;
}

function finalizeHand(cur) {
  const fail = error => ({ id: cur.id, error });
  if (!cur.bb) return fail('无法识别盲注');
  if (!/Hold'em No Limit/i.test(cur.game)) return fail('不是无限注德州');
  const seats = [...cur.seats.entries()].sort((a, b) => a[0] - b[0]);
  const start = seats.findIndex(([no]) => no === cur.button);
  if (!seats.length || start < 0) return fail('缺少座位或按钮位信息');
  const order = SEATS_BY_MAX[cur.maxSeats] || SEATS_BY_MAX[9];
  const players = new Map();
  seats.forEach(([no, seat], i) => {
    const offset = (i - start + seats.length) % seats.length;
    players.set(seat.name, { name: seat.name, position: order[offset] || `座位${no}`, start: seat.stack, invested: 0, streetTotal: 0, street: 0, folded: false, flopStack: 0, sawFlop: false });
  });
  const preflop = [], postflop = [];
  const apply = (list, street) => {
    for (const a of list) {
      const p = players.get(a.name);
      if (!p) continue;
      if (p.street !== street) { p.street = street; p.streetTotal = 0; }
      // 盲注也算本街已投入：后面「加注到 X」是相对本街已投入的差额。
      if (a.type === 'post') { p.invested += a.amount; p.streetTotal += a.amount; continue; }
      if (a.type === 'bet' || a.type === 'call') { p.invested += a.amount; p.streetTotal += a.amount; }
      else if (a.type === 'raise' || (a.type === 'allin' && a.to)) { p.invested += Math.max(0, a.to - p.streetTotal); p.streetTotal = a.to; }
      else if (a.type === 'fold') p.folded = true;
      const entry = {
        street: street - 1, position: p.position, name: p.name,
        type: a.allIn && ['bet', 'call', 'raise'].includes(a.type) ? 'allin' : a.type,
        amount: round2((a.amount || 0) / cur.bb), to: round2((a.to || 0) / cur.bb), allIn: !!a.allIn,
      };
      (street === 0 ? preflop : postflop).push(entry);
    }
  };
  apply(cur.streets[0] || [], 0);
  let potFlop = -cur.uncalled;
  for (const p of players.values()) { p.flopStack = p.start - p.invested; p.sawFlop = !p.folded; potFlop += p.invested; }
  for (let s = 1; s <= 3; s++) apply(cur.streets[s] || [], s);
  const heroPlayer = cur.hero ? players.get(cur.hero.name) : null;
  return {
    id: cur.id, bb: cur.bb, tournament: cur.tournament,
    players: [...players.values()].map(p => ({ name: p.name, position: p.position, startBB: round2(p.start / cur.bb), flopStackBB: round2(p.flopStack / cur.bb), sawFlop: p.sawFlop })),
    hero: cur.hero ? { name: cur.hero.name, cards: cur.hero.cards, position: heroPlayer ? heroPlayer.position : null } : null,
    flop: cur.board.slice(0, 3).join(''), turn: cur.board[3] || '', river: cur.board[4] || '',
    potBB: cur.board.length >= 3 ? round2(potFlop / cur.bb) : null,
    preflop, postflop,
  };
}

// 手动录入的一手牌，整理成和解析结果一样的结构。
// input: { line, seat, cards, flop, turn, river, actions: [{ street, who, type, amount }] }
export function buildManualHand(input, manifest) {
  const line = manifest.lines.find(l => l.id === input.line);
  if (!line) return { error: '请选择行动线' };
  if (input.seat !== line.oop && input.seat !== line.ip) return { error: '请选择你的位置' };
  const cards = [input.cards.slice(0, 2), input.cards.slice(2, 4), ...(input.flop.match(/.{2}/g) || []), input.turn, input.river].filter(Boolean);
  if (cards.length < 5 || !cards.every(isCard)) return { error: '手牌或翻牌没有选全' };
  if (new Set(cards).size !== cards.length) return { error: '有重复的牌' };
  const hero = input.seat, villain = hero === line.oop ? line.ip : line.oop;
  const postflop = (input.actions || []).map(a => ({
    street: Number(a.street), position: a.who === 'hero' ? hero : villain, name: a.who === 'hero' ? '你' : '对手',
    type: a.type, amount: Number(a.amount) || 0, to: a.type === 'raise' ? Number(a.amount) || 0 : 0, allIn: a.type === 'allin',
  }));
  const hand = {
    id: 'manual', bb: 1, tournament: false,
    players: [{ name: '你', position: hero, sawFlop: true, flopStackBB: null }, { name: '对手', position: villain, sawFlop: true, flopStackBB: null }],
    hero: { name: '你', cards: input.cards, position: hero },
    flop: input.flop, turn: input.turn || '', river: input.river || '', potBB: null, preflop: [], postflop,
  };
  const match = matchFlop(hand, input.line, manifest);
  if (!match.ok) return { error: match.reason, hand };
  return { hand, match: { ...match, line: input.line, side: match.spot.oop === hero ? 'oop' : 'ip', heroPosition: hero, villainPosition: villain, potBB: null, effStackBB: null } };
}

// 题库里每条线只有 3~5 张翻牌，牌谱的翻牌映射到其中「最接近」的一张：
// - 点数和同花结构都一样、只是花色名字或顺序不同（花色同构）：策略完全一样，换个花色名字即可。
// - 否则按点数距离找最近的：三张牌按点数从大到小排，对应位置的点数差之和；同花结构不同再加 3（彩虹对两张同花）或 1（两张同花的位置不同）。
//   距离超过 FLOP_DIST_MAX 就不对照。对子面和三张同花面题库没有，也不对照。
// 近似对照时，你的手牌按「和每张公共牌的大小关系不变」换算：对上公共牌的仍然对上，高张仍然是高张，
// 同花色关系按翻牌花色对齐。换算不出来（比如题库这两张公共牌之间没有空位）就换下一张候选翻牌。
const FLOP_DIST_MAX = 8;
const rankIndex = c => RANKS.indexOf(c[0]);
const flopCards = f => String(f || '').match(/.{2}/g) || [];
const byRankDesc = cs => cs.slice().sort((x, y) => rankIndex(y) - rankIndex(x));
const flopPattern = cs => {
  const suits = byRankDesc(cs).map(c => c[1]);
  if (new Set(suits).size === 3) return 'rainbow';
  if (new Set(suits).size === 1) return 'mono';
  return suits[0] === suits[1] ? 'top2' : suits[0] === suits[2] ? 'top-bottom' : 'bottom2';
};
const isPaired = cs => new Set(cs.map(c => c[0])).size < cs.length;
export function flopDistance(a, b) {
  const A = byRankDesc(flopCards(a)), B = byRankDesc(flopCards(b));
  if (A.length !== 3 || B.length !== 3) return Infinity;
  let d = 0;
  for (let i = 0; i < 3; i++) d += Math.abs(rankIndex(A[i]) - rankIndex(B[i]));
  const pa = flopPattern(A), pb = flopPattern(B);
  if (pa !== pb) d += (pa === 'rainbow' || pb === 'rainbow') ? 3 : 1;
  return d;
}
// 点数换算：三张翻牌对齐题库的三张，其余点数在相邻两张之间按比例放，保持和每张公共牌的大小关系。
function rankMapper(from, to) {
  const F = byRankDesc(flopCards(from)).map(rankIndex), T = byRankDesc(flopCards(to)).map(rankIndex);
  const anchors = [[-1, -1], [F[2], T[2]], [F[1], T[1]], [F[0], T[0]], [13, 13]];
  return r => {
    const hit = anchors.find(a => a[0] === r);
    if (hit) return hit[1];
    const i = anchors.findIndex((a, k) => k < anchors.length - 1 && a[0] < r && r < anchors[k + 1][0]);
    if (i < 0) return null;
    const [r0, t0] = anchors[i], [r1, t1] = anchors[i + 1];
    if (t1 - t0 < 2) return null;
    return Math.min(t1 - 1, Math.max(t0 + 1, Math.round(t0 + (r - r0) * (t1 - t0) / (r1 - r0))));
  };
}
// 花色换算：翻牌上的花色按点数位置对齐题库翻牌的花色，其余花色一一对应剩下的。
function suitMapper(from, to) {
  const F = byRankDesc(flopCards(from)), T = byRankDesc(flopCards(to));
  const map = {};
  F.forEach((c, i) => { if (!(c[1] in map) && !Object.values(map).includes(T[i][1])) map[c[1]] = T[i][1]; });
  const left = SUITS.split('').filter(x => !Object.values(map).includes(x));
  for (const x of SUITS) if (!(x in map)) map[x] = left.shift();
  return map;
}
// 把一张牌从牌谱的牌面换算到题库的牌面；换算不出来返回 null。
function cardMapper(from, to) {
  const rank = rankMapper(from, to), suit = suitMapper(from, to);
  return c => { const r = rank(rankIndex(c)); return r === null ? null : RANKS[r] + suit[c[1]]; };
}
// 换算你的两张手牌：和公共牌撞牌就换个花色，两张不同点数被换算成同一点数时，
// 把更高的那张往上挪一位；挪不动（上面紧挨着公共牌）就放弃这张翻牌，让调用方换下一张候选。
function mapHeroCards(cards, from, to) {
  const map = cardMapper(from, to);
  const board = flopCards(to);
  const [a, b] = flopCards(cards);
  let ma = map(a), mb = map(b);
  if (!ma || !mb) return null;
  // 两张不同点数被换算成同一点数（口袋对）就放弃这张翻牌：牌型变了，对照没有意义。
  if (a[0] !== b[0] && ma[0] === mb[0]) return null;
  const used = new Set(board);
  const fix = (m, other) => {
    if (!used.has(m) && m !== other) return m;
    const alt = SUITS.split('').map(x => m[0] + x).find(c => !used.has(c) && c !== other);
    return alt || null;
  };
  ma = fix(ma, mb); if (!ma) return null;
  mb = fix(mb, ma); if (!mb) return null;
  return ma + mb;
}
export function remapHand(hand, target) {
  const heroCards = mapHeroCards(hand.hero.cards, hand.flop, target);
  if (!heroCards) return null;
  const map = cardMapper(hand.flop, target);
  const out = structuredClone(hand);
  out.flop = target;
  out.hero = { ...out.hero, cards: heroCards };
  // 转牌、河牌先按同样的规则换算；题库只收了几张转牌和河牌，复盘时再在收录的牌里挑最接近的。
  out.turn = hand.turn ? map(hand.turn) || '' : '';
  out.river = hand.river ? map(hand.river) || '' : '';
  out.real = { flop: hand.flop, turn: hand.turn, river: hand.river, cards: hand.hero.cards };
  return out;
}
// 题库这个发牌节点没收你那张牌时，在收录的牌里挑最接近的：
// 和翻牌的关系一样（对上同一张公共牌、或落在同两张公共牌之间）优先，其次点数差和花色是否一致。
function nearestDealt(target, options, used, flop) {
  const libRanks = byRankDesc(flopCards(flop)).map(rankIndex);
  const slot = r => { const k = libRanks.indexOf(r); return k >= 0 ? 'p' + k : 'g' + libRanks.filter(x => x > r).length; };
  const tr = rankIndex(target);
  let best = null, bestScore = Infinity;
  for (const c of options) {
    if (used.has(c)) continue;
    const score = (slot(rankIndex(c)) === slot(tr) ? 0 : 6) + Math.abs(rankIndex(c) - tr) + (c[1] === target[1] ? 0 : 2);
    if (score < bestScore) { bestScore = score; best = c; }
  }
  return best;
}

// 题库里的手牌一律是「点数大的在前，同点数按 s > h > d > c」；牌谱和手动录入的顺序不一定，对照前排好。
const cardOrder = c => rankIndex(c) * 4 + SUITS.indexOf(c[1]);
const canonicalCards = cards => {
  const a = cards.slice(0, 2), b = cards.slice(2, 4);
  return cardOrder(a) >= cardOrder(b) ? a + b : b + a;
};
function matchFlop(hand, lineId, manifest) {
  const fail = reason => ({ ok: false, reason });
  const real = flopCards(hand.flop);
  if (isPaired(real)) return fail(`题库没有对子面的翻牌（${hand.flop}）`);
  if (flopPattern(real) === 'mono') return fail(`题库没有三张同花的翻牌（${hand.flop}）`);
  const candidates = manifest.spots.filter(s => s.line === lineId)
    .map(c => ({ c, d: flopDistance(hand.flop, c.flop) })).sort((x, y) => x.d - y.d);
  if (!candidates.length) return fail('题库没有这条行动线的局面');
  if (candidates[0].d > FLOP_DIST_MAX) return fail(`题库没有接近的翻牌（最近的 ${candidates[0].c.flop} 点数距离 ${candidates[0].d}，超过 ${FLOP_DIST_MAX}）`);
  const original = hand;
  let spot = null, distance = 0, mappedHand = null;
  for (const { c, d } of candidates) {
    if (d > FLOP_DIST_MAX) break;
    // 完全一样的翻牌（同一组牌，只是顺序不同）不用换算。
    if (real.length === 3 && real.every(x => flopCards(c.flop).includes(x))) { spot = c; distance = 0; mappedHand = { ...structuredClone(hand), flop: c.flop }; break; }
    const m = remapHand(hand, c.flop);
    if (m) { spot = c; distance = d; mappedHand = m; break; }
  }
  if (!spot) return fail(`你的手牌在相近的翻牌（${candidates[0].c.flop}）上换算不出来`);
  mappedHand.hero = { ...mappedHand.hero, cards: canonicalCards(mappedHand.hero.cards) };
  const mapped = mappedHand.flop !== hand.flop || !!mappedHand.real;
  return { ok: true, spot, distance, exact: distance === 0, mapped, hand: mappedHand, original };
}

// 把一手牌对应到题库里的局面：行动线按翻前加注结构识别，翻牌映射到点数最接近的已收录翻牌。
export function matchHand(hand, manifest) {
  const fail = reason => ({ ok: false, reason });
  if (hand.error) return fail(hand.error);
  if (hand.tournament) return fail('锦标赛牌局');
  if (!hand.hero) return fail('牌谱里没有你的手牌');
  if (!hand.flop) return fail('翻牌前就结束了');
  const alive = hand.players.filter(p => p.sawFlop);
  if (alive.length > 2) return fail('多人底池');
  if (alive.length < 2) return fail('只有一人看到翻牌');
  const hero = hand.players.find(p => p.name === hand.hero.name);
  if (!hero || !hero.sawFlop) return fail('你没有看到翻牌');
  const villain = alive.find(p => p.name !== hand.hero.name);
  const heroCards = [hand.hero.cards.slice(0, 2), hand.hero.cards.slice(2, 4)];
  if (!heroCards.every(isCard) || heroCards.some(c => hand.flop.includes(c) || hand.turn === c || hand.river === c)) return fail('手牌与公共牌冲突');
  if (hand.preflop.some(a => a.allIn)) return fail('翻前全下');
  // 行动线编号直接由位置推出（X-bb-srp、X-Y-3bet），再查题库收没收。
  const raises = hand.preflop.filter(a => a.type === 'raise');
  let id = null, describe = '';
  if (raises.length === 1) {
    const opener = raises[0].position, caller = alive.find(p => p.position !== opener);
    describe = `${opener} 开池，${caller ? caller.position : '?'} 跟注`;
    id = caller && caller.position === 'BB' ? `${opener.toLowerCase()}-bb-srp` : null;
  } else if (raises.length === 2) {
    const [open, three] = raises;
    const caller = alive.find(p => p.position !== three.position);
    describe = `${open.position} 开池，${three.position} 3bet，${caller ? caller.position : '?'} 跟注`;
    id = caller && caller.position === open.position ? `${open.position.toLowerCase()}-${three.position.toLowerCase()}-3bet` : null;
  } else return fail(raises.length === 0 ? '翻前没有加注（平跟底池）' : '翻前有 4bet 或更多加注');
  const line = id ? manifest.lines.find(l => l.id === id) : null;
  if (!line) return fail(`题库没有这条行动线（${describe}）`);
  const matched = matchFlop(hand, line.id, manifest);
  if (!matched.ok) return matched;
  const { spot, distance, exact, mapped, original } = matched;
  hand = matched.hand;
  const side = spot.oop === hero.position ? 'oop' : spot.ip === hero.position ? 'ip' : null;
  if (!side) return fail('你的位置不在题库里');
  return {
    ok: true, spot, line: line.id, side, heroPosition: hero.position, villainPosition: villain.position,
    potBB: hand.potBB, effStackBB: Math.min(hero.flopStackBB, villain.flopStackBB),
    // 换算后的手牌：翻牌是题库的翻牌，手牌、转牌、河牌按同样的规则换算；没换算时就是原手牌。
    // exact：花色同构（策略完全一样）；否则是近似对照，distance 是点数距离。
    hand, mapped, exact, distance, original,
  };
}

// 对手决策节点上的可选动作（不需要具体手牌）：类型、金额（BB）和去向。
function nodeOptions(node) {
  return node.actions.map((label, i) => ({
    label, i, next: node.children[i],
    type: label.replace(/\(.*/, '').toLowerCase(),
    amount: Number(label.match(/\((\d+)\)/)?.[1] || 0) / 100,
  }));
}
function optionText(option, node) {
  return {
    check: '过牌', fold: '弃牌', call: `跟注 ${bb(Math.abs(node.invested[0] - node.invested[1]))} BB`,
    bet: `下注 ${bb(option.amount)} BB`, raise: `加注到 ${bb(option.amount)} BB`, allin: '全下',
  }[option.type];
}

// 在题库的某个节点上，找与实际动作对应的选项；下注和加注取金额最接近的。
function matchAction(actual, acts) {
  const target = actual.type === 'raise' ? actual.to : actual.amount;
  const nearest = list => list.length ? list.reduce((best, a) => (Math.abs(a.amount - target) < Math.abs(best.amount - target) ? a : best)) : null;
  let action = null;
  if (actual.type === 'check' || actual.type === 'fold' || actual.type === 'call') action = acts.find(a => a.type === actual.type) || null;
  else if (actual.type === 'bet') action = nearest(acts.filter(a => a.type === 'bet' || a.type === 'allin'));
  else if (actual.type === 'raise') action = nearest(acts.filter(a => a.type === 'raise' || a.type === 'allin'));
  else if (actual.type === 'allin') action = acts.find(a => a.type === 'allin') || nearest(acts.filter(a => a.type === 'raise' || a.type === 'bet'));
  if (!action) return null;
  const relative = action.amount > 0 && target > 0 ? Math.abs(action.amount - target) / Math.max(action.amount, target) : 0;
  return { action, approx: relative > 0.03 };
}

export function actualText(a) {
  if (a.type === 'check') return '过牌';
  if (a.type === 'fold') return '弃牌';
  if (a.type === 'call') return `跟注 ${bb(a.amount)} BB`;
  if (a.type === 'bet') return `下注 ${bb(a.amount)} BB`;
  if (a.type === 'raise') return `加注到 ${bb(a.to)} BB`;
  return a.to ? `全下 ${bb(a.to)} BB` : a.amount ? `全下 ${bb(a.amount)} BB` : '全下';
}

// 按实际动作走题库：轮到你时记下一个复盘条目；牌面或线路没收录就停下并说明。
export function reviewHand(profile, side, hand) {
  const heroPlayer = side === 'oop' ? 0 : 1;
  const rootKey = `${profile.id.split('__')[1]}-root`;
  const byStreet = [0, 1, 2].map(s => hand.postflop.filter(a => a.street === s));
  const items = [], walk = [], substitutions = [];
  const heroSeat = side === 'oop' ? profile.oop : profile.ip, villainSeat = side === 'oop' ? profile.ip : profile.oop;
  let note = '', key = rootKey;
  walk: for (let street = 0; street <= 2; street++) {
    if (!byStreet[street].length) break;
    if (street > 0) {
      const chance = profile.nodes[key];
      const card = street === 1 ? hand.turn : hand.river;
      if (!chance || !chance.chance) {
        note = chance && chance.terminal && /未收录/.test(chance.reason || '') ? '题库未收录这条线路的后续街（出现概率低于 2%）' : '题库里这条线路在上一街就结束了';
        break;
      }
      // 题库每个公共牌面只收了几张转牌和河牌；没收的按「和翻牌的关系」挑最接近的一张继续走。
      const field = street === 1 ? 'turn' : 'river';
      const realCard = hand.real ? hand.real[field] : card;
      let idx = card ? chance.actions.indexOf(`Card(${cardIdOf(card)})`) : -1;
      if (idx < 0 && (card || realCard)) {
        const options = chance.actions.map(a => a.match(/^Card\((\d+)\)$/)).filter(Boolean).map(m => RANKS[Math.floor(Number(m[1]) / 4)] + SUITS[Number(m[1]) % 4]);
        const used = new Set([...chance.board, ...flopCards(hand.hero.cards)]);
        const near = nearestDealt(card || realCard, options, used, hand.flop);
        if (near) {
          idx = chance.actions.indexOf(`Card(${cardIdOf(near)})`);
          substitutions.push({ street, real: realCard, used: near });
          hand = { ...hand, [field]: near };
        }
      }
      if (idx < 0) { note = `题库在这个${street === 1 ? '转牌' : '河牌'}没有可对照的牌`; break; }
      key = chance.children[idx];
    }
    for (const actual of byStreet[street]) {
      const node = profile.nodes[key];
      if (!node || node.terminal || node.chance) { note = '题库里这条线路已经结束'; break walk; }
      const isHero = node.player === heroPlayer;
      // 轮到对手时只需要这个节点的选项；轮到自己时取这手牌的策略。
      const acts = isHero ? getActions(profile, key, hand.hero.cards) : nodeOptions(node);
      const m = matchAction(actual, acts);
      // walk 记的是这个决策之前双方已经发生的动作，给复盘和「问 AI」用。
      if (isHero) items.push({ street, key, pot: node.pot, board: node.board, actual, matched: m ? m.action : null, approx: m ? m.approx : false, actions: acts, hand: hand.hero.cards, events: [...walk] });
      if (!m) { note = isHero ? '题库在这个节点没有对应的动作' : `对手的「${actualText(actual)}」在题库里没有对应选项`; break walk; }
      // 行动线写实际发生的动作和金额，不写题库里最接近的尺度。
      walk.push(`${isHero ? heroSeat : villainSeat} ${actualText(actual)}`);
      key = m.action.next;
    }
  }
  const warnings = [];
  if (hand.potBB !== null && Math.abs(hand.potBB - profile.potBB) > 0.05) warnings.push(`你的底池是 ${bb(hand.potBB)} BB，题库是 ${bb(profile.potBB)} BB`);
  if (hand.potBB !== null && Math.abs(Math.min(...hand.players.filter(p => p.sawFlop).map(p => p.flopStackBB)) - profile.remainingBB) > 0.5) {
    warnings.push(`你的有效筹码是 ${bb(Math.min(...hand.players.filter(p => p.sawFlop).map(p => p.flopStackBB)))} BB，题库是 ${bb(profile.remainingBB)} BB`);
  }
  const loss = items.reduce((sum, item) => sum + (item.matched && Number.isFinite(item.matched.evLoss) ? item.matched.evLoss : 0), 0);
  return { items, note, warnings, loss, substitutions };
}

// 这手牌里轮到你之前对手做了什么：从翻牌根节点沿实际动作走到你的第一个决策点。
export function practiceStart(profile, side, hand) {
  const heroPlayer = side === 'oop' ? 0 : 1;
  const villain = side === 'oop' ? profile.ip : profile.oop;
  let key = `${profile.id.split('__')[1]}-root`;
  const events = [];
  for (const actual of hand.postflop.filter(a => a.street === 0)) {
    const node = profile.nodes[key];
    if (!node || node.terminal || node.chance) return null;
    if (node.player === heroPlayer) return { key, events };
    const m = matchAction(actual, nodeOptions(node));
    if (!m) return null;
    events.push({ street: 'flop', actor: villain, text: optionText(m.action, node), key, index: m.action.i });
    key = m.action.next;
  }
  const node = profile.nodes[key];
  return node && !node.terminal && !node.chance && node.player === heroPlayer ? { key, events } : null;
}

const SUIT_GLYPH = { s: '♠', h: '♥', d: '♦', c: '♣' };
export const boardText = board => board.map(c => c[0] + SUIT_GLYPH[c[1]]).join(' ');

// 「问 AI」用的提问文本：局面、行动、手牌、求解器的频率和 EV 都写成事实，用户补上自己的疑问。
export function buildAskPrompt(ctx, question) {
  return [
    '我在练 6 人桌无限注德州单挑底池的 GTO 决策，有一手牌和求解器的答案对不上，想请你帮我分析。',
    '',
    `【局面】${ctx.lineName}（${ctx.preflopText}）。${ctx.streetLabel}公共牌 ${boardText(ctx.board)}，底池 ${bb(ctx.pot)}BB，有效筹码 ${bb(ctx.stack)}BB。`,
    `【行动】${ctx.eventsText || '这一街第一个行动'}，轮到我（${ctx.hero}）行动。`,
    `【我的手牌】${ctx.hand.slice(0, 2)} ${ctx.hand.slice(2, 4)}`,
    `【求解器给的频率】${ctx.actions.map(a => `${a.text}${a.detail ? ' ' + a.detail : ''} ${percent(a.frequency)}`).join('；')}`,
    `【各动作的 EV（我这手牌选这个动作）】${ctx.actions.map(a => `${a.text} ${Number.isFinite(a.ev) ? bb(a.ev) + 'BB' : '—'}`).join('；')}`,
    `【我的选择】${ctx.chosenText}`,
    `【我的疑问】${question || '（请在这里写下你的疑问）'}`,
    '',
    '请解释求解器为什么这样打，重点从范围、权益、阻断牌和后续街的计划来分析。频率和 EV 是求解器算好的事实，不需要你重新计算。',
  ].join('\n');
}
