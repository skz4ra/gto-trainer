// 把「行动线 × 翻牌」的求解导出（tools/library-v3/<线>__<翻牌>.json）转成页面题库：
//   docs/library.js        清单：有哪些行动线、哪些局面、每个局面文件的元信息
//   docs/spots/<id>.json.gz  单个局面（gzip 压缩的 JSON），页面换题时按需加载并在浏览器里解压
// 逐个局面压缩，浏览器只加载当前练习所需的数据。
// 求解器的 EV 是从当前节点起的净期望（弃牌为 0）；这里按 1BB = 10 筹码换成 BB。
//
// 用法：node import-gtopen.mjs <library 目录> <spots 配置目录> <docs 目录>
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { flopShares } from '../docs/core.js';

const [libraryDir, spotsDir, distDir] = process.argv.slice(2);
if (!distDir) throw new Error('usage: node import-gtopen.mjs <library-dir> <spots-dir> <docs-dir>');

const RANK = '23456789TJQKA';
const SUIT = 'cdhs';
const cardId = c => RANK.indexOf(c[0]) * 4 + SUIT.indexOf(c[1]);
const r2 = n => Math.round(n * 100) / 100;
const r3 = n => Math.round(n * 1e3) / 1e3;
const r4 = n => Math.round(n * 1e4) / 1e4;
const toBB = chips => r4(chips / 10);
const HEADER = '// Generated. Do not hand-edit strategy frequencies.\n';

const lines = JSON.parse(fs.readFileSync(path.join(spotsDir, 'lines.json'), 'utf8'));
const lineById = Object.fromEntries(lines.map(l => [l.id, l]));
// 可选：只导入指定的行动线（逗号分隔），用于在部分题库上先出页面。
const only = process.env.SPOT_LINES ? new Set(process.env.SPOT_LINES.split(',').map(s => s.trim()).filter(Boolean)) : null;
const purifyStat = { hands: 0, shifted: 0, massShift: 0, mass: 0 };

function actionLabel(action) {
  const cents = Math.round(action.amount * 10);
  if (action.kind === 'check') return 'Check';
  if (action.kind === 'fold') return 'Fold';
  if (action.kind === 'call') return 'Call';
  if (action.label.startsWith('All-in')) return `AllIn(${cents})`;
  if (action.kind === 'bet') return `Bet(${cents})`;
  if (action.kind === 'raise') return `Raise(${cents})`;
  throw new Error('未知动作 ' + JSON.stringify(action));
}

// 求解器只迭代到 1% 底池可剥削度，稀有行动线上的平均策略里混着初始的均匀策略：
// 会出现「高频动作的 EV 明显低于另一个动作」（实测有跟注 61%、EV −97BB 的节点）。
// 均衡里每手牌只会在 EV 最高的动作上混合，所以导入时把每手牌的策略收敛到 EV 接近最高的动作上：
// 落在这些动作上的频率保留并重新归一，其余清零；全部落在更差的动作上时，直接收敛到 EV 最高的那个动作。
// 容差是底池的 5%（至少 0.05BB）：真正的混合动作 EV 差远小于它，不会被动到。
const EV_GAP_PCT = 0.05;
const EV_GAP_MIN = 0.05;
function purify(rawStrategy, evBB, reach, potBB) {
  const tol = Math.max(EV_GAP_PCT * potBB, EV_GAP_MIN);
  const strategy = rawStrategy.map(col => col.slice());
  const stat = { hands: 0, shifted: 0, massShift: 0, mass: 0 };
  for (let i = 0; i < reach.length; i++) {
    stat.mass += reach[i];
    if (reach[i] <= 0) continue;
    stat.hands++;
    const evs = evBB.map(col => col[i]);
    if (evs.some(v => v == null)) continue;
    let maxEv = -Infinity, best = 0;
    evs.forEach((v, a) => { if (v > maxEv) { maxEv = v; best = a; } });
    const keep = evs.map(v => maxEv - v <= tol);
    const kept = keep.reduce((s, k, a) => s + (k ? strategy[a][i] : 0), 0);
    if (kept >= 1 - 1e-9) continue;
    stat.shifted++;
    if (kept > 1e-9) {
      stat.massShift += reach[i] * (1 - kept);
      for (let a = 0; a < strategy.length; a++) strategy[a][i] = keep[a] ? strategy[a][i] / kept : 0;
    } else {
      stat.massShift += reach[i];
      for (let a = 0; a < strategy.length; a++) strategy[a][i] = a === best ? 1 : 0;
    }
  }
  return { strategy, stat, tol };
}

