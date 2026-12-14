import manifest from './library.js';
import { SEAT_ORDER, EPSILON, bb, percent, streetOf, streetName, findSpots, pickSpot, pickSide, pickHand, getActions, grade, walkToHero, validateProfile, parseHandHistory, matchHand, buildManualHand, reviewHand, practiceStart, actualText, buildAskPrompt, boardText } from './core.js';

const $ = id => document.getElementById(id);
const esc = v => String(v).replace(/[&<>"']/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' })[c]);
const SUITS = { s:['spades','♠'], h:['hearts','♥'], d:['diamonds','♦'], c:['clubs','♣'] };
const STREET_LABEL = { preflop:'翻前', flop:'翻牌', turn:'转牌', river:'河牌' };
const GRADE_MARK = { warn: '～', bad: '⚠' };
const lossText = action => Number.isFinite(action.evLoss) ? ` · EV 少 ${bb(action.evLoss)} BB` : '';
function gradeText(action, g) {
  if (g !== 'ok' && action.type === 'fold' && isAA(hand)) return `${g === 'warn' ? '～' : '✗'} 你弃了 AA？${lossText(action)}`;
  if (g === 'ok') return action.frequency > EPSILON ? `✓ GTO 会这么打 · 频率 ${percent(action.frequency)}` : `✓ GTO 不用，但 EV 几乎不差${lossText(action)}`;
  return g === 'warn' ? `～ GTO 不这么打${lossText(action)}` : `✗ 这手牌不这么打${lossText(action)}`;
}
// 彩蛋：发到 AA 手牌闪一圈金光，72（The Hammer）在手牌上盖图章；每手只在发牌时播一次。
const isAA = h => h[0] === 'A' && h[2] === 'A';
const isHammer = h => [h[0], h[2]].sort().join('') === '27';
const eggClass = h => isAA(h) ? 'egg-aa' : isHammer(h) ? 'egg-hammer' : '';
let eggPlayed = false, eggTimer = null;
function showEggToast(kind, title, text) {
  const toast = $('egg-toast');
  toast.className = `egg-toast ${kind}`;
  toast.innerHTML = `<b>${esc(title)}</b><span>${esc(text)}</span>`;
  toast.hidden = false;
  clearTimeout(eggTimer);
  eggTimer = setTimeout(() => { toast.hidden = true; }, 4500);
}
function hideEggToast() { clearTimeout(eggTimer); $('egg-toast').hidden = true; }
function playEgg() {
  if (eggPlayed || !eggClass(hand)) return;
  eggPlayed = true;
  if (isAA(hand)) showEggToast('aa', 'Pocket Rockets', '起手最强的一手牌，别打丢了');
  else showEggToast('hammer', 'The Hammer', practicing ? '你自己带来的 72，看看 GTO 怎么打' : '恭喜抽中题库里最稀有的牌：72 几乎不进翻牌，几万手才遇到一次');
}
const POSITION_LABEL = { 'UTG':'UTG', 'UTG+1':'UTG+1', 'UTG+2':'UTG+2', 'LJ':'LJ', 'HJ':'HJ', 'CO':'CO · 关煞位', 'BTN':'BTN · 庄位', 'SB':'SB · 小盲', 'BB':'BB · 大盲' };

let profile = null, heroPlayer = 0, hand = '', key = '', actions = [], selected = null, lastFeedback = null;
let events = [], decisionSeq = 0, ended = false, loadSeq = 0, renderedSeq = 0;
let practiceQueue = [], practicing = false, reviewEntry = null, continueNote = '';
// 这一手里选过 GTO 0% 的动作：之后的节点里这手牌可能没有策略，结束时要说明原因。
let offTree = false;
let lastDecision = null, askContext = null, reviewContexts = [];
const spotCache = new Map();
const heroName = () => heroPlayer === 0 ? profile.oop : profile.ip;
const villainName = () => heroPlayer === 0 ? profile.ip : profile.oop;

// 本手结束时的提示：放在按钮区下方，写明为什么结束，并给一个立即进入下一题的按钮。
function showHandEnd(reason) {
  $('hand-end').hidden = false;
  $('hand-end-text').textContent = reason;
  $('hand-end-text').hidden = !reason;
  $('decision-position').textContent = '本手结束';
}
function hideHandEnd() { $('hand-end').hidden = true; }
// 只有 6 人桌现金，所以游戏类型和桌型不再需要筛选控件。
function filter() { return { mode: 'cash', table: '6', stack: $('stack').value, line: $('line').value, position: $('position').value }; }
// 选项从题库清单生成：有哪些行动线、这些线里出现过哪些位置，就给哪些选项。
function populateFilters() {
  const lineSelect = $('line'), positionSelect = $('position');
  for (const line of manifest.lines) lineSelect.add(new Option(line.name, line.id));
  const present = new Set(manifest.spots.flatMap(s => [s.oop, s.ip]));
  for (const pos of SEAT_ORDER) if (present.has(pos)) positionSelect.add(new Option(POSITION_LABEL[pos] || pos, pos));
  // 数据说明里的题库规模按清单实际内容填，不写死。
  const flops = new Set(manifest.spots.map(s => s.line + '__' + s.flop)).size;
  $('scope-count').textContent = `题库现有 ${manifest.lines.length} 条翻前行动线、${flops} 个翻牌局面。`;
}
function cardHTML(code, placeholder = false) {
  if (placeholder) return '<div class="card placeholder" aria-hidden="true"></div>';
  const [color, glyph] = SUITS[code[1]];
  const rank = code[0]; // 10 记作 T：放大居中后两位数字在窄牌面上放不下
  return `<div class="card ${color}"><span class="corner"><b>${rank}</b><i>${glyph}</i></span><span class="pip">${rank}</span></div>`;
}

function cardBackHTML() {
  return '<div class="card-back" aria-hidden="true"><span class="back-pattern"></span></div>';
}
// 每个动作一种颜色：过牌、跟注绿色；下注和加注按相对底池的尺度从黄到橙红；全下深红；弃牌灰。
function actionTone(action, pot) {
  if (action.type === 'check' || action.type === 'call') return '#2f9e62';
  if (action.type === 'fold') return '#5b6670';
  if (action.type === 'allin') return '#b23a3a';
  const pct = pot > 0 ? action.amount / pot * 100 : 0;
  return pct <= 40 ? '#c9972b' : pct <= 80 ? '#e07b39' : '#d95926';
}
// 横向行动线：每一步一个方块，从左到右
// 行动线：每个决策点一个方框，写着谁行动、这个节点有哪些动作，实际发生的动作高亮；发牌用一个小方框标出。
// 行动线里的术语用英文（Check / Bet 33% / 3bet 12BB），按钮和反馈区仍是中文。
const STREET_EN = { preflop:'Preflop', flop:'Flop', turn:'Turn', river:'River' };
function actionLabel(label, node) {
  const type = label.replace(/\(.*/, '').toLowerCase();
  const amount = Number(label.match(/\((\d+)\)/)?.[1] || 0) / 100;
  if (type === 'check') return 'Check';
  if (type === 'fold') return 'Fold';
  if (type === 'call') return `Call ${bb(Math.abs(node.invested[0] - node.invested[1]))}BB`;
  if (type === 'bet') {
    const pct = amount / node.pot * 100;
    return `Bet ${Math.abs(pct - Math.round(pct)) < 0.5 ? Math.round(pct) : Number(pct.toFixed(1))}%`;
  }
  if (type === 'raise') return `Raise ${bb(amount)}BB`;
  if (type === 'allin') return 'All-in';
  return label;
}
// 翻前动作是题库里存好的中文（「开池 3 BB」「3bet 到 12 BB」「跟注」），显示时换成英文。
function preflopLabel(text) {
  return text.replace(/^开池 ([\d.]+) BB$/, 'Open $1BB').replace(/^(\d)bet 到 ([\d.]+) BB$/, '$1bet $2BB')
    .replace(/^跟注$/, 'Call').replace(/^弃牌$/, 'Fold').replace(/^全下$/, 'All-in');
}
function renderActionLine() {
  const steps = [];
  let dealt = 0;
  const pushStep = (step, board) => {
    // 进入新的一街：先把发出的公共牌插进去
    if (board.length > dealt) steps.push({ deal: true, street: streetOf(board), cards: board.slice(dealt) });
    dealt = board.length;
    steps.push(step);
  };
  for (const e of events) {
    const you = e.actor === heroName();
    if (e.key) {
      const node = profile.nodes[e.key];
      pushStep({ street: e.street, actor: e.actor, you, actions: node.actions.map(label => actionLabel(label, node)), chosen: e.index }, node.board);
    } else {
      // 翻前题库没有决策数据，只列实际发生的动作
      pushStep({ street: e.street, actor: e.actor, you, actions: [preflopLabel(e.text)], chosen: 0 }, []);
    }
  }
  // 已经作答、还没点「继续」：最后那个方框就是这个节点（你的选择已高亮），不再重复加一个「轮到你」。
  if (!selected) {
    const node = profile.nodes[key];
    pushStep({ street: streetOf(node.board), actor: heroName(), you: true, current: true, actions: node.actions.map(label => actionLabel(label, node)), chosen: -1 }, node.board);
  }
  $('action-strip').innerHTML = steps.map(s => {
    // 每个方框都标出是哪一街：同一个座位在翻前和翻后各有一个方框，不标容易看成重复。
    const street = `<span class="ln-street">${STREET_EN[s.street]}</span>`;
    if (s.deal) return `<div class="ln-deal">${street}<div class="ln-cards">${s.cards.map(c => cardHTML(c)).join('')}</div></div>`;
    const cls = `ln-box${s.current ? ' current' : ''}${s.you ? ' you' : ''}`;
    const acts = s.actions.map((text, i) => `<span class="ln-act${i === s.chosen ? ' on' : ''}">${esc(text)}</span>`).join('');
    return `<div class="${cls}" data-street="${s.street}"><div class="ln-head">${street}<span class="ln-seat">${esc(s.actor)}</span>${s.current ? ' · 轮到你' : ''}</div><div class="ln-acts">${acts}</div></div>`;
  }).join('');
}
// 座位沿椭圆排布：半径按实际容器尺寸计算，保证座位和手牌不越界
function seatGeometry() {
  const box = $('ring-seats');
  const w = box.clientWidth || 640, h = box.clientHeight || 440;
  const compact = w < 520;
  // 预留半宽/半高：座位圆 + 相邻手牌。宽屏下手牌随牌桌放大，
  // 牌宽和 styles.css 里 .ring 的 --hc 是同一个公式（牌桌高度的 11%，42~72px）。
  const hc = window.innerWidth > 760 ? Math.min(72, Math.max(42, h * 0.11)) : 42;
  const halfW = compact ? 74 : 104 + (hc - 42) * 2.4, halfH = compact ? 34 : 46 + (hc - 42) * 0.8;
  return { rx: Math.max(30, w / 2 - halfW), ry: Math.max(30, h / 2 - halfH), compact };
}
function renderSeats() {
  const node = profile.nodes[key];
  const base = profile.remainingBB;
  const hero = heroName(), villain = villainName();
  // 6 人桌座位：UTG,HJ,CO,BTN,SB,BB。
  const order = ['UTG', 'HJ', 'CO', 'BTN', 'SB', 'BB'];
  const { rx, ry } = seatGeometry();
  const seatData = order.map((pos, i) => {
    const angle = (-90 + (360 / order.length) * i) * Math.PI / 180;
    const isHero = pos === hero, isVillain = pos === villain;
    const role = isHero ? 'hero' : isVillain ? 'villain' : 'folded';
    const invested = isHero ? node.invested[heroPlayer] : isVillain ? node.invested[1 - heroPlayer] : 0;
    return { pos, angle, role, isHero, isVillain, invested, stack: isHero || isVillain ? Math.max(0, base - invested) : 0,
      dx: Math.round(Math.cos(angle) * rx), dy: Math.round(Math.sin(angle) * ry) };
  });
  $('ring-seats').innerHTML = seatData.map(s => {
    const cards = s.isHero
      ? [hand.slice(0, 2), hand.slice(2, 4)].map(c => cardHTML(c)).join('') + (isHammer(hand) ? '<span class="egg-stamp" aria-hidden="true">THE HAMMER</span>' : '')
      : s.isVillain ? cardBackHTML() + cardBackHTML() : '';
    const egg = s.isHero && eggClass(hand) ? ` ${eggClass(hand)}${eggPlayed ? '' : ' egg-play'}` : '';
    const stack = s.isHero || s.isVillain ? bb(s.stack) : '—';
    const dealer = s.pos === 'BTN' ? '<i class="dealer" aria-label="庄家">D</i>' : '';
    return `<div class="seat ${s.role}" style="--dx:${s.dx}px;--dy:${s.dy}px" data-pos="${s.pos}">
      <div class="seat-inner">
        <div class="seat-cards${egg}">${cards}</div>
        <div class="seat-ring">${s.isHero ? '<span class="seat-tag you">你</span>' : s.isVillain ? '<span class="seat-tag foe">对手</span>' : ''}${dealer}<span class="seat-pos">${s.pos}</span><span class="seat-stack">${stack}</span></div>
      </div>
    </div>`;
  }).join('');
  // 下注标记：放在座位与牌桌中心之间
  $('ring-bets').innerHTML = seatData.filter(s => s.invested > 0).map(s => {
    const bx = Math.round(s.dx * 0.62), by = Math.round(s.dy * 0.62);
    return `<div class="bet-marker" style="--dx:${bx}px;--dy:${by}px"><span><i class="chip"></i>${bb(s.invested)}</span></div>`;
  }).join('');
}

function renderTable() {
  document.body.dataset.profileId = profile.id;
  document.body.dataset.nodeKey = key;
  document.body.dataset.hand = hand;
  document.body.dataset.hero = heroName();
  document.body.dataset.decisionToken = String(decisionSeq);
  const node = profile.nodes[key];
  $('pot').innerHTML = `${bb(node.pot)} <small>BB</small>`;
  $('board').innerHTML = node.board.map(c => cardHTML(c)).join('') + Array.from({ length: 5 - node.board.length }, () => cardHTML('', true)).join('');
  $('street-label').textContent = streetName(node.board);
  $('scenario-name').textContent = profile.name;
  $('table-caption').textContent = `6人桌 / ${profile.stackBB} BB起始`;
  $('matchup').innerHTML = `你在 ${heroName()} <i>vs</i> 对手 ${villainName()} · ${streetName(node.board).split(' · ')[0]} · ${profile.stackBB}bb`;
  renderSeats();
  renderActionLine();
}

function renderActions() {
  actions = getActions(profile, key, hand);
  if (!actions.length) {
    ended = true;
    $('ask-button').hidden = true;
    $('result-badge').hidden = true;
    const reason = offTree ? '你之前选了 GTO 里 0% 的动作，求解器在这条线上没有给这手牌策略，本手结束' : '这条线路没有当前手牌的有效策略';
    $('actions').innerHTML = `<p class="load-error">${reason}。</p>`;
    $('flow-note').textContent = '';
    $('continue-button').hidden = true;
    showHandEnd(reason);
    return;
  }
  const node = profile.nodes[key];
  const best = actions.reduce((m, a) => (a.frequency > m.frequency ? a : m), actions[0]);
  $('actions').replaceChildren(...actions.map((action, index) => {
    const b = document.createElement('button');
    b.className = `action ${action.type}${selected ? ' revealed' : ''}${selected?.i === action.i ? ' selected' : ''}`;
    b.disabled = Boolean(selected) || ended;
    if (selected) {
      // 作答后按钮变成深色结果卡：左边标记（✓✓ 频率最高、✓ GTO 会用、～ 小亏、⚠ 错误），右边频率和 EV。
      const g = grade(action, node.pot);
      const mark = g === 'ok' ? (action.i === best.i ? '✓✓' : '✓') : GRADE_MARK[g];
      b.innerHTML = `<span class="mark ${g}" aria-hidden="true">${mark}</span><span class="action-name">${esc(action.text)}</span><span class="action-result"><b>${percent(action.frequency)}</b><small>EV ${Number.isFinite(action.ev) ? bb(action.ev) : '—'}</small></span>`;
    } else {
      // 作答前只有动作本身，颜色区分动作。
      b.style.background = actionTone(action, node.pot);
      b.innerHTML = `<span class="key" aria-hidden="true">${index + 1}</span><span>${esc(action.text)}</span>`;
    }
    b.addEventListener('click', () => choose(index));
    return b;
  }));
  const badge = $('result-badge');
  badge.hidden = !selected;
  if (selected) {
    const g = grade(selected, node.pot);
    badge.className = `result-badge ${g}`;
    badge.textContent = gradeText(selected, g);
  }
  $('prompt').textContent = selected ? '' : `轮到你行动 · 你是 ${heroName()}`;
  $('decision-position').textContent = selected ? '按 Enter 或点「继续」' : `按 1–${actions.length} 选择`;
  $('continue-button').hidden = !(selected && !ended);
  // 上一决策的解可能已经被清掉，但「问 AI」仍然可以问上一决策。
  $('ask-button').hidden = !lastDecision;
}

function frequencyTableHTML(streetLabel, hand, actions, chosen, pot) {
  const hasEv = actions.some(a => Number.isFinite(a.ev));
  return `<table class="frequency-table"><caption>${esc(streetLabel)} · 你这手牌的策略</caption><thead><tr><th>动作</th><th>频率</th>${hasEv ? '<th>EV</th>' : ''}</tr></thead><tbody>${actions.map(a => {
    const g = grade(a, pot);
    return `<tr class="${chosen && a.i === chosen.i ? 'sel' : ''}"><td><span class="row-mark ${g}" aria-hidden="true">${g === 'ok' ? '✓' : GRADE_MARK[g]}</span>${esc(a.text)}${a.detail ? `<small> ${esc(a.detail)}</small>` : ''}${chosen && a.i === chosen.i ? '<span class="selected-label">你的选择</span>' : ''}<div class="bar-track"><div class="bar-fill" style="width:${a.frequency * 100}%;background:${actionTone(a, pot)}"></div></div></td><td>${percent(a.frequency)}</td>${hasEv ? `<td>${Number.isFinite(a.ev) ? bb(a.ev) + ' BB' : '—'}</td>` : ''}</tr>`;
  }).join('')}</tbody></table>`;
}
// GTO 打法：混合策略本身就是最优解，不挑单个「最佳」动作。按频率列出 GTO 常用的动作（≥10%，
// 都不到就取频率最高的那个），圆环里是这几个动作的合计频率；EV 取 GTO 会用的动作里最高的，即这手牌的价值。
function strategyHTML(actions) {
  const used = actions.filter(a => a.frequency > EPSILON);
  const byFreq = [...actions].sort((x, y) => y.frequency - x.frequency);
  const picks = byFreq.filter(a => a.frequency >= 0.1);
  if (!picks.length) picks.push(byFreq[0]);
  const mixed = picks.length > 1;
  const freq = picks.reduce((s, a) => s + a.frequency, 0);
  const eq = actions[0]?.equity;
  const evs = used.map(a => a.ev).filter(Number.isFinite);
  const ev = evs.length ? Math.max(...evs) : NaN;
  const move = picks.map(a => `${esc(a.text)} <small>${mixed ? percent(a.frequency) : esc(a.detail || '')}</small>`).join(' / ');
  return `<div class="best-ring"><span class="best-pct">${percent(freq)}</span><span class="best-cap">${mixed ? '合计频率' : 'GTO 频率'}</span></div>
    <div class="best-body"><div class="best-title">${mixed ? 'GTO 打法 · 混合' : 'GTO 打法'}</div><div class="best-move">${move}</div>
    <div class="best-stats">${Number.isFinite(eq) ? `<span>权益 <b>${percent(eq)}</b></span>` : ''}${Number.isFinite(ev) ? `<span>EV <b>${bb(ev)} BB</b></span>` : ''}</div></div>`;
}
// 对比条：权益、相对 EV 最高动作的 EV 损失、动作频率；每条用对应动作的颜色
function metricsHTML(actions, chosen, pot) {
  const metrics = [];
  const eq = actions[0]?.equity;
  if (Number.isFinite(eq)) metrics.push({ name: '权益', value: eq, text: percent(eq), tone: '#6b7a88' });
  if (actions.some(a => Number.isFinite(a.ev))) {
    const topEv = Math.max(...actions.map(a => (Number.isFinite(a.ev) ? a.ev : -Infinity)));
    actions.forEach(a => {
      if (!Number.isFinite(a.ev)) return;
      const loss = Math.max(0, topEv - a.ev);
      metrics.push({ name: `${a.text} EV 损失`, value: loss, text: loss > 1e-6 ? `-${bb(loss)} BB` : 'EV 最高', scale: 'loss', tone: actionTone(a, pot) });
    });
  }
  if (chosen) metrics.push({ name: '你的选择频率', value: chosen.frequency, text: percent(chosen.frequency), tone: actionTone(chosen, pot) });
  const lossMax = Math.max(...metrics.filter(m => m.scale === 'loss').map(m => m.value), 0.01);
  return metrics.map(m => {
    const w = m.scale === 'loss' ? m.value / lossMax : m.value;
    return `<div class="metric"><span class="metric-name">${esc(m.name)}</span><span class="metric-bar"><i style="width:${Math.min(100, Math.max(0, w * 100)).toFixed(1)}%;background:${m.tone}"></i></span><span class="metric-val">${esc(m.text)}</span></div>`;
  }).join('');
}
function renderFeedback() {
  $('feedback-content').hidden = !lastFeedback;
  if (!lastFeedback) { $('frequencies').replaceChildren(); $('best-action').hidden = true; $('metrics').replaceChildren(); return; }
  const fb = lastFeedback, good = grade(fb.chosen, profile.nodes[key].pot) === 'ok';
  $('feedback-street').textContent = fb.streetLabel;
  $('chosen-result').className = `chosen-result ${good ? 'good' : 'miss'}`;
  $('chosen-result').innerHTML = `你选择 ${esc(fb.chosen.text)}<span class="fb-hand" aria-label="你的手牌 ${fb.hand}">${cardHTML(fb.hand.slice(0, 2))}${cardHTML(fb.hand.slice(2, 4))}</span>`;
  $('frequencies').innerHTML = frequencyTableHTML(fb.streetLabel, fb.hand, fb.actions, fb.chosen, profile.nodes[key].pot);
  $('best-action').hidden = false;
  $('best-action').innerHTML = strategyHTML(fb.actions);
  $('metrics').innerHTML = metricsHTML(fb.actions, fb.chosen, profile.nodes[key].pot);
}

// 按需加载单个局面文件：首屏只读清单，换题时再取对应文件。
// 用 fetch 而不是 import()：import 过的模块浏览器会一直留着，题库有几十个局面时内存会涨到上 GB；
// 解析出来的对象在淘汰后可以真正被回收。
// 文件是 gzip 压缩的 JSON（.json.gz），在浏览器里解压，减少按需加载的流量。
const SPOT_CACHE_MAX = 4;
async function spotFromBuffer(buffer) {
  const bytes = new Uint8Array(buffer);
  // 平台如果按 Content-Encoding 透明解压了，拿到的是明文；否则前两个字节是 gzip 的魔数。
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) {
    if (typeof DecompressionStream === 'undefined') throw new Error('这个浏览器不支持解压题库文件，请换用新版 Chrome、Edge、Safari 或 Firefox');
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
    return JSON.parse(await new Response(stream).text());
  }
  return JSON.parse(new TextDecoder().decode(bytes));
}
async function loadSpot(spot) {
  const hit = spotCache.get(spot.id);
  if (hit) {
    spotCache.delete(spot.id);
    spotCache.set(spot.id, hit); // 挪到「最近使用」的一端
    return hit;
  }
  const promise = fetch(`./spots/${spot.file}`)
    .then(response => { if (!response.ok) throw new Error(`HTTP ${response.status}`); return response.arrayBuffer(); })
    .then(spotFromBuffer)
    .then(profile => { validateProfile(profile); return profile; });
  spotCache.set(spot.id, promise);
  while (spotCache.size > SPOT_CACHE_MAX) spotCache.delete(spotCache.keys().next().value); // 淘汰最久没用的
  try { return await promise; } catch (error) { spotCache.delete(spot.id); throw error; }
}

async function newQuestion() {
  hideHandEnd();
  const token = ++loadSeq;
  continueNote = '';
  lastDecision = null;
  // 加载期间旧题的按钮先停用；renderedSeq 落后于 loadSeq 时，作答和推进一律忽略，
  // 避免旧题的动作被带到新题上。
  renderedSeq = 0;
  $('actions').querySelectorAll('button').forEach(b => { b.disabled = true; });
  const f = filter();
  const queued = practiceQueue.shift();
  const matches = queued ? [queued.spot] : findSpots(manifest, f);
  selected = null; lastFeedback = null; ended = false; events = []; offTree = false;
  eggPlayed = false; hideEggToast();
  $('empty').hidden = Boolean(matches.length);
  if (!matches.length) {
    profile = null; actions = []; $('actions').replaceChildren();
    $('feedback-content').hidden = true;
    $('prompt').textContent = '请选择已收录的组合';
    $('flow-note').textContent = '当前组合没有数据';
    return;
  }
  const spot = queued ? queued.spot : pickSpot(matches);
  $('new-question').disabled = true;
  let loaded;
  try {
    loaded = await loadSpot(spot);
  } catch (error) {
    console.error('Could not load spot', error);
    if (token !== loadSeq) return;
    profile = null; actions = [];
    $('actions').innerHTML = '<p class="load-error">题库读取失败，请刷新页面重试。</p>';
    $('flow-note').textContent = '题库读取失败';
    $('new-question').disabled = false;
    return;
  }
  $('new-question').disabled = false;
  // 加载期间用户又换了筛选条件：让最新的那次请求生效。
  if (token !== loadSeq) { if (queued) practiceQueue.unshift(queued); return; }
  profile = loaded;
  const preflop = profile.preflop.map(([actor, text]) => ({ street: 'preflop', actor, text }));
  if (queued) {
    // 来自导入的牌谱：手牌固定，从这手牌里轮到你的第一个决策开始。
    const start = practiceStart(profile, queued.side, queued.hand);
    if (!start) {
      $('flow-note').textContent = '这手牌里没有轮到你的决策，跳过';
      updatePracticeChip();
      return newQuestion();
    }
    heroPlayer = queued.side === 'oop' ? 0 : 1;
    hand = queued.hand.hero.cards;
    key = start.key;
    events = [...preflop, ...start.events];
    $('flow-note').textContent = '来自你导入的牌谱，先选择一个动作，答案随后揭示';
  } else {
    heroPlayer = pickSide(profile, f.position);
    const side = heroPlayer === 0 ? 'oop' : 'ip';
    hand = pickHand(profile, side);
    key = profile.starts[side];
    events = preflop;
    // 你在位时，翻牌由不在位一方先行动：起始节点是对手过牌之后的节点，这一步要补进行动线。
    if (side === 'ip') {
      // 不在位一方翻牌先过牌：记下节点和动作下标，行动线里这个方框要排在发牌方框之后。
      const root = profile.nodes[profile.starts.oop];
      events.push({ street: 'flop', actor: profile.oop, text: '过牌', key: profile.starts.oop, index: root.actions.indexOf('Check') });
    }
    $('flow-note').textContent = side === 'ip' ? `${profile.oop} 过牌，轮到你行动` : '先选择一个动作，答案随后揭示';
  }
  practicing = Boolean(queued);
  updatePracticeChip();
  decisionSeq++;
  renderedSeq = token;
  renderTable(); renderActions(); renderFeedback();
  playEgg();
  cueDecision();
}
// 新决策出现时让按钮区有存在感：闪一下，按钮区不在视野里就滚进来。
function cueDecision() {
  const box = $('decision');
  box.classList.remove('fresh');
  void box.offsetWidth;
  box.classList.add('fresh');
  const rect = box.getBoundingClientRect();
  if (rect.top < 0 || rect.bottom > window.innerHeight) box.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}

function choose(index) {
  if (renderedSeq !== loadSeq || selected || ended || !profile || !actions[index]) return;
  selected = actions[index];
  const streetLabel = STREET_LABEL[streetOf(profile.nodes[key].board)];
  lastFeedback = { streetLabel, hand, chosen: selected, actions: getActions(profile, key, hand) };
  lastDecision = askContextOf(profile, key, heroName(), hand, lastFeedback.actions, events,
    `${selected.text}${selected.detail ? ' ' + selected.detail : ''}（GTO 频率 ${percent(selected.frequency)}）`);
  events.push({ street: streetOf(profile.nodes[key].board), actor: heroName(), text: selected.text + (selected.detail ? ' ' + selected.detail : ''), key, index: selected.i });
  renderActions(); renderFeedback(); renderActionLine();
}

// 作答后停在这里，等用户点「继续」或按 Enter 才走下一步。
function advance() {
  if (renderedSeq !== loadSeq || !selected || !profile) return;
  $('continue-button').hidden = true;
  // 弃牌：本手结束，结束条只留「下一题」按钮。选了 0% 的动作不直接结束，照常往下走；
  // 后面的节点里这手牌没有策略时，renderActions 会说明原因并结束。
  if (selected.type === 'fold') {
    ended = true;
    $('flow-note').textContent = '';
    showHandEnd('');
    return;
  }
  if (selected.frequency <= EPSILON) offTree = true;
  const walk = walkToHero(profile, selected.next, heroPlayer, Math.random, hand);
  key = walk.key;
  events.push(...walk.events);
  if (walk.ended) {
    ended = true;
    // 本手结束后的画面只是过渡：画不出来也不能卡住换题。
    try { renderTable(); } catch (error) { console.error('Could not render the finished hand', error); }
    $('flow-note').textContent = '';
    showHandEnd(walk.reason);
    return;
  }
  // 进入下一个决策：上一决策的解先清掉，等用户选完再显示新的解。
  selected = null;
  lastFeedback = null;
  decisionSeq++;
  hideHandEnd();
  renderTable(); renderActions(); renderFeedback();
  cueDecision();
  const last = walk.events.at(-1);
  continueNote = last ? `${last.actor} ${last.text}` : '公共牌已更新';
  $('flow-note').textContent = continueNote + '，轮到你行动';
}

for (const id of ['stack', 'line', 'position']) $(id).addEventListener('change', newQuestion);
// 窗口尺寸变化时重新计算座位椭圆，保证手牌和座位不越界
let resizeTimer = null;
window.addEventListener('resize', () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => { if (profile) { renderSeats(); } }, 80);
});
$('new-question').addEventListener('click', newQuestion);
$('continue-button').addEventListener('click', advance);
// ---------- 问 AI：把当前决策整理成一段可以粘贴给 AI 的话 ----------
function askContextOf(profile, nodeKey, hero, hand, actions, events, chosenText) {
  const node = profile.nodes[nodeKey];
  return {
    lineName: profile.name,
    preflopText: profile.preflop.map(([actor, text]) => `${actor} ${text}`).join('，'),
    streetLabel: STREET_LABEL[streetOf(node.board)],
    board: node.board,
    pot: node.pot,
    stack: Math.min(profile.remainingBB - node.invested[0], profile.remainingBB - node.invested[1]),
    hero, hand, actions, chosenText,
    eventsText: events.map(e => (typeof e === 'string' ? e : `${e.actor} ${e.text}`)).join('，'),
  };
}
function reviewAskContext(entry, profile, item, line) {
  const matched = item.matched ? `题库里对应「${item.matched.text}」，GTO 频率 ${percent(item.matched.frequency)}` : '题库里没有对应动作';
  return askContextOf(profile, item.key, entry.match.heroPosition, item.hand, item.actions, item.events || [], `${actualText(item.actual)}（${matched}）`);
}
const ASK_CHIPS = ['为什么不下注？', '为什么过牌而不是下注？', '为什么选这个尺度？', '为什么全下是 0%？', '这手牌我哪里想错了？'];
function refreshAskText() {
  $('ask-text').value = buildAskPrompt(askContext, $('ask-question').value.trim());
}
function openAsk(ctx) {
  askContext = ctx;
  $('ask-question').value = '';
  $('ask-chips').replaceChildren(...ASK_CHIPS.map(text => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'secondary ask-chip';
    b.textContent = text;
    b.addEventListener('click', () => { $('ask-question').value = text; refreshAskText(); });
    return b;
  }));
  refreshAskText();
  $('ask-status').textContent = '';
  $('ask-dialog').showModal();
}
async function copyAsk() {
  const box = $('ask-text');
  try {
    await navigator.clipboard.writeText(box.value);
    $('ask-status').textContent = '已复制，粘贴到 AI 里就行';
  } catch {
    // 有些环境不给剪贴板权限：退回全选 + 旧式复制。
    box.focus();
    box.select();
    $('ask-status').textContent = document.execCommand('copy') ? '已复制，粘贴到 AI 里就行' : '浏览器不让自动复制，已全选，请手动复制';
  }
}
$('ask-button').addEventListener('click', () => { if (lastDecision) openAsk(lastDecision); });
$('close-ask').addEventListener('click', () => $('ask-dialog').close());
$('ask-dialog').addEventListener('click', e => { if (e.target === $('ask-dialog')) $('ask-dialog').close(); });
$('ask-question').addEventListener('input', refreshAskText);
$('ask-copy').addEventListener('click', copyAsk);

