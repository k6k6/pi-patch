// Run personal policy tests and extension tests against workspace sources.
import { defineConfig, mergeConfig } from "vitest/config";
import customScrollConfig from "./extensions/custom-scroll/vitest.config.ts";

export default mergeConfig(
	customScrollConfig,
	defineConfig({
		test: {
			include: ["personal/**/*.test.ts"],
			restoreMocks: true,
			unstubEnvs: true,
			unstubGlobals: true,
		},
	}),
);
