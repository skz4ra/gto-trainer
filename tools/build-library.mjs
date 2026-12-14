// 题库生成：每个「翻前行动线 × 翻牌」求解一次，三街从同一次求解里导出。
// 断点续跑：输出已存在且没有 error 字段就跳过。
// 按配置从小到大跑：范围窄的线先出结果，便于尽早验证整条链路。
//
// 用法：node build-library.mjs <export_spot 二进制> <spots 目录> <输出目录> [迭代上限] [目标精度%] [转牌张数] [河牌张数] [行动线概率阈值]
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const [bin, spotsDir, outDir, maxIter = '300', target = '1.0', turnCards = '3', riverCards = '1', minProb = '0.02'] = process.argv.slice(2);
if (!outDir) throw new Error('usage: node build-library.mjs <export_spot> <spots-dir> <out-dir> [iters] [target%] [turn-cards] [river-cards] [min-line-prob]');
fs.mkdirSync(outDir, { recursive: true });

// 只处理「行动线__翻牌」配置；lines.json 是线元数据，不是求解配置。
const files = fs.readdirSync(spotsDir)
  .filter(f => f.endsWith('.json') && f.includes('__'))
  .map(f => ({ f, size: fs.statSync(path.join(spotsDir, f)).size }))
  .sort((a, b) => a.size - b.size);

for (const { f: file } of files) {
  const id = path.basename(file, '.json');
  const outFile = path.join(outDir, `${id}.json`);
  if (fs.existsSync(outFile)) {
    const prev = JSON.parse(fs.readFileSync(outFile, 'utf8'));
    if (!prev.error) { console.log(`跳过 ${id}（已完成，${prev.solveSeconds}s）`); continue; }
  }
  const started = Date.now();
  const res = spawnSync(bin, [path.join(spotsDir, file), outFile, maxIter, target, turnCards, riverCards, minProb], { encoding: 'utf8' });
  process.stderr.write(res.stderr || '');
  if (res.status !== 0 || !fs.existsSync(outFile)) {
    const info = { error: (res.stderr || res.stdout || 'export failed').trim().split('\n').pop(), seconds: (Date.now() - started) / 1000 };
    fs.writeFileSync(outFile, JSON.stringify(info));
    console.error(`失败 ${id}: ${info.error}`);
  }
}
