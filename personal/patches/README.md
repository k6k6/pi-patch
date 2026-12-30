# External package patches

## pi-tool-display

- 包：`pi-tool-display@0.5.0`。
- 当前安装：`~/.pi/agent/extensions/pi-tool-display`，不是旧的 `~/.pi/agent/npm/node_modules/pi-tool-display`。
- 补丁：`pi-tool-display-register-tool-renderer.patch`，从原有全局补丁归档，仅统一 CRLF/LF 行尾并补齐新增文件的 Git mode 元数据，代码和测试逻辑未改。
- 用途：迁移到 `pi.registerToolRenderer()`，不替换工具执行器；保留显式 adapter 和 write 快照行为。
- 补丁同时包含 `tests/tool-renderers.test.ts` 和 `tests/run-workspace-tests.mjs`。

此次只归档及验证，没有对运行中的全局插件应用补丁或修改其配置。

## 显式应用

先确认版本，再检查补丁。以下命令只用于你明确要部署的时候：

```bash
cd ~/.pi/agent/extensions/pi-tool-display
node -p 'JSON.parse(require("node:fs").readFileSync("package.json", "utf8")).version'
GIT_CEILING_DIRECTORIES="$(dirname "$(pwd -P)")" git apply --check /home/kong/pi-mono/personal/patches/pi-tool-display-register-tool-renderer.patch
GIT_CEILING_DIRECTORIES="$(dirname "$(pwd -P)")" git apply /home/kong/pi-mono/personal/patches/pi-tool-display-register-tool-renderer.patch
node tests/run-workspace-tests.mjs /home/kong/pi-mono
```

`GIT_CEILING_DIRECTORIES` 防止安装目录所属的父级 dotfiles 仓库让 Git 静默跳过所有补丁文件。不能只看 `git apply --check` 的退出码；要确认实际目标文件和测试存在。

应用后 `/reload` 或重启 pi。升级包可能覆盖已部署补丁，需重新检查；不要强行套用不同版本。

## 无侵入验证

`bash personal/verify.sh` 检查包名和精确版本，将包的发布文件复制到临时目录，确认补丁可应用或已完整应用，再运行补丁内的回归测试。它不会修改安装目录或执行 `postinstall`。

其他安装位置可通过 `PI_TOOL_DISPLAY_DIR=/绝对路径 bash personal/verify.sh` 指定。缺失包、版本不匹配、部分应用或测试失败都作为失败报告。
