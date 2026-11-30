import type { ReactNode } from "react";
import {
	act,
	render,
	screen,
	waitFor,
	fireEvent,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { replaceMock, routerMock, apiFetchMock } = vi.hoisted(() => {
	const replace = vi.fn();
	return {
		replaceMock: replace,
		routerMock: { replace },
		apiFetchMock: vi.fn(),
	};
});

vi.mock("next/navigation", () => ({
	useRouter: () => routerMock,
}));

vi.mock("next/link", () => ({
	default: ({
		href,
		children,
		...props
	}: {
		href: string;
		children: ReactNode;
	}) => (
		<a href={href} {...props}>
			{children}
		</a>
	),
}));

vi.mock("@/components/response-time-chart", () => ({
	default: ({
		loading,
		checks,
	}: {
		loading?: boolean;
		checks: unknown[];
	}) => (
		<div
			data-testid="response-time-chart"
			data-loading={String(Boolean(loading))}
			data-count={String(checks.length)}
		/>
	),
}));

vi.mock("@/components/check-history", () => ({
	default: ({ checks }: { checks: unknown[] }) => (
		<div data-testid="check-history" data-count={String(checks.length)} />
	),
}));

vi.mock("@/lib/api", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@/lib/api")>();
	return {
		...actual,
		apiFetch: apiFetchMock,
	};
});

import { ApiError } from "@/lib/api";
import DashboardPage from "../page";

function makeDashboardResponse(overrides?: Partial<Record<string, unknown>>) {
	return {
		summary: {
			totalMonitors: 2,
			upMonitors: 1,
			downMonitors: 1,
			pausedMonitors: 0,
			unknownMonitors: 0,
			activeIncidents: 1,
			totalChecks: 100,
			successfulChecks: 95,
			failedChecks: 5,
			uptimePercentage: 95.0,
			latency: {
				sampleCount: 95,
				averageMs: 42.5,
				minMs: 10,
				maxMs: 180,
				p50Ms: 38,
				p95Ms: 110.2,
				p99Ms: 165,
			},
		},
		monitors: [
			{
				id: "mon-1",
				name: "Core API",
				url: "https://api.example.com",
				method: "GET",
				status: "UP",
				enabled: true,
				intervalSeconds: 60,
				timeoutMs: 5000,
				failureThreshold: 3,
				recoveryThreshold: 2,
				lastCheckedAt: "2026-01-01T10:00:00.000Z",
				nextCheckAt: "2026-01-01T10:01:00.000Z",
				createdAt: "2026-01-01T00:00:00.000Z",
				uptimePercentage: 99.5,
			},
			{
				id: "mon-2",
				name: "Billing Service",
				url: "https://billing.example.com",
				method: "GET",
				status: "DOWN",
				enabled: true,
				intervalSeconds: 30,
				timeoutMs: 5000,
				failureThreshold: 2,
				recoveryThreshold: 2,
				lastCheckedAt: "2026-01-01T10:00:00.000Z",
				nextCheckAt: "2026-01-01T10:00:30.000Z",
				createdAt: "2026-01-01T00:00:00.000Z",
				uptimePercentage: 90.5,
			},
		],
		incidents: [
			{
				id: "inc-1",
				status: "OPEN",
				failureCount: 3,
				durationMs: 60_000,
				startedAt: "2026-01-01T09:59:00.000Z",
				resolvedAt: null,
				monitor: {
					id: "mon-2",
					name: "Billing Service",
					url: "https://billing.example.com",
				},
			},
		],
		recentChecks: [
			{
				id: "chk-1",
				monitorId: "mon-1",
				statusCode: 200,
				latencyMs: 40,
				success: true,
				errorMessage: null,
				checkedAt: "2026-01-01T10:00:00.000Z",
			},
		],
		pagination: {
			page: 1,
			limit: 50,
			total: 2,
			totalPages: 1,
		},
		calculatedAt: "2026-01-01T10:00:00.000Z",
		...overrides,
	};
}

function makeUptimeResponse(monitorId: string, periodHours: number) {
	return {
		monitor: { id: monitorId, name: "Monitor" },
		periodHours,
		totalChecks: 10,
		successfulChecks: 10,
		failedChecks: 0,
		uptimePercentage: 100,
		latency: {
			sampleCount: 10,
			averageMs: 35.4,
			minMs: 12,
			maxMs: 80,
			p50Ms: 33,
			p95Ms: 75,
			p99Ms: 79,
		},
		checks: [
			{
				id: `c-${monitorId}-${periodHours}`,
				statusCode: 200,
				latencyMs: 35,
				success: true,
				errorMessage: null,
				checkedAt: "2026-01-01T10:00:00.000Z",
			},
		],
		calculatedAt: "2026-01-01T10:00:00.000Z",
	};
}

