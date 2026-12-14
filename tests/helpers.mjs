import manifest from '../docs/library.js';

// 清单里的每个局面按需加载；测试里一次全部读进来。局面文件是 gzip 压缩的 JSON。
import fs from 'node:fs';
import zlib from 'node:zlib';
export { manifest };
export function readSpot(file) {
  const bytes = fs.readFileSync(new URL(`../docs/spots/${file}`, import.meta.url));
  return JSON.parse(bytes[0] === 0x1f && bytes[1] === 0x8b ? zlib.gunzipSync(bytes) : bytes.toString('utf8'));
}
export async function loadSpots() {
  return manifest.spots.map(s => readSpot(s.file));
}
export const BASE_FILTER = { mode: 'cash', table: '6', stack: '100', line: 'any', position: 'any' };