function convert(id, line, data) {
  const board = data.board;
  const base = board + '-';
  // 求解器口径里每个玩家在根节点已投入起始底池的一半；减去它才是翻牌开始后的投入。
  const half = data.startingPot / 2;
  const nodes = {};
  for (const [key, src] of Object.entries(data.nodes)) {
    const nodeId = base + key;
    if (src.terminal) {
      nodes[nodeId] = {
        player: -1, terminal: true, chance: false, board: src.board,
        pot: toBB(src.pot), invested: src.put.map(v => toBB(v - half)),
        actions: [], children: [],
        reason: src.kind === 'terminal_fold' ? '对手弃牌，本手结束' : '摊牌，本手结束',
      };
      continue;
    }
    if (src.chance) {
      nodes[nodeId] = {
        player: -1, terminal: false, chance: true, board: src.board,
        pot: toBB(src.pot), invested: src.put.map(v => toBB(v - half)),
        actions: src.cards.map(c => `Card(${cardId(c)})`),
        children: src.children.map(child => base + child),
      };
      continue;
    }
    const evBB = src.ev.map(col => col.map(v => (v == null ? null : v / 10)));
    const { strategy, stat } = purify(src.strategy, evBB, src.reach, toBB(src.pot));
    purifyStat.hands += stat.hands; purifyStat.shifted += stat.shifted; purifyStat.massShift += stat.massShift; purifyStat.mass += stat.mass;
    const mass = src.reach.reduce((s, w) => s + w, 0) || 1;
    // 到达概率按「本节点最大值 = 1」存：深处的节点总到达概率只有千分之几，按绝对值四舍五入会把权重压歪。
    const reachMax = Math.max(...src.reach, 0);
    nodes[nodeId] = {
      player: src.player, terminal: false, chance: false, board: src.board,
      pot: toBB(src.pot), invested: src.put.map(v => toBB(v - half)),
      actions: src.actions.map(actionLabel),
      hands: src.hands,
      weights: reachMax > 0 ? src.reach.map(w => r4(w / reachMax)) : src.reach.map(() => 0),
      strategy: strategy.flatMap(col => col.map(r3)),
      // 范围总频率：按到达概率加权，用收敛后的策略重算，和卡片上的频率同源。
      overall: strategy.map(col => r4(col.reduce((s, f, i) => s + f * src.reach[i], 0) / mass)),
      // 求解器给的 EV 就是从当前节点起的净期望（弃牌为 0），不用再减任何投入。
      // 范围 EV：按到达概率加权。
      actionEv: evBB.map(col => r3(col.reduce((s, v, i) => s + (v ?? 0) * src.reach[i], 0) / mass)),
      // 每手牌 × 每动作的 EV：卡片上「这手牌频率」旁边显示的就是它，顺序和 strategy 一样（动作在前）。
      evByAction: evBB.flatMap(col => col.map(v => (v == null ? null : r2(v)))),
      // 每手牌 EV：按这手牌（收敛后）的混合策略对动作 EV 加权。
      ev: src.hands.map((_, i) => r3(strategy.reduce((s, col, a) => s + col[i] * (evBB[a][i] ?? 0), 0))),
      equity: src.equity.map(v => r3(v ?? 0)),
      children: src.children.map(child => (child ? base + child : null)),
    };
  }
  // 子节点为空的动作要补终局节点。新导出里终局节点是原样导出的，空子节点只出现在
  // 行动线概率低于导出阈值被剪掉的地方；旧导出不含终局节点，按父动作推断终局类型：
  // 弃牌 → 对手弃牌；河牌的过牌/跟注、或双方全下后的跟注 → 摊牌。
  const remainingBB = toBB(data.effectiveStack);
  const endReason = (label, node) => {
    const type = label.replace(/\(.*/, '');
    if (type === 'Fold') return '对手弃牌，本手结束';
    const level = Math.abs(node.invested[0] - node.invested[1]) < 0.011;
    const allIn = level && Math.abs(node.invested[node.player] - remainingBB) < 0.011;
    if ((type === 'Call' || type === 'Check') && (node.board.length === 5 || allIn)) return '摊牌，本手结束';
    return '这条行动线出现概率很低，后续街未收录';
  };
  for (const [nodeKey, node] of Object.entries(nodes)) {
    if (node.chance || node.terminal) continue;
    node.children = node.children.map((child, i) => {
      if (child && nodes[child]) return child;
      // 键里带上父节点：同一张公共牌上不同节点的动作类型不一样，共用终局节点会串错结束原因。
      const end = `end-${base}${nodeKey}-${i}`;
      if (!nodes[end]) {
        nodes[end] = { player: -1, terminal: true, chance: false, board: node.board, pot: node.pot, invested: node.invested, actions: [], children: [], reason: endReason(node.actions[i], node) };
      }
      return end;
    });
  }

  const root = nodes[base + 'root'];
  const check = root.actions.indexOf('Check');
  if (check < 0 || !root.children[check]) throw new Error(`${id}: 不在位一方没有过牌选项`);
  const starts = { oop: base + 'root', ip: root.children[check] };
  // 出题手牌池不排除含转牌、河牌的手牌（否则 77 这类牌永远发不到）；撞牌由页面发牌时跳过。
  const handPool = {};
  for (const side of ['oop', 'ip']) {
    const src = data.nodes[starts[side].slice(base.length)];
    handPool[side] = src.hands.filter((h, i) => src.reach[i] > 1e-8);
  }
  return {
    id, name: line.name, mode: 'cash', tableSizes: [6], stackBB: 100, street: 'flop',
    remainingBB, potBB: toBB(data.startingPot),
    oop: line.oop, ip: line.ip, starts, handPool, preflop: line.preflop,
    quality: { exploitabilityPct: data.exploitPctPot, seconds: data.solveSeconds, iterations: data.iterations },
    nodes,
  };
}

const outDir = path.join(distDir, 'spots');
fs.mkdirSync(outDir, { recursive: true });
const manifestSpots = [];
const kept = new Set();
let totalBytes = 0;
for (const file of fs.readdirSync(libraryDir).filter(f => f.endsWith('.json')).sort()) {
  const id = path.basename(file, '.json');
  const [lineId] = id.split('__');
  const line = lineById[lineId];
  if (!line) { console.error('跳过（行动线未登记）', id); continue; }
  if (only && !only.has(lineId)) continue;
  const data = JSON.parse(fs.readFileSync(path.join(libraryDir, file), 'utf8'));
  if (data.error) { console.error('跳过（求解失败）', id, data.error); continue; }
  const profile = convert(id, line, data);
  const outFile = `${id}.json.gz`;
  const body = zlib.gzipSync(JSON.stringify(profile), { level: 9 });
  fs.writeFileSync(path.join(outDir, outFile), body);
  kept.add(outFile);
  totalBytes += Buffer.byteLength(body);
  manifestSpots.push({
    id, file: outFile, line: line.id, flop: data.board, mode: profile.mode, tableSizes: profile.tableSizes,
    stackBB: profile.stackBB, street: profile.street, oop: profile.oop, ip: profile.ip,
    nodes: Object.keys(profile.nodes).length, quality: profile.quality,
  });
  console.log(`${id.padEnd(24)} ${String(profile.nodes ? Object.keys(profile.nodes).length : 0).padStart(4)} 节点  ${profile.oop.padEnd(3)} ${profile.handPool.oop.length} 手 / ${profile.ip.padEnd(3)} ${profile.handPool.ip.length} 手  ${(Buffer.byteLength(body) / 1048576).toFixed(2)}MB`);
}
for (const stale of fs.readdirSync(outDir).filter(f => !kept.has(f))) {
  fs.rmSync(path.join(outDir, stale));
  console.log('移除过期文件', stale);
}
// 每个局面在本条线里代表的真实翻牌占比，出题时按它加权抽局面。
for (const lineId of new Set(manifestSpots.map(s => s.line))) {
  const spots = manifestSpots.filter(s => s.line === lineId);
  const shares = flopShares(spots.map(s => s.flop));
  for (const s of spots) s.flopShare = Math.round(shares[s.flop] * 1e4) / 1e4;
}
const manifest = {
  version: 3,
  generatedAt: new Date().toISOString(),
  source: { engine: 'GTOpen (Apache-2.0)', engineUrl: 'https://github.com/MatthewPDingle/GTOpen', preflopChart: 'pekarstas 6-max (AHTOOOXA/poker-charts, MIT)' },
  // 清单里只列有局面的行动线，避免筛选里出现选了没题目的线。
  lines: lines.filter(l => manifestSpots.some(s => s.line === l.id)).map(({ id, name, oop, ip, preflop }) => ({ id, name, oop, ip, preflop })),
  spots: manifestSpots,
};
fs.writeFileSync(path.join(distDir, 'library.js'), HEADER + 'export default ' + JSON.stringify(manifest) + ';\n');
console.log(`共 ${manifestSpots.length} 个局面，${(totalBytes / 1048576).toFixed(1)}MB（gzip 后）-> ${outDir}`);
console.log(`策略按 EV 收敛：${purifyStat.shifted}/${purifyStat.hands} 个手牌节点被修正（${(purifyStat.shifted / (purifyStat.hands || 1) * 100).toFixed(1)}%），按到达概率加权平均偏移 ${(purifyStat.massShift / (purifyStat.mass || 1) * 100).toFixed(2)} 个百分点`);
