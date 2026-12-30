import { defineConfig, mergeConfig } from "vitest/config";
import codingAgentConfig from "../../../packages/coding-agent/vitest.config.ts";
import { workspaceSourcePaths } from "../../../vitest.base.ts";

export default mergeConfig(
	codingAgentConfig,
	defineConfig({
		resolve: {
			alias: [
				{
					find: /^@earendil-works\/pi-coding-agent$/,
					replacement: workspaceSourcePaths.codingAgentIndex,
				},
			],
		},
	}),
);
