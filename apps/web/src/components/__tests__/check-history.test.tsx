import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import CheckHistory from "../check-history";

describe("CheckHistory", () => {
	it("renders empty state when checks array is empty", () => {
		render(<CheckHistory checks={[]} />);

		expect(
			screen.getByText("No monitoring history available."),
		).toBeInTheDocument();
	});

	it("renders successful and failed checks with tooltips in chronological order without mutating input", () => {
		const checks = [
			{
				id: "newest-fail",
				success: false,
				statusCode: 500,
				checkedAt: "2026-01-01T10:02:00.000Z",
				errorMessage: "HTTP 500",
			},
			{
				id: "middle-fail-unknown",
				success: false,
				statusCode: null,
				checkedAt: "2026-01-01T10:01:00.000Z",
				errorMessage: null,
			},
			{
				id: "oldest-success",
				success: true,
				statusCode: 200,
				checkedAt: "2026-01-01T10:00:00.000Z",
				errorMessage: null,
			},
			{
				id: "even-older-success-no-code",
				success: true,
				statusCode: null,
				checkedAt: "2026-01-01T09:59:00.000Z",
				errorMessage: null,
			},
		];

		const snapshot = checks.map((c) => c.id);

		const { container } = render(<CheckHistory checks={checks} />);

		// Original input array must not be mutated.
		expect(checks.map((c) => c.id)).toEqual(snapshot);

		const bars = Array.from(container.querySelectorAll("[title]"));
		expect(bars).toHaveLength(4);

		// Reversed so oldest checks appear first (left-to-right).
		expect(bars[0]).toHaveClass("bg-emerald-500");
		expect(bars[0].getAttribute("title")).toContain(
			"Success (no status code)",
		);

		expect(bars[1]).toHaveClass("bg-emerald-500");
		expect(bars[1].getAttribute("title")).toContain("Success (200)");

		expect(bars[2]).toHaveClass("bg-red-500");
		expect(bars[2].getAttribute("title")).toContain(
			"Failed (unknown error)",
		);

		expect(bars[3]).toHaveClass("bg-red-500");
		expect(bars[3].getAttribute("title")).toContain("Failed (HTTP 500)");

		expect(screen.getByText("Older checks")).toBeInTheDocument();
		expect(screen.getByText("Latest checks")).toBeInTheDocument();
		expect(screen.getByText("Successful")).toBeInTheDocument();
		expect(screen.getByText("Failed")).toBeInTheDocument();
	});
});
