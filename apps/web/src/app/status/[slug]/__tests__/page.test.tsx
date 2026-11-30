import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { useParamsMock } = vi.hoisted(() => ({
	useParamsMock: vi.fn(() => ({ slug: "acme status" })),
}));

vi.mock("next/navigation", () => ({
	useParams: useParamsMock,
}));

import PublicStatusPageView from "../page";

function makePublicPage(overrides?: Partial<Record<string, unknown>>) {
	return {
		id: "page-1",
		title: "Acme Cloud Status",
		description: "Live uptime across Acme services.",
		slug: "acme status",
		createdAt: "2026-01-01T00:00:00.000Z",
		monitors: [
			{
				id: "mon-1",
				name: "API Gateway",
				status: "UP",
				lastCheckedAt: "2026-01-01T10:00:00.000Z",
				uptimePercentage: 100,
				totalChecks: 24,
				history: [
					{
						hour: "2026-01-01T09:00:00.000Z",
						totalChecks: 10,
						successfulChecks: 10,
						uptimePercentage: 100,
					},
					{
						hour: "2026-01-01T10:00:00.000Z",
						totalChecks: 0,
						successfulChecks: 0,
						uptimePercentage: null,
					},
				],
				incidents: [],
			},
		],
		...overrides,
	};
}

