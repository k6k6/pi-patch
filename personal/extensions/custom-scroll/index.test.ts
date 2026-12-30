import {
	Container,
	getKeybindings,
	setKeybindings,
	Text,
	TuiAltScreen,
	TuiMainScreen,
	type TuiMouseEvent,
} from "@earendil-works/pi-tui";
import { beforeAll, describe, expect, test, vi } from "vitest";
import { AuthStorage } from "../../../packages/coding-agent/src/core/auth-storage.ts";
import { createEventBus } from "../../../packages/coding-agent/src/core/event-bus.ts";
import {
	createExtensionRuntime,
	loadExtensionFromFactory,
} from "../../../packages/coding-agent/src/core/extensions/loader.ts";
import { ExtensionRunner } from "../../../packages/coding-agent/src/core/extensions/runner.ts";
import type { ExtensionUIContext } from "../../../packages/coding-agent/src/core/extensions/types.ts";
import { KeybindingsManager } from "../../../packages/coding-agent/src/core/keybindings.ts";
import { SessionManager } from "../../../packages/coding-agent/src/core/session-manager.ts";
import { createChatViewport } from "../../../packages/coding-agent/src/modes/interactive/chat-viewport.ts";
import { InteractiveMode } from "../../../packages/coding-agent/src/modes/interactive/interactive-mode.ts";
import { initTheme } from "../../../packages/coding-agent/src/modes/interactive/theme/theme.ts";
import { createInMemoryModelRegistry } from "../../../packages/coding-agent/test/model-runtime-test-utils.ts";
import { VirtualTerminal } from "../../../packages/tui/test/virtual-terminal.ts";
import customScroll from "./index.ts";

async function createRunner(ui: ExtensionUIContext): Promise<ExtensionRunner> {
	const runtime = createExtensionRuntime();
	const extension = await loadExtensionFromFactory(customScroll, process.cwd(), createEventBus(), runtime);
	const runner = new ExtensionRunner(
		[extension],
		runtime,
		process.cwd(),
		SessionManager.inMemory(),
		await createInMemoryModelRegistry(AuthStorage.inMemory()),
	);
	runner.setUIContext(ui, "tui");
	return runner;
}

