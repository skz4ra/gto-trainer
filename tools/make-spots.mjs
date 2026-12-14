// 由翻前图表生成翻后求解配置：每条翻前行动线 × 每个翻牌一个配置。
// 双方范围 = 各自翻前每一步动作频率的乘积（如 BTN 开池频率 × 面对 3bet 的跟注频率），
// 以组合权重写成 GTOpen 的范围字符串（AA:0.5）。
//
// 尺度假设（图表本身不含尺度）：开池 3BB，在位 3bet 到 9BB，SB / BB 3bet 到 12BB。
// 求解器筹码单位 1BB = 10，起始筹码 100BB，无前注无抽水。
// 盲注：BB 投 1BB，SB 0.5BB；弃牌方的盲注留在底池里。
//
// 用法：node make-spots.mjs <图表 json> <输出目录>
import fs from 'node:fs';
import path from 'node:path';

const [chartFile, outDir] = process.argv.slice(2);
if (!outDir) throw new Error('usage: node make-spots.mjs <charts.json> <out-dir>');
const { charts } = JSON.parse(fs.readFileSync(chartFile, 'utf8'));
const freq = (key, hand, action) => charts[key]?.[hand]?.[action] || 0;

// 图表里 6-max 的第二个位置叫 MP，页面上叫 HJ。
const SEAT = { MP: 'HJ' };
const seat = p => SEAT[p] || p;
const rfi = p => [`${p}-RFI`, 'raise'];
const vsOpen = (hero, opener, action) => [`${hero}-vs-open-${opener}`, action];
const vs3bet = (hero, three, action) => [`${hero}-vs-3bet-${three}`, action];
// 翻后行动顺序：不在位的一方先行动。
const POSTFLOP = ['SB', 'BB', 'UTG', 'HJ', 'CO', 'BTN'];

// 单加注底池：X 开池，BB 跟注。翻后按座位顺序行动，所以 SB 开池时 SB 才是不在位的一方。
const srp = opener => {
  const x = seat(opener);
  const oop = POSTFLOP.indexOf(x) < POSTFLOP.indexOf('BB') ? x : 'BB';
  const ip = oop === x ? 'BB' : x;
  const openerSteps = [rfi(opener)], callerSteps = [vsOpen('BB', opener, 'call')];
  return {
    id: `${x.toLowerCase()}-bb-srp`, name: `${x} 开池，BB 跟注`, oop, ip,
    put: 3, dead: x === 'SB' ? 0 : 0.5,
    oopSteps: oop === x ? openerSteps : callerSteps,
    ipSteps: oop === x ? callerSteps : openerSteps,
    preflop: [[x, '开池 3 BB'], ['BB', '跟注']],
  };
};
// 3bet 底池：X 开池，Y 3bet，X 跟注。Y 在位 3bet 到 9BB，Y 不在位（SB / BB）3bet 到 12BB。
const threebet = (opener, three) => {
  const a = seat(opener), b = seat(three);
  const oop = POSTFLOP.indexOf(a) < POSTFLOP.indexOf(b) ? a : b;
  const ip = oop === a ? b : a;
  const size = b === 'SB' || b === 'BB' ? 12 : 9;
  const dead = (a === 'SB' || b === 'SB' ? 0 : 0.5) + (a === 'BB' || b === 'BB' ? 0 : 1);
  const openerSteps = [rfi(opener), vs3bet(opener, three, 'call')];
  const threeSteps = [vsOpen(three, opener, 'raise')];
  return {
    id: `${a.toLowerCase()}-${b.toLowerCase()}-3bet`, name: `${a} 开池，${b} 3bet，${a} 跟注`, oop, ip,
    put: size, dead,
    oopSteps: oop === a ? openerSteps : threeSteps,
    ipSteps: oop === a ? threeSteps : openerSteps,
    preflop: [[a, '开池 3 BB'], [b, `3bet 到 ${size} BB`], [a, '跟注']],
  };
};

