"""页面冒烟检查：本地起服务，用真实浏览器走一遍出题、作答、手动推进和筛选。

用法：python3 tools/browser-check.py [端口]
"""
import re
import subprocess
import sys
import time
import urllib.request

from playwright.sync_api import sync_playwright

PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8125
URL = f'http://127.0.0.1:{PORT}/'


server = subprocess.Popen(['python3', '-I', '-m', 'http.server', str(PORT), '--bind', '127.0.0.1', '--directory', 'docs'],
                          stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
for _ in range(50):
    try:
        urllib.request.urlopen(URL, timeout=1)
        break
    except Exception:
        time.sleep(0.2)

results = []


def check(name, ok, detail=''):
    results.append(bool(ok))
    print(('PASS ' if ok else 'FAIL ') + name + (f'  [{detail}]' if detail and not ok else ''))


def new_question(page):
    page.click('#new-question')
    page.wait_for_function("() => !document.querySelector('#new-question').disabled && document.querySelector('#actions button')", timeout=15000)


try:
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True, channel='chrome')
        page = browser.new_page(viewport={'width': 1440, 'height': 1000})
        errors = []
        page.on('console', lambda m: errors.append(m.text) if m.type == 'error' else None)
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.goto(URL, wait_until='domcontentloaded')
        page.locator('#actions button').first.wait_for(timeout=15000)

        lines = page.locator('#line option').all_inner_texts()
        positions = page.locator('#position option').all_inner_texts()
        check('行动线选项由题库生成', len(lines) >= 2 and lines[0] == '随机', str(lines))
        check('位置选项含随机和三个位置', positions[0] == '随机' and all(any(pos in o for o in positions) for pos in ('BTN', 'CO', 'BB')), str(positions))

        state = page.evaluate("() => ({ id: document.body.dataset.profileId, hero: document.body.dataset.hero, token: Number(document.body.dataset.decisionToken) })")
        lines = page.evaluate("async () => { const m = await import('./library.js'); return Object.fromEntries(m.default.lines.map(l => [l.id, [l.oop, l.ip]])); }")
        oop, ip = lines[state['id'].split('__')[0]]
        hero_seat = page.locator('.seat.hero .seat-pos').inner_text()
        villain_seat = page.locator('.seat.villain .seat-pos').inner_text()
        check('座位高亮与实际位置一致', hero_seat == state['hero'] and villain_seat in (oop, ip) and villain_seat != hero_seat, f"{hero_seat}/{villain_seat}")
        check('其余座位全部弃牌', page.locator('.seat.folded').count() == page.locator('.seat').count() - 2)
        tags = page.locator('.seat-tag').all_inner_texts()
        check('座位上标出你和对手', sorted(tags) == ['你', '对手'] and page.locator('.seat.hero .seat-tag').inner_text() == '你', str(tags))
        check('提示里写明你是哪个位置', f"你是 {state['hero']}" in page.locator('#prompt').inner_text() and f"你在 {state['hero']}" in page.locator('#matchup').inner_text())
        strip = page.locator('#action-strip .ln-box:not(.current) .ln-seat').all_inner_texts()
        check('行动线显示翻前动作', len(strip) >= 2 and all(a in (oop, ip) for a in strip), str(strip))
        streets = page.locator('#action-strip .ln-box .ln-street').all_inner_texts()
        check('每个方框都标出是哪一街', len(streets) >= 3 and streets[0] == 'Preflop' and streets[-1] == 'Flop', str(streets))
        pre = page.locator('#action-strip .ln-box[data-street="preflop"] .ln-act').all_inner_texts()
        check('行动线术语是英文', pre and pre[0].startswith('Open ') and all(not any('一' <= ch <= '鿿' for ch in t) for t in page.locator('#action-strip .ln-act').all_inner_texts()), str(pre))
        check('行动线每个决策点列出可选动作并高亮实际动作', page.locator('#action-strip .ln-box').count() >= 3 and page.locator('#action-strip .ln-act.on').count() >= 2 and page.locator('#action-strip .ln-box.current .ln-act').count() >= 2)
        check('发牌方框里是三张小牌', page.locator('#action-strip .ln-deal .card').count() == page.locator('#board .card:not(.placeholder)').count() == 3)
        order = page.evaluate("""() => [...document.querySelectorAll('#action-strip > *')].map(e => e.classList.contains('ln-deal') ? 'deal' : e.dataset.street)""")
        check('翻牌方框排在三张小牌之后', order.index('deal') > 0 and order.index('flop') > order.index('deal') and 'preflop' not in order[order.index('deal'):], str(order))
        stacks = page.locator('.seat.hero .seat-stack').inner_text()
        pot = page.locator('#pot').inner_text().replace('\n', ' ')
        check('翻牌根节点没有下注标记', page.locator('#ring-bets .bet-marker').count() == 0)
        # 底池 6.5~27.5BB、剩余筹码 85~97BB（单加注和 3bet 底池）；筹码口径会是 65/970 这种。
        check('底池和筹码是 BB 量级', 5 <= float(pot.split()[0]) <= 30 and 80 <= float(stacks) <= 100, f'{pot} / {stacks}')

        check('作答前按钮上不显示频率', page.locator('#actions .action-freq').count() == 0 and page.locator('#actions .action-result').count() == 0, page.locator('#actions').inner_text())
        tones_before = page.locator('#actions button').evaluate_all('els => els.map(e => getComputedStyle(e).backgroundColor)')
        check('每个动作一种颜色', len(set(tones_before)) == len(tones_before), str(tones_before))
        card_style = page.evaluate("""() => {
            const c = document.querySelector('#board .card:not(.placeholder)');
            const cs = getComputedStyle(c);
            return { image: cs.backgroundImage, color: cs.backgroundColor, body: getComputedStyle(document.body).backgroundColor };
        }""")
        check('卡牌是纯色底、页面背景是黑色', card_style['image'] == 'none' and card_style['body'] == 'rgb(0, 0, 0)', str(card_style))
        page.keyboard.press('1')
        page.locator('#feedback-content').wait_for(state='visible', timeout=5000)
        buttons = page.locator('#actions button').count()
        check('作答后按钮上才显示频率和 EV', page.locator('#actions .action-result').count() == buttons and page.locator('#actions .mark').count() == buttons)
        badge = page.locator('#result-badge').inner_text()
        check('作答后有结果标记', page.locator('#result-badge').is_visible() and (badge.startswith('✓ GTO 会这么打 · 频率') or badge.startswith('✓ GTO 不用，但 EV 几乎不差') or ('不这么打' in badge and 'EV 少' in badge)), badge)
        check('页面上不再有正确次数', page.locator('#correct-count').count() == 0 and page.locator('#save-status').count() == 0)
        check('作答后不再显示范围总频率条', page.locator('#total-freq').count() == 0)
        # 问 AI：作答后点开，提问文本里带着局面、手牌、频率和 EV；填疑问后复制。
        page.click('#ask-button')
        page.locator('#ask-dialog').wait_for(state='visible', timeout=5000)
        prompt = page.input_value('#ask-text')
        check('问 AI：提问文本带上手牌和求解器结果', all(k in prompt for k in ('【我的手牌】', '【求解器给的频率】', '【各动作的 EV（我这手牌选这个动作）】', '【我的选择】', page.locator('#scenario-name').inner_text())), prompt[:160])
        page.locator('#ask-chips button').first.click()
        check('问 AI：点常见疑问会写进文本', page.input_value('#ask-question') in page.input_value('#ask-text'))
        page.click('#ask-copy')
        page.wait_for_function("() => document.querySelector('#ask-status').textContent.length > 0", timeout=5000)
        check('问 AI：复制成功', '已复制' in page.locator('#ask-status').inner_text(), page.locator('#ask-status').inner_text())
        page.click('#close-ask')
        check('作答后按钮变成深色结果卡', page.locator('#actions .action.revealed').count() == buttons and page.locator('#actions .action.selected').count() == 1 and page.locator('#continue-button').is_visible())
        chosen = page.locator('#chosen-result').inner_text()
        check('作答后显示频率反馈', '你选择' in chosen, chosen)
        page.wait_for_timeout(1500)
        check('作答后不自动推进，停在当前决策', page.evaluate("() => Number(document.body.dataset.decisionToken)") == state['token'] and page.locator('#continue-button').is_visible())
        check('作答后行动线不再重复出现「轮到你」', page.locator('#action-strip .ln-box.current').count() == 0 and page.locator('#action-strip .ln-box').last.locator('.ln-act.on').count() == 1)
        page.keyboard.press('Enter')
        page.wait_for_function(f"() => Number(document.body.dataset.decisionToken) !== {state['token']} || !document.querySelector('#hand-end').hidden", timeout=15000)
        check('按 Enter 进入下一步', page.evaluate("() => Number(document.body.dataset.decisionToken)") != state['token'] or page.locator('#hand-end').is_visible())
        check('进入下一步后行动线里重新出现「轮到你」', page.locator('#hand-end').is_visible() or page.locator('#action-strip .ln-box.current').count() == 1)

        page.select_option('#line', 'co-btn-3bet')
        page.select_option('#position', 'CO')
        page.wait_for_function("() => document.body.dataset.profileId.startsWith('co-btn-3bet__') && !document.querySelector('#new-question').disabled", timeout=15000)
        flops = set()
        for _ in range(4):
            new_question(page)
            flops.add(page.evaluate("() => document.body.dataset.profileId"))
            check('固定位置后玩家始终在 CO', page.evaluate("() => document.body.dataset.hero") == 'CO')
        check('同一条线内翻牌会变', len(flops) > 1, str(flops))

        # 翻牌后由不在位一方先行动：你在位时，行动线里必须先有对手的过牌。
        page.select_option('#line', 'co-bb-srp')
        page.select_option('#position', 'CO')
        page.wait_for_function("() => document.body.dataset.hero === 'CO' && document.body.dataset.profileId.startsWith('co-bb-srp__') && !document.querySelector('#new-question').disabled", timeout=15000)
        page.locator('#actions button').first.wait_for(timeout=15000)
        last_box = page.locator('#action-strip .ln-box:not(.current)').last
        check('你在位时行动线先有对手过牌', last_box.locator('.ln-act.on').inner_text() == 'Check' and last_box.locator('.ln-seat').inner_text() == 'BB',
              last_box.inner_text().replace('\n', ' '))
        page.select_option('#position', 'BB')
        page.wait_for_function("() => document.body.dataset.hero === 'BB' && !document.querySelector('#new-question').disabled", timeout=15000)
        page.locator('#actions button').first.wait_for(timeout=15000)
        taken = page.locator('#action-strip .ln-box:not(.current) .ln-act.on').all_inner_texts()
        check('你不在位时由你先行动', 'Check' not in taken, str(taken))

        page.select_option('#line', 'any')
        page.select_option('#position', 'BB')
        for _ in range(3):
            new_question(page)
            check('固定 BB 后玩家始终在 BB', page.evaluate("() => document.body.dataset.hero") == 'BB')

        # 打完若干手，看结束提示是否都对得上：弃牌、摊牌、后续街未收录。
        # 同一手进入下一个决策：上一决策的解要清掉，回到干净的「轮到你」状态；问 AI 仍能问上一决策。
        page.select_option('#line', 'co-bb-srp')
        page.select_option('#position', 'BB')
        seen_next = False
        for _ in range(5):
            page.wait_for_function("() => document.body.dataset.hero === 'BB' && !document.querySelector('#new-question').disabled && document.querySelector('#actions button:not([disabled])')", timeout=15000)
            # 作答前按钮上只有动作名（数字键提示已隐藏），第一个按钮是「过牌」才用
            if page.locator('#actions button:not([disabled])').first.inner_text().strip().startswith('过牌'):
                page.locator('#actions button:not([disabled])').first.click()
                page.locator('#continue-button').wait_for(state='visible', timeout=5000)
                page.click('#continue-button')
                page.wait_for_function("() => document.querySelector('#feedback-content').hidden || !document.querySelector('#hand-end').hidden", timeout=5000)
                if not page.locator('#hand-end').is_visible() and page.locator('#feedback-content').is_hidden():
                    seen_next = True
                    check('进入下一决策时上一决策的解已清掉', page.locator('#result-badge').is_hidden() and '轮到你行动' in page.locator('#prompt').inner_text())
                    check('清掉之后仍能问上一决策', page.locator('#ask-button').is_visible())
                    page.click('#ask-button')
                    page.locator('#ask-dialog').wait_for(state='visible', timeout=5000)
                    check('问 AI 问的是上一决策', '【我的选择】过牌' in page.input_value('#ask-text'), page.input_value('#ask-text')[:200])
                    page.click('#close-ask')
                break
            page.click('#new-question')
        check('至少遇到一次同手进入下一决策', seen_next)
        page.select_option('#line', 'any')
        page.select_option('#position', 'any')
        # 换题加载期间点旧题的按钮：必须被忽略，不能把旧题的动作带到新题上。
        stale = page.evaluate("""() => { const b = document.querySelector('#actions button'); window.__stale = b; return !!b; }""")
        page.click('#new-question')
        page.evaluate("() => window.__stale && window.__stale.click()")
        page.wait_for_function("() => !document.querySelector('#new-question').disabled && document.querySelector('#actions button:not([disabled])')", timeout=15000)
        check('加载新题期间的旧作答被忽略', not page.locator('#hand-end').is_visible() and '轮到你行动' in page.locator('#prompt').inner_text(),
              page.locator('#prompt').inner_text() + ' / ' + page.locator('#hand-end-text').inner_text())

        endings = []
        bad_banner = []
        for _ in range(20):
            page.locator('#actions button:not([disabled])').first.wait_for(timeout=15000)
            aggressive = page.locator('#actions button:not([disabled])').filter(has_text='下注')
            (aggressive.first if aggressive.count() else page.locator('#actions button:not([disabled])').first).click()
            page.locator('#continue-button').wait_for(state='visible', timeout=5000)
            page.click('#continue-button')
            # 两种结果都算正常：本手结束（出现结束提示）或继续到下一个决策。
            try:
                page.wait_for_function("() => !document.querySelector('#hand-end').hidden || document.querySelector('#actions button:not([disabled])')", timeout=4000)
            except Exception:
                endings.append('(4 秒内既没有结束提示也没有下一个决策)')
                page.wait_for_function("() => !document.querySelector('#new-question').disabled && document.querySelector('#actions button:not([disabled])')", timeout=15000)
                continue
            if page.locator('#hand-end').is_visible():
                # 结束提示在按钮区下方可见，并带「下一题」按钮：点了立刻换题。
                banner = page.locator('#hand-end-text').inner_text()
                endings.append(banner)
                if not page.locator('#next-question').is_visible():
                    bad_banner.append(banner)
                page.click('#next-question')
            page.wait_for_function("() => !document.querySelector('#new-question').disabled && document.querySelector('#actions button:not([disabled])')", timeout=15000)
            if page.locator('#hand-end').is_visible():
                bad_banner.append('换题后结束提示没有收起')
        allowed = ('', '你之前选了 GTO 里 0% 的动作，求解器在这条线上没有给这手牌策略，本手结束', '这条线路没有当前手牌的有效策略', '对手弃牌，本手结束', '摊牌，本手结束', '这条行动线出现概率很低，后续街未收录')
        bad = [e for e in endings if e not in allowed and not re.fullmatch(r'题库这条线的(转牌|河牌)只收录了 .+，(正好|都)在你手里，发不出\1，本手结束', e)]
        check('结束提示显示在按钮区并可立即进入下一题', not bad_banner, str(bad_banner))
        check('结束提示都是预期文案', not bad, str(bad))
        # 20 手里对手行动后结束的牌局（弃牌、摊牌、后续街未收录）至少要有一手。
        # 弃牌和摊牌取决于随机发牌，不强求每轮都出现。
        check('至少有一手是对手行动后结束的', any(e.startswith(('对手弃牌', '摊牌', '这条行动线')) for e in endings), str(endings))
        print('结束提示分布：', {e: endings.count(e) for e in sorted(set(endings))})

        # ---- 导入我的手牌：粘贴牌谱、复盘、练这手、手动录入 ----
        page.click('#import-button')
        page.locator('#import-dialog').wait_for(state='visible', timeout=5000)
        page.fill('#import-text', open('tests/fixtures/hands.txt', encoding='utf-8').read())
        page.click('#import-parse')
        page.locator('#import-results .import-row').first.wait_for(timeout=5000)
        rows = page.locator('#import-results .import-row').count()
        matched = page.locator('#import-results .import-row:not(.off)').count()
        check('粘贴牌谱：5 手都解析出来，至少 2 手在题库内', rows == 5 and matched >= 2, f'{rows} 行，匹配 {matched}')
        reasons = page.locator('#import-results .import-row.off .import-reason').all_inner_texts()
        check('未收录的手牌给出原因', any('KdJdTd' in r for r in reasons) and '多人底池' in reasons, str(reasons))
        page.locator('#import-results [data-review="0"]').click()
        page.locator('#review').wait_for(state='visible', timeout=10000)
        items = page.locator('#review .review-item').count()
        summary = page.locator('#review-summary').inner_text()
        check('复盘：三个决策都列出来', items == 3 and '共 3 个决策' in summary and '你在 CO，对手 BB' in summary, f'{items} 项 / {summary}')
        first_actual = page.locator('#review .review-item .review-actual').first.inner_text()
        check('复盘：你的动作和题库里最接近的尺度', '下注 2 BB' in first_actual and '下注 33%' in first_actual, first_actual)
        check('复盘时牌桌隐藏', not page.locator('#training').is_visible())
        page.locator('#review-items [data-ask="0"]').click()
        page.locator('#ask-dialog').wait_for(state='visible', timeout=5000)
        review_prompt = page.input_value('#ask-text')
        check('复盘里也能问 AI，带上实际动作', '【我的选择】下注 2 BB' in review_prompt and '【行动】BB 过牌' in review_prompt, review_prompt[:160])
        page.click('#close-ask')
        page.click('#review-practice')
        page.wait_for_function("() => document.querySelector('#training').offsetParent !== null && document.querySelector('#actions button:not([disabled])')", timeout=15000)
        hand = page.evaluate("() => document.body.dataset.hand")
        last_taken = page.locator('#action-strip .ln-box:not(.current) .ln-act.on').all_inner_texts()
        check('练这手：从导入的那手牌开始，对手先过牌', hand == '3h3d' and last_taken[-1] == 'Check' and page.locator('#practice-chip').is_visible(), f'{hand} / {last_taken}')
        page.click('#import-button')
        page.click('#tab-manual')
        page.select_option('#manual-line', 'co-bb-srp')
        page.select_option('#manual-seat', 'BB')
        page.select_option('#manual-c1', 'Qd')
        page.select_option('#manual-c2', 'Jc')
        page.select_option('#manual-f1', 'As')
        page.select_option('#manual-f2', '7d')
        page.select_option('#manual-f3', '2c')
        page.select_option('#manual-rows .row-street', '0')
        page.select_option('#manual-rows .row-who', 'hero')
        page.select_option('#manual-rows .row-type', 'bet')
        page.fill('#manual-rows .row-amount', '2.15')
        page.click('#manual-review')
        page.locator('#review').wait_for(state='visible', timeout=10000)
        check('手动录入：复盘出 1 个决策', page.locator('#review .review-item').count() == 1 and '你在 BB，对手 CO' in page.locator('#review-summary').inner_text(),
              page.locator('#review-summary').inner_text())
        page.click('#review-close')
        check('返回练习后牌桌恢复', page.locator('#training').is_visible() and not page.locator('#review').is_visible())

        page.set_viewport_size({'width': 390, 'height': 844})
        page.wait_for_timeout(300)
        overflow = page.evaluate("() => document.documentElement.scrollWidth - window.innerWidth")
        check('手机宽度下没有横向溢出', overflow <= 1, f'溢出 {overflow}px')

        # 很窄的窗口（约 300 像素）：格子不能比标签窄，矩阵在面板内横向滚动。
        page.set_viewport_size({'width': 300, 'height': 485})
        page.wait_for_timeout(300)
        narrow = page.evaluate("""() => ({
            right: Math.max(...[...document.querySelectorAll('#actions button')].map(b => b.getBoundingClientRect().right)),
            viewport: window.innerWidth, pageOverflow: document.documentElement.scrollWidth - window.innerWidth })""")
        check('窄窗口下按钮不超出屏幕、页面不横向溢出', narrow['pageOverflow'] <= 1 and narrow['right'] <= narrow['viewport'] + 1, str(narrow))
        check('全程没有控制台报错', not errors, '; '.join(errors[:3]))
        page.close()

        browser.close()
finally:
    server.terminate()

print(f'{sum(results)}/{len(results)} 通过')
sys.exit(0 if all(results) else 1)