describe("PublicStatusPageView", () => {
	const fetchMock = vi.fn<typeof fetch>();

	beforeEach(() => {
		vi.clearAllMocks();
		useParamsMock.mockReturnValue({ slug: "acme status" });
		vi.stubGlobal("fetch", fetchMock);
	});

	afterEach(() => {
		vi.useRealTimers();
		vi.unstubAllGlobals();
	});

	it("shows loading state initially and encodes slug in API request", async () => {
		fetchMock.mockImplementation(() => new Promise(() => {}));

		render(<PublicStatusPageView />);

		expect(
			screen.getByText("Loading service status..."),
		).toBeInTheDocument();
		expect(fetchMock).toHaveBeenCalledWith(
			"http://localhost:5000/api/v1/status-pages/public/acme%20status",
			{ cache: "no-store" },
		);
	});

	it("renders operational status, uptime history, and empty incident state", async () => {
		fetchMock.mockResolvedValueOnce(
			new Response(
				JSON.stringify({
					success: true,
					data: { page: makePublicPage() },
				}),
				{ status: 200 },
			),
		);

		render(<PublicStatusPageView />);

		expect(
			await screen.findByText("Acme Cloud Status"),
		).toBeInTheDocument();
		expect(screen.getByText("All systems operational")).toBeInTheDocument();
		expect(screen.getByText("API Gateway")).toBeInTheDocument();
		expect(screen.getByText("100.00%")).toBeInTheDocument();
		expect(
			screen.getByRole("img", {
				name: "24-hour availability history for API Gateway",
			}),
		).toBeInTheDocument();
		expect(
			screen.getByText("No incidents have been recorded."),
		).toBeInTheDocument();
	});

	it("renders outage banner, paused and unknown statuses, and sorts/caps incidents at 10", async () => {
		const manyIncidents = Array.from({ length: 12 }, (_, idx) => ({
			id: `inc-${idx + 1}`,
			status: idx === 11 ? ("OPEN" as const) : ("RESOLVED" as const),
			failureCount: idx + 1,
			startedAt: new Date(
				Date.UTC(2026, 0, 1, idx, 0, 0),
			).toISOString(),
			resolvedAt:
				idx === 11
					? null
					: new Date(Date.UTC(2026, 0, 1, idx, 10, 0)).toISOString(),
		}));

		fetchMock.mockResolvedValueOnce(
			new Response(
				JSON.stringify({
					success: true,
					data: {
						page: makePublicPage({
							monitors: [
								{
									id: "mon-down",
									name: "Auth API",
									status: "DOWN",
									lastCheckedAt: null,
									uptimePercentage: 50,
									totalChecks: 2,
									history: [],
									incidents: manyIncidents,
								},
								{
									id: "mon-paused",
									name: "Batch Worker",
									status: "PAUSED",
									lastCheckedAt: null,
									uptimePercentage: null,
									totalChecks: 0,
									history: [],
									incidents: [],
								},
								{
									id: "mon-unknown",
									name: "New Endpoint",
									status: "UNKNOWN",
									lastCheckedAt: null,
									uptimePercentage: null,
									totalChecks: 0,
									history: [],
									incidents: [],
								},
							],
						}),
					},
				}),
				{ status: 200 },
			),
		);

		render(<PublicStatusPageView />);

		expect(
			await screen.findByText("Some systems are experiencing issues"),
		).toBeInTheDocument();
		expect(screen.getByText("Major outage")).toBeInTheDocument();
		expect(screen.getByText("Paused")).toBeInTheDocument();
		expect(screen.getByText("Unknown")).toBeInTheDocument();

		// Sorted newest first and capped at 10 incidents (10 Auth API headings in incidents + 1 in monitors = 11)
		const authApiMatches = screen.getAllByText("Auth API");
		expect(authApiMatches).toHaveLength(11);
		// Most recent incident (idx=11) is OPEN
		expect(screen.getByText("OPEN")).toBeInTheDocument();
	});

	it("renders paused overall banner and empty monitored-services state", async () => {
		fetchMock.mockResolvedValueOnce(
			new Response(
				JSON.stringify({
					success: true,
					data: {
						page: makePublicPage({
							monitors: [
								{
									id: "mon-paused",
									name: "Paused Service",
									status: "PAUSED",
									lastCheckedAt: null,
									uptimePercentage: null,
									totalChecks: 0,
									history: [],
									incidents: [],
								},
							],
						}),
					},
				}),
				{ status: 200 },
			),
		);

		render(<PublicStatusPageView />);
		expect(
			await screen.findByText("All monitored services are paused"),
		).toBeInTheDocument();

		fetchMock.mockResolvedValueOnce(
			new Response(
				JSON.stringify({
					success: true,
					data: {
						page: makePublicPage({ monitors: [] }),
					},
				}),
				{ status: 200 },
			),
		);

		render(<PublicStatusPageView />);
		expect(
			await screen.findByText("No services are currently listed."),
		).toBeInTheDocument();
	});

	it("renders unavailable message on 404 and handles malformed JSON", async () => {
		fetchMock.mockResolvedValueOnce(
			new Response(JSON.stringify({ message: "Status page not found" }), {
				status: 404,
			}),
		);

		render(<PublicStatusPageView />);
		expect(
			await screen.findByText("Status page unavailable"),
		).toBeInTheDocument();
		expect(
			screen.getByText("Status page not found"),
		).toBeInTheDocument();

		fetchMock.mockResolvedValueOnce(
			new Response("not-json", { status: 500 }),
		);
		render(<PublicStatusPageView />);
		expect(
			await screen.findByText("This status page could not be found."),
		).toBeInTheDocument();
	});

	it("auto-refreshes every 30s, cleans up interval on unmount, and ignores late responses", async () => {
		vi.useFakeTimers();
		const clearIntervalSpy = vi.spyOn(window, "clearInterval");

		let resolveSecond!: (res: Response) => void;
		fetchMock
			.mockResolvedValueOnce(
				new Response(
					JSON.stringify({
						success: true,
						data: { page: makePublicPage() },
					}),
					{ status: 200 },
				),
			)
			.mockImplementationOnce(
				() =>
					new Promise<Response>((resolve) => {
						resolveSecond = resolve;
					}),
			);

		const { unmount } = render(<PublicStatusPageView />);

		await act(async () => {
			await Promise.resolve();
			await Promise.resolve();
		});

		expect(fetchMock).toHaveBeenCalledTimes(1);

		await act(async () => {
			vi.advanceTimersByTime(30_000);
		});

		expect(fetchMock).toHaveBeenCalledTimes(2);

		unmount();
		expect(clearIntervalSpy).toHaveBeenCalled();

		await act(async () => {
			resolveSecond(
				new Response(
					JSON.stringify({
						success: true,
						data: { page: makePublicPage() },
					}),
					{ status: 200 },
				),
			);
			await Promise.resolve();
		});
	});
});
