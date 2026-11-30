import type { ReactNode } from "react";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("recharts", () => ({
	ResponsiveContainer: ({ children }: { children: ReactNode }) => (
		<div data-testid="responsive-container">{children}</div>
	),
	LineChart: ({
		data,
		children,
	}: {
		data: unknown[];
		children: ReactNode;
	}) => (
		<div data-testid="line-chart" data-points={JSON.stringify(data)}>
			{children}
		</div>
	),
	CartesianGrid: () => null,
	XAxis: ({
		tickFormatter,
	}: {
		tickFormatter?: (value: number) => string;
	}) => (
		<div data-testid="x-axis">
			{tickFormatter ? tickFormatter(1767261600000) : null}
		</div>
	),
	YAxis: () => null,
	Tooltip: ({
		labelFormatter,
		formatter,
	}: {
		labelFormatter?: (value: number) => string;
		formatter?: (value: number) => [string, string];
	}) => (
		<div data-testid="tooltip">
			{labelFormatter ? labelFormatter(1767261600000) : null}
			{formatter ? formatter(123).join(":") : null}
		</div>
	),
	Line: () => null,
}));

import ResponseTimeChart from "../response-time-chart";

describe("ResponseTimeChart", () => {
	it("renders loading state when loading is true", () => {
		render(<ResponseTimeChart checks={[]} loading />);

		expect(
			screen.getByText("Loading response-time data..."),
		).toBeInTheDocument();
		expect(screen.queryByTestId("line-chart")).not.toBeInTheDocument();
	});

	it("renders empty state when there are no valid successful checks", () => {
		render(
			<ResponseTimeChart
				checks={[
					{
						id: "failed",
						success: false,
						latencyMs: 120,
						checkedAt: "2026-01-01T10:00:00.000Z",
					},
					{
						id: "null-latency",
						success: true,
						latencyMs: null,
						checkedAt: "2026-01-01T10:01:00.000Z",
					},
					{
						id: "nan-latency",
						success: true,
						latencyMs: Number.NaN,
						checkedAt: "2026-01-01T10:02:00.000Z",
					},
				]}
			/>,
		);

		expect(
			screen.getByText(
				"No successful response-time data available for this period.",
			),
		).toBeInTheDocument();
	});

	it("filters invalid/failed checks, sorts chronologically, and does not mutate input", () => {
		const checks = [
			{
				id: "later-ok",
				success: true,
				latencyMs: 210,
				checkedAt: "2026-01-01T10:05:00.000Z",
			},
			{
				id: "failed-excluded",
				success: false,
				latencyMs: 500,
				checkedAt: "2026-01-01T10:03:00.000Z",
			},
			{
				id: "null-excluded",
				success: true,
				latencyMs: null,
				checkedAt: "2026-01-01T10:02:00.000Z",
			},
			{
				id: "inf-excluded",
				success: true,
				latencyMs: Number.POSITIVE_INFINITY,
				checkedAt: "2026-01-01T10:01:00.000Z",
			},
			{
				id: "earlier-ok",
				success: true,
				latencyMs: 95,
				checkedAt: "2026-01-01T10:00:00.000Z",
			},
		];

		const originalIds = checks.map((c) => c.id);

		render(<ResponseTimeChart checks={checks} />);

		expect(checks.map((c) => c.id)).toEqual(originalIds);

		const chart = screen.getByTestId("line-chart");
		const points = JSON.parse(
			chart.getAttribute("data-points") ?? "[]",
		) as Array<{ id: string; latency: number; timestamp: number }>;

		expect(points).toHaveLength(2);
		expect(points.map((p) => p.id)).toEqual(["earlier-ok", "later-ok"]);
		expect(points.map((p) => p.latency)).toEqual([95, 210]);
		expect(points[0].timestamp).toBeLessThan(points[1].timestamp);
	});
});
