# GTO 决策练习 · GTO Trainer

[在线试玩](https://skz4ra.github.io/gto-trainer/) · [题库清单](docs/library.js) · [第三方许可](docs/THIRD_PARTY.txt)

从翻牌开始，先选动作，再看这手牌用不同动作的频率和期望值（EV）。可以沿同一手牌继续练转牌、河牌，也可以把自己的牌谱导入复盘。题库随仓库提供，无需账号、后端或在线求解器。

## 怎么练

1. 默认随机抽取翻前行动线和位置，也可以固定其中一项。当前题库只包含 100 BB。
2. 点击动作，或用数字键选择。作答后查看策略频率和 EV，按 Enter 继续或进入下一题。
3. 在「导入我的手牌」里粘贴 PokerStars 风格的文本、选择 `.txt` 文件，或手动录入。可以先试试[样例牌谱](tests/fixtures/hands.txt)。近似匹配的牌面会标明，未收录的线路会说明原因。

牌谱仅在浏览器中解析，应用不上传牌谱，也不保存答题记录。「问 AI」只生成可复制的提问文本，不自动调用第三方服务。

## 题库与限制

- 6 人桌现金局，两人进入翻牌，100 BB，无抽水。18 条翻前行动线（5 条单加注、13 条 3bet），共 62 个「行动线 × 翻牌」局面，并非 62 种不同的翻牌。
- 翻前范围按公开图表中各步动作的频率相乘估算。开池 3 BB，在位 3bet 到 9 BB，盲位 3bet 到 12 BB。
- 翻牌下注尺度为 33% / 75% 底池，有 60% 加注和必要的全下。3bet 底池的转牌和河牌仍有两种下注尺度，单加注底池后两街只配 75%。
- 每个翻牌只导出 3 张转牌，每张转牌只导出 1 张河牌；本街内概率低于 2% 的分支不再展开下一街。未收录的线路可能提前结束。
- 页面展示当前手牌的 EV，不是整个范围的平均值。导入时会清理明显低 EV 的残余频率，容差为底池的 5%，最低 0.05 BB。结果是有限范围、有限尺度下的练习参考，不是任意牌局的精确均衡解。

## 本地运行

安装 Python 3，进入仓库根目录后执行：

```sh
git clone https://github.com/skz4ra/gto-trainer.git
cd gto-trainer
python3 -I -m http.server 8080 --bind 127.0.0.1 --directory docs
```

打开 <http://127.0.0.1:8080/>。请用支持 `DecompressionStream` 的现代浏览器，通过 HTTP 访问，不要直接双击 HTML。页面按需加载 `docs/spots/*.json.gz`，无需一次下载整套题库。GitHub Pages 使用 `main` 分支的 `/docs` 目录。

## 校验

使用 Node.js 22 或更高版本，无需安装 npm 依赖：

```sh
npm test
node tools/consistency-check.mjs
```

浏览器检查另需 Google Chrome 和 Python Playwright。在已安装 `playwright` 的 Python 环境中运行：

```sh
python3 -I tools/browser-check.py
python3 -I tools/fuzz-check.py
python3 -I tools/explore-check.py
```

## 可选：重新生成题库

正常练习不需要这一步。翻前图表来自 [AHTOOOXA/poker-charts](https://github.com/AHTOOOXA/poker-charts)（MIT），翻后结果由 [GTOpen](https://github.com/MatthewPDingle/GTOpen)（Apache-2.0）离线求解。仓库提供导出器源码，不包含求解器二进制或中间求解文件。

在兼容版本的 GTOpen 源码树中，将本仓库的 `tools/export_spot.rs` 放入 `crates/solver/src/bin/`，按上游要求安装 Rust 工具链，在 GTOpen 根目录运行 `cargo build --release -p solver --bin export_spot`。回到本仓库根目录，将下方路径替换为实际的导出器路径：

```sh
node tools/make-spots.mjs tools/charts/pekarstas-6max.json tools/spots
node tools/build-library.mjs /path/to/GTOpen/target/release/export_spot tools/spots tools/library-v3 300 1.0 3 1 0.02
node tools/import-gtopen.mjs tools/library-v3 tools/spots docs
```

求解耗时较长，已完成的局面默认跳过。若改了求解参数，请使用新的中间目录，避免混入旧结果。导入会更新 `docs/library.js` 和 `docs/spots/`，提交前请重新校验。
