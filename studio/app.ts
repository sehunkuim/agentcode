import { TunnelProtocol } from '../src/vs/platform/tunnel/common/tunnel.js';
import { IRemoteExplorerService } from '../src/vs/workbench/services/remote/common/remoteExplorerService.js';
import { TunnelCloseReason } from '../src/vs/workbench/services/remote/common/tunnelModel.js';
import { create, URI, commands } from '../src/vs/workbench/workbench.web.main.internal.js';
import { OpenFolderWorkspaceSupportContext } from '../src/vs/workbench/common/contextkeys.js';
import codex from './brand/codex.png';
import claude from './brand/claude.svg';
import agy from './brand/agy.svg';
import { CommandsRegistry } from '../src/vs/platform/commands/common/commands.js';
import { MenuId, MenuRegistry } from '../src/vs/platform/actions/common/actions.js';
import { ContextKeyExpr, IContextKeyService } from '../src/vs/platform/contextkey/common/contextkey.js';
import { Codicon } from '../src/vs/base/common/codicons.js';
import { ICodeEditorService } from '../src/vs/editor/browser/services/codeEditorService.js';
import { getCodeEditor } from '../src/vs/editor/browser/editorBrowser.js';
import { IEditorService } from '../src/vs/workbench/services/editor/common/editorService.js';
import { IWorkingCopyService } from '../src/vs/workbench/services/workingCopy/common/workingCopyService.js';
import { ITerminalService } from '../src/vs/workbench/contrib/terminal/browser/terminal.js';
import { IViewsService } from '../src/vs/workbench/services/views/common/viewsService.js';
import { TERMINAL_VIEW_ID } from '../src/vs/workbench/contrib/terminal/common/terminal.js';
import { IWorkbenchThemeService } from '../src/vs/workbench/services/themes/common/workbenchThemeService.js';
import { IConfigurationService } from '../src/vs/platform/configuration/common/configuration.js';
import { IFileService } from '../src/vs/platform/files/common/files.js';
import { ITextFileService, type ITextFileEditorModel } from '../src/vs/workbench/services/textfile/common/textfiles.js';
import { renderMarkdown } from '../src/vs/base/browser/markdownRenderer.js';
import { MarkdownString } from '../src/vs/base/common/htmlContent.js';
import { ILanguageService } from '../src/vs/editor/common/languages/language.js';
import { TokenizationRegistry } from '../src/vs/editor/common/languages.js';
import { TokenMetadata } from '../src/vs/editor/common/encodedTokenAttributes.js';
import type { ICodeEditor } from '../src/vs/editor/browser/editorBrowser.js';
import { Range } from '../src/vs/editor/common/core/range.js';
import { DisposableStore } from '../src/vs/base/common/lifecycle.js';
import type { IModelDeltaDecoration } from '../src/vs/editor/common/model.js';

type ReviewFile = { resource: URI; patch: string };
let pendingPatches = new Map<string, string>();
const trackedEditors = new Map<ICodeEditor, { dispose(): void; draw(): void }>();
let tracking = false;

