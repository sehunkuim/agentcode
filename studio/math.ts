import katex from 'katex';
import 'katex/dist/katex.css';

export function typeset(element: HTMLElement, text: string, displayMode: boolean) {
	if (text.length > 12000) return;
	try {
		katex.render(text, element, {
			displayMode,
			trust: false,
			maxSize: 15,
			maxExpand: 500,
			throwOnError: true,
			strict: 'ignore',
		});
	} catch {
		element.textContent = text;
		element.classList.add('mathFallback');
	}
}
