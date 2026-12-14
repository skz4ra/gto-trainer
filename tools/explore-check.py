import re
import subprocess, sys, time, urllib.request
from playwright.sync_api import sync_playwright
PORT=8193; URL=f'http://127.0.0.1:{PORT}/'
server = subprocess.Popen(['python3','-I','-m','http.server',str(PORT),'--bind','127.0.0.1','--directory','docs'], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
for _ in range(50):
    try: urllib.request.urlopen(URL, timeout=1); break
    except Exception: time.sleep(0.2)
problems=[]
def bad(m):
    problems.append(m); print('  ✗', m)
def ready(page, t=8000):
    try:
        page.wait_for_function("() => !document.querySelector('#new-question').disabled && document.querySelector('#actions button:not([disabled])')", timeout=t); return True
    except Exception:
        bad('等新题超时：' + page.locator('#flow-note').inner_text()); return False
try:
    with sync_playwright() as p:
        b=p.chromium.launch(headless=True, channel='chrome', args=['--enable-precise-memory-info'])
        page=b.new_page(viewport={'width':1200,'height':800})
        errors=[]
        page.on('console', lambda m: errors.append(m.text) if m.type=='error' else None)
        page.on('pageerror', lambda e: errors.append('pageerror: '+str(e)))
        page.goto(URL, wait_until='domcontentloaded'); ready(page)
        line_seats = page.evaluate("async () => { const m = await import('./library.js'); return Object.fromEntries(m.default.lines.map(l => [l.id, [l.oop, l.ip]])); }")

        print('1) 快速连换筛选 20 次')
        for i in range(20):
            line = list(line_seats)[i % len(line_seats)]
            page.select_option('#line', line); page.select_option('#position', line_seats[line][i % 2])
        if ready(page):
            s = page.evaluate("() => ({ id: document.body.dataset.profileId, hero: document.body.dataset.hero, line: document.querySelector('#line').value, pos: document.querySelector('#position').value, enabled: document.querySelectorAll('#actions button:not([disabled])').length, cont: !document.querySelector('#continue-button').hidden, badge: !document.querySelector('#result-badge').hidden })")
            if not s['id'].startswith(s['line'] + '__') or s['hero'] != s['pos'] or s['cont'] or s['badge'] or s['enabled'] < 1:
                bad('连换筛选后状态不一致：' + str(s))

        print('2) 各种窗口宽度')
        for w in [300, 360, 390, 430, 600, 768, 1024, 1440, 1920]:
            page.set_viewport_size({'width': w, 'height': 800}); page.wait_for_timeout(250)
            r = page.evaluate("""() => {
                const vw = window.innerWidth;
                const out = { overflow: document.documentElement.scrollWidth - vw };
                for (const sel of ['#actions button', '#continue-button', '#new-question', '#table-ring', '#action-strip']) {
                    const e = document.querySelector(sel); if (!e) continue;
                    const r = e.getBoundingClientRect();
                    if (r.right > vw + 1 || r.left < -1) out[sel] = Math.round(r.left) + '~' + Math.round(r.right);
                }
                out.stripScroll = document.querySelector('#action-strip').scrollWidth > document.querySelector('#action-strip').clientWidth;
                return out;
            }""")
            if r['overflow'] > 1 or any(k.startswith('#') for k in r):
                bad(f'{w}px：元素超出屏幕 {r}')

        print('3) 对话框在小屏上是否放得下、能不能滚')
        page.set_viewport_size({'width': 360, 'height': 700}); page.wait_for_timeout(200)
        for dialog, opener in [('#import-dialog', '#import-button'), ('#ask-dialog', None)]:
            if opener: page.click(opener)
            else:
                page.locator('#actions button:not([disabled])').first.click(); page.click('#ask-button')
            page.locator(dialog).wait_for(state='visible', timeout=5000)
            r = page.evaluate("""(sel) => { const d = document.querySelector(sel).getBoundingClientRect(); const el = document.querySelector(sel); return { left: Math.round(d.left), right: Math.round(d.right), vw: window.innerWidth, scrollable: el.scrollHeight > el.clientHeight, copy: !!el.querySelector('button.primary') }; }""", dialog)
            if r['left'] < -1 or r['right'] > r['vw'] + 1 or not r['copy']:
                bad(f'{dialog} 在 360px 下放不下：{r}')
            page.evaluate("(sel) => document.querySelector(sel).close()", dialog)
            if not opener: page.click('#continue-button'); ready(page)
        page.set_viewport_size({'width': 1200, 'height': 800})

        print('4) 导入手牌：解析 → 复盘 → 全部练一遍 → 退出')
        page.click('#import-button')
        page.fill('#import-text', open('tests/fixtures/hands.txt', encoding='utf-8').read())
        page.click('#import-parse')
        rows = page.locator('#import-results .import-row').count(); matched = page.locator('#import-results .import-row:not(.off)').count()
        if rows != 5 or matched < 2: bad(f'解析结果 {rows} 行、{matched} 手匹配')
        if matched >= 2:
            # 匹配到的手数和顺序随题库变化：标题形如「BTN · 3h 3d · 翻牌 Kh9h4s」，取出每手的手牌逐手核对。
            titles = page.evaluate("() => [...document.querySelectorAll('#import-results .import-row:not(.off) .import-title')].map(e => e.textContent)")
            hands = []
            for t in titles:
                m = re.search(r'·\s*([2-9TJQKA][cdhs])\s+([2-9TJQKA][cdhs])\s*·', t)
                hands.append(m.group(1) + m.group(2) if m else None)
            page.click('#import-practice-all')
            page.wait_for_function("() => document.querySelector('#training').offsetParent !== null && document.querySelector('#actions button:not([disabled])')", timeout=8000)
            for i, want in enumerate(hands):
                s = page.evaluate("() => ({ hand: document.body.dataset.hand, chip: document.querySelector('#practice-text').textContent, hidden: document.querySelector('#practice-chip').hidden, profile: document.body.dataset.profileId })")
                if s['hand'] != want or f'剩 {len(hands) - 1 - i} 手' not in s['chip'] or s['hidden']:
                    bad(f'全部练一遍第 {i + 1} 手不对：{s}，期望手牌 {want}')
                for _ in range(20):
                    page.locator('#actions button:not([disabled])').first.click(); page.click('#continue-button')
                    page.wait_for_function("() => !document.querySelector('#hand-end').hidden || document.querySelector('#actions button:not([disabled])')", timeout=5000)
                    if page.locator('#hand-end').is_visible(): break
                page.click('#next-question'); ready(page)
            if not page.locator('#practice-chip').is_hidden(): bad('练完队列后提示条没有收起')
        print('4b) 对话框打开时数字键和回车不生效')
        token = page.evaluate("() => Number(document.body.dataset.decisionToken)")
        page.click('#import-button'); page.keyboard.press('1'); page.keyboard.press('Enter'); page.wait_for_timeout(300)
        if page.evaluate("() => Number(document.body.dataset.decisionToken)") != token or page.locator('#result-badge').is_visible():
            bad('对话框打开时数字键仍然触发了作答')
        page.evaluate("() => document.querySelector('#import-dialog').close()")
        print('5) 手动录入：重复牌、缺牌、没收录的翻牌')
        page.click('#import-button'); page.click('#tab-manual')
        def manual(c1, c2, f1, f2, f3):
            page.select_option('#manual-c1', c1); page.select_option('#manual-c2', c2)
            page.select_option('#manual-f1', f1); page.select_option('#manual-f2', f2); page.select_option('#manual-f3', f3)
            page.click('#manual-review'); page.wait_for_timeout(200)
            return page.locator('#import-results').inner_text()
        for args, expect in [(('As','Kh','As','7d','2c'), '重复'), (('Qd','Jc','Kd','Jd','Td'), '没有三张同花的翻牌'), (('Qd','Jc','As','7d','2c'), '')]:
            text = manual(*args)
            if expect and expect not in text: bad(f'手动录入 {args} 应提示「{expect}」，实际：{text[:60]}')
            if not expect and text.strip(): bad(f'手动录入 {args} 不该报错：{text[:60]}')
            if not expect:
                page.locator('#review').wait_for(state='visible', timeout=5000); page.click('#review-close')
        page.evaluate("() => document.querySelector('#import-dialog').close()")

        print('6) 载入 10 个不同局面后的内存')
        cdp = page.context.new_cdp_session(page)
        def mb():
            cdp.send('HeapProfiler.collectGarbage'); page.wait_for_timeout(150)
            return page.evaluate("() => Math.round(performance.memory.usedJSHeapSize/1048576)")
        seen=set(); before=mb()
        for line in line_seats:
            for seat in line_seats[line]:
                page.select_option('#line', line); page.select_option('#position', seat)
                try:
                    page.wait_for_function("() => !document.querySelector('#new-question').disabled && document.querySelector('#actions button:not([disabled])')", timeout=5000)
                    seen.add(page.evaluate("() => document.body.dataset.profileId"))
                except Exception: pass
        print(f'   载入 {len(seen)} 个局面，JS 堆 {before}MB → {mb()}MB')
        if mb() > 200: bad(f'载入多个局面后内存 {mb()}MB 偏高')
        if errors: bad('控制台报错：' + '; '.join(sorted(set(errors))[:3]))
        print(f'{len(problems)} 个问题')
        b.close()
finally:
    server.terminate()