function decorateEditor(editor: ICodeEditor) {
	if (trackedEditors.has(editor)) return;
	const store = new DisposableStore();
	const decorations = editor.createDecorationsCollection();
	let zones: string[] = [];
	let lastPatch: string | undefined;
	let lastVersion: number | undefined;
	let lastUri: string | undefined;
	function draw() {
		const model = editor.getModel();
		const resource = model?.uri.toString();
		const patch = resource ? pendingPatches.get(resource) : undefined;
		if (!lastPatch && !patch) return;
		if (lastPatch === patch && lastUri === resource && lastVersion === model?.getVersionId()) return;
		lastPatch = patch;
		lastUri = resource;
		lastVersion = model?.getVersionId();
		if (!model) {
			zones = [];
			return;
		}
		const marks: IModelDeltaDecoration[] = [];
		const deleted: { position: number; rows: string[] }[] = [];
		if (patch) {
			let line = 1;
			let block: string[] = [];
			let position = 0;
			for (const text of patch.split('\n').slice(0, 1200)) {
				const hunk = text.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/);
				if (hunk) {
					line = Number(hunk[1]) + (hunk[2] === '0' ? 1 : 0);
					block = [];
					continue;
				}
				if (text.startsWith('-')) {
					if (!block.length) {
						position = Math.max(0, line - 1);
						deleted.push({ position, rows: block });
					}
					block.push(text.slice(1));
					continue;
				}
				block = [];
				if (
					text.startsWith('+') &&
					line > 0 &&
					line <= model.getLineCount() &&
					model.getLineContent(line) === text.slice(1)
				) {
					marks.push({
						range: new Range(line, 1, line, 1),
						options: {
							isWholeLine: true,
							className: 'studioInserted',
							linesDecorationsClassName: 'studioAddedGutter',
						},
					});
				}
				if (text.startsWith('+') || text.startsWith(' ')) line++;
			}
		}
		decorations.set(marks);
		if (zones.length || deleted.length)
			editor.changeViewZones((accessor) => {
				for (const id of zones) accessor.removeZone(id);
				zones = [];
				for (const { position, rows } of deleted.slice(0, 80)) {
					const node = document.createElement('div');
					node.className = 'studioRemoved';
					const visible =
						rows.length > 15
							? [...rows.slice(0, 14), '… ' + (rows.length - 14) + ' more deleted lines']
							: rows;
					node.textContent = visible.join('\n');
					editor.applyFontInfo(node);
					zones.push(
						accessor.addZone({
							afterLineNumber: Math.min(model.getLineCount(), position),
							heightInLines: visible.length,
							domNode: node,
							suppressMouseDown: true,
						}),
					);
				}
			});
	}
	let timer: ReturnType<typeof setTimeout> | undefined;
	store.add(
		editor.onDidChangeModel(() => {
			zones = [];
			lastUri = undefined;
			draw();
		}),
	);
	store.add(
		editor.onDidChangeModelContent(() => {
			if (!lastPatch) return;
			clearTimeout(timer);
			timer = setTimeout(draw, 180);
		}),
	);
	trackedEditors.set(editor, {
		draw,
		dispose() {
			clearTimeout(timer);
			store.dispose();
		},
	});
	draw();
}

// Route chat links through the same model used by the built-in Ports panel.
CommandsRegistry.registerCommand('studio.forwardPort', async (accessor, port: number, protocol: string) => {
	const explorer = accessor.get(IRemoteExplorerService);
	const result = await explorer.forward({ remote: { host: '127.0.0.1', port }, elevateIfNeeded: false },
		{ label: undefined, elevateIfNeeded: false, onAutoForward: undefined, requireLocalPort: false, protocol: protocol === 'https' ? TunnelProtocol.Https : TunnelProtocol.Http });
	if (typeof result === 'string') { throw new Error(result); }
	if (!result) { throw new Error('SSH 포트를 전달할 수 없습니다. Ports에서 연결을 확인하세요.'); }
});
CommandsRegistry.registerCommand('studio.closedPort', (accessor, host: string, port: number) =>
	accessor.get(IRemoteExplorerService).close({ host, port }, TunnelCloseReason.Other));

CommandsRegistry.registerCommand('studio.trackChanges', (accessor, files: ReviewFile[]) => {
	pendingPatches = new Map(files.filter((f) => f.patch).map((f) => [f.resource.toString(), f.patch]));
	const service = accessor.get(ICodeEditorService);
	if (!tracking) {
		tracking = true;
		service.onCodeEditorAdd(decorateEditor);
		service.onCodeEditorRemove((editor) => {
			trackedEditors.get(editor)?.dispose();
			trackedEditors.delete(editor);
		});
		for (const editor of service.listCodeEditors()) decorateEditor(editor);
	}
	for (const editor of trackedEditors.values()) editor.draw();
});

function snippetLanguage(languages: ILanguageService, name: string, file: string, first: string) {
	return (name && (languages.getLanguageIdByLanguageName(name) ||
		(languages.isRegisteredLanguageId(name) ? name : null))) ||
		languages.guessLanguageIdByFilepathOrFirstLine(URI.file(file), first);
}

CommandsRegistry.registerCommand('studio.openSnippet', async (accessor, value: string, name: string, file: string) => {
	const languages = accessor.get(ILanguageService);
	const editor = accessor.get(IEditorService);
	const languageId = snippetLanguage(languages, name, file, value.split('\n', 1)[0]) || 'plaintext';
	const pane = await editor.openEditor({
		resource: undefined, forceUntitled: true, contents: value, languageId,
		options: { pinned: true }
	});
	if (!pane) { throw new Error('코드 편집기를 열 수 없습니다.'); }
	return languageId;
});

