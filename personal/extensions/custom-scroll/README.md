# Custom UI scrolling

Automatically wraps `ctx.ui.custom()` without changing callers, coding-agent source, or TUI source. No new options, component methods, or keybinding actions are required.

- Half-page scrolling uses `tui.altScreen.halfPageUp` / `tui.altScreen.halfPageDown` from the factory's keybindings manager. Configure these existing actions if they are unbound.
- Other keys go to the original component. Scroll keys are consumed at the boundaries while content overflows, so they do not move the chat behind it.
- Focus, mouse coordinates, invalidation, disposal, factory arguments, options, and results are forwarded.

## Loading

This directory is the maintained source, not an automatically discovered project extension. The existing global installation remains unchanged. The archived source updates two type annotations for the upstream readonly render contract and follows the repository's formatting; its runtime behavior is unchanged. To deploy an update, copy **only `index.ts`** to `~/.pi/agent/extensions/custom-scroll/index.ts`. Do not create a second `custom-scroll.ts` entry; that would load the extension twice. No other extension needs to import it.

Reload extensions with `/reload`, or restart pi. **No rebuild is needed.** The extension is tested with both the current source (`./pi-test.sh`) and the installed binary.

## Implementation and host dependencies

All scrolling behavior is implemented in the extension using the existing `ScrollView`:

- Regular mode: `render(width)` subtracts the height of following siblings (such as widgets and the footer), then returns the visible rows. Earlier chat content keeps its normal scrollback behavior.
- Fullscreen: while a custom component is mounted, its plain parent containers expose the existing layout-node protocol. The host's unchanged layout engine allocates the native `ScrollView` height and handles image clipping. Custom container render overrides are not replaced.
- Overlays: `render(width)` reads the host's resolved overlay options and size calculation, including margins and percentage heights. It does not call an options factory again.
- Regular/overlay rendering preserves clipping of partial Kitty PNG images emitted by the host.
- Fullscreen half-page input is intercepted on the individual TUI instance before chat navigation. Only overflowing, focused custom components consume it. Overlays keep the normal focus/input path.

The extension wraps the shared UI on `session_start` and intercepts `InteractiveMode.createExtensionUIContext()` for newly created UIs, including shortcut callbacks. It guards against duplicate installation and restores owned patches on shutdown/reload. Per-component layout and input adaptations are released on disposal or when the custom promise settles; shared adaptations remain until their last user closes. Cleanup does not overwrite later replacements by other extensions.

**This is a runtime adaptation, not a public extension override API.** It depends on `createExtensionUIContext()`, the TUI instance's `getMountedRoots()`, `getFocusedComponent()`, `isOverlayFocused()`, `overlayStack`, `resolveOverlayLayout()`, `handleViewportInput()`, and the existing layout-node symbol. No `Container` or TUI prototypes are modified. Upstream changes to these internals require regression testing even though there are no core patches to merge.

Load this extension before others that open custom UIs during startup. Calls made before activation, or through original function references captured before wrapping, cannot be intercepted.

## Tests

From the repository root:

```bash
node node_modules/vitest/dist/cli.js --config personal/extensions/custom-scroll/vitest.config.ts --run personal/extensions/custom-scroll/index.test.ts personal/extensions/custom-scroll/api.test.ts
```

The local Vitest config resolves coding-agent and TUI to current source, not stale package builds. Tests cover shared and newly created UIs in both terminal modes, overlays, resize, zero available height, percentage sizing, key rebinding, mouse capture/focus, Kitty image clipping, lifecycle cleanup, and API forwarding.
