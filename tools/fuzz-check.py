"""随机乱点测试：在真实页面里随机作答、随机换筛选、随机点「换个局面」，每一步都核对界面状态。

用法：python3 tools/fuzz-check.py [端口] [决策次数]
任何一步状态不对就记下来并继续，最后汇总；控制台报错、超时卡住也算。
"""
import random
import re
import subprocess
import sys
import time
import urllib.request

from playwright.sync_api import sync_playwright

PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8190
ROUNDS = int(sys.argv[2]) if len(sys.argv) > 2 else 150
URL = f'http://127.0.0.1:{PORT}/'
BLOCKS_RUNOUT = re.compile(r'题库这条线的(转牌|河牌)只收录了 .+，(正好|都)在你手里，发不出\1，本手结束')
ALLOWED_ENDINGS = ('', '你之前选了 GTO 里 0% 的动作，求解器在这条线上没有给这手牌策略，本手结束', '这条线路没有当前手牌的有效策略', '对手弃牌，本手结束', '摊牌，本手结束', '这条行动线出现概率很低，后续街未收录', '这条线路没有当前手牌的有效策略')
STREET_ORDER = {'preflop': 0, 'flop': 1, 'turn': 2, 'river': 3}

server = subprocess.Popen(['python3', '-I', '-m', 'http.server', str(PORT), '--bind', '127.0.0.1', '--directory', 'docs'],
                          stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
for _ in range(50):
    try:
        urllib.request.urlopen(URL, timeout=1)
        break
    except Exception:
        time.sleep(0.2)

problems = []
stats = {'decisions': 0, 'hands': 0, 'ended': {}, 'max_buttons': 0, 'lines': set(), 'seats': set()}


def bad(msg):
    problems.append(msg)
    print('  ✗', msg)


def state(page):
    return page.evaluate("""() => {
        const q = s => document.querySelector(s);
        const strip = [...document.querySelectorAll('#action-strip > *')].map(e => e.classList.contains('ln-deal')
            ? { deal: true, cards: [...e.querySelectorAll('.card .pip')].map(c => c.textContent).join('') }
            : { deal: false, street: e.dataset.street, seat: e.querySelector('.ln-seat').textContent, current: e.classList.contains('current'),
                acts: [...e.querySelectorAll('.ln-act')].map(a => ({ text: a.textContent, on: a.classList.contains('on') })) });
        return {
            strip, prompt: q('#prompt').textContent, hand: document.body.dataset.hand, hero: document.body.dataset.hero, profile: document.body.dataset.profileId,
            buttons: [...document.querySelectorAll('#actions button')].map(b => ({ text: b.innerText.replace(/\\n/g, ' '), disabled: b.disabled,
                freq: (b.querySelector('.action-result b') || {}).textContent || null })),
            enabled: document.querySelectorAll('#actions button:not([disabled])').length,
            badge: q('#result-badge').hidden ? null : q('#result-badge').textContent,
            cont: q('#continue-button').hidden ? null : true,
            feedbackHidden: q('#feedback-content').hidden,
            end: q('#hand-end').hidden ? null : q('#hand-end-text').textContent,
            next: q('#next-question').hidden ? null : true,
            board: [...document.querySelectorAll('#board .card:not(.placeholder) .pip')].map(c => c.textContent).join(''),
            heroCards: [...document.querySelectorAll('.seat.hero .seat-cards .card .pip')].map(c => c.textContent).join(''),
            ask: q('#ask-button').hidden ? null : true,
            newQuestionDisabled: q('#new-question').disabled,
        };
    }""")


def check_strip(s, where):
    """行动线：街的顺序不能倒退；每一街的第一个方框前面要有发牌方框；公共牌和牌桌一致。"""
    last = -1
    dealt = ''
    for item in s['strip']:
        if item['deal']:
            dealt += item['cards']
            continue
        order = STREET_ORDER[item['street']]
        if order < last:
            bad(f'{where}: 行动线街序倒退 {item["street"]}（{s["profile"]}）')
        # 小牌只取点数：翻牌 3 张、转牌 4 张、河牌 5 张
        if order > last and order > 0 and len(dealt) != 2 + order:
            bad(f'{where}: {item["street"]} 方框前没有对应的发牌方框（已发 {dealt}）')
        last = order
    if dealt != s['board']:
        bad(f'{where}: 行动线里的公共牌 {dealt} 和牌桌 {s["board"]} 不一致（{s["profile"]}）')


def wait_for(page, cond, what, timeout=8000):
    try:
        page.wait_for_function(cond, timeout=timeout)
        return True
    except Exception:
        bad(f'卡住：{what}；当前提示「{page.locator("#prompt").inner_text()}」')
        return False


def wait_question(page):
    return wait_for(page, "() => !document.querySelector('#new-question').disabled && document.querySelector('#actions button:not([disabled])')", '等新题')


try:
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True, channel='chrome')
        page = browser.new_page(viewport={'width': 1200, 'height': 800})
        errors = []
        page.on('console', lambda m: errors.append(m.text) if m.type == 'error' else None)
        page.on('pageerror', lambda e: errors.append('pageerror: ' + str(e)))
        page.goto(URL, wait_until='domcontentloaded')
        if not wait_question(page):
            raise SystemExit(1)
        line_seats = page.evaluate("async () => { const m = await import('./library.js'); return Object.fromEntries(m.default.lines.map(l => [l.id, [l.oop, l.ip]])); }")
        lines = list(line_seats)
        rng = random.Random()
        fresh = True

        while stats['decisions'] < ROUNDS:
            # 偶尔换筛选或点「换个局面」；位置只从这条线的两个座位里选，避免落到没有题目的组合
            roll = rng.random()
            if roll < 0.08:
                line = rng.choice(lines)
                page.select_option('#line', line)
                page.select_option('#position', rng.choice(['any'] + line_seats[line]))
                if not wait_question(page):
                    break
                fresh = True
            elif roll < 0.16:
                page.click('#new-question')
                if not wait_question(page):
                    break
                fresh = True
            s = state(page)
            stats['lines'].add(s['profile'].split('__')[0])
            stats['seats'].add(s['hero'])
            if s['enabled'] < 1 or s['cont'] or s['badge'] or not s['feedbackHidden']:
                bad(f'新题状态不干净：enabled={s["enabled"]} cont={s["cont"]} badge={s["badge"]} feedbackHidden={s["feedbackHidden"]}')
                break
            if fresh and s['ask']:
                bad('新题还没作答就出现「问 AI」')
            check_strip(s, '新题')
            stats['max_buttons'] = max(stats['max_buttons'], len(s['buttons']))

            # 随机选一个动作（包括 0 频率和弃牌），键盘和鼠标混着点
            idx = rng.randrange(len(s['buttons']))
            if rng.random() < 0.5:
                page.keyboard.press(str(idx + 1))
            else:
                page.locator('#actions button:not([disabled])').nth(idx).click()
            stats['decisions'] += 1
            if not wait_for(page, "() => !document.querySelector('#continue-button').hidden || !document.querySelector('#hand-end').hidden", '作答后出现「继续」'):
                break
            s = state(page)
            if not s['badge'] or not s['cont']:
                bad(f'作答后没有结果标记或「继续」：badge={s["badge"]} cont={s["cont"]}')
            if any(b['freq'] is None for b in s['buttons']):
                bad('作答后按钮上没有频率')
            else:
                total = sum(float(b['freq'].replace('%', '').replace('<', '0')) for b in s['buttons'])
                if abs(total - 100) > 0.6:
                    bad(f'按钮频率之和 {total:.1f}%（{s["profile"]} {s["hand"]}）')
            if any(b['current'] for b in s['strip'] if not b['deal']):
                bad('作答后行动线里还有「轮到你」')
            check_strip(s, '作答后')
            if s['heroCards'] != s['hand'][0] + s['hand'][2]:
                bad(f'牌桌上的手牌 {s["heroCards"]} 和题目的手牌 {s["hand"]} 不一致')

            # 偶尔在作答后先开一下「问 AI」再继续
            if rng.random() < 0.06 and s['ask']:
                page.click('#ask-button')
                page.locator('#ask-dialog').wait_for(state='visible', timeout=5000)
                if '【我的手牌】' not in page.input_value('#ask-text'):
                    bad('问 AI 文本里没有手牌')
                page.keyboard.press('Escape') if page.locator('#ask-dialog').is_visible() else None
                page.evaluate("() => document.querySelector('#ask-dialog').close()")

            # 继续：偶尔改成点按钮
            if rng.random() < 0.5:
                page.keyboard.press('Enter')
            else:
                page.click('#continue-button')
            if not wait_for(page, "() => !document.querySelector('#hand-end').hidden || document.querySelector('#actions button:not([disabled])')", '继续后进入下一决策或结束提示'):
                break
            s = state(page)
            if s['end'] is not None:
                stats['hands'] += 1
                stats['ended'][s['end']] = stats['ended'].get(s['end'], 0) + 1
                if s['end'] not in ALLOWED_ENDINGS and not BLOCKS_RUNOUT.fullmatch(s['end']):
                    bad(f'未知的结束提示：{s["end"]}')
                if not s['next']:
                    bad('结束提示旁边没有「下一题」')
                if s['enabled']:
                    bad('本手结束后还有可点的动作按钮')
                if rng.random() < 0.5:
                    page.keyboard.press('Enter')
                else:
                    page.click('#next-question')
                if not wait_question(page):
                    break
                fresh = True
            else:
                fresh = False
                if not s['feedbackHidden'] or s['badge'] or s['cont']:
                    bad(f'下一决策时上一决策的解没清干净：feedbackHidden={s["feedbackHidden"]} badge={s["badge"]} cont={s["cont"]}')
                current = [b for b in s['strip'] if not b['deal'] and b['current']]
                if len(current) != 1:
                    bad(f'下一决策时「轮到你」方框数 {len(current)}')
                elif current[0]['seat'] != s['hero']:
                    bad(f'「轮到你」方框是 {current[0]["seat"]}，实际是 {s["hero"]}')
                if not s['ask']:
                    bad('进入下一决策后「问 AI」不见了')
                check_strip(s, '继续后')

        if errors:
            bad('控制台报错：' + '; '.join(sorted(set(errors))[:3]))
        print(f'随机作答 {stats["decisions"]} 次，{stats["hands"]} 手结束；覆盖行动线 {len(stats["lines"])} 条、座位 {sorted(stats["seats"])}；单节点最多 {stats["max_buttons"]} 个按钮')
        print('结束提示分布：', stats['ended'])
        print(f'{len(problems)} 个问题')
        browser.close()
finally:
    server.terminate()
sys.exit(1 if problems else 0)
