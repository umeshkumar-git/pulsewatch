export type MonitorStatus = "UNKNOWN" | "UP" | "DOWN" | "PAUSED";

export interface Monitor {
	id: string;
	name: string;
	url: string;
	method: "GET" | "HEAD";
	status: MonitorStatus;
	enabled: boolean;
	intervalSeconds: number;
	timeoutMs: number;
	failureThreshold: number;
	recoveryThreshold: number;
	lastCheckedAt: string | null;
	nextCheckAt: string | null;
	createdAt: string;
	_count?: {
		checkResults: number;
		incidents: number;
	};
}

export interface CheckResult {
	id: string;
	statusCode: number | null;
	latencyMs: number | null;
	success: boolean;
	errorMessage: string | null;
	checkedAt: string;
}

export interface Incident {
	id: string;
	status: "OPEN" | "RESOLVED";
	failureCount: number;
	durationMs: number;
	startedAt: string;
	resolvedAt: string | null;
	monitor: {
		id: string;
		name: string;
		url: string;
	};
}

export interface LatencyStatistics {
	sampleCount: number;
	averageMs: number | null;
	minMs: number | null;
	maxMs: number | null;
	p50Ms: number | null;
	p95Ms: number | null;
	p99Ms: number | null;
}

export interface UptimeData {
	monitor: Monitor;
	periodHours: number;
	totalChecks: number;
	successfulChecks: number;
	failedChecks: number;
	uptimePercentage: number | null;
	latency: LatencyStatistics;
	checks: CheckResult[];
	calculatedAt: string;
}
export interface PublicStatusMonitor {
	id: string;
	name: string;
	status: MonitorStatus;
	lastCheckedAt: string | null;
	uptimePercentage: number | null;
	totalChecks: number;
	history: {
		hour: string;
		totalChecks: number;
		successfulChecks: number;
		uptimePercentage: number | null;
	}[];
	incidents: {
		id: string;
		status: "OPEN" | "RESOLVED";
		failureCount: number;
		startedAt: string;
		resolvedAt: string | null;
	}[];
}

export interface PublicStatusPage {
	id: string;
	title: string;
	description: string | null;
	slug: string;
	createdAt: string;
	monitors: PublicStatusMonitor[];
}

export interface DashboardSummary {
	totalMonitors: number;
	upMonitors: number;
	downMonitors: number;
	pausedMonitors: number;
	unknownMonitors: number;
	activeIncidents: number;
	totalChecks: number;
	successfulChecks: number;
	failedChecks: number;
	uptimePercentage: number | null;
	latency: LatencyStatistics;
}

export interface DashboardMonitor extends Monitor {
	uptimePercentage: number | null;
}

export interface DashboardCheck extends CheckResult {
	monitorId: string;
}
