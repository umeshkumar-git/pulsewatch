"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { apiFetch, ApiError } from "@/lib/api";
import type { Incident, Monitor } from "@/lib/types";

interface IncidentResponse {
        incidents: Incident[];
        pagination: {
                page: number;
                limit: number;
                total: number;
                totalPages: number;
        };
}

interface MonitorResponse {
        monitors: Monitor[];
}

const PAGE_SIZE = 20;

function formatDate(value: string | null): string {
        if (!value) return "—";
        const date = new Date(value);
        return Number.isNaN(date.getTime()) ? "Unknown" : date.toLocaleString();
}

function formatDuration(milliseconds: number): string {
        const totalSeconds = Math.max(0, Math.floor(milliseconds / 1000));
        const days = Math.floor(totalSeconds / 86400);
        const hours = Math.floor((totalSeconds % 86400) / 3600);
        const minutes = Math.floor((totalSeconds % 3600) / 60);
        const seconds = totalSeconds % 60;

        if (days) return `${days}d ${hours}h ${minutes}m`;
        if (hours) return `${hours}h ${minutes}m`;
        if (minutes) return `${minutes}m ${seconds}s`;
        return `${seconds}s`;
}

function StatusBadge({ status }: { status: Incident["status"] }) {
        const isOpen = status === "OPEN";

        return (
                <span
                        className={`inline-flex items-center gap-2 rounded-full px-3 py-1 text-xs font-semibold ${
                                isOpen
                                        ? "bg-red-500/10 text-red-400 ring-1 ring-red-500/20"
                                        : "bg-emerald-500/10 text-emerald-400 ring-1 ring-emerald-500/20"
                        }`}
                >
                        <span
                                className={`h-1.5 w-1.5 rounded-full ${
                                        isOpen ? "bg-red-400" : "bg-emerald-400"
                                }`}
                        />
                        {status}
                </span>
        );
}

