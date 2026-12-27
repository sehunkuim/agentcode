const key = 'agentcode.sshHostOrder';
const selector = 'button[data-host]:not([data-host="Local"])';
const hint = '드래그 또는 Alt+↑/↓로 서버 순서 변경';

function readOrder() {
	try {
		const saved = JSON.parse(localStorage.getItem(key));
		if (Array.isArray(saved)) return [...new Set(saved.filter(name => typeof name === 'string' && name !== 'Local'))];
	} catch { /* A corrupt preference should not hide any servers. */ }
	return [];
}

export function installSshOrder(list) {
	const buttons = () => [...list.querySelectorAll(selector)];
	let order = readOrder(), drag, frame, suppressClick = false;

	function apply() {
		const rows = buttons();
		const byName = new Map(rows.map(row => [row.dataset.host, row]));
		const names = new Set([...order, ...byName.keys()]);
		// Only move SSH buttons. The add button and Local stay at the top.
		let next = null;
		const focused = document.activeElement;
		for (const name of [...names].reverse()) {
			const row = byName.get(name);
			if (!row) continue;
			if (!row.hasAttribute('aria-keyshortcuts')) {
				row.setAttribute('aria-keyshortcuts', 'Alt+ArrowUp Alt+ArrowDown');
				row.title += '\n' + hint;
				if (row.dataset.baseTitle) row.dataset.baseTitle += '\n' + hint;
			}
			if (row.nextElementSibling !== next) list.insertBefore(row, next);
			next = row;
		}
		if (list.contains(focused) && document.activeElement !== focused) focused.focus({preventScroll: true});
	}

	function move(row, to) {
		const names = buttons().map(button => button.dataset.host);
		const from = names.indexOf(row.dataset.host);
		if (from < 0 || from === to || to < 0 || to >= names.length) return;
		// Keep slots for temporarily hidden aliases. New aliases follow the saved order.
		const all = new Set([...order, ...names]);
		const visible = new Set(names);
		names.splice(to, 0, ...names.splice(from, 1));
		let index = 0;
		order = [...all].map(name => visible.has(name) ? names[index++] : name);
		try { localStorage.setItem(key, JSON.stringify(order)); } catch { /* Keep this window usable. */ }
		apply();
		row.focus({preventScroll: true});
		row.scrollIntoView({block: 'nearest'});
	}

	function cancel() {
		if (!drag) return;
		cancelAnimationFrame(frame);
		const {row, marker, id} = drag;
		drag = null;
		row.classList.remove('sshDragging');
		marker?.removeAttribute('data-ssh-drop');
		if (row.hasPointerCapture(id)) row.releasePointerCapture(id);
	}

	function preview() {
		const {x, y, rows, from} = drag;
		const rect = list.getBoundingClientRect();
		drag.marker?.removeAttribute('data-ssh-drop');
		drag.to = from;
		if (x < rect.left || x > rect.right || y < rect.top || y > rect.bottom) return;
		const edge = Math.min(28, rect.height / 4);
		const scroll = y < rect.top + edge ? -6 : y > rect.bottom - edge ? 6 : 0;
		if (scroll && (scroll < 0 ? list.scrollTop > 0 : list.scrollTop + list.clientHeight < list.scrollHeight)) {
			list.scrollTop += scroll;
			frame = requestAnimationFrame(preview);
		}
		// A drop on the centre of a neighbour moves past it in either direction.
		let to = 0;
		for (let i = 0; i < rows.length; i++) {
			if (i === from) continue;
			const bounds = rows[i].getBoundingClientRect();
			if (y < bounds.top + bounds.height / 2 + (i < from ? 1 : -1)) break;
			to++;
		}
		if (to === from) return;
		drag.to = to;
		drag.marker = rows[to];
		drag.marker.dataset.sshDrop = to < from ? 'before' : 'after';
	}

	list.addEventListener('pointerdown', event => {
		if (event.button !== 0 || !event.isPrimary) return;
		suppressClick = false;
		const row = event.target.closest(selector);
		if (!row) return;
		const rows = buttons();
		if (rows.length < 2) return;
		row.setPointerCapture(event.pointerId);
		drag = {row, rows, from: rows.indexOf(row), id: event.pointerId, x: event.clientX, y: event.clientY};
	});
	list.addEventListener('pointermove', event => {
		if (!drag || event.pointerId !== drag.id) return;
		if (!suppressClick && Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 5) return;
		suppressClick = true;
		drag.row.classList.add('sshDragging');
		drag.x = event.clientX;
		drag.y = event.clientY;
		cancelAnimationFrame(frame);
		preview();
	});
	list.addEventListener('pointerup', event => {
		if (!drag || event.pointerId !== drag.id) return;
		const {row, to} = drag;
		cancel();
		if (suppressClick) move(row, to);
	});
	list.addEventListener('click', event => {
		if (!suppressClick || !event.detail) return;
		event.preventDefault();
		event.stopImmediatePropagation();
	}, true);
	for (const name of ['pointercancel', 'lostpointercapture']) list.addEventListener(name, event => {
		if (event.pointerId === drag?.id) cancel();
	});
	window.addEventListener('blur', cancel);
	list.addEventListener('keydown', event => {
		if (drag && event.key === 'Escape') {
			event.preventDefault();
			event.stopPropagation();
			suppressClick = true;
			cancel();
			return;
		}
		const row = event.target.closest(selector);
		if (!row || !event.altKey || event.ctrlKey || event.metaKey || event.shiftKey ||
			!['ArrowUp', 'ArrowDown'].includes(event.key)) return;
		event.preventDefault();
		event.stopPropagation();
		cancel();
		move(row, buttons().indexOf(row) + (event.key === 'ArrowUp' ? -1 : 1));
	});
	window.addEventListener('storage', event => {
		if (event.key !== key && event.key !== null) return;
		cancel();
		order = readOrder();
		apply();
	});
	// renderTargets replaces all children when hosts or workspaces change.
	new MutationObserver(() => { cancel(); apply(); }).observe(list, {childList: true});
	apply();
}
