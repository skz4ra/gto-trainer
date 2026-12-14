//! 把一个已求解的翻后局面导出成练习器题库，算完即弃，不落 .gto 存档。
//!
//! 翻牌街全部导出；行动线走到发牌时，从同一次求解里继续导出选定的转牌、河牌，
//! 三街出自同一个均衡，底池和双方范围天然衔接。为控制体积：
//! - 每个公共牌面只选固定几张后续牌（按牌面确定性抽取，所有行动线共用）；
//! - 本街内的行动线概率（自本街开始，双方按范围加权的动作频率连乘）低于阈值时，
//!   不再往下一街展开。阈值按本街算而不是从翻牌根节点累计，否则翻牌上打过一圈的
//!   常见线路到转牌、河牌时累计概率已经很小，会被大量剪掉；
//! - 终局节点（弃牌、摊牌）原样导出；
//! - 每个决策点只写行动方到达概率大于 0 的手牌。
//!
//! 用法：export_spot <config.json> <output.json> [max_iterations] [target_exploit_pct]
//!                   [turn_cards] [river_cards] [min_line_prob]
//! 环境变量沿用 solve-cli：SOLVER_STORAGE（默认 i16）、SOLVER_ALGO、SOLVER_ISO、SOLVER_THREADS。
use std::sync::{atomic::AtomicBool, Arc};

use serde_json::{json, Map, Value};
use solver::{Algorithm, PathStep, RunOptions, Solver, Spot, SpotConfig, Storage};

/// 到达概率低于这个值的手牌视为不在范围内。
const MIN_REACH: f32 = 1e-6;

struct Export<'a> {
    solver: &'a Solver,
    turn_cards: usize,
    river_cards: usize,
    min_line_prob: f64,
    nodes: Map<String, Value>,
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.len() < 2 {
        eprintln!("usage: export_spot <config.json> <output.json> [max_iterations] [target_exploit_pct] [turn_cards] [river_cards] [min_line_prob]");
        std::process::exit(1);
    }
    if let Ok(t) = std::env::var("SOLVER_THREADS") {
        if let Ok(n) = t.parse::<usize>() {
            if n > 0 {
                rayon::ThreadPoolBuilder::new().num_threads(n).build_global().ok();
            }
        }
    }
    let storage = match std::env::var("SOLVER_STORAGE").as_deref() {
        Ok("f32") => Storage::F32,
        _ => Storage::Compressed,
    };
    let algo = std::env::var("SOLVER_ALGO")
        .ok()
        .and_then(|s| Algorithm::parse(&s).ok())
        .unwrap_or(Algorithm::Dcfr);
    let iso = std::env::var("SOLVER_ISO").map(|v| v != "0").unwrap_or(true);
    let arg = |i: usize| args.get(i).map(String::as_str);
    let iterations: u32 = arg(2).and_then(|s| s.parse().ok()).unwrap_or(300);
    let target: f64 = arg(3).and_then(|s| s.parse().ok()).unwrap_or(1.0);
    let turn_cards: usize = arg(4).and_then(|s| s.parse().ok()).unwrap_or(3);
    let river_cards: usize = arg(5).and_then(|s| s.parse().ok()).unwrap_or(1);
    let min_line_prob: f64 = arg(6).and_then(|s| s.parse().ok()).unwrap_or(0.02);

    let config_text = std::fs::read_to_string(&args[0]).expect("cannot read config");
    let config: SpotConfig = serde_json::from_str(&config_text).expect("invalid config JSON");
    let board = config.board.clone();
    let starting_pot = config.tree.starting_pot;
    let effective_stack = config.tree.effective_stack;

    let t0 = std::time::Instant::now();
    let spot = Spot::new(config).expect("failed to build spot");
    let mut solver = Solver::with_storage(Arc::new(spot), storage);
    solver.algo = algo;
    solver.use_isomorphism = iso;
    let stop = AtomicBool::new(false);
    let progress = solver.run(
        &RunOptions { max_iterations: iterations, target_exploit_pct: target, check_every: 20 },
        &stop,
        |_| {},
    );
    let solve_secs = t0.elapsed().as_secs_f64();
    eprintln!(
        "{board}  solved iter {} exploit {:.3}% pot in {solve_secs:.1}s",
        progress.iteration, progress.exploit_pct_pot
    );

    let t1 = std::time::Instant::now();
    solver.ensure_symmetric();
    let mut export = Export { solver: &solver, turn_cards, river_cards, min_line_prob, nodes: Map::new() };
    let root_put = solver.node_view(&[]).expect("root view").put;
    export.collect(&mut Vec::new(), "root".to_string(), 1.0, root_put);
    let count = export.nodes.len();
    let out = json!({
        "board": board,
        "startingPot": starting_pot,
        "effectiveStack": effective_stack,
        "iterations": progress.iteration,
        "exploitPctPot": (progress.exploit_pct_pot * 1e4).round() / 1e4,
        "solveSeconds": (solve_secs * 10.0).round() / 10.0,
        "export": { "turnCards": turn_cards, "riverCards": river_cards, "minLineProb": min_line_prob },
        "nodes": export.nodes,
    });
    // 先写临时文件再改名：进程中途被杀时不会留下看起来像已完成、其实被截断的输出。
    let tmp = format!("{}.tmp", args[1]);
    std::fs::write(&tmp, serde_json::to_vec(&out).unwrap()).expect("cannot write output");
    std::fs::rename(&tmp, &args[1]).expect("cannot move output into place");
    eprintln!(
        "{board}  exported {count} nodes in {:.1}s -> {} ({:.0} KB)",
        t1.elapsed().as_secs_f64(),
        args[1],
        std::fs::metadata(&args[1]).map(|m| m.len() as f64 / 1024.0).unwrap_or(0.0),
    );
}

