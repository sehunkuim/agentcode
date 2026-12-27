import assert from 'node:assert/strict';
import fs from 'node:fs';
import {chromium} from 'playwright-core';

const browser = await chromium.launch({channel:'chrome'});
try {
	const page = await browser.newPage({viewport:{width:540,height:500}});
	page.setDefaultTimeout(3000);
	const script = fs.readFileSync(new URL('ssh-order.js', import.meta.url), 'utf8');
	const css = fs.readFileSync(new URL('style.css', import.meta.url), 'utf8');
	await page.route('**/*', route => route.fulfill({contentType:'text/html',body:`
		<style>${css}</style><nav id="targets"><div id="hostList"></div></nav>
		<script type="module">
			${script}
			window.clicks = 0;
			window.render = (names = ['a','b','c']) => {
				hostList.replaceChildren(document.createElement('button'));
				for (const name of ['Local',...names]) {
					const row = document.createElement('button');
					row.dataset.host = name;
					row.dataset.kind = name === 'Local' ? 'desktop' : 'server';
					row.innerHTML = '<svg></svg><span></span>';
					row.lastChild.textContent = name;
					row.onclick = () => clicks++;
					hostList.append(row);
				}
			};
			render();
			installSshOrder(hostList);
		</script>`}));
	await page.goto('http://test.invalid/');
	const row = name => page.locator('[data-host="' + name + '"]');
	const order = async expected => assert.deepEqual(await page.locator('#hostList button').evaluateAll(
		buttons => buttons.map(b => b.dataset.host || '+')), ['+','Local',...expected]);
	await row('a').dragTo(row('c'));
	await order(['b','c','a']);
	assert.equal(await page.evaluate(()=>clicks),0);
	await row('a').click();
	assert.equal(await page.evaluate(()=>clicks),1);
	await page.reload();
	await order(['b','c','a']);
	await page.evaluate(() => {
		const iframe = document.createElement('iframe');
		iframe.src = '/frame';
		document.body.append(iframe);
	});
	const other = page.frameLocator('iframe');
	await other.locator('#hostList [data-host=b]').waitFor();
	await row('a').press('Alt+ArrowUp');
	await order(['b','a','c']);
	assert.equal(await page.evaluate(()=>document.activeElement.dataset.host),'a');
	await other.locator('#hostList [data-host=b]+[data-host=a]').waitFor();
	await page.evaluate(() => render(['c','b','d']));
	await order(['b','c','d']);
	await row('d').dragTo(row('b'));
	await order(['d','b','c']);
	await page.evaluate(() => {targets.classList.add('compact');render(['c','d','b','a']);});
	await order(['d','a','b','c']);
	await row('d').press('Alt+ArrowUp');
	await row('c').press('Alt+ArrowDown');
	await order(['d','a','b','c']);
	await row('d').hover();
	await page.mouse.down();
	await row('c').hover();
	await page.locator('[data-ssh-drop=after]').waitFor();
	await page.keyboard.press('Escape');
	await page.mouse.up();
	await order(['d','a','b','c']);
	assert.equal(await page.evaluate(()=>clicks),0);
	await row('a').dragTo(row('d'));
	await order(['a','d','b','c']);
	assert.equal(await page.evaluate(()=>clicks),0);
	await page.evaluate(() => render(Array.from({length:30}, (_,i)=>String(i))));
	await row('0').hover();
	await page.mouse.down();
	await page.mouse.move(14,498,{steps:6});
	await page.waitForFunction(()=>hostList.scrollTop>70);
	await page.mouse.move(120,310);
	await page.mouse.up();
	assert.equal(await page.evaluate(()=>hostList.querySelector('[data-kind=server]').dataset.host),'0');
	assert.equal(await page.evaluate(()=>clicks),0);
	console.log('PASS SSH order, pinned rows, cancellation, keyboard, config refresh, hidden hosts, compact rail, reload and frame sync');
} finally {
	await browser.close();
}
