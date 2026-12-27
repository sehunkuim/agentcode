// Match both the normal service and the in-place upgrade service. No real prompts.
export const mockChat = /^ws:\/\/127\.0\.0\.1:(?:4[15]7[47]|418[0357])\//;

export async function prepareWorkbench(page) {
	// A fixture's aliases must not be replaced by another desktop window's
	// live OpenSSH config, even when testing legacy protocol responses.
	if (!process.argv.includes('--live-config')) await page.route('http://127.0.0.1:4187/hosts', r=>r.abort());
	if (process.argv.includes('--stage')) {
		for (const file of ['client.js','style.css']) {
			await page.route('**/' + file, route => route.fulfill({path: 'dist/switch/' + file}));
		}
		for (const file of ['workspace-switch.js','bots.js']) {
			await page.route('**/out/' + file, route => route.fulfill({path: file}));
		}
	}
	// A restored panel may trigger a second workspace trust prompt. Decline it
	// without dismissing unrelated dialogs or trusting a workspace for the user.
	const box = page.locator('body:not(:has(dialog[open])) .monaco-dialog-box:visible').filter({
		hasText: /trust the authors|terminal process requires executing code|작성자를 신뢰|터미널 프로세스/,
	}).first();
	await page.addLocatorHandler(box, async () => {
		const decline = box.locator('[role=button],button').filter({hasText:/don't trust the authors|신뢰하지 않|^Cancel$|^취소$/i}).first();
		if (await decline.isVisible()) await decline.click();
		else await page.keyboard.press('Escape');
	}, { noWaitAfter: true });
}

export async function activeWorkspace(page, host) {
	await page.waitForFunction(h => document.body.dataset.workspaceHost === h, host);
	const current = page.locator('iframe.workspaceFrame.front');
	return await current.count() ? (await current.elementHandle()).contentFrame() : page.mainFrame();
}
