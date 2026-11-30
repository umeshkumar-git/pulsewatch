import type { ReactNode } from "react";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { replaceMock, apiFetchMock } = vi.hoisted(() => ({
	replaceMock: vi.fn(),
	apiFetchMock: vi.fn(),
}));

vi.mock("next/navigation", () => ({
	useRouter: () => ({
		replace: replaceMock,
	}),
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
import StatusPagesManagement from "../page";

const sampleMonitors = [
	{
		id: "mon-1",
		name: "Public API",
		url: "https://api.example.com",
		method: "GET" as const,
		status: "UP" as const,
		enabled: true,
		intervalSeconds: 60,
		timeoutMs: 5000,
		failureThreshold: 3,
		recoveryThreshold: 2,
		lastCheckedAt: null,
		nextCheckAt: null,
		createdAt: "2026-01-01T00:00:00.000Z",
	},
	{
		id: "mon-2",
		name: "Web Portal",
		url: "https://web.example.com",
		method: "GET" as const,
		status: "UP" as const,
		enabled: true,
		intervalSeconds: 60,
		timeoutMs: 5000,
		failureThreshold: 3,
		recoveryThreshold: 2,
		lastCheckedAt: null,
		nextCheckAt: null,
		createdAt: "2026-01-01T00:00:00.000Z",
	},
];

const samplePages = [
	{
		id: "page-1",
		title: "Acme Status",
		description: "Core services",
		slug: "acme-status",
		isPublic: true,
		createdAt: "2026-01-01T00:00:00.000Z",
		monitors: [
			{
				monitorId: "mon-1",
				monitor: {
					id: "mon-1",
					name: "Public API",
					url: "https://api.example.com",
					status: "UP",
					enabled: true,
					lastCheckedAt: null,
				},
			},
		],
	},
];

describe("StatusPagesManagement", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it("shows loading state initially and renders empty status-page and monitor states", async () => {
		apiFetchMock.mockImplementation(async (path: string) => {
			if (path === "/status-pages") return { pages: [] };
			return { monitors: [], pagination: {} };
		});

		render(<StatusPagesManagement />);
		expect(screen.getByText("Loading status pages...")).toBeInTheDocument();

		expect(
			await screen.findByText("No status pages yet"),
		).toBeInTheDocument();
		expect(
			screen.getByText(
				"You have no monitors yet. Create a monitor first.",
			),
		).toBeInTheDocument();
		expect(
			screen.getByRole("button", { name: "Create status page" }),
		).toBeDisabled();
	});

	it("validates monitor selection and slug, creates a status page with POST payload, and resets form", async () => {
		const user = userEvent.setup();
		let pagesState: typeof samplePages = [];

		apiFetchMock.mockImplementation(
			async (path: string, init?: RequestInit) => {
				if (path === "/status-pages" && init?.method === "POST") {
					pagesState = samplePages;
					return { page: samplePages[0] };
				}
				if (path === "/status-pages") {
					return { pages: pagesState };
				}
				return { monitors: sampleMonitors, pagination: {} };
			},
		);

		render(<StatusPagesManagement />);
		await screen.findByText("No status pages yet");

		// Missing monitor selection
		await user.type(screen.getByLabelText("Page title"), "Acme Status");
		await user.click(
			screen.getByRole("button", { name: "Create status page" }),
		);
		expect(await screen.findByRole("alert")).toHaveTextContent(
			"Select at least one monitor.",
		);

		// Invalid slug validation
		await user.click(screen.getByLabelText(/Public API/));
		await user.type(
			screen.getByLabelText("Custom public URL slug (optional)"),
			"Invalid_Slug!",
		);
		await user.click(
			screen.getByRole("button", { name: "Create status page" }),
		);
		expect(await screen.findByRole("alert")).toHaveTextContent(
			"Slug must be 3–100 characters",
		);

		// Valid submission
		const slugInput = screen.getByLabelText(
			"Custom public URL slug (optional)",
		);
		await user.clear(slugInput);
		await user.type(slugInput, "acme-status");
		await user.type(
			screen.getByLabelText("Description"),
			"Core services",
		);
		await user.click(
			screen.getByRole("button", { name: "Create status page" }),
		);

		await waitFor(() => {
			expect(apiFetchMock).toHaveBeenCalledWith("/status-pages", {
				method: "POST",
				body: JSON.stringify({
					title: "Acme Status",
					description: "Core services",
					slug: "acme-status",
					monitorIds: ["mon-1"],
				}),
			});
		});

		expect(await screen.findByRole("status")).toHaveTextContent(
			"Status page created successfully.",
		);
		expect(screen.getByLabelText("Page title")).toHaveValue("");
		expect(screen.getByLabelText("Description")).toHaveValue("");
		expect(
			screen.getByLabelText("Custom public URL slug (optional)"),
		).toHaveValue("");
	});

	it("edits an existing status page with PATCH and PUT payloads", async () => {
		const user = userEvent.setup();

		apiFetchMock.mockImplementation(async (path: string) => {
			if (path === "/status-pages") return { pages: samplePages };
			if (path.startsWith("/monitors"))
				return { monitors: sampleMonitors, pagination: {} };
			return {};
		});

		render(<StatusPagesManagement />);
		await screen.findByText("Acme Status");

		await user.click(screen.getByRole("button", { name: "Edit" }));

		const editTitle = screen.getByLabelText("Page title", {
			selector: "#edit-title-page-1",
		});
		await user.clear(editTitle);
		await user.type(editTitle, "Updated Status");

		const editSlug = screen.getByLabelText("Public URL slug");
		await user.clear(editSlug);
		await user.type(editSlug, "updated-status");

		const checkboxes = screen.getAllByRole("checkbox", {
			name: /Web Portal/,
		});
		await user.click(checkboxes[checkboxes.length - 1]);

		await user.click(screen.getByRole("button", { name: "Save changes" }));

		await waitFor(() => {
			expect(apiFetchMock).toHaveBeenCalledWith("/status-pages/page-1", {
				method: "PATCH",
				body: JSON.stringify({
					title: "Updated Status",
					description: "Core services",
					slug: "updated-status",
				}),
			});
			expect(apiFetchMock).toHaveBeenCalledWith(
				"/status-pages/page-1/monitors",
				{
					method: "PUT",
					body: JSON.stringify({
						monitorIds: ["mon-1", "mon-2"],
					}),
				},
			);
		});

		expect(await screen.findByRole("status")).toHaveTextContent(
			"Status page updated successfully.",
		);
	});

	it("toggles visibility, handles delete confirmation/cancellation, and copies public URL", async () => {
		const user = userEvent.setup();
		const confirmSpy = vi.spyOn(window, "confirm");
		const writeTextMock = vi.fn().mockResolvedValue(undefined);
		Object.defineProperty(navigator, "clipboard", {
			value: { writeText: writeTextMock },
			configurable: true,
		});

		apiFetchMock.mockImplementation(async (path: string) => {
			if (path === "/status-pages") return { pages: samplePages };
			if (path.startsWith("/monitors"))
				return { monitors: sampleMonitors, pagination: {} };
			return {};
		});

		render(<StatusPagesManagement />);
		await screen.findByText("Acme Status");

		// Visibility toggle
		await user.click(screen.getByRole("button", { name: "Make private" }));
		await waitFor(() => {
			expect(apiFetchMock).toHaveBeenCalledWith("/status-pages/page-1", {
				method: "PATCH",
				body: JSON.stringify({ isPublic: false }),
			});
		});

		// Clipboard copy success and failure
		await user.click(
			screen.getByRole("button", { name: "Copy public URL" }),
		);
		expect(writeTextMock).toHaveBeenCalledWith(
			`${window.location.origin}/status/acme-status`,
		);
		expect(await screen.findByRole("status")).toHaveTextContent(
			"Public status page URL copied.",
		);

		writeTextMock.mockRejectedValueOnce(new Error("Clipboard denied"));
		await user.click(
			screen.getByRole("button", { name: "Copy public URL" }),
		);
		expect(await screen.findByRole("alert")).toHaveTextContent(
			"Clipboard access failed. Copy the URL manually.",
		);

		// Delete cancelled
		confirmSpy.mockReturnValueOnce(false);
		await user.click(screen.getByRole("button", { name: "Delete" }));
		expect(apiFetchMock).not.toHaveBeenCalledWith(
			"/status-pages/page-1",
			expect.objectContaining({ method: "DELETE" }),
		);

		// Delete confirmed
		confirmSpy.mockReturnValueOnce(true);
		await user.click(screen.getByRole("button", { name: "Delete" }));
		await waitFor(() => {
			expect(apiFetchMock).toHaveBeenCalledWith("/status-pages/page-1", {
				method: "DELETE",
			});
		});
		expect(await screen.findByRole("status")).toHaveTextContent(
			"Status page deleted.",
		);
	});

	it("displays API error and redirects to /login on 401", async () => {
		apiFetchMock.mockRejectedValueOnce(new Error("Server error"));

		render(<StatusPagesManagement />);
		expect(await screen.findByRole("alert")).toHaveTextContent(
			"Server error",
		);

		vi.clearAllMocks();
		apiFetchMock.mockRejectedValueOnce(new ApiError("Unauthorized", 401));
		render(<StatusPagesManagement />);

		await waitFor(() => {
			expect(replaceMock).toHaveBeenCalledWith("/login");
		});
	});
});