describe.each(["regular", "fullscreen"] as const)("ctx.ui.custom scrolling in %s mode", (mode) => {
	beforeAll(() => initTheme("dark"));

	test.each([
		{ overlay: false, fresh: false },
		{ overlay: true, fresh: false },
		{ overlay: false, fresh: true },
		{ overlay: true, fresh: true },
	])("scrolls and restores the editor (overlay=$overlay, fresh UI=$fresh)", async ({ overlay, fresh }) => {
		const previousKeybindings = getKeybindings();
		const keybindings = new KeybindingsManager({
			"tui.altScreen.halfPageUp": "ctrl+b",
			"tui.altScreen.halfPageDown": "ctrl+f",
		});
		setKeybindings(keybindings);
		const terminal = new VirtualTerminal(40, 12);
		const ui = mode === "fullscreen" ? new TuiAltScreen(terminal) : new TuiMainScreen(terminal);
		const originalInput = Reflect.get(ui, "handleViewportInput");
		const layoutNode = Symbol.for("@earendil-works/pi-tui/layout-node");
		const editor = Object.assign(new Text("EDITOR", 0, 0), {
			focused: false,
			getText: () => "draft",
			setText: vi.fn(),
		});
		const editorContainer = new Container();
		editorContainer.addChild(editor);
		const widgetContainerBelow = new Container();
		widgetContainerBelow.addChild(new Text("WIDGET", 0, 0));
		const footerContainer = new Container();
		footerContainer.addChild(new Text("FOOTER", 0, 0));
		const document = new Text(Array.from({ length: 80 }, (_, i) => `chat ${i}`).join("\n"), 0, 0);
		const viewport = createChatViewport({
			document,
			pendingMessages: new Container(),
			status: new Container(),
			editor: editorContainer,
			widgetsBelow: widgetContainerBelow,
			footer: footerContainer,
		});
		if (ui instanceof TuiAltScreen) ui.setLayoutRoot(viewport.root);
		else {
			ui.addChild(document);
			ui.addChild(editorContainer);
			ui.addChild(widgetContainerBelow);
			ui.addChild(footerContainer);
		}
		const interactive = Object.assign(
			Object.create(InteractiveMode.prototype) as {
				createExtensionUIContext(): ExtensionUIContext;
			},
			{
				ui,
				editor,
				editorContainer,
				widgetContainerBelow,
				footerContainer,
				keybindings,
				// The host now keeps inline dialogs and overlays in per-instance collections.
				extensionDialogs: [],
				extensionOverlays: new Map(),
				programStatus: { setBlocked: vi.fn() },
				disposeActiveSelector: vi.fn(),
			},
		);
		const runner = await createRunner(interactive.createExtensionUIContext());
		const originalCustom = runner.getUIContext().custom;
		await runner.emit({ type: "session_start", reason: "startup" });
		const ctx = runner.createContext();
		expect(ctx.ui).toBe(runner.createContext().ui);
		expect(ctx.ui.custom).not.toBe(originalCustom);
		const installed = ctx.ui.custom;
		await runner.emit({ type: "session_start", reason: "resume" });
		expect(ctx.ui.custom).toBe(installed);
		let lines = Array.from({ length: 40 }, (_, i) => `row ${i}`);
		const content = {
			focused: false,
			wantsKeyRelease: true,
			render: () => lines,
			invalidate: vi.fn(),
			handleInput: vi.fn(),
			handleMouse: vi.fn((event: TuiMouseEvent) =>
				event.type === "press" ? { handled: true, focus: true, capture: true } : undefined,
			),
			dispose: vi.fn(),
		};
		const visibleRows = () => terminal.getViewport().flatMap((line) => line.match(/row \d+/) ?? []);
		let close = () => {};
		ui.setFocus(editor);
		ui.start();
		try {
			// Shortcut callbacks use this independently created UI instead of runner.createContext().ui.
			const customUI = fresh ? interactive.createExtensionUIContext() : ctx.ui;
			const result = customUI.custom<void>(
				(_tui, _theme, _keys, done) => {
					close = done;
					return content;
				},
				overlay
					? {
							overlay: true,
							overlayOptions: { width: "100%", maxHeight: 6, margin: 1 },
						}
					: undefined,
			);
			await terminal.waitForRender();
			expect(content.focused).toBe(true);
			expect(layoutNode in editorContainer).toBe(mode === "fullscreen" && !overlay);
			expect(layoutNode in Container.prototype).toBe(false);
			const height = visibleRows().length;
			expect(height).toBeGreaterThan(0);
			expect(height).toBeLessThan(lines.length);
			expect(visibleRows()).toEqual(lines.slice(0, height));
			const halfPage = Math.max(1, Math.floor(height / 2));
			viewport.transcript.scrollTo(12);
			await terminal.waitForRender();
			const chatTop = viewport.transcript.scrollTop;

			terminal.sendInput("\x06"); // Ctrl+F: shared half-page-down binding
			await terminal.waitForRender();
			expect(visibleRows()).toEqual(lines.slice(halfPage, halfPage + height));
			expect(viewport.transcript.scrollTop).toBe(chatTop);
			if (mode === "fullscreen") {
				const row = terminal.getViewport().findIndex((line) => line.includes(`row ${halfPage}`)) + 1;
				const col = overlay ? 2 : 1; // Overlay has a one-column margin.
				terminal.sendInput(`\x1b[<0;${col};${row}M`);
				expect(content.handleMouse).toHaveBeenLastCalledWith(
					expect.objectContaining({ y: halfPage, height: lines.length }),
				);
				expect(content.focused).toBe(true);
				terminal.sendInput(`\x1b[<0;${col};${row}m`);
				terminal.sendInput(`\x1b[<65;${col};${row}M`);
				await terminal.waitForRender();
				expect(visibleRows()[0]).toBe(`row ${halfPage + 1}`);
				terminal.sendInput(`\x1b[<64;${col};${row}M`);
				await terminal.waitForRender();
				expect(visibleRows()[0]).toBe(`row ${halfPage}`);
				expect(viewport.transcript.scrollTop).toBe(chatTop);
			}
			terminal.sendInput("\x1b[102;5:3u"); // Kitty Ctrl+F release must not scroll a second time
			await terminal.waitForRender();
			expect(visibleRows()[0]).toBe(`row ${halfPage}`);
			terminal.sendInput("\x02");
			await terminal.waitForRender();
			expect(visibleRows()[0]).toBe("row 0");
			terminal.sendInput("\x02"); // Consume at the top; do not move the chat behind the custom UI.
			await terminal.waitForRender();
			expect(viewport.transcript.scrollTop).toBe(chatTop);
			expect(content.handleInput).not.toHaveBeenCalled();
			const blocker = ui.showOverlay(new Text("OTHER UI", 0, 0));
			await terminal.waitForRender();
			terminal.sendInput("\x06");
			blocker.hide();
			await terminal.waitForRender();
			expect(visibleRows()[0]).toBe("row 0");

			terminal.sendInput("\x1b[B");
			expect(content.handleInput).toHaveBeenLastCalledWith("\x1b[B");
			keybindings.setUserBindings({
				"tui.altScreen.halfPageUp": "ctrl+b",
				"tui.altScreen.halfPageDown": "ctrl+n",
			});
			terminal.sendInput("\x06");
			expect(content.handleInput).toHaveBeenLastCalledWith("\x06");
			for (let i = 0; i < 50; i++) terminal.sendInput("\x0e");
			await terminal.waitForRender();
			expect(visibleRows()).toEqual(lines.slice(-height));
			expect(viewport.transcript.scrollTop).toBe(chatTop);

			terminal.resize(28, 8);
			await terminal.waitForRender();
			expect(visibleRows().length).toBeGreaterThan(0);
			expect(visibleRows().length).toBeLessThanOrEqual(8);
			for (let i = 0; i < 50; i++) terminal.sendInput("\x0e");
			await terminal.waitForRender();
			expect(visibleRows().at(-1)).toBe("row 39");

			lines = ["row 0", "row 1"];
			ui.invalidate();
			ui.requestRender();
			await terminal.waitForRender();
			expect(visibleRows()).toEqual(lines);
			expect(content.invalidate).toHaveBeenCalled();
			if (mode === "regular" || overlay) {
				terminal.sendInput("\x0e");
				expect(content.handleInput).toHaveBeenLastCalledWith("\x0e");
			}
			close();
			await result;
			await terminal.waitForRender();
			expect(content.dispose).toHaveBeenCalledOnce();
			expect(layoutNode in editorContainer).toBe(false);
			expect(Reflect.get(ui, "handleViewportInput")).toBe(originalInput);
			expect(Object.hasOwn(ui, "handleViewportInput")).toBe(false);
			expect(content.focused).toBe(false);
			expect(editor.focused).toBe(true);
			expect(editor.getText()).toBe("draft");
			if (!overlay) expect(editor.setText).toHaveBeenCalledWith("draft");
		} finally {
			close();
			ui.stop();
			await runner.emit({ type: "session_shutdown", reason: "quit" });
			expect(ctx.ui.custom).toBe(originalCustom);
			setKeybindings(previousKeybindings);
		}
	});
});