impl Export<'_> {
    /// 返回这个节点是否被导出。`street_prob` 是自本街开始、走到这里的行动线概率
    /// （每过一个发牌节点归 1），`street_put` 是本街开始时双方的累计投入（求解器口径，
    /// 含起始底池的一半）。
    fn collect(&mut self, path: &mut Vec<PathStep>, key: String, street_prob: f64, street_put: [f64; 2]) -> bool {
        let view = self.solver.node_view(path).expect("node view");
        match view.node_type.as_str() {
            "action" => {
                let player = view.player.expect("action node has a player") as usize;
                let n_actions = view.actions.len();
                let mut hands = Vec::new();
                let mut reach = Vec::new();
                let mut strategy = vec![Vec::new(); n_actions];
                let mut ev = vec![Vec::new(); n_actions];
                let mut equity = Vec::new();
                let mut mass = vec![0f64; n_actions];
                let mut total = 0f64;
                for h in &view.players[player].hands {
                    // 和公共牌冲突的组合也跳过：发出的牌不一定已经把它们的到达概率清零。
                    if h.reach <= MIN_REACH || view.board.iter().any(|c| h.combo.contains(c.as_str())) {
                        continue;
                    }
                    hands.push(Value::String(h.combo.clone()));
                    reach.push(json!(round(h.reach as f64, 6)));
                    let s = h.strategy.as_deref().unwrap_or(&[]);
                    let e = h.evs.as_deref().unwrap_or(&[]);
                    for a in 0..n_actions {
                        let f = *s.get(a).unwrap_or(&0.0) as f64;
                        strategy[a].push(json!(round(f, 4)));
                        mass[a] += f * h.reach as f64;
                        // 求解器的「底池份额」EV：已投入的筹码视为沉没成本，弃牌恰好为 0。
                        ev[a].push(match e.get(a).copied().flatten() {
                            Some(v) => json!(round(v as f64, 2)),
                            None => Value::Null,
                        });
                    }
                    total += h.reach as f64;
                    equity.push(match h.eq {
                        Some(v) => json!(round(v as f64, 4)),
                        None => Value::Null,
                    });
                }
                let overall: Vec<f64> = mass.iter().map(|m| if total > 0.0 { m / total } else { 0.0 }).collect();
                let mut children = Vec::with_capacity(n_actions);
                for a in 0..n_actions {
                    let child_key = format!("{key}.{a}");
                    path.push(PathStep::Action { index: a });
                    let exported = self.collect(path, child_key.clone(), street_prob * overall[a], street_put);
                    path.pop();
                    children.push(if exported { Value::String(child_key) } else { Value::Null });
                }
                self.nodes.insert(
                    key,
                    json!({
                        "player": player,
                        "board": view.board,
                        "pot": view.pot,
                        "put": view.put,
                        "streetPut": street_put,
                        "actions": view.actions.iter().map(|a| json!({
                            "label": a.label, "kind": a.kind, "amount": a.amount,
                        })).collect::<Vec<_>>(),
                        "children": children,
                        "overall": overall.iter().map(|f| round(*f, 4)).collect::<Vec<_>>(),
                        "hands": hands,
                        "reach": reach,
                        "strategy": strategy,
                        "ev": ev,
                        "equity": equity,
                    }),
                );
                true
            }
            "chance" => {
                if street_prob < self.min_line_prob {
                    return false;
                }
                let wanted = if view.board.len() == 3 { self.turn_cards } else { self.river_cards };
                let available = view.available_cards.clone().unwrap_or_default();
                let cards = pick_cards(&view.board, &available, wanted);
                let mut picked = Vec::new();
                let mut children = Vec::new();
                for card in cards {
                    let child_key = format!("{key}.{card}");
                    path.push(PathStep::Card { card: card.clone() });
                    // 新的一街开始：双方投入已经持平。
                    // 新的一街：概率从 1 重新算起。
                    let exported = self.collect(path, child_key.clone(), 1.0, view.put);
                    path.pop();
                    if exported {
                        picked.push(Value::String(card));
                        children.push(Value::String(child_key));
                    }
                }
                if children.is_empty() {
                    return false;
                }
                self.nodes.insert(
                    key,
                    json!({ "chance": true, "board": view.board, "pot": view.pot, "put": view.put, "cards": picked, "children": children }),
                );
                true
            }
            "terminal_fold" | "terminal_showdown" => {
                self.nodes.insert(
                    key,
                    json!({ "terminal": true, "kind": view.node_type, "board": view.board, "pot": view.pot, "put": view.put }),
                );
                true
            }
            _ => false,
        }
    }
}

/// 按公共牌面确定性地挑后续牌：同一牌面在所有行动线上发同样的牌，题库里的牌面可复现。
fn pick_cards(board: &[String], available: &[String], wanted: usize) -> Vec<String> {
    let mut seed: u64 = 1469598103934665603;
    for b in board.join("").bytes() {
        seed = (seed ^ b as u64).wrapping_mul(1099511628211);
    }
    let mut pool: Vec<String> = available.to_vec();
    let mut out = Vec::new();
    while out.len() < wanted && !pool.is_empty() {
        seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
        let i = ((seed >> 33) as usize) % pool.len();
        out.push(pool.swap_remove(i));
    }
    out
}

fn round(v: f64, digits: i32) -> f64 {
    let m = 10f64.powi(digits);
    (v * m).round() / m
}