// ---------- 导入我的手牌：解析、复盘、当成练习题 ----------
function updatePracticeChip() {
  $('practice-chip').hidden = !practicing && !practiceQueue.length;
  $('practice-text').textContent = `正在练导入的牌谱 · 剩 ${practiceQueue.length} 手`;
}
function switchImportTab(tab) {
  const paste = tab === 'paste';
  $('tab-paste').setAttribute('aria-selected', String(paste));
  $('tab-manual').setAttribute('aria-selected', String(!paste));
  $('pane-paste').hidden = !paste;
  $('pane-manual').hidden = paste;
}
function fillCardSelect(select, optional) {
  if (optional) select.add(new Option('无', ''));
  for (const r of 'AKQJT98765432') for (const s of 'shdc') select.add(new Option(r + SUITS[s][1], r + s));
}
function fillManualLines() {
  for (const line of manifest.lines) $('manual-line').add(new Option(line.name, line.id));
}
function fillManualSeats() {
  const line = manifest.lines.find(l => l.id === $('manual-line').value);
  const select = $('manual-seat');
  select.replaceChildren();
  for (const pos of [line.oop, line.ip]) select.add(new Option(POSITION_LABEL[pos] || pos, pos));
}
function addManualRow() {
  const row = document.createElement('div');
  row.className = 'manual-row';
  row.innerHTML = '<select class="row-street" aria-label="哪一街"><option value="0">翻牌</option><option value="1">转牌</option><option value="2">河牌</option></select>'
    + '<select class="row-who" aria-label="谁行动"><option value="villain">对手</option><option value="hero">你</option></select>'
    + '<select class="row-type" aria-label="动作"><option value="check">过牌</option><option value="bet">下注</option><option value="call">跟注</option><option value="raise">加注</option><option value="allin">全下</option><option value="fold">弃牌</option></select>'
    + '<input class="row-amount" type="number" min="0" step="0.1" placeholder="金额 BB" aria-label="金额（BB）">'
    + '<button type="button" class="row-remove secondary" aria-label="删除这一步">×</button>';
  row.querySelector('.row-remove').addEventListener('click', () => row.remove());
  $('manual-rows').append(row);
}
function manualInput() {
  const val = id => $(id).value;
  return {
    line: val('manual-line'), seat: val('manual-seat'), cards: val('manual-c1') + val('manual-c2'),
    flop: val('manual-f1') + val('manual-f2') + val('manual-f3'), turn: val('manual-t'), river: val('manual-r'),
    actions: [...document.querySelectorAll('#manual-rows .manual-row')].map(row => {
      const type = row.querySelector('.row-type').value;
      return { street: Number(row.querySelector('.row-street').value), who: row.querySelector('.row-who').value, type, amount: ['bet', 'raise', 'call', 'allin'].includes(type) ? Number(row.querySelector('.row-amount').value) || 0 : 0 };
    }),
  };
}
function manualEntry() {
  const built = buildManualHand(manualInput(), manifest);
  if (built.error) { $('import-results').innerHTML = `<p class="import-empty">${esc(built.error)}</p>`; return null; }
  // 录入有效：清掉上一次的报错，免得旧提示留在下面。
  $('import-results').innerHTML = '';
  return { hand: built.hand, match: built.match };
}
function parseImported() {
  const hands = parseHandHistory($('import-text').value);
  if (!hands.length) { $('import-results').innerHTML = '<p class="import-empty">没有识别到牌谱。粘贴的内容要以「PokerStars Hand #…」开头。</p>'; return; }
  renderImportResults(hands.map(hand => ({ hand, match: matchHand(hand, manifest) })));
}
// 导入的牌和题库翻牌不完全一样时，说明对照到哪张、手牌换成了什么。
function mappingText(match) {
  if (!match || !match.ok || !match.mapped) return '';
  const real = match.original, used = match.hand;
  const cards = h => `${h.hero.cards.slice(0, 2)} ${h.hero.cards.slice(2, 4)}`;
  if (match.exact) return `按同构翻牌 ${used.flop} 对照（只是花色不同，策略一样），手牌记作 ${cards(used)}`;
  return `题库没有 ${real.flop}，按最接近的 ${used.flop} 近似对照，手牌 ${cards(real)} 记作 ${cards(used)}`;
}
function renderImportResults(entries) {
  const matched = entries.filter(e => e.match && e.match.ok);
  const title = h => (h.error ? `第 ${entries.indexOf(entries.find(e => e.hand === h)) + 1} 手` : `${h.hero.position || '?'} · ${h.hero.cards.slice(0, 2)} ${h.hero.cards.slice(2, 4)} · 翻牌 ${h.flop}`);
  const titleHTML = h => esc(title(h)) + (!h.error && h.hero?.cards && isHammer(h.hero.cards) ? ' <span class="egg-chip">The Hammer</span>' : '');
  $('import-results').innerHTML = `<p class="import-summary">共 ${entries.length} 手，${matched.length} 手在题库范围内</p>`
    + entries.map((e, i) => {
      if (!(e.match && e.match.ok)) return `<div class="import-row off"><span class="import-title">${titleHTML(e.hand)}</span><span class="import-reason">${esc(e.error || e.match.reason)}</span></div>`;
      const line = manifest.lines.find(l => l.id === e.match.line);
      const note = mappingText(e.match);
      return `<div class="import-row"><span class="import-title">${titleHTML(e.hand)}</span><span class="import-reason">${esc(line.name)}${note ? `<small class="import-map">${esc(note)}</small>` : ''}</span><button type="button" class="secondary" data-review="${i}">复盘</button><button type="button" class="secondary" data-practice="${i}">练这手</button></div>`;
    }).join('')
    + (matched.length > 1 ? `<div class="import-actions"><button type="button" class="primary" id="import-practice-all">全部练一遍（${matched.length} 手）</button></div>` : '');
  $('import-results').querySelectorAll('[data-review]').forEach(b => b.addEventListener('click', () => openReview(entries[Number(b.dataset.review)])));
  $('import-results').querySelectorAll('[data-practice]').forEach(b => b.addEventListener('click', () => startPractice([entries[Number(b.dataset.practice)]])));
  const all = $('import-results').querySelector('#import-practice-all');
  if (all) all.addEventListener('click', () => startPractice(matched));
}
function reviewItemHTML(item) {
  const street = STREET_LABEL[['flop', 'turn', 'river'][item.street]];
  const m = item.matched;
  const verdict = !m ? '题库在这个节点没有对应的动作'
    : item.approx ? `题库里最接近的是「${m.text}${m.detail ? ' ' + m.detail : ''}」，GTO 频率 ${percent(m.frequency)}`
    : `GTO 频率 ${percent(m.frequency)}`;
  const loss = m && Number.isFinite(m.evLoss) ? ` · EV 损失 ${m.evLoss > 0.005 ? '-' + bb(m.evLoss) + ' BB' : '0'}` : '';
  return `<article class="review-item"><header><span class="tag">${street}</span><span>底池 ${bb(item.pot)} BB</span><span class="review-board">${item.board.map(c => cardHTML(c)).join('')}</span><button type="button" class="text-button" data-ask="${item.index}">问 AI</button></header>`
    + `<p class="review-actual">你的动作：<b>${esc(actualText(item.actual))}</b> · ${esc(verdict)}${esc(loss)}</p>`
    + (m ? `<div class="best-action">${strategyHTML(item.actions)}</div><div class="frequency-chart">${frequencyTableHTML(street, item.hand, item.actions, m, item.pot)}</div><div class="metrics">${metricsHTML(item.actions, m, item.pot)}</div>` : '')
    + '</article>';
}
async function openReview(entry) {
  try {
    const profile = await loadSpot(entry.match.spot);
    // 复盘和练习都用换算到题库翻牌上的手牌；entry.hand 是牌谱原样。
    const played = entry.match.hand || entry.hand;
    const result = reviewHand(profile, entry.match.side, played);
    reviewEntry = entry;
    const line = manifest.lines.find(l => l.id === entry.match.line);
    const parts = [`你在 ${entry.match.heroPosition}，对手 ${entry.match.villainPosition} · ${line.name} · 翻牌 ${entry.hand.flop}`];
    const mapNote = mappingText(entry.match);
    if (mapNote) parts.push(mapNote);
    for (const sub of result.substitutions || []) parts.push(`${sub.street === 1 ? '转牌' : '河牌'} ${sub.real || '?'} 题库没收，按 ${sub.used} 对照`);
    if (result.items.length) parts.push(`共 ${result.items.length} 个决策，EV 损失合计 ${bb(result.loss)} BB`);
    parts.push(...result.warnings.map(w => `${w}，频率仅作参考`));
    if (result.note) parts.push(result.note);
    $('review-summary').textContent = parts.join('；');
    const cards = played.hero.cards, pool = profile.handPool[entry.match.side] || [];
    const inRange = pool.includes(cards) || pool.includes(cards.slice(2, 4) + cards.slice(0, 2));
    $('review-egg').hidden = !isHammer(cards);
    $('review-egg').innerHTML = isHammer(cards) ? `<b>The Hammer</b>${inRange ? '这条线里 GTO 居然会带 72 进翻牌' : 'GTO 翻前就扔了，72 不在这条线的范围里'}` : '';
    reviewContexts = result.items.map(item => reviewAskContext(entry, profile, item, line));
    $('review-items').innerHTML = result.items.map((item, index) => reviewItemHTML({ ...item, index })).join('') || '<p class="review-empty">这手牌里没有轮到你的决策。</p>';
    $('review-items').querySelectorAll('[data-ask]').forEach(b => b.addEventListener('click', () => openAsk(reviewContexts[Number(b.dataset.ask)])));
    $('review-practice').hidden = !practiceStart(profile, entry.match.side, played);
    $('import-dialog').close();
    $('training').hidden = true;
    $('review').hidden = false;
  } catch (error) {
    console.error('Could not open the review', error);
    $('import-results').innerHTML = '<p class="import-empty">题库读取失败，请重试。</p>';
  }
}
function closeReview() {
  $('review').hidden = true;
  $('training').hidden = false;
}
function startPractice(entries) {
  practiceQueue = entries.filter(e => e.match && e.match.ok).map(e => ({ spot: e.match.spot, side: e.match.side, hand: e.match.hand || e.hand }));
  $('import-dialog').close();
  closeReview();
  newQuestion();
}
$('import-button').addEventListener('click', () => $('import-dialog').showModal());
$('close-import').addEventListener('click', () => $('import-dialog').close());
$('import-dialog').addEventListener('click', e => { if (e.target === $('import-dialog')) $('import-dialog').close(); });
$('tab-paste').addEventListener('click', () => switchImportTab('paste'));
$('tab-manual').addEventListener('click', () => switchImportTab('manual'));
$('import-parse').addEventListener('click', parseImported);
$('import-file').addEventListener('change', async e => { const file = e.target.files[0]; if (file) $('import-text').value = await file.text(); });
$('manual-line').addEventListener('change', fillManualSeats);
$('manual-add').addEventListener('click', addManualRow);
$('manual-review').addEventListener('click', () => { const entry = manualEntry(); if (entry) openReview(entry); });
$('manual-practice').addEventListener('click', () => { const entry = manualEntry(); if (entry) startPractice([entry]); });
$('review-close').addEventListener('click', closeReview);
$('review-practice').addEventListener('click', () => { if (reviewEntry) startPractice([reviewEntry]); });
$('practice-exit').addEventListener('click', () => { practiceQueue = []; practicing = false; updatePracticeChip(); newQuestion(); });
$('next-question').addEventListener('click', newQuestion);
$('reset-filters').addEventListener('click', () => { $('stack').value = '100'; $('line').value = 'any'; $('position').value = 'any'; newQuestion(); });
$('source-button').addEventListener('click', () => $('source-dialog').showModal());
$('close-source').addEventListener('click', () => $('source-dialog').close());
$('source-dialog').addEventListener('click', e => { if (e.target === $('source-dialog')) $('source-dialog').close(); });
document.addEventListener('keydown', e => {
  if ($('source-dialog').open || $('import-dialog').open || $('ask-dialog').open || !$('review').hidden || ['SELECT', 'INPUT', 'TEXTAREA'].includes(e.target.tagName)) return;
  const index = Number(e.key) - 1;
  if (!selected && index >= 0 && index < actions.length) { e.preventDefault(); choose(index); return; }
  if (e.key === 'Enter') {
    if (!$('continue-button').hidden) { e.preventDefault(); advance(); }
    else if (!$('next-question').hidden) { e.preventDefault(); newQuestion(); }
  }
});

try {
  $('new-question').disabled = true;
  populateFilters();
  fillManualLines();
  fillManualSeats();
  for (const id of ['manual-c1', 'manual-c2', 'manual-f1', 'manual-f2', 'manual-f3']) fillCardSelect($(id));
  fillCardSelect($('manual-t'), true);
  fillCardSelect($('manual-r'), true);
  addManualRow();
  $('new-question').disabled = false;
  newQuestion();
} catch (error) {
  console.error('Could not prepare demo', error);
  $('actions').innerHTML = '<p class="load-error">题库读取失败，请刷新页面重试。</p>';
}