export default function IncidentHistoryPage() {
        const router = useRouter();

        const [incidents, setIncidents] = useState<Incident[]>([]);
        const [monitors, setMonitors] = useState<Monitor[]>([]);
        const [page, setPage] = useState(1);
        const [status, setStatus] = useState("");
        const [monitorId, setMonitorId] = useState("");
        const [pagination, setPagination] = useState<IncidentResponse["pagination"]>({
                page: 1,
                limit: PAGE_SIZE,
                total: 0,
                totalPages: 0,
        });
        const [loading, setLoading] = useState(true);
        const [error, setError] = useState("");


        const loadData = useCallback(async (signal?: AbortSignal) => {
                setLoading(true);
                setError("");

                const params = new URLSearchParams({
                        page: String(page),
                        limit: String(PAGE_SIZE),
                });

                if (status) params.set("status", status);
                if (monitorId) params.set("monitorId", monitorId);

                try {
                        const [incidentData, monitorData] = await Promise.all([
                                apiFetch<IncidentResponse>(
                                        `/incidents?${params.toString()}`,
                                        { signal },
                                ),
                                apiFetch<MonitorResponse>(
                                        "/monitors?page=1&limit=100",
                                        { signal },
                                ),
                        ]);

                        if (signal?.aborted) return;

                        setIncidents(incidentData.incidents);
                        setPagination(incidentData.pagination);
                        setMonitors(monitorData.monitors);
                } catch (err) {
                        if (signal?.aborted) return;

                        if (err instanceof ApiError && err.status === 401) {
                                router.replace("/login");
                                return;
                        }

                        setError(
                                err instanceof Error
                                        ? err.message
                                        : "Unable to load incident history.",
                        );
                } finally {
                        if (!signal?.aborted) {
                                setLoading(false);
                        }
                }
        }, [page, status, monitorId, router]);

        useEffect(() => {
                const controller = new AbortController();

                const timeoutId = setTimeout(() => {
                        void loadData(controller.signal);
                }, 0);

                return () => {
                        clearTimeout(timeoutId);
                        controller.abort();
                };
        }, [loadData]);

        function changeStatus(value: string) {
                setStatus(value);
                setPage(1);
        }

        function changeMonitor(value: string) {
                setMonitorId(value);
                setPage(1);
        }

        return (
                <main className="min-h-screen bg-slate-950 px-4 py-8 text-white sm:px-6">
                        <div className="mx-auto max-w-7xl space-y-8">
                                <header className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
                                        <div>
                                                <Link
                                                        href="/dashboard"
                                                        className="text-sm text-cyan-400 transition hover:text-cyan-300"
                                                >
                                                        ← Back to dashboard
                                                </Link>
                                                <p className="mt-5 text-xs font-semibold uppercase tracking-[0.2em] text-cyan-400">
                                                        Monitoring
                                                </p>
                                                <h1 className="mt-2 text-3xl font-bold tracking-tight sm:text-4xl">
                                                        Incident history
                                                </h1>
                                                <p className="mt-2 text-sm text-slate-400">
                                                        Review outages, recovery times, and monitor failures.
                                                </p>
                                        </div>

                                        <button
                                                type="button"
                                                onClick={() => void loadData()}
                                                disabled={loading}
                                                className="rounded-lg border border-slate-700 bg-slate-900 px-4 py-2.5 text-sm font-semibold text-slate-200 transition hover:border-cyan-500 hover:text-cyan-300 disabled:cursor-not-allowed disabled:opacity-50"
                                        >
                                                {loading ? "Refreshing…" : "Refresh"}
                                        </button>
                                </header>

                                <section className="grid gap-4 rounded-xl border border-slate-800 bg-slate-900 p-4 sm:grid-cols-2">
                                        <label className="space-y-2 text-sm">
                                                <span className="font-medium text-slate-300">
                                                        Incident status
                                                </span>
                                                <select
                                                        value={status}
                                                        onChange={(event) => changeStatus(event.target.value)}
                                                        className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2.5 text-white outline-none focus:border-cyan-500"
                                                >
                                                        <option value="">All statuses</option>
                                                        <option value="OPEN">Open</option>
                                                        <option value="RESOLVED">Resolved</option>
                                                </select>
                                        </label>

                                        <label className="space-y-2 text-sm">
                                                <span className="font-medium text-slate-300">
                                                        Monitor
                                                </span>
                                                <select
                                                        value={monitorId}
                                                        onChange={(event) => changeMonitor(event.target.value)}
                                                        className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2.5 text-white outline-none focus:border-cyan-500"
                                                >
                                                        <option value="">All monitors</option>
                                                        {monitors.map((monitor) => (
                                                                <option key={monitor.id} value={monitor.id}>
                                                                        {monitor.name}
                                                                </option>
                                                        ))}
                                                </select>
                                        </label>
                                </section>

                                {error && (
                                        <section
                                                role="alert"
                                                className="rounded-xl border border-red-500/30 bg-red-500/10 p-5"
                                        >
                                                <p className="font-semibold text-red-400">
                                                        Could not load incidents
                                                </p>
                                                <p className="mt-1 text-sm text-red-300">{error}</p>
                                                <button
                                                        type="button"
                                                        onClick={() => void loadData()}
                                                        className="mt-4 rounded-lg border border-red-500/40 px-4 py-2 text-sm font-semibold text-red-300 hover:bg-red-500/10"
                                                >
                                                        Retry
                                                </button>
                                        </section>
                                )}

                                <section className="overflow-hidden rounded-xl border border-slate-800 bg-slate-900">
                                        <div className="flex flex-col gap-1 border-b border-slate-800 px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
                                                <h2 className="font-semibold text-white">
                                                        Recorded incidents
                                                </h2>
                                                <p className="text-xs text-slate-500">
                                                        {pagination.total} total incidents
                                                </p>
                                        </div>

                                        {loading ? (
                                                <div className="space-y-3 p-5" aria-label="Loading incidents">
                                                        {Array.from({ length: 5 }).map((_, index) => (
                                                                <div
                                                                        key={index}
                                                                        className="h-24 animate-pulse rounded-lg bg-slate-800/70"
                                                                />
                                                        ))}
                                                </div>
                                        ) : !error && incidents.length === 0 ? (
                                                <div className="px-5 py-16 text-center">
                                                        <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-slate-800 text-xl text-slate-400">
                                                                ✓
                                                        </div>
                                                        <h3 className="mt-4 font-semibold text-white">
                                                                No incidents found
                                                        </h3>
                                                        <p className="mt-2 text-sm text-slate-400">
                                                                No incidents match the selected filters.
                                                        </p>
                                                </div>
                                        ) : !error ? (
                                                <>
                                                        <div className="hidden overflow-x-auto md:block">
                                                                <table className="w-full text-left text-sm">
                                                                        <thead className="bg-slate-950/60 text-xs uppercase tracking-wider text-slate-500">
                                                                                <tr>
                                                                                        <th className="px-5 py-4">Monitor</th>
                                                                                        <th className="px-5 py-4">Status</th>
                                                                                        <th className="px-5 py-4">Started</th>
                                                                                        <th className="px-5 py-4">Resolved</th>
                                                                                        <th className="px-5 py-4">Duration</th>
                                                                                        <th className="px-5 py-4">Failures</th>
                                                                                </tr>
                                                                        </thead>
                                                                        <tbody className="divide-y divide-slate-800">
                                                                                {incidents.map((incident) => (
                                                                                        <tr key={incident.id} className="transition hover:bg-slate-800/40">
                                                                                                <td className="px-5 py-4">
                                                                                                        <Link
                                                                                                                href={`/dashboard/monitors/${incident.monitor.id}`}
                                                                                                                className="font-semibold text-cyan-400 hover:text-cyan-300"
                                                                                                        >
                                                                                                                {incident.monitor.name}
                                                                                                        </Link>
                                                                                                        <p className="mt-1 max-w-xs truncate text-xs text-slate-500">
                                                                                                                {incident.monitor.url}
                                                                                                        </p>
                                                                                                </td>
                                                                                                <td className="px-5 py-4">
                                                                                                        <StatusBadge status={incident.status} />
                                                                                                </td>
                                                                                                <td className="px-5 py-4 text-slate-300">
                                                                                                        {formatDate(incident.startedAt)}
                                                                                                </td>
                                                                                                <td className="px-5 py-4 text-slate-300">
                                                                                                        {formatDate(incident.resolvedAt)}
                                                                                                </td>
                                                                                                <td className="px-5 py-4 tabular-nums text-slate-300">
                                                                                                        {formatDuration(incident.durationMs)}
                                                                                                </td>
                                                                                                <td className="px-5 py-4 tabular-nums text-slate-300">
                                                                                                        {incident.failureCount}
                                                                                                </td>
                                                                                        </tr>
                                                                                ))}
                                                                        </tbody>
                                                                </table>
                                                        </div>

                                                        <div className="divide-y divide-slate-800 md:hidden">
                                                                {incidents.map((incident) => (
                                                                        <article key={incident.id} className="space-y-4 p-5">
                                                                                <div className="flex flex-wrap items-start justify-between gap-3">
                                                                                        <div className="min-w-0">
                                                                                                <Link
                                                                                                        href={`/dashboard/monitors/${incident.monitor.id}`}
                                                                                                        className="break-words font-semibold text-cyan-400 hover:text-cyan-300"
                                                                                                >
                                                                                                        {incident.monitor.name}
                                                                                                </Link>
                                                                                                <p className="mt-1 break-all text-xs text-slate-500">
                                                                                                        {incident.monitor.url}
                                                                                                </p>
                                                                                        </div>
                                                                                        <StatusBadge status={incident.status} />
                                                                                </div>

                                                                                <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-sm">
                                                                                        <div>
                                                                                                <dt className="text-xs text-slate-500">Started</dt>
                                                                                                <dd className="mt-1 text-slate-300">{formatDate(incident.startedAt)}</dd>
                                                                                        </div>
                                                                                        <div>
                                                                                                <dt className="text-xs text-slate-500">Resolved</dt>
                                                                                                <dd className="mt-1 text-slate-300">{formatDate(incident.resolvedAt)}</dd>
                                                                                        </div>
                                                                                        <div>
                                                                                                <dt className="text-xs text-slate-500">Duration</dt>
                                                                                                <dd className="mt-1 tabular-nums text-slate-300">{formatDuration(incident.durationMs)}</dd>
                                                                                        </div>
                                                                                        <div>
                                                                                                <dt className="text-xs text-slate-500">Failure count</dt>
                                                                                                <dd className="mt-1 tabular-nums text-slate-300">{incident.failureCount}</dd>
                                                                                        </div>
                                                                                </dl>
                                                                        </article>
                                                                ))}
                                                        </div>
                                                </>
                                        ) : null}

                                        {!loading && !error && pagination.totalPages > 0 && (
                                                <footer className="flex flex-col gap-3 border-t border-slate-800 px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
                                                        <p className="text-xs text-slate-500">
                                                                Page {pagination.page} of {pagination.totalPages}
                                                        </p>
                                                        <div className="flex gap-2">
                                                                <button
                                                                        type="button"
                                                                        onClick={() => setPage((current) => Math.max(1, current - 1))}
                                                                        disabled={page <= 1}
                                                                        className="rounded-lg border border-slate-700 px-4 py-2 text-sm text-slate-300 hover:border-cyan-500 disabled:cursor-not-allowed disabled:opacity-40"
                                                                >
                                                                        Previous
                                                                </button>
                                                                <button
                                                                        type="button"
                                                                        onClick={() => setPage((current) => Math.min(pagination.totalPages, current + 1))}
                                                                        disabled={page >= pagination.totalPages}
                                                                        className="rounded-lg border border-slate-700 px-4 py-2 text-sm text-slate-300 hover:border-cyan-500 disabled:cursor-not-allowed disabled:opacity-40"
                                                                >
                                                                        Next
                                                                </button>
                                                        </div>
                                                </footer>
                                        )}
                                </section>
                        </div>
                </main>
        );
}
