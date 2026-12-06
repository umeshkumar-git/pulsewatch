import { afterEach, describe, expect, it, vi } from "vitest";
import { lookup } from "node:dns/promises";

import { validateMonitorUrl } from "../../src/modules/monitors/monitor-url";

vi.mock("node:dns/promises", () => ({
	lookup: vi.fn(),
}));

const mockedLookup = vi.mocked(lookup);

describe("validateMonitorUrl", () => {
	afterEach(() => {
		vi.useRealTimers();
                vi.clearAllMocks();
	});

	it("rejects invalid URLs", async () => {
		await expect(validateMonitorUrl("not-a-url")).rejects.toThrow(
			"INVALID_MONITOR_URL",
		);
	});

	it("rejects unsupported protocols", async () => {
		await expect(validateMonitorUrl("ftp://example.com")).rejects.toThrow(
			"UNSUPPORTED_URL_PROTOCOL",
		);
	});

	it("rejects URLs containing credentials", async () => {
		await expect(
			validateMonitorUrl("https://user:password@example.com"),
		).rejects.toThrow("URL_CREDENTIALS_NOT_ALLOWED");
	});

	it.each([
		"http://localhost",
		"http://localhost.",
		"http://sub.localhost",
		"http://service.local",
		"http://service.internal",
		"http://router.home",
		"http://nas.lan",
		"http://printer.localdomain",
		"http://intranet.corp",
		"http://1.0.0.127.in-addr.arpa",
		"http://redis",
		"http://db",
		"http://metadata",
		"http://metadata.google.internal",
		"http://metadata.google.internal/computeMetadata/v1/",
		"http://metadata.goog",
	])("rejects blocked or internal hostname %s", async (url) => {
		await expect(validateMonitorUrl(url)).rejects.toThrow(
			"PRIVATE_HOST_NOT_ALLOWED",
		);
		expect(mockedLookup).not.toHaveBeenCalled();
	});

	it.each([
		// IPv4 loopback
		"http://127.0.0.1",
		"http://127.0.0.2",
		"http://127.255.255.254",
		// RFC1918 private IPv4
		"http://10.0.0.1",
		"http://172.16.0.1",
		"http://172.31.255.254",
		"http://192.168.1.1",
		// IPv4 link-local & cloud metadata IP
		"http://169.254.1.1",
		"http://169.254.169.254/latest/meta-data/",
		// IPv4 unspecified, multicast, broadcast, CGNAT, reserved, protocol, docs, benchmarking
		"http://0.0.0.0",
		"http://224.0.0.1",
		"http://239.255.255.255",
		"http://255.255.255.255",
		"http://100.64.0.1",
		"http://192.0.0.1",
		"http://192.0.2.1",
		"http://192.88.99.1",
		"http://198.18.0.1",
		"http://198.19.255.254",
		"http://198.51.100.1",
		"http://203.0.113.1",
		"http://240.0.0.1",
		// IPv6 loopback, unique-local, link-local, multicast, unspecified, documentation, transition, special-purpose
		"http://[::1]",
		"http://[fc00::1]",
		"http://[fd12:3456:789a::1]",
		"http://[fe80::1]",
		"http://[fec0::1]",
		"http://[ff02::1]",
		"http://[::]",
		"http://[64:ff9b::0808:0808]",
		"http://[64:ff9b:1::1]",
		"http://[100::1]",
		"http://[2001::1]",
		"http://[2001:2::1]",
		"http://[2001:10::1]",
		"http://[2001:20::1]",
		"http://[2001:db8::1]",
		"http://[2002::1]",
		"https://[3ffe::1]",
		"http://[3fff::1]",
		"http://[5f00::1]",
		// IPv4-mapped IPv6 with non-public embedded IPv4
		"http://[::ffff:127.0.0.1]",
		"http://[::ffff:10.0.0.1]",
		"http://[::ffff:169.254.169.254]",
		"http://[::ffff:192.168.1.1]",
		"http://[::ffff:198.18.0.1]",
		"http://[::ffff:192.0.2.1]",
		"http://[::ffff:203.0.113.1]",
	])("rejects private or reserved IP %s", async (url) => {
		await expect(validateMonitorUrl(url)).rejects.toThrow(
			"PRIVATE_IP_NOT_ALLOWED",
		);
		expect(mockedLookup).not.toHaveBeenCalled();
	});

	it.each([
		"https://8.8.8.8/",
		"https://198.17.255.254/",
		"https://198.20.0.1/",
		"https://192.0.1.1/",
		"https://203.0.114.1/",
	])("accepts public IPv4 address %s", async (url) => {
		const result = await validateMonitorUrl(url);

		expect(result).toBe(url);
		expect(mockedLookup).not.toHaveBeenCalled();
	});

	it.each([
		"https://[2606:4700:4700::1111]/health",
		"https://[2001:4860:4860::8888]/",
	])("accepts public IPv6 address %s", async (url) => {
		const result = await validateMonitorUrl(url);

		expect(result).toBe(url);
		expect(mockedLookup).not.toHaveBeenCalled();
	});

	it("accepts a public IPv4-mapped IPv6 address", async () => {
		const result = await validateMonitorUrl("https://[::ffff:8.8.8.8]");

		expect(result).toBe("https://[::ffff:808:808]/");
		expect(mockedLookup).not.toHaveBeenCalled();
	});

	it("accepts a hostname resolving to public IPv4 and IPv6 addresses", async () => {
		mockedLookup.mockResolvedValue([
			{ address: "93.184.216.34", family: 4 },
			{ address: "2606:2800:220:1:248:1893:25c8:1946", family: 6 },
		]);

		const result = await validateMonitorUrl("https://example.com");

		expect(result).toBe("https://example.com/");
		expect(mockedLookup).toHaveBeenCalledWith("example.com", {
			all: true,
			verbatim: true,
		});
	});

	it.each([
		[{ address: "192.168.1.10", family: 4 }],
		[{ address: "::1", family: 6 }],
		[{ address: "fe80::1", family: 6 }],
		[{ address: "::ffff:127.0.0.1", family: 6 }],
		[{ address: "198.18.0.1", family: 4 }],
		[{ address: "100::1", family: 6 }],
		[{ address: "3fff::1", family: 6 }],
	])("rejects a hostname resolving to an unsafe IP %o", async (record) => {
		mockedLookup.mockResolvedValue([record]);

		await expect(validateMonitorUrl("https://example.com")).rejects.toThrow(
			"PRIVATE_IP_NOT_ALLOWED",
		);
	});

	it("rejects a hostname when DNS returns mixed public and private IPs", async () => {
		mockedLookup.mockResolvedValue([
			{ address: "93.184.216.34", family: 4 },
			{ address: "10.0.0.5", family: 4 },
		]);

		await expect(validateMonitorUrl("https://example.com")).rejects.toThrow(
			"PRIVATE_IP_NOT_ALLOWED",
		);
	});

	it("rejects a hostname when DNS returns mixed public and special-purpose IPs", async () => {
		mockedLookup.mockResolvedValue([
			{ address: "93.184.216.34", family: 4 },
			{ address: "198.18.0.1", family: 4 },
		]);

		await expect(validateMonitorUrl("https://example.com")).rejects.toThrow(
			"PRIVATE_IP_NOT_ALLOWED",
		);
	});

	it("rejects a hostname when DNS returns mixed public IPv4 and private IPv6", async () => {
		mockedLookup.mockResolvedValue([
			{ address: "93.184.216.34", family: 4 },
			{ address: "fd00::1", family: 6 },
		]);

		await expect(validateMonitorUrl("https://example.com")).rejects.toThrow(
			"PRIVATE_IP_NOT_ALLOWED",
		);
	});

	it("rejects DNS lookup failures", async () => {
		mockedLookup.mockRejectedValue(new Error("DNS unavailable"));

		await expect(validateMonitorUrl("https://example.com")).rejects.toThrow(
			"DNS_RESOLUTION_FAILED",
		);
	});

	it("rejects empty DNS results", async () => {
		mockedLookup.mockResolvedValue([]);

		await expect(validateMonitorUrl("https://example.com")).rejects.toThrow(
			"DNS_RESOLUTION_FAILED",
		);
	});

        it("rejects DNS lookups that exceed the resolution deadline", async () => {
                vi.useFakeTimers();

                mockedLookup.mockImplementation(
                        () => new Promise(() => {}) as ReturnType<typeof lookup>,
                );

                const resolution = validateMonitorUrl("https://example.com");
                const assertion = expect(resolution).rejects.toThrow(
                        "DNS_RESOLUTION_FAILED",
                );

                await vi.advanceTimersByTimeAsync(3_001);
                await assertion;
        });
});