CommandsRegistry.registerCommand('studio.diffTokens', async (accessor, file: string, lines: string[], name = '') => {
	const languages = accessor.get(ILanguageService);
	const id = snippetLanguage(languages, name, file, lines[0]);
	if (!id) return [];
	languages.requestRichLanguageFeatures(id);
	const support = await TokenizationRegistry.getOrCreate(id);
	if (!support) return [];
	const colors = TokenizationRegistry.getColorMap();
	let state = support.getInitialState();
	return lines.map((line) => {
		const tokens: { from: number; color?: string; style: number }[] = [];
		if (line.length > 4000) return tokens;
		const result = support.tokenizeEncoded(line, true, state);
		state = result.endState;
		for (let i = 0; i < result.tokens.length; i += 2) {
			const metadata = result.tokens[i + 1];
			tokens.push({
				from: result.tokens[i],
				color: colors?.[TokenMetadata.getForeground(metadata)]?.toString(),
				style: TokenMetadata.getFontStyle(metadata),
			});
		}
		return tokens;
	});
});

CommandsRegistry.registerCommand(
	'studio.openSource',
	async (accessor, resource: URI, line: number, column: number, end?: number) => {
		if (!['studio','vscode-remote','revision'].includes(resource.scheme)) return;
		const editor = accessor.get(IEditorService);
		await accessor.get(IFileService).activateProvider(resource.scheme);
		await editor.openEditor({
			resource,
			forceFile: true,
			options: {
				pinned: true,
				// Monaco clamps the final column to the model's real line length.
				selection: line ? (end && end >= line
					? { startLineNumber: line, startColumn: 1, endLineNumber: end, endColumn: 100000000 }
					: { startLineNumber: line, startColumn: column || 1 }) : undefined,
			},
		});
	},
);
CommandsRegistry.registerCommand('studio.activeContext', (accessor) => {
	const editor =
		getCodeEditor(accessor.get(IEditorService).activeTextEditorControl) ??
		accessor.get(ICodeEditorService).getActiveCodeEditor();
	const model = editor?.getModel();
	const range = editor?.getSelection();
	if (!model || !['studio','vscode-remote'].includes(model.uri.scheme)) {
		return undefined;
	}
	return {
		path: model.uri.path,
		start: range?.startLineNumber,
		end: range?.endLineNumber,
		selection: range && !range.isEmpty() ? model.getValueInRange(range).slice(0, 16000) : '',
	};
});
CommandsRegistry.registerCommand(
	'studio.restoreEdit',
	async (accessor, resource: URI, before: string, after: string) => {
		const pane = await accessor.get(IEditorService).openEditor({ resource, options: { pinned: true } });
		const editor = getCodeEditor(pane?.getControl());
		const model = editor?.getModel();
		if (
			!editor ||
			!model ||
			!['studio','vscode-remote'].includes(model.uri.scheme) ||
			model.uri.toString() !== resource.toString() ||
			model.getValue().replaceAll('\r\n', '\n') !== after.replaceAll('\r\n', '\n')
		) {
			return false;
		}
		editor.pushUndoStop();
		const result = editor.executeEdits('studio.restoreEdit', [
			{ range: model.getFullModelRange(), text: before },
		]);
		editor.pushUndoStop();
		return result;
	},
);

