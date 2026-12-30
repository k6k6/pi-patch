import { type ExtensionAPI, type ExtensionUIContext, InteractiveMode } from "@earendil-works/pi-coding-agent";
import {
	type Component,
	Container,
	getPngDimensions,
	isFocusable,
	isKeyRelease,
	type OverlayOptions,
	ScrollView,
	type TUI,
	type TuiMouseEvent,
} from "@earendil-works/pi-tui";

const WRAPPED = Symbol.for("pi.extension.custom-scroll");
const LAYOUT_NODE = Symbol.for("@earendil-works/pi-tui/layout-node");

// These existing host internals are deliberately isolated here. No TUI prototypes or source files are changed.
interface HostTUI extends TUI {
	getMountedRoots(): readonly Component[];
	getFocusedComponent(): Component | null;
	isOverlayFocused(): boolean;
	overlayStack: Array<{ component: Component; options?: OverlayOptions }>;
	resolveOverlayLayout(options: OverlayOptions, height: number, width: number, rows: number): { maxHeight?: number };
	handleViewportInput(data: string): { consume?: boolean } | undefined;
}

function findParents(root: Component, target: Component): Container[] | undefined {
	if (root === target) return [];
	if (!(root instanceof Container)) return undefined;
	for (const child of root.children) {
		const parents = findParents(child, target);
		if (parents) return [root, ...parents];
	}
	return undefined;
}

