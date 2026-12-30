# Personal patch maintenance

本目录只在 `personal/main` 维护。核心源码仍放在原来的 `packages/` 和 `scripts/`，以 Git 提交为唯一真源，不重复保存源码 `.patch`。

## Git 布局

- `personal/main`：日常开发分支，保留个人 patch 和上游 merge 历史。
- `main`：干净的上游参考分支，跟踪 `origin/main`。
- `origin`：上游 `https://github.com/earendil-works/pi-mono`。不要重命名，仓库检查依赖 `origin/main`。
- `backup/pre-personal-reorg-20261230-1850`：改造前的完整提交备份，HEAD 为 `c9fd19ddfdf520a2d289e0f82e174b7239e51f0b`。

当前没有个人 remote。需要远程备份时再显式添加自己的仓库：`git remote add personal <自己的仓库地址>`，然后 `git push -u personal personal/main`。不要向 `origin` 推送个人改动。

本仓库启用了 `rerere.enabled=true`、`rerere.autoupdate=false`。复用的冲突解决不会自动暂存，仍需检查 diff 和运行验证。

## 三个源码 patch

### 1. 重试策略 — `9fecbb1608`

文件：`packages/ai/src/utils/provider-retry.ts`、`packages/ai/src/utils/retry.ts`。

个人策略允许重试 HTTP >= 400，以及带有非空 `errorMessage` 的 assistant 消息。保留提供方的 `x-should-retry: false`、`noRetryStatuses`、重试预算、延迟上限和取消行为。

验证：`personal/retry.test.ts`。上游 `retry.test.ts` 和 `provider-retry.test.ts` 中部分“不重试 quota/400”的期望与此个人策略有意不同，不能将那些期望直接当作个人策略的验收标准。

### 2. 延迟工具 API — `f09e536a59`

文件：`packages/coding-agent/src/core/agent-session.ts`、`src/core/extensions/{loader,runner,types}.ts`、`test/extensions-runner.test.ts`。

提供 `deferTool`，覆盖扩展声明、加载、运行及会话工具暴露。验证：从 `packages/coding-agent` 运行 `test/extensions-runner.test.ts`。

### 3. Bun 构建优化 — `c9fd19ddfd`

文件：`scripts/build-binaries.sh`。

保留 `--minify --keep-names --bytecode --format=esm`。Bytecode 默认 CommonJS，缺少显式 ESM 会让残留 `import.meta` 产生无效代码。不得删除两个 `--no-compile-autoload-*`、`--compile-autoload-package-json` 或两个 Worker entrypoint。

验证：实际构建本机平台的独立二进制，检查版本、帮助、离线模型列表，并运行 `scripts/smoke-test-codemode-binary.mjs`。不能只检查 Bun 退出码。

## 个人资产

- `extensions/custom-scroll/`：自维护扩展与测试；源码是 `index.ts`，不修改核心 TUI。
- `patches/pi-tool-display-register-tool-renderer.patch`：外部包补丁，版本、应用及验证方法见 `patches/README.md`。

这里只纳入明确自维护的资产，不批量接管 `~/.pi/agent/extensions`。全局目录是部署位置；以后先修改本目录，通过验证后再显式部署。此次归档没有修改全局安装。

## 同步上游

```bash
bash personal/sync.sh
```

脚本要求当前分支是 `personal/main` 且工作区干净。它拉取上游、展示上游变更与个人 patch 的文件交集，再 merge `origin/main`。`main` 只允许 fast-forward 更新；如果它有个人提交或正在其他 worktree 使用，脚本停止而不覆盖。

所有新 merge 都用 `--no-commit --no-ff`，不自动提交。发生冲突时保留现场并停止。检查每个冲突的复用结果，手动解决并仅暂存自己处理的明确路径；无冲突时也先检查 diff、验证，再显式提交完成 merge。脚本不会 rebase、stash、reset 或 force push。

首次运行前需要先将本目录的管理文件提交，否则脏工作区检查会拒绝同步。

## 验证

```bash
bash personal/verify.sh
```

验证与同步分开：检查仓库、个人目录的 lint/类型、同步安全性、个人重试策略、`deferTool`、custom-scroll、真实二进制和外部插件补丁。临时构建及外部包副本在结束时删除；不安装依赖、不运行依赖的安装脚本，不修改全局插件，也不调用真实模型 API。

外部插件默认位于 `~/.pi/agent/extensions/pi-tool-display`；其他安装位置可通过 `PI_TOOL_DISPLAY_DIR` 指定。缺少依赖、Bun、包或版本不匹配会明确失败，不静默跳过。
