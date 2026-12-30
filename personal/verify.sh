#!/usr/bin/env bash
# Verify personal patches using source tests, a real binary and a temporary plugin copy.
set -euo pipefail

cd "$(dirname "$0")/.."
ROOT=$(pwd -P)
[[ $# -eq 0 ]] || { printf 'Usage: bash personal/verify.sh\n' >&2; exit 1; }
for command in git node npm bun; do
    command -v "$command" >/dev/null || { printf 'Missing command: %s\n' "$command" >&2; exit 1; }
done

PACKAGE=${PI_TOOL_DISPLAY_DIR:-"$HOME/.pi/agent/extensions/pi-tool-display"}
IDENTITY=$(node -p 'const p = JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8")); `${p.name}@${p.version}`' "$PACKAGE/package.json")
[[ "$IDENTITY" == "pi-tool-display@0.5.0" ]] || { printf 'Unsupported external package: %s\n' "$IDENTITY" >&2; exit 1; }

PLATFORM=$(node -p 'process.platform + "-" + process.arch')
EXE=pi
case "$PLATFORM" in
    linux-x64|linux-arm64|darwin-x64|darwin-arm64) ;;
    win32-x64|win32-arm64) PLATFORM=${PLATFORM/win32-/windows-}; EXE=pi.exe ;;
    *) printf 'Unsupported build platform: %s\n' "$PLATFORM" >&2; exit 1 ;;
esac

TEMP=$(mktemp -d "${TMPDIR:-/tmp}/pi-personal-verify.XXXXXX")
trap 'rm -rf "$TEMP"' EXIT

printf '\n==> Repository checks\n'
npm run check
node node_modules/@biomejs/biome/bin/biome check personal
node node_modules/typescript/bin/tsc --noEmit --project personal/tsconfig.json
bash -n personal/sync.sh personal/verify.sh scripts/build-binaries.sh
git diff --check

printf '\n==> Sync safety tests\n'
node --test personal/maintenance.test.mjs

printf '\n==> Personal retry and custom-scroll tests\n'
node node_modules/vitest/dist/cli.js --config personal/vitest.config.ts --run \
    personal/retry.test.ts personal/extensions/custom-scroll/index.test.ts personal/extensions/custom-scroll/api.test.ts

printf '\n==> Extension runner regression tests\n'
(cd packages/coding-agent && node "$ROOT/node_modules/vitest/dist/cli.js" --run test/extensions-runner.test.ts)

printf '\n==> Real %s binary build\n' "$PLATFORM"
bash scripts/build-binaries.sh --skip-install --offline-model-data --platform "$PLATFORM" --out "$TEMP/binaries" | tee "$TEMP/build.log"
if grep -q 'Failed to generate bytecode' "$TEMP/build.log"; then
    printf 'Bun reported bytecode generation failure.\n' >&2
    exit 1
fi
BINARY="$TEMP/binaries/$PLATFORM/$EXE"
EXPECTED=$(node -p 'JSON.parse(require("node:fs").readFileSync("packages/coding-agent/package.json", "utf8")).version')
mkdir -p "$TEMP/home"
VERSION=$(PI_CODING_AGENT_DIR="$TEMP/home" PI_OFFLINE=1 "$BINARY" --version)
[[ "$VERSION" == "$EXPECTED" ]] || { printf 'Unexpected binary version: %s\n' "$VERSION" >&2; exit 1; }
PI_CODING_AGENT_DIR="$TEMP/home" PI_OFFLINE=1 "$BINARY" --help > "$TEMP/help.log"
grep -q 'Usage:' "$TEMP/help.log"
PI_CODING_AGENT_DIR="$TEMP/home" PI_OFFLINE=1 "$BINARY" --offline --list-models openai > "$TEMP/models.log"
grep -q 'openai' "$TEMP/models.log"
printf 'Binary version: %s; help and offline models passed.\n' "$VERSION"
node scripts/smoke-test-codemode-binary.mjs "$BINARY"

printf '\n==> External plugin patch and regression tests\n'
PLUGIN="$TEMP/tool-display"
mkdir -p "$PLUGIN"
cp "$PACKAGE/"{package.json,README.md,index.ts,tool-display-api-consumer.js,tool-display-api-consumer.d.ts} "$PLUGIN/"
cp -R "$PACKAGE/src" "$PACKAGE/config" "$PLUGIN/"
if [[ -d "$PACKAGE/tests" ]]; then cp -R "$PACKAGE/tests" "$PLUGIN/"; fi
# A repository root prevents git apply from silently skipping a parent repo's unrelated subdirectory.
git init --quiet "$PLUGIN"
PATCH="$ROOT/personal/patches/pi-tool-display-register-tool-renderer.patch"
if git -C "$PLUGIN" apply --check "$PATCH"; then
    git -C "$PLUGIN" apply "$PATCH"
elif git -C "$PLUGIN" apply --reverse --check "$PATCH"; then
    printf 'The package already contains the complete patch.\n'
else
    printf 'External patch does not match this package; no installed files were modified.\n' >&2
    exit 1
fi
node "$PLUGIN/tests/run-workspace-tests.mjs" "$ROOT"

printf '\nAll personal patch checks passed. Global plugins and the installed binary were not changed.\n'