/** Wrap the existing custom API; all adaptations are scoped to this extension's live components. */
export default function customScroll(pi: ExtensionAPI): void {
	const patches = new Map<ExtensionUIContext, () => void>();
	const releases = new Set<() => void>();
	const inputs = new Map<HostTUI, { handlers: Map<Component, (data: string) => boolean>; restore(): void }>();
	const bridges = new Map<Container, { users: number; restore(): void }>();
	let active = false;
	let restoreFactory: (() => void) | undefined;

	const wrapUI = (ui: ExtensionUIContext): void => {
		if (patches.has(ui)) return;
		if (WRAPPED in ui.custom) {
			patches.set(ui, () => {});
			return;
		}
		const original = ui.custom;
		const custom = <T>(
			factory: Parameters<typeof original<T>>[0],
			options?: Parameters<typeof original<T>>[1],
		): Promise<T> => {
			if (!active) return original.bind(ui)<T>(factory, options);
			let settled = false;
			let release: (() => void) | undefined;
			return original
				.bind(ui)<T>(async (tui, theme, keybindings, done) => {
					const content = await factory(tui, theme, keybindings, done);
					if (settled || !active) return content;
					const host = tui as HostTUI;
					const nativeLayout = tui.mode === "fullscreen" && !options?.overlay;
					const parentsInUse = new Set<Container>();
					let lines: readonly string[] = [];
					let focused = false;
					let released = false;

					const connectLayout = (): Container[] => {
						const roots = tui.mode === "regular" ? [tui] : host.getMountedRoots();
						const parents =
							roots.map((root) => findParents(root, wrapper)).find((path) => path !== undefined) ?? [];
						if (!nativeLayout || released) return parents;
						for (const parent of parents) {
							if (parentsInUse.has(parent)) continue;
							let bridge = bridges.get(parent);
							if (!bridge) {
								// Keep custom container render overrides opaque, just as the host does.
								if (LAYOUT_NODE in parent || parent.render !== Container.prototype.render) continue;
								const layout = () => ({
									type: "vstack",
									entries: parent.children.map((component) => ({ component })),
									gap: 0,
									align: "stretch",
								});
								Object.defineProperty(parent, LAYOUT_NODE, {
									configurable: true,
									value: layout,
								});
								bridge = {
									users: 0,
									restore: () => {
										if (Reflect.get(parent, LAYOUT_NODE) === layout)
											Reflect.deleteProperty(parent, LAYOUT_NODE);
									},
								};
								bridges.set(parent, bridge);
							}
							bridge.users++;
							parentsInUse.add(parent);
						}
						return parents;
					};

					const scroll = (data: string): boolean => {
						if (released || lines.length <= wrapper.viewportHeight) return false;
						const halfPage = Math.max(1, Math.floor(wrapper.viewportHeight / 2));
						let delta: number;
						if (keybindings.matches(data, "tui.altScreen.halfPageUp")) delta = -halfPage;
						else if (keybindings.matches(data, "tui.altScreen.halfPageDown")) delta = halfPage;
						else return false;
						if (!isKeyRelease(data)) wrapper.scrollBy(delta);
						return true; // Also consume at the boundary, so the chat does not move.
					};

					const wrapper = new (class extends ScrollView {
						override children = [content];

						constructor() {
							super(
								{
									render: (width) => {
										lines = Container.prototype.render.call(this, width);
										return lines;
									},
									invalidate: () => content.invalidate(),
									// The native layout already translated these coordinates by scrollTop.
									handleMouse: (event) => Container.prototype.handleMouse.call(this, event),
								},
								{ overscroll: "contain" },
							);
						}

						get focused(): boolean {
							return focused;
						}

						set focused(value: boolean) {
							focused = value;
							if (isFocusable(content)) content.focused = value;
							if (value) connectLayout();
						}

						get wantsKeyRelease(): boolean {
							return content.wantsKeyRelease ?? false;
						}

						get width(): unknown {
							return "width" in content ? content.width : undefined;
						}

						override render(width: number): readonly string[] {
							const parents = connectLayout();
							lines = super.render(width);
							// Fullscreen measures the complete content, then allocates this native ScrollView.
							if (nativeLayout || released) return lines;
							let height = tui.terminal.rows;
							if (options?.overlay) {
								// Read the already-resolved options; never call a user's options factory twice.
								const overlay = host.overlayStack.find((entry) => entry.component === this)?.options;
								height =
									host.resolveOverlayLayout(
										{ ...overlay, maxHeight: overlay?.maxHeight ?? "100%" },
										0,
										tui.terminal.columns,
										height,
									).maxHeight ?? height;
							} else {
								let child: Component = this;
								for (const parent of parents.reverse()) {
									for (const sibling of parent.children.slice(parent.children.indexOf(child) + 1)) {
										height -= sibling.render(width).length;
									}
									child = parent;
								}
							}
							this.updateLayout(lines.length, Math.min(lines.length, Math.max(0, Math.floor(height))), () =>
								tui.requestRender(),
							);
							const visible = lines.slice(this.scrollTop, this.scrollTop + this.viewportHeight);
							// Preserve partial Kitty images without importing private package files (which binaries lack).
							let start = this.scrollTop;
							while (start > 0 && lines[start - 1] === "") start--;
							if (start > 0 && lines[start - 1]!.includes("\x1b_G")) start--;
							for (let row = start; row < this.scrollTop + visible.length; row++) {
								const line = lines[row]!;
								if (!line.includes("\x1b_G")) continue;
								const commands = [...line.matchAll(/\x1b_G([^;]*);([^\x1b]*)\x1b\\/g)];
								const first = commands[0];
								if (!first) continue;
								const rows = Number(/(?:^|,)r=(\d+)(?:,|$)/.exec(first[1])?.[1]);
								const hidden = Math.max(0, this.scrollTop - row);
								const count = Math.min(
									rows - hidden,
									this.scrollTop + visible.length - Math.max(row, this.scrollTop),
								);
								if (!(count > 0) || (hidden === 0 && count === rows)) continue;
								const pixels = getPngDimensions(commands.map((command) => command[2]).join(""))?.heightPx;
								if (!pixels) continue;
								const y = Math.floor((pixels * hidden) / rows);
								const h = Math.max(1, Math.min(pixels, Math.ceil((pixels * (hidden + count)) / rows)) - y);
								const controls = first[1].split(",").filter((control) => !/^[yhr]=/.test(control));
								controls.push(`y=${y}`, `h=${h}`, `r=${count}`);
								visible[Math.max(0, row - this.scrollTop)] =
									`${line.slice(0, first.index)}\x1b_G${controls.join(",")};${line.slice(first.index + 4 + first[1].length)}`;
							}
							return visible;
						}

						handleInput(data: string): void {
							if (!scroll(data)) content.handleInput?.(data);
						}

						override handleMouse(event: TuiMouseEvent): ReturnType<Container["handleMouse"]> {
							const result = super.handleMouse({
								...event,
								y: event.y + this.scrollTop,
								height: lines.length,
							});
							if (result) return result;
							if (released || event.type !== "wheel" || lines.length <= this.viewportHeight) return undefined;
							this.scrollBy(event.wheelDelta ?? 0);
							return {
								handled: true,
								target: {
									component: this,
									originX: event.screenX - event.x,
									originY: event.screenY - event.y,
									width: event.width,
									height: event.height,
								},
							};
						}

						dispose(): void {
							release?.();
							content.dispose?.();
						}
					})();

					if (nativeLayout) {
						let input = inputs.get(host);
						if (!input) {
							const handlers = new Map<Component, (data: string) => boolean>();
							const own = Object.getOwnPropertyDescriptor(host, "handleViewportInput");
							const originalInput = host.handleViewportInput;
							const handle = (data: string): ReturnType<HostTUI["handleViewportInput"]> => {
								const target = host.getFocusedComponent();
								if (!host.isOverlayFocused() && target && handlers.get(target)?.(data))
									return { consume: true };
								return originalInput.call(host, data);
							};
							host.handleViewportInput = handle;
							input = {
								handlers,
								restore: () => {
									if (host.handleViewportInput !== handle) return;
									if (own) Object.defineProperty(host, "handleViewportInput", own);
									else Reflect.deleteProperty(host, "handleViewportInput");
								},
							};
							inputs.set(host, input);
						}
						input.handlers.set(wrapper, scroll);
					}
					release = () => {
						if (released) return;
						released = true;
						for (const parent of parentsInUse) {
							const bridge = bridges.get(parent)!;
							if (--bridge.users === 0) {
								bridge.restore();
								bridges.delete(parent);
							}
						}
						parentsInUse.clear();
						const input = inputs.get(host);
						input?.handlers.delete(wrapper);
						if (input?.handlers.size === 0) {
							input.restore();
							inputs.delete(host);
						}
						releases.delete(release!);
					};
					releases.add(release);
					return wrapper;
				}, options)
				.finally(() => {
					settled = true;
					release?.();
				});
		};
		ui.custom = Object.assign(custom, { [WRAPPED]: true });
		patches.set(ui, () => {
			if (ui.custom === custom) ui.custom = original;
		});
	};

	pi.on("session_start", (_event, ctx) => {
		if (ctx.mode !== "tui" || !ctx.hasUI) return;
		active = true;
		const prototype = InteractiveMode.prototype as unknown as {
			createExtensionUIContext(this: InteractiveMode): ExtensionUIContext;
		};
		const originalCreateUI = prototype.createExtensionUIContext;
		if (!restoreFactory && !(WRAPPED in originalCreateUI)) {
			const createUI = function (this: InteractiveMode): ExtensionUIContext {
				const ui = originalCreateUI.call(this);
				if (active) wrapUI(ui);
				return ui;
			};
			prototype.createExtensionUIContext = Object.assign(createUI, {
				[WRAPPED]: true,
			});
			restoreFactory = () => {
				if (prototype.createExtensionUIContext === createUI) prototype.createExtensionUIContext = originalCreateUI;
			};
		}
		wrapUI(ctx.ui);
	});

	pi.on("session_shutdown", () => {
		active = false;
		restoreFactory?.();
		restoreFactory = undefined;
		for (const release of releases) release();
		for (const restore of patches.values()) restore();
		patches.clear();
	});
}
