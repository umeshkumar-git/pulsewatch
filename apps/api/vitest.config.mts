import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

const apiRoot = fileURLToPath(new URL(".", import.meta.url));

export default defineConfig({
	root: apiRoot,

	test: {
		include: ["tests/unit/**/*.test.ts"],
		environment: "node",
		globals: true,
		clearMocks: true,
		restoreMocks: true,
		reporters: ["default"],
		coverage: {
			provider: "v8",
			reporter: ["text", "json-summary"],
			include: ["src/**/*.ts"],
			exclude: [
				"src/generated/**",
				"src/server.ts",
				"src/workers/*.worker.ts",
				"src/queues/compare-schedulers.ts",
				"src/queues/inspect-schedulers.ts",
				"src/queues/repair-scheduler.ts",
			],
		},
	},
});
