import type { Component, TuiMouseEvent, TuiMouseEventResult } from "@earendil-works/pi-tui";
import { Container, encodeKitty, isFocusable, Text, TuiAltScreen, TuiMainScreen, VStack } from "@earendil-works/pi-tui";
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
import { InteractiveMode } from "../../../packages/coding-agent/src/modes/interactive/interactive-mode.ts";
import { initTheme, theme } from "../../../packages/coding-agent/src/modes/interactive/theme/theme.ts";
import { createInMemoryModelRegistry } from "../../../packages/coding-agent/test/model-runtime-test-utils.ts";
import { VirtualTerminal } from "../../../packages/tui/test/virtual-terminal.ts";
import customScroll from "./index.ts";

async function createRunner(): Promise<ExtensionRunner> {
	const runtime = createExtensionRuntime();
	// Loading twice must still install only one wrapper, with one owner responsible for restoring it.
	const extension = await loadExtensionFromFactory(
		(pi) => {
			customScroll(pi);
			customScroll(pi);
		},
		process.cwd(),
		createEventBus(),
		runtime,
	);
	return new ExtensionRunner(
		[extension],
		runtime,
		process.cwd(),
		SessionManager.inMemory(),
		await createInMemoryModelRegistry(AuthStorage.inMemory()),
	);
}

