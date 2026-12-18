import asyncio, os
from playwright.async_api import async_playwright
BASE='http://127.0.0.1:8787/'; SHOTS=os.path.join(os.path.dirname(os.path.abspath(__file__)), 'shots') + '/'
os.makedirs(SHOTS, exist_ok=True)
async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path=os.environ.get('CHROME', '/usr/bin/google-chrome'), args=['--autoplay-policy=no-user-gesture-required'])
        ctx = await b.new_context(viewport={'width':1280,'height':720}, bypass_csp=True)
        pg = await ctx.new_page(); errs=[]
        pg.on('pageerror', lambda e: errs.append(str(e)))
        await pg.goto(BASE); await pg.wait_for_selector('text=Código da casa')
        # só teclado: dígitos + setas até "Entrar" + Enter
        for d in '246810': await pg.keyboard.press(d)
        for k in ['ArrowDown','ArrowDown','ArrowDown','ArrowRight','ArrowRight']: await pg.keyboard.press(k)
        print('foco no código:', await pg.evaluate('document.activeElement.textContent'))
        await pg.keyboard.press('Enter')
        await pg.wait_for_selector('text=Bem-vindo')
        await pg.keyboard.press('Enter')  # Novo perfil
        await pg.wait_for_selector('#pf-name'); await pg.keyboard.type('Vó'); 
        for i in range(12):
            await pg.keyboard.press('ArrowDown')
            if await pg.evaluate('document.activeElement.getAttribute("data-key")') == 'pf:save': break
        await pg.keyboard.press('Enter')
        await pg.wait_for_selector('.hero-title')
        # desce até o primeiro canal de "Ao vivo agora" e abre
        for i in range(8):
            await pg.keyboard.press('ArrowDown')
            if await pg.evaluate('!!document.activeElement.getAttribute("data-live")'): break
        name = await pg.evaluate('document.activeElement.querySelector(".label").textContent')
        print('foco no canal:', name)
        await pg.keyboard.press('Enter')
        await pg.wait_for_function('document.querySelector("#video").currentTime > 1', timeout=20000)
        await pg.keyboard.press('ArrowRight'); await pg.wait_for_selector('#pmenu:not([hidden])')
        print('opções foco:', await pg.evaluate('document.activeElement.textContent'))
        await pg.keyboard.press('Enter')
        await pg.keyboard.press('Escape'); await pg.keyboard.press('Escape')
        await pg.wait_for_selector('#player[hidden]', state='attached')
        await pg.wait_for_selector('text=Canais favoritos')
        await pg.wait_for_selector('text=Continuar assistindo')
        print('início com favoritos e continuar assistindo: ok; rota', await pg.evaluate('location.hash'))
        await pg.screenshot(path=SHOTS+'9-inicio-depois.png')
        m = await b.new_context(viewport={'width':390,'height':844}, bypass_csp=True, is_mobile=True, has_touch=True)
        mp = await m.new_page()
        await mp.goto(BASE); await mp.wait_for_selector('text=Código da casa')
        for d in '246810': await mp.click(f'[data-d="{d}"]')
        await mp.click('[data-d=ok]'); await mp.wait_for_selector('text=Bem-vindo')
        await mp.click('text=Novo perfil'); await mp.fill('#pf-name','Ana'); await mp.click('[data-act=save]')
        await mp.wait_for_selector('.hero-title'); await mp.click('[data-go="#/aovivo"] >> nth=0'); await mp.wait_for_selector('#lv-grid .card')
        await mp.screenshot(path=SHOTS+'10-celular.png')
        print('erros:', errs)
        await b.close()
asyncio.run(main())