function formatReply(text: string, actionHandler: (link: string) => void, images: string[] = []) {
	return renderMarkdown(new MarkdownString(text), {
		fillInIncompleteTokens: true,
		markedOptions: { gfm: true },
		codeBlockRendererSync: (language, value, raw) => {
			const pre = document.createElement('pre');
			const code = document.createElement('code');
			const label = raw?.match(/^\s*(?:\x60{3,}|~{3,})[ \t]*([a-zA-Z0-9_#+.-]+)/)?.[1] || language;
			pre.dataset.language = (label || '').slice(0, 48);
			code.textContent = value;
			pre.append(code);
			return pre;
		},
		transformUri: (href, kind) => {
			if (kind !== 'image') {
				// Keep local paths through VS Code's Markdown sanitizer without
				// enabling arbitrary protocols or resolving paths against the UI.
				if (!href || href.startsWith('#') || href.startsWith('//')) return href;
				if (/^[a-zA-Z]:[\\/]/.test(href)) return 'file:///' + href.replaceAll('\\', '/');
				if (/^[a-z][\w+.-]*:/i.test(href) && !/^[\w.-]+:\d+(?::\d+)?$/.test(href)) return href;
				return (href.startsWith('/') ? 'file://' : 'file://./') + href;
			}
			images.push(href);
			return 'data:image/gif;base64,R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs=';
		},
		actionHandler,
	});
}

async function bindStudioChat(toggle: (open?: boolean) => void, chooseFolder: () => void, ssh: (action: string, host?: string) => unknown, virtual: boolean) {
	CommandsRegistry.registerCommand('studio.ssh', (_, action: string, host?: string) => ssh(action, host));
	CommandsRegistry.registerCommand('studio.hasUnsaved', accessor => accessor.get(IWorkingCopyService).hasDirty);
	CommandsRegistry.registerCommand('studio.openConfig', async (accessor, resource: URI) => {
		const editor = accessor.get(IEditorService);
		const exists = await accessor.get(IFileService).exists(resource);
		await editor.openEditor({resource, forceUntitled: !exists, options: { pinned: true }});
	});
	CommandsRegistry.registerCommand('studio.toggleChat', () => toggle());
	const command = { id: 'studio.toggleChat', title: 'Toggle Agent Chat', icon: Codicon.commentDiscussion };
	MenuRegistry.appendMenuItem(MenuId.LayoutControlMenu, {
		group: 'navigation',
		order: 2,
		command,
		when: ContextKeyExpr.equals('studio.embedded', true),
	});
	MenuRegistry.appendMenuItem(MenuId.CommandPalette, { command });
	let openingShell = false;
	const createShell = async (startup = false) => {
		if (openingShell) return;
		openingShell = true;
		try { await commands.executeCommand('agentcode.ssh.terminal', startup ? 'startup' : undefined); }
		finally { openingShell = false; }
	};
	CommandsRegistry.registerCommand('studio.enableChat', (accessor) => {
		if (virtual) {
			// Clicking the panel tab bypasses the terminal command. The web
			// workbench only auto-creates a shell for native process backends.
			const views = accessor.get(IViewsService);
			const terminals = accessor.get(ITerminalService);
			CommandsRegistry.registerCommand('studio.startSshTerminal', () => {
				if (terminals.instances.length) return views.openView(TERMINAL_VIEW_ID, false);
				return createShell(true);
			});
			views.onDidChangeViewVisibility(({id, visible}) => {
				if (id !== TERMINAL_VIEW_ID || !visible) return;
				queueMicrotask(async () => {
					if (await ssh('foreground') && views.isViewVisible(id) && !terminals.instances.length) {
						createShell().catch(console.error);
					}
				});
			});
		}
		const themes = accessor.get(IWorkbenchThemeService);
		const config = accessor.get(IConfigurationService);
		const hasFolderTheme = () => {
			const setting = config.inspect('workbench.colorTheme');
			return !!(setting.workspaceValue || setting.workspaceFolderValue);
		};
		// SSH workbenches can be restored from already-running frames. Adopt the
		// foreground selection on return without rewriting workspace settings.
		CommandsRegistry.registerCommand('studio.followTheme', async (_, id: string) => {
			if (id && id !== themes.getColorTheme().id && !hasFolderTheme()) {
				await themes.setColorTheme(id, undefined);
			}
		});
		const applyTheme = () => {
			const theme = themes.getColorTheme();
			const root = document.documentElement;
			root.style.colorScheme = theme.type === 'light' || theme.type === 'hcLight' ? 'light' : 'dark';
			for (const name of ['foreground','descriptionForeground','focusBorder','contrastBorder','editor.background',
				'editor.foreground','sideBar.background','sideBar.foreground','sideBar.border','activityBar.background',
				'activityBar.foreground','activityBar.inactiveForeground','activityBar.activeBorder','panel.background',
				'panel.border','input.background','input.foreground','input.border','button.background','button.foreground',
				'button.hoverBackground','list.hoverBackground','list.activeSelectionBackground','list.activeSelectionForeground',
				'textLink.foreground','textCodeBlock.background','editorWidget.background','editorWidget.foreground',
				'editorWidget.border','widget.shadow','gitDecoration.addedResourceForeground','gitDecoration.deletedResourceForeground',
				'diffEditor.insertedLineBackground','diffEditor.removedLineBackground','editorWarning.foreground',
				'editorError.foreground','titleBar.activeBackground','titleBar.activeForeground',
				'input.placeholderForeground','textLink.activeForeground','list.inactiveSelectionBackground',
				'list.inactiveSelectionForeground','errorForeground','charts.blue','textPreformat.foreground',
				'textPreformat.background','disabledForeground','sideBarTitle.foreground','editorLineNumber.foreground']) {
				const key = '--studio-' + name.replaceAll('.', '-');
				const color = theme.getColor(name);
				if (color) root.style.setProperty(key, color.toString());
				else root.style.removeProperty(key);
			}
			const chatFont = config.getValue<string>('chat.fontFamily');
			const font = getComputedStyle(document.querySelector('.monaco-workbench') || root).fontFamily;
			root.style.setProperty('--studio-ui-font', font);
			root.style.setProperty('--studio-chat-font', chatFont && chatFont !== 'default' ? chatFont : font);
			root.style.setProperty('--studio-chat-size', (config.getValue<number>('chat.fontSize') || 13) + 'px');
			root.style.setProperty('--studio-editor-font-family', config.getValue<string>('editor.fontFamily') || 'Consolas, monospace');
			root.style.setProperty('--studio-editor-font-size', (config.getValue<number>('editor.fontSize') || 14) + 'px');
			window.dispatchEvent(new CustomEvent('studioTheme', { detail: { id: theme.id, folder: hasFolderTheme() } }));
		};
		applyTheme();
		themes.onDidColorThemeChange(applyTheme);
		config.onDidChangeConfiguration(e => {
			if (['chat.fontFamily','chat.fontSize','editor.fontFamily','editor.fontSize'].some(k => e.affectsConfiguration(k))) applyTheme();
		});
		accessor.get(IContextKeyService).createKey('studio.embedded', true).set(true);
		OpenFolderWorkspaceSupportContext.bindTo(accessor.get(IContextKeyService)).set(true);
		// Native saves bypass the virtual filesystem used by SSH.
		const files = accessor.get(ITextFileService).files;
		const previous = new Map<ITextFileEditorModel, string>();
		function remember(model: ITextFileEditorModel) {
			previous.delete(model);
			const text = model.textEditorModel;
			if (model.resource.scheme !== 'vscode-remote' || !text || text.getValueLength() > 120000) return;
			if (previous.size >= 50) previous.delete(previous.keys().next().value!);
			previous.set(model, text.getValue());
		}
		for (const model of files.models) remember(model);
		files.onDidResolve(({ model }) => { if (!model.isDirty()) remember(model); });
		files.onDidRevert(remember);
		files.onDidRemove(uri => {
			for (const model of previous.keys()) if (model.resource.toString() === uri.toString()) previous.delete(model);
		});
		files.onDidSave(({ model }) => {
			const before = previous.get(model);
			remember(model);
			const after = previous.get(model);
			if (before !== undefined && after !== undefined && before !== after) {
				window.dispatchEvent(new CustomEvent('studioSaved', { detail: { resource: model.resource, pair: [before, after] } }));
			}
		});
	});
	// On restored workspaces the shell starts before the built-in view commands
	// are registered. Wait for workbench readiness before overriding those actions.
	await commands.executeCommand('studio.enableChat');
	if (virtual) {
		// The web workbench normally presents a profile picker or an empty panel.
		// Open the SSH pseudoterminal directly, retaining native toggling for an existing terminal.
		CommandsRegistry.registerCommand('workbench.action.terminal.new', () => createShell());
		for (const id of ['workbench.action.terminal.toggleTerminal', 'workbench.action.terminal.focus']) {
			const original = CommandsRegistry.getCommand(id);
			if (original) CommandsRegistry.registerCommand(id, (accessor, ...args) =>
				accessor.get(ITerminalService).instances.length ? original.handler(accessor, ...args) : createShell());
		}
	}
	for (const id of ['workbench.action.files.openFolder', 'workbench.action.files.openFolderViaWorkspace']) {
		if (CommandsRegistry.getCommand(id)) CommandsRegistry.registerCommand(id, chooseFolder);
	}
	for (const id of ['workbench.action.chat.toggle', 'workbench.action.toggleAuxiliaryBar']) {
		if (CommandsRegistry.getCommand(id)) CommandsRegistry.registerCommand(id, () => toggle());
	}
	for (const id of [
		'workbench.action.chat.open',
		'workbench.action.focusAuxiliaryBar',
		'workbench.panel.chat.view.copilot.focus',
	]) {
		if (CommandsRegistry.getCommand(id)) CommandsRegistry.registerCommand(id, () => toggle(true));
	}
}
Object.assign(window, {
	create,
	URI,
	commands,
	formatReply,
	bindStudioChat,
	agentIcons: { codex, claude, agy },
});