describe("custom-scroll API wrapper", () => {
	beforeAll(() => initTheme("dark"));

	test("reinstalls after shutdown or UI rebinding, without double wrapping", async () => {
		const runner = await createRunner();
		const prototype = InteractiveMode.prototype as unknown as {
			createExtensionUIContext(): ExtensionUIContext;
		};
		const originalFactory = prototype.createExtensionUIContext;
		const source = { ...runner.getUIContext() };
		runner.setUIContext(source, "tui");
		const ui = runner.getUIContext();
		const original = ui.custom;
		await runner.emit({ type: "session_start", reason: "startup" });
		const patched = ui.custom;
		expect(patched).not.toBe(original);
		expect(prototype.createExtensionUIContext).not.toBe(originalFactory);
		await runner.emit({ type: "session_start", reason: "resume" });
		expect(ui.custom).toBe(patched);
		await runner.emit({ type: "session_shutdown", reason: "reload" });
		expect(ui.custom).toBe(original);
		expect(prototype.createExtensionUIContext).toBe(originalFactory);
		await runner.emit({ type: "session_start", reason: "reload" });
		expect(ui.custom).not.toBe(original);

		// Mode changes can replace the shared UI object while keeping the same runtime.
		runner.setUIContext(source, "tui");
		const rebound = runner.getUIContext();
		const reboundOriginal = rebound.custom;
		await runner.emit({ type: "session_start", reason: "resume" });
		expect(rebound.custom).not.toBe(reboundOriginal);
		await runner.emit({ type: "session_shutdown", reason: "quit" });
		expect(ui.custom).toBe(original);
		expect(prototype.createExtensionUIContext).toBe(originalFactory);
		expect(rebound.custom).toBe(reboundOriginal);
		await runner.emit({ type: "session_shutdown", reason: "quit" });
		expect(rebound.custom).toBe(reboundOriginal);
	});

	test("does not overwrite another extension's later API replacement on shutdown", async () => {
		const runner = await createRunner();
		runner.setUIContext({ ...runner.getUIContext() }, "tui");
		const ui = runner.getUIContext();
		await runner.emit({ type: "session_start", reason: "startup" });
		const next = ui.custom.bind(ui);
		ui.custom = next;
		await runner.emit({ type: "session_start", reason: "resume" });
		expect(ui.custom).toBe(next);
		await runner.emit({ type: "session_shutdown", reason: "quit" });
		expect(ui.custom).toBe(next);
	});

	test("leaves headless and RPC UI alone", async () => {
		const runner = await createRunner();
		const headless = runner.getUIContext().custom;
		await runner.emit({ type: "session_start", reason: "startup" });
		expect(runner.getUIContext().custom).toBe(headless);
		runner.setUIContext({ ...runner.getUIContext() }, "rpc");
		const rpc = runner.getUIContext().custom;
		await runner.emit({ type: "session_start", reason: "resume" });
		expect(runner.getUIContext().custom).toBe(rpc);
	});

	test("preserves factory arguments, options, result, focus, mouse dispatch and disposal", async () => {
		const runner = await createRunner();
		const tui = new TuiMainScreen(new VirtualTerminal(40, 12));
		const keys = new KeybindingsManager({
			"tui.altScreen.halfPageDown": "ctrl+f",
		});
		let wrapped: (Component & { dispose?(): void; width?: unknown }) | undefined;
		let receivedOptions: Parameters<ExtensionUIContext["custom"]>[1];
		const original: ExtensionUIContext["custom"] = (factory, options) =>
			new Promise((resolve, reject) => {
				receivedOptions = options;
				Promise.resolve(factory(tui, theme, keys, resolve))
					.then((component) => {
						wrapped = component;
						if (options?.overlay) {
							const overlayOptions =
								typeof options.overlayOptions === "function"
									? options.overlayOptions()
									: options.overlayOptions;
							const handle = tui.showOverlay(component, overlayOptions);
							options.onHandle?.(handle);
						}
					})
					.catch(reject);
			});
		runner.setUIContext({ ...runner.getUIContext(), custom: original }, "tui");
		await runner.emit({ type: "session_start", reason: "startup" });
		let lines = Array.from({ length: 10 }, (_, i) => `line ${i}`);
		const content = {
			width: 18,
			focused: false,
			wantsKeyRelease: true,
			render: () => lines,
			invalidate: vi.fn(),
			dispose: vi.fn(),
			handleInput: vi.fn(),
			handleMouse: vi.fn((event: TuiMouseEvent): TuiMouseEventResult | undefined =>
				event.type === "press" ? { handled: true, capture: true, focus: true } : undefined,
			),
		};
		const overlayOptions = { maxHeight: 4 };
		const options = {
			overlay: true,
			overlayOptions: vi.fn(() => overlayOptions),
			onHandle: vi.fn(),
		};
		let close = (_result: string) => {};
		const result = runner.createContext().ui.custom<string>(async (passedTui, passedTheme, passedKeys, done) => {
			expect(passedTui).toBe(tui);
			expect(passedTheme).toBe(theme);
			expect(passedKeys).toBe(keys);
			close = done;
			return content;
		}, options);
		try {
			await vi.waitFor(() => expect(wrapped).toBeDefined());
			const component = wrapped!;
			expect(receivedOptions).toBe(options);
			expect(component.width).toBe(18);
			expect(component.wantsKeyRelease).toBe(true);
			expect(isFocusable(component)).toBe(true);
			if (isFocusable(component)) component.focused = true;
			expect(content.focused).toBe(true);
			expect(component.render(20)).toEqual(lines.slice(0, 4));
			component.handleInput?.("\x06");
			expect(component.render(20)).toEqual(lines.slice(2, 6));
			expect(component.render(20)).toEqual(lines.slice(2, 6));
			overlayOptions.maxHeight = 3;
			expect(component.render(20)).toEqual(lines.slice(2, 5));
			expect(options.overlayOptions).toHaveBeenCalledOnce();
			expect(options.onHandle).toHaveBeenCalledOnce();

			const mouse: TuiMouseEvent = {
				type: "wheel",
				button: "none",
				x: 1,
				y: 0,
				screenX: 3,
				screenY: 3,
				width: 20,
				height: 3,
				shift: false,
				alt: false,
				ctrl: false,
				wheelDelta: 2,
			};
			expect(component.handleMouse?.(mouse)?.handled).toBe(true);
			expect(component.render(20)).toEqual(lines.slice(4, 7));
			const dispatched = component.handleMouse?.({
				...mouse,
				type: "press",
				button: "left",
			});
			expect(dispatched).toMatchObject({
				capture: true,
				focusTarget: component,
				target: { component: content, originY: -1 },
			});
			expect(content.handleMouse).toHaveBeenLastCalledWith(expect.objectContaining({ y: 4, height: 10 }));

			lines = ["short"];
			expect(component.render(20)).toEqual(lines);
			component.handleInput?.("\x06");
			expect(content.handleInput).toHaveBeenLastCalledWith("\x06");
			component.invalidate();
			expect(content.invalidate).toHaveBeenCalledOnce();
			wrapped!.dispose?.();
			expect(content.dispose).toHaveBeenCalledOnce();
			close("finished");
			await expect(result).resolves.toBe("finished");
			await expect(
				runner.createContext().ui.custom(async () => {
					throw new Error("factory failed");
				}),
			).rejects.toThrow("factory failed");
			const retained = runner.createContext().ui.custom;
			await runner.emit({ type: "session_shutdown", reason: "quit" });
			await expect(
				retained<string>((_tui, _theme, _keys, done) => {
					done("unwrapped");
					return content;
				}),
			).resolves.toBe("unwrapped");
			expect(wrapped).toBe(content);
		} finally {
			close("cleanup");
			tui.stop();
			await runner.emit({ type: "session_shutdown", reason: "quit" });
		}
	});

	test.each(["settled", "rejected", "shutdown", "replaced"] as const)(
		"releases shared instance adaptations after the last user closes (%s)",
		async (ending) => {
			const runner = await createRunner();
			const tui = new TuiAltScreen(new VirtualTerminal(40, 12));
			const keys = new KeybindingsManager();
			const editor = new Container();
			tui.setLayoutRoot(new VStack([editor]));
			const layoutNode = Symbol.for("@earendil-works/pi-tui/layout-node");
			const originalInput: unknown = Reflect.get(tui, "handleViewportInput");
			let fail = () => {};
			const original: ExtensionUIContext["custom"] = (factory) =>
				new Promise((resolve, reject) => {
					fail = () => reject(new Error("UI failed"));
					Promise.resolve(factory(tui, theme, keys, resolve))
						.then((component) => {
							editor.addChild(component);
							tui.setFocus(component);
						})
						.catch(reject);
				});
			runner.setUIContext({ ...runner.getUIContext(), custom: original }, "tui");
			await runner.emit({ type: "session_start", reason: "startup" });
			const closes: Array<() => void> = [];
			const results = Array.from({ length: 2 }, () =>
				runner
					.createContext()
					.ui.custom<void>((_tui, _theme, _keys, done) => {
						closes.push(done);
						return new Text("content", 0, 0);
					})
					.catch((error: unknown) => error),
			);
			try {
				await vi.waitFor(() => expect(editor.children).toHaveLength(2));
				expect(layoutNode in editor).toBe(true);
				expect(Reflect.get(tui, "handleViewportInput")).not.toBe(originalInput);
				closes[0]!();
				await results[0];
				expect(layoutNode in editor).toBe(true);
				expect(Reflect.get(tui, "handleViewportInput")).not.toBe(originalInput);
				const replacementInput = () => undefined;
				const replacementLayout = () => undefined;
				if (ending === "settled") {
					closes[1]!();
					await results[1];
				} else if (ending === "rejected") {
					fail();
					expect(await results[1]).toBeInstanceOf(Error);
				} else {
					if (ending === "replaced") {
						Reflect.set(tui, "handleViewportInput", replacementInput);
						Object.defineProperty(editor, layoutNode, {
							configurable: true,
							value: replacementLayout,
						});
					}
					await runner.emit({ type: "session_shutdown", reason: "reload" });
				}
				if (ending === "replaced") {
					expect(Reflect.get(tui, "handleViewportInput")).toBe(replacementInput);
					expect(Reflect.get(editor, layoutNode)).toBe(replacementLayout);
				} else {
					expect(Reflect.get(tui, "handleViewportInput")).toBe(originalInput);
					expect(Object.hasOwn(tui, "handleViewportInput")).toBe(false);
					expect(layoutNode in editor).toBe(false);
				}
			} finally {
				for (const close of closes) close();
				await Promise.all(results);
				tui.stop();
				await runner.emit({ type: "session_shutdown", reason: "quit" });
			}
		},
	);

	test.each([false, true])(
		"clips images and recalculates available height through render(width) (overlay=%s)",
		async (overlay) => {
			const runner = await createRunner();
			const terminal = new VirtualTerminal(40, overlay ? 10 : 4);
			const tui = new TuiMainScreen(terminal);
			const keys = new KeybindingsManager({
				"tui.altScreen.halfPageDown": "ctrl+f",
			});
			const editor = new Container();
			tui.addChild(editor);
			tui.addChild(new Text("footer", 0, 0));
			let wrapped: Component | undefined;
			const original: ExtensionUIContext["custom"] = (factory, options) =>
				new Promise((resolve, reject) => {
					Promise.resolve(factory(tui, theme, keys, resolve))
						.then((component) => {
							wrapped = component;
							if (options?.overlay)
								tui.showOverlay(
									component,
									typeof options.overlayOptions === "function"
										? options.overlayOptions()
										: options.overlayOptions,
								);
							else editor.addChild(component);
						})
						.catch(reject);
				});
			runner.setUIContext({ ...runner.getUIContext(), custom: original }, "tui");
			await runner.emit({ type: "session_start", reason: "startup" });
			// Only a PNG header is needed to verify clipping coordinates; no decoder or actual terminal image is used.
			const png = Buffer.alloc(24);
			png.writeUInt32BE(0x89504e47, 0);
			png.writeUInt32BE(100, 16);
			png.writeUInt32BE(100, 20);
			const image = encodeKitty(png.toString("base64"), {
				columns: 2,
				rows: 4,
				imageId: 95123,
				moveCursor: false,
			});
			let lines = ["before", image, "", "", "", "after"];
			let close = () => {};
			const result = runner.createContext().ui.custom<void>(
				(_tui, _theme, _keys, done) => {
					close = done;
					return { render: () => lines, invalidate: () => {} };
				},
				overlay
					? {
							overlay: true,
							overlayOptions: {
								maxHeight: "30%",
								margin: { top: 1, bottom: 1 },
							},
						}
					: undefined,
			);
			try {
				await vi.waitFor(() => expect(wrapped).toBeDefined());
				const component = wrapped!;
				const first = component.render(40);
				expect(first).toHaveLength(3);
				expect(first[1]).toContain("y=0,h=50,r=2");
				expect(first[1]).toContain(`;${png.toString("base64")}\x1b\\`);
				component.handleInput?.("\x06");
				component.handleInput?.("\x06");
				expect(component.render(40)[0]).toContain("y=25,h=75,r=3");
				terminal.resize(28, overlay ? 20 : 6);
				expect(component.render(28).at(-1)).toBe("after");
				if (!overlay) {
					terminal.resize(28, 1); // The footer leaves the custom component zero rows.
					expect(component.render(28)).toEqual([]);
					terminal.resize(28, 6);
				}
				lines = ["short"];
				expect(component.render(28)).toEqual(lines);
				close();
				await result;
			} finally {
				close();
				tui.stop();
				await runner.emit({ type: "session_shutdown", reason: "quit" });
			}
		},
	);
});
