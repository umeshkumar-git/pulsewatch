import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";

const webRoot = fileURLToPath(new URL(".", import.meta.url));

export default defineConfig({
	root: webRoot,
	plugins: [react()],
	resolve: {
		alias: {
			"@": fileURLToPath(new URL("./src", import.meta.url)),
		},
	},
	test: {
		include: ["src/**/__tests__/**/*.test.{ts,tsx}"],
		environment: "jsdom",
		globals: true,
		setupFiles: ["src/test/setup.ts"],
		clearMocks: true,
		restoreMocks: true,
		reporters: ["default"],
		coverage: {
			provider: "v8",
			reporter: ["text", "json-summary"],
			include: [
				"src/components/**/*.{ts,tsx}",
				"src/lib/**/*.{ts,tsx}",
				"src/app/login/page.tsx",
				"src/app/dashboard/page.tsx",
				"src/app/dashboard/incidents/page.tsx",
				"src/app/dashboard/status-pages/page.tsx",
				"src/app/status/[slug]/page.tsx",
			],
			exclude: ["src/**/__tests__/**", "src/test/**"],
		},
	},
});