describe("DashboardPage", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		apiFetchMock.mockReset();
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it("renders initial loading skeleton before data resolves", () => {
		apiFetchMock.mockImplementation(() => new Promise(() => {}));

		const { container } = render(<DashboardPage />);
		expect(container.querySelector(".animate-pulse")).not.toBeNull();
	});

	it("loads dashboard summary metrics, monitors, incidents, and analytics", async () => {
		apiFetchMock.mockImplementation(async (path: string) => {
			if (path.startsWith("/monitors/dashboard")) {
				return makeDashboardResponse();
			}
			return makeUptimeResponse("mon-1", 24);
		});

		render(<DashboardPage />);

		expect(await screen.findByText("Dashboard")).toBeInTheDocument();
		expect(screen.getByText("95.00%")).toBeInTheDocument();
		expect(screen.getByText("42.5 ms")).toBeInTheDocument();
		expect(screen.getByText("110.2 ms")).toBeInTheDocument();
		expect(screen.getByText("1 active")).toBeInTheDocument();
		expect(screen.getByText("OPEN · 3 failures")).toBeInTheDocument();
		expect(screen.getByText("Every 60s")).toBeInTheDocument();
		expect(screen.getByText("Every 30s")).toBeInTheDocument();

		await waitFor(() => {
			expect(screen.getByTestId("response-time-chart")).toHaveAttribute(
				"data-loading",
				"false",
			);
		});
	});

	it("renders empty monitor and empty incident states", async () => {
		apiFetchMock.mockResolvedValueOnce(
			makeDashboardResponse({
				summary: {
					totalMonitors: 0,
					upMonitors: 0,
					downMonitors: 0,
					pausedMonitors: 0,
					unknownMonitors: 0,
					activeIncidents: 0,
					totalChecks: 0,
					successfulChecks: 0,
					failedChecks: 0,
					uptimePercentage: null,
					latency: {
						sampleCount: 0,
						averageMs: null,
						minMs: null,
						maxMs: null,
						p50Ms: null,
						p95Ms: null,
						p99Ms: null,
					},
				},
				monitors: [],
				incidents: [],
				recentChecks: [],
				pagination: { page: 1, limit: 50, total: 0, totalPages: 0 },
			}),
		);

		render(<DashboardPage />);

		expect(await screen.findByText("No monitors yet")).toBeInTheDocument();
		expect(screen.getByText("No open incidents")).toBeInTheDocument();
		expect(
			screen.getByText("Add a monitor to view response-time analytics."),
		).toBeInTheDocument();
	});

	it("renders error screen when initial load fails and redirects on 401", async () => {
		apiFetchMock.mockRejectedValue(new Error("Backend down"));

		render(<DashboardPage />);

		expect(
			await screen.findByText("Dashboard unavailable"),
		).toBeInTheDocument();
		expect(screen.getByText("Backend down")).toBeInTheDocument();

		apiFetchMock.mockRejectedValue(new ApiError("Expired", 401));
		fireEvent.click(screen.getByRole("button", { name: "Try again" }));

		await waitFor(() => {
			expect(replaceMock).toHaveBeenCalledWith("/login");
		});
	});

	it("handles monitor selection, time-range switching, and analytics error state", async () => {
		apiFetchMock.mockImplementation(async (path: string) => {
			if (path.startsWith("/monitors/dashboard")) {
				return makeDashboardResponse();
			}
			if (path.includes("/mon-2/uptime?hours=168")) {
				throw new Error("Analytics timeout");
			}
			const match = path.match(
				/\/monitors\/([^/]+)\/uptime\?hours=(\d+)/,
			);
			return makeUptimeResponse(
				match?.[1] ?? "mon-1",
				Number(match?.[2] ?? 24),
			);
		});

		render(<DashboardPage />);

		await screen.findByText("Dashboard");

		fireEvent.change(screen.getByLabelText("Select monitor"), {
			target: { value: "mon-2" },
		});

		await waitFor(() => {
			expect(apiFetchMock).toHaveBeenCalledWith(
				"/monitors/mon-2/uptime?hours=24",
			);
		});

		fireEvent.click(screen.getByRole("button", { name: "7 days" }));

		const alert = await screen.findByRole("alert");
		expect(alert).toHaveTextContent("Analytics timeout");
	});

	it("preserves previously loaded data when a subsequent refresh fails", async () => {
		let calls = 0;
		apiFetchMock.mockImplementation(async (path: string) => {
			if (path.startsWith("/monitors/dashboard")) {
				calls += 1;
				if (calls === 1) {
					return makeDashboardResponse();
				}
				throw new Error("Refresh failed");
			}
			return makeUptimeResponse("mon-1", 24);
		});

		render(<DashboardPage />);
		await screen.findByText("Dashboard");

		fireEvent.click(screen.getByRole("button", { name: "Refresh" }));

		const alert = await screen.findByRole("alert");
		expect(alert).toHaveTextContent(
			"Refresh failed Showing the last successfully loaded data.",
		);
		expect(
			screen.getByRole("link", { name: "Core API" }),
		).toBeInTheDocument();
	});

	it("clears the auto-refresh interval on unmount and ignores late responses", async () => {
		vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
		const clearIntervalSpy = vi.spyOn(window, "clearInterval");

		let dashboardCalls = 0;
		let resolvePending!: (value: unknown) => void;
		apiFetchMock.mockImplementation((path: string) => {
			if (path.startsWith("/monitors/dashboard")) {
				dashboardCalls += 1;
				if (dashboardCalls === 1) {
					return Promise.resolve(makeDashboardResponse());
				}
				return new Promise((resolve) => {
					resolvePending = resolve;
				});
			}
			return Promise.resolve(makeUptimeResponse("mon-1", 24));
		});

		const { unmount } = render(<DashboardPage />);

		await screen.findByText("Dashboard");
		expect(dashboardCalls).toBe(1);

		act(() => {
			vi.advanceTimersByTime(30_000);
		});

		expect(dashboardCalls).toBe(2);

		unmount();
		expect(clearIntervalSpy).toHaveBeenCalled();

		vi.useRealTimers();

		// Resolving after unmount should not throw or trigger state updates.
		resolvePending?.(makeDashboardResponse());
		await Promise.resolve();
	});
});
