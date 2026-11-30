import type { ReactNode } from "react";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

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

vi.mock("@/lib/api", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@/lib/api")>();
	return {
		...actual,
		apiFetch: apiFetchMock,
	};
});

import { ApiError } from "@/lib/api";
import IncidentHistoryPage from "../page";

const sampleMonitors = [
	{ id: "mon-1", name: "Primary API", url: "https://api.example.com" },
	{ id: "mon-2", name: "Web App", url: "https://app.example.com" },
];

const sampleIncidents = [
	{
		id: "inc-1",
		status: "OPEN" as const,
		failureCount: 4,
		durationMs: 125_000,
		startedAt: "2026-01-01T10:00:00.000Z",
		resolvedAt: null,
		monitor: {
			id: "mon-1",
			name: "Primary API",
			url: "https://api.example.com",
		},
	},
	{
		id: "inc-2",
		status: "RESOLVED" as const,
		failureCount: 2,
		durationMs: 65_000,
		startedAt: "2026-01-01T08:00:00.000Z",
		resolvedAt: "2026-01-01T08:01:05.000Z",
		monitor: {
			id: "mon-2",
			name: "Web App",
			url: "https://app.example.com",
		},
	},
];

describe("IncidentHistoryPage", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it("shows loading state initially and renders incidents with durations and links", async () => {
		apiFetchMock.mockImplementation(async (path: string) => {
			if (path.startsWith("/incidents")) {
				return {
					incidents: sampleIncidents,
					pagination: { page: 1, limit: 20, total: 2, totalPages: 1 },
				};
			}
			return { monitors: sampleMonitors };
		});

		render(<IncidentHistoryPage />);

		expect(screen.getByLabelText("Loading incidents")).toBeInTheDocument();

		expect(await screen.findByText("2 total incidents")).toBeInTheDocument();
		expect(screen.getAllByText("Primary API").length).toBeGreaterThan(0);
		expect(screen.getAllByText("2m 5s").length).toBeGreaterThan(0);
		expect(screen.getAllByText("1m 5s").length).toBeGreaterThan(0);
		expect(screen.getAllByText("OPEN").length).toBeGreaterThan(0);
		expect(screen.getAllByText("RESOLVED").length).toBeGreaterThan(0);
	});

	it("renders empty state when no incidents match", async () => {
		apiFetchMock.mockImplementation(async (path: string) => {
			if (path.startsWith("/incidents")) {
				return {
					incidents: [],
					pagination: { page: 1, limit: 20, total: 0, totalPages: 0 },
				};
			}
			return { monitors: sampleMonitors };
		});

		render(<IncidentHistoryPage />);

		expect(
			await screen.findByText("No incidents found"),
		).toBeInTheDocument();
		expect(
			screen.getByText("No incidents match the selected filters."),
		).toBeInTheDocument();
	});

	it("applies status and monitor filters and handles pagination", async () => {
		const user = userEvent.setup();
		apiFetchMock.mockImplementation(async (path: string) => {
			if (path.startsWith("/incidents")) {
				const url = new URL(`http://localhost${path}`);
				const page = Number(url.searchParams.get("page") ?? "1");
				return {
					incidents: sampleIncidents,
					pagination: { page, limit: 20, total: 40, totalPages: 2 },
				};
			}
			return { monitors: sampleMonitors };
		});

		render(<IncidentHistoryPage />);

		await screen.findByText("Page 1 of 2");

		// Go to page 2
		await user.click(screen.getByRole("button", { name: "Next" }));
		await waitFor(() => {
			expect(apiFetchMock).toHaveBeenCalledWith(
				"/incidents?page=2&limit=20",
				expect.any(Object),
			);
		});

		// Filter by status resets page to 1
		await user.selectOptions(
			screen.getByLabelText("Incident status"),
			"OPEN",
		);
		await waitFor(() => {
			expect(apiFetchMock).toHaveBeenCalledWith(
				"/incidents?page=1&limit=20&status=OPEN",
				expect.any(Object),
			);
		});

		// Filter by monitor resets page to 1
		await user.selectOptions(screen.getByLabelText("Monitor"), "mon-1");
		await waitFor(() => {
			expect(apiFetchMock).toHaveBeenCalledWith(
				"/incidents?page=1&limit=20&status=OPEN&monitorId=mon-1",
				expect.any(Object),
			);
		});
	});

	it("renders API error state and retries on button click", async () => {
		const user = userEvent.setup();
		apiFetchMock.mockRejectedValueOnce(new Error("Service unavailable"));

		render(<IncidentHistoryPage />);

		const alert = await screen.findByRole("alert");
		expect(alert).toHaveTextContent("Could not load incidents");
		expect(alert).toHaveTextContent("Service unavailable");

		apiFetchMock.mockImplementation(async (path: string) => {
			if (path.startsWith("/incidents")) {
				return {
					incidents: [],
					pagination: { page: 1, limit: 20, total: 0, totalPages: 0 },
				};
			}
			return { monitors: [] };
		});

		await user.click(screen.getByRole("button", { name: "Retry" }));
		expect(
			await screen.findByText("No incidents found"),
		).toBeInTheDocument();
	});

	it("redirects to /login on 401 ApiError", async () => {
		apiFetchMock.mockRejectedValueOnce(new ApiError("Unauthorized", 401));

		render(<IncidentHistoryPage />);

		await waitFor(() => {
			expect(replaceMock).toHaveBeenCalledWith("/login");
		});
	});
});
