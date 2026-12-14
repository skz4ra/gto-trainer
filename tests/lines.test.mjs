import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { manifest } from './helpers.mjs';

const charts = JSON.parse(fs.readFileSync(new URL('../tools/charts/pekarstas-6max.json', import.meta.url), 'utf8')).charts;
const lines = JSON.parse(fs.readFileSync(new URL('../tools/spots/lines.json', import.meta.url), 'utf8'));
const lineById = Object.fromEntries(lines.map(l => [l.id, l]));
const read = name => JSON.parse(fs.readFileSync(new URL(`../tools/spots/${name}`, import.meta.url), 'utf8'));

// 期望范围：手牌在翻前每一步动作频率的乘积，写成 GTOpen 的范围字符串。
function expectedRange(steps) {
  const parts = [];
  for (const hand of new Set(Object.values(charts).flatMap(Object.keys))) {
    const w = steps.reduce((p, [key, action]) => p * (charts[key]?.[hand]?.[action] || 0), 1);
    if (w > 1e-6) parts.push(w >= 0.9999 ? hand : `${hand}:${Math.round(w * 1e4) / 1e4}`);
  }
  return parts.sort().join(',');
}

test('every line is registered with both seats and a preflop action sequence', () => {
  assert.ok(lines.length > 0);
  for (const line of lines) {
    assert.ok(line.oop && line.ip && line.oop !== line.ip, line.id);
    assert.ok(Array.isArray(line.preflop) && line.preflop.length >= 2, line.id);
    for (const [actor] of line.preflop) assert.ok(actor === line.oop || actor === line.ip, `${line.id}: ${actor}`);
  }
  // 清单里只列有局面的行动线，且都在 lines.json 里登记过。
  assert.ok(manifest.lines.length > 0);
  assert.ok(manifest.lines.every(l => lineById[l.id]), '清单里有未登记的行动线');
  assert.ok(manifest.lines.every(l => manifest.spots.some(s => s.line === l.id)), '清单里有没局面的行动线');
});

test('spot configs carry the chart-derived ranges and the line pot and stack', () => {
  const configs = fs.readdirSync(new URL('../tools/spots/', import.meta.url)).filter(f => f.endsWith('.json') && f.includes('__'));
  assert.ok(configs.length > 0);
  for (const file of configs) {
    const [lineId] = file.split('__');
    const line = lineById[lineId];
    const cfg = read(file);
    assert.equal(cfg.range_oop.split(',').sort().join(','), expectedRange(line.oopSteps), `${file} oop`);
    assert.equal(cfg.range_ip.split(',').sort().join(','), expectedRange(line.ipSteps), `${file} ip`);
    assert.equal(cfg.tree.starting_pot, (line.put * 2 + line.dead) * 10, `${file} pot`);
    assert.equal(cfg.tree.effective_stack, (100 - line.put) * 10, `${file} stack`);
    assert.equal(cfg.board.length, 6);
  }
});