const FLOPS = ['As7d2c', 'Kh9h4s', '8s7d5h', 'QsJs7d', 'Td6c2d'];
// 已经有 5 个翻牌的四条线保持不变；其余的线每条 3 个翻牌。
const FULL = new Set(['co-bb-srp', 'btn-bb-srp', 'co-btn-3bet', 'btn-bb-3bet']);
export const LINES = [
  srp('UTG'), srp('MP'), srp('CO'), srp('BTN'), srp('SB'),
  threebet('UTG', 'MP'), threebet('UTG', 'CO'), threebet('UTG', 'BTN'), threebet('UTG', 'SB'), threebet('UTG', 'BB'),
  threebet('MP', 'SB'), threebet('MP', 'BB'),
  threebet('CO', 'BTN'), threebet('CO', 'SB'), threebet('CO', 'BB'),
  threebet('BTN', 'SB'), threebet('BTN', 'BB'),
  threebet('SB', 'BB'),
];

// donk：不在位一方在对手上一街下注被跟后，主动下注（反主动）用的尺度。
// 不配的话这种节点只剩「过牌」一个选项，所以转牌和河牌要和普通下注一样配上。
const street = (bets, raises, donk = []) => ({ bet: bets.map(b => ({ PotPct: b })), raise: raises.map(r => ({ PotPct: r })), donk: donk.map(d => ({ PotPct: d })) });
// 3bet 底池范围窄，每街都给四个选项（过牌、下注 33%、下注 75%、全下），反主动下注也配两个尺度。
// 单加注底池范围宽，转牌和河牌配两个下注尺度时内存要 7.8~18GB（16GB 机器放不下最宽的两条），
// 所以转牌和河牌只配一个 75%：过牌、下注 75%、全下；翻牌仍是四个。
const sizing = line => (line.id.endsWith('-3bet')
  ? [street([33, 75], [60]), street([33, 75], [60], [33, 75]), street([33, 75], [60], [33, 75])]
  : [street([33, 75], [60]), street([75], [60], [75]), street([75], [60], [75])]);
const CLASSES = [...new Set(Object.values(charts).flatMap(Object.keys))];

function rangeString(steps) {
  const parts = [];
  for (const hand of CLASSES) {
    const w = steps.reduce((p, [key, action]) => p * freq(key, hand, action), 1);
    if (w <= 1e-6) continue;
    parts.push(w >= 0.9999 ? hand : `${hand}:${Math.round(w * 1e4) / 1e4}`);
  }
  return parts.join(',');
}

fs.mkdirSync(outDir, { recursive: true });
for (const stale of fs.readdirSync(outDir).filter(f => f.endsWith('.json'))) fs.rmSync(path.join(outDir, stale));
for (const line of LINES) {
  const pot = (line.put * 2 + line.dead) * 10;
  const stack = (100 - line.put) * 10;
  const rangeOop = rangeString(line.oopSteps);
  const rangeIp = rangeString(line.ipSteps);
  for (const flop of FULL.has(line.id) ? FLOPS : FLOPS.slice(0, 3)) {
    fs.writeFileSync(path.join(outDir, `${line.id}__${flop}.json`), JSON.stringify({
      board: flop, range_oop: rangeOop, range_ip: rangeIp,
      tree: { starting_pot: pot, effective_stack: stack, rake_pct: 0, rake_cap: 0,
        oop: sizing(line), ip: sizing(line), allin_threshold: 0.85, add_allin: true, max_raises: 10 },
    }));
  }
  console.log(`${line.id.padEnd(14)} 底池 ${pot / 10}BB  剩余 ${stack / 10}BB  ${line.oop} ${rangeOop.split(',').length} 类 / ${line.ip} ${rangeIp.split(',').length} 类`);
}
fs.writeFileSync(path.join(outDir, 'lines.json'), JSON.stringify(LINES, null, 1));
