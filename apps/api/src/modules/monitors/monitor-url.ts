import type { LookupAddress } from "node:dns";
import { lookup } from "node:dns/promises";
import ipaddr from "ipaddr.js";

const BLOCKED_HOSTNAMES = new Set([
	"localhost",
	"metadata.google.internal",
	"metadata.goog",
]);

const BLOCKED_HOST_SUFFIXES = [
	".localhost",
	".local",
	".internal",
	".home",
	".lan",
	".localdomain",
	".corp",
	".arpa",
];

// ipaddr.js classifies several IANA special-purpose IPv4/IPv6 ranges as "unicast"
// (for example RFC 2544 benchmarking, RFC 6666 discard-only, RFC 9637 documentation,
// RFC 8215 NAT64 local-use, ORCHID/ORCHIDv2, SRv6, and deprecated site-local).
// We enforce an explicit CIDR deny-list alongside parsed.range() !== "unicast".
const BLOCKED_IPV4_CIDRS: Array<[ipaddr.IPv4, number]> = [
	// Unspecified / "this network" (RFC 1122)
	ipaddr.parseCIDR("0.0.0.0/8") as [ipaddr.IPv4, number],
	// Private-use networks (RFC 1918)
	ipaddr.parseCIDR("10.0.0.0/8") as [ipaddr.IPv4, number],
	// Shared Address Space / CGNAT (RFC 6598)
	ipaddr.parseCIDR("100.64.0.0/10") as [ipaddr.IPv4, number],
	// Loopback (RFC 1122)
	ipaddr.parseCIDR("127.0.0.0/8") as [ipaddr.IPv4, number],
	// Link-local & cloud instance metadata (RFC 3927)
	ipaddr.parseCIDR("169.254.0.0/16") as [ipaddr.IPv4, number],
	// Private-use networks (RFC 1918)
	ipaddr.parseCIDR("172.16.0.0/12") as [ipaddr.IPv4, number],
	// IETF Protocol Assignments (RFC 6890)
	ipaddr.parseCIDR("192.0.0.0/24") as [ipaddr.IPv4, number],
	// Documentation TEST-NET-1 (RFC 5737)
	ipaddr.parseCIDR("192.0.2.0/24") as [ipaddr.IPv4, number],
	// Deprecated 6to4 Relay Anycast (RFC 7526)
	ipaddr.parseCIDR("192.88.99.0/24") as [ipaddr.IPv4, number],
	// Private-use networks (RFC 1918)
	ipaddr.parseCIDR("192.168.0.0/16") as [ipaddr.IPv4, number],
	// Benchmarking (RFC 2544; classified as unicast by ipaddr.js)
	ipaddr.parseCIDR("198.18.0.0/15") as [ipaddr.IPv4, number],
	// Documentation TEST-NET-2 (RFC 5737)
	ipaddr.parseCIDR("198.51.100.0/24") as [ipaddr.IPv4, number],
	// Documentation TEST-NET-3 (RFC 5737)
	ipaddr.parseCIDR("203.0.113.0/24") as [ipaddr.IPv4, number],
	// Multicast (RFC 5771)
	ipaddr.parseCIDR("224.0.0.0/4") as [ipaddr.IPv4, number],
	// Reserved for future use (RFC 1112)
	ipaddr.parseCIDR("240.0.0.0/4") as [ipaddr.IPv4, number],
	// Limited broadcast (RFC 919)
	ipaddr.parseCIDR("255.255.255.255/32") as [ipaddr.IPv4, number],
];

const BLOCKED_IPV6_CIDRS: Array<[ipaddr.IPv6, number]> = [
	// Unspecified address (RFC 4291)
	ipaddr.parseCIDR("::/128") as [ipaddr.IPv6, number],
	// Loopback address (RFC 4291)
	ipaddr.parseCIDR("::1/128") as [ipaddr.IPv6, number],
	// IPv4-translated addresses (RFC 2765)
	ipaddr.parseCIDR("::ffff:0:0:0/96") as [ipaddr.IPv6, number],
	// NAT64 well-known prefix (RFC 6052)
	ipaddr.parseCIDR("64:ff9b::/96") as [ipaddr.IPv6, number],
	// NAT64 local-use prefix (RFC 8215; classified as unicast by ipaddr.js)
	ipaddr.parseCIDR("64:ff9b:1::/48") as [ipaddr.IPv6, number],
	// Discard-only address block (RFC 6666; classified as unicast by ipaddr.js)
	ipaddr.parseCIDR("100::/64") as [ipaddr.IPv6, number],
	// Teredo tunneling (RFC 4380)
	ipaddr.parseCIDR("2001::/32") as [ipaddr.IPv6, number],
	// Benchmarking (RFC 5180; classified as unicast by ipaddr.js)
	ipaddr.parseCIDR("2001:2::/48") as [ipaddr.IPv6, number],
	// AMT (RFC 7450)
	ipaddr.parseCIDR("2001:3::/32") as [ipaddr.IPv6, number],
	// AS112-v6 (RFC 7535)
	ipaddr.parseCIDR("2001:4:112::/48") as [ipaddr.IPv6, number],
	// Deprecated ORCHID (RFC 4843; classified as unicast by ipaddr.js)
	ipaddr.parseCIDR("2001:10::/28") as [ipaddr.IPv6, number],
	// ORCHIDv2 (RFC 7343; classified as unicast by ipaddr.js)
	ipaddr.parseCIDR("2001:20::/28") as [ipaddr.IPv6, number],
	// Documentation prefix (RFC 3849)
	ipaddr.parseCIDR("2001:db8::/32") as [ipaddr.IPv6, number],
	// 6to4 transition prefix (RFC 3056)
	ipaddr.parseCIDR("2002::/16") as [ipaddr.IPv6, number],
	// Documentation prefix (RFC 9637; classified as unicast by ipaddr.js)
	ipaddr.parseCIDR("3fff::/20") as [ipaddr.IPv6, number],
	// Deprecated IPv6 6bone address space (RFC 3701; classified as unicast by ipaddr.js)
	ipaddr.parseCIDR("3ffe::/16") as [ipaddr.IPv6, number],
	// SRv6 SIDs (RFC 9602; classified as unicast by ipaddr.js)
	ipaddr.parseCIDR("5f00::/16") as [ipaddr.IPv6, number],
	// Unique-local addresses (RFC 4193)
	ipaddr.parseCIDR("fc00::/7") as [ipaddr.IPv6, number],
	// Link-local unicast addresses (RFC 4291)
	ipaddr.parseCIDR("fe80::/10") as [ipaddr.IPv6, number],
	// Deprecated site-local addresses (RFC 3879; classified as unicast by ipaddr.js)
	ipaddr.parseCIDR("fec0::/10") as [ipaddr.IPv6, number],
	// Multicast addresses (RFC 4291)
	ipaddr.parseCIDR("ff00::/8") as [ipaddr.IPv6, number],
];

export function normalizeHostname(hostname: string): string {
	return hostname
		.trim()
		.toLowerCase()
		.replace(/^\[|\]$/g, "")
		.replace(/\.+$/, "");
}

export function isPublicIp(address: string): boolean {
	if (!ipaddr.isValid(address)) {
		return false;
	}

	const parsed = ipaddr.process(address);

	// Only globally routable unicast addresses are accepted.
	if (parsed.range() !== "unicast") {
		return false;
	}

	if (parsed.kind() === "ipv4") {
		const ipv4 = parsed as ipaddr.IPv4;
		return !BLOCKED_IPV4_CIDRS.some((cidr) => ipv4.match(cidr));
	}

	const ipv6 = parsed as ipaddr.IPv6;
	return !BLOCKED_IPV6_CIDRS.some((cidr) => ipv6.match(cidr));
}

export function isBlockedHostname(hostname: string): boolean {
	const normalized = normalizeHostname(hostname);

	if (!normalized) {
		return true;
	}

	if (ipaddr.isValid(normalized)) {
		return false;
	}

	return (
		BLOCKED_HOSTNAMES.has(normalized) ||
		BLOCKED_HOST_SUFFIXES.some((suffix) => normalized.endsWith(suffix)) ||
		!normalized.includes(".")
	);
}

const DNS_RESOLUTION_TIMEOUT_MS = 3_000;

function lookupWithTimeout(hostname: string): Promise<LookupAddress[]> {
        return new Promise((resolve, reject) => {
                let settled = false;
                const timer = setTimeout(() => {
                        settled = true;
                        reject(new Error("DNS_RESOLUTION_FAILED"));
                }, DNS_RESOLUTION_TIMEOUT_MS);
                lookup(hostname, { all: true, verbatim: true }).then(
                        (addresses) => {
                                if (settled) return;
                                settled = true;
                                clearTimeout(timer);
                                resolve(addresses);
                        },
                        () => {
                                if (settled) return;
                                settled = true;
                                clearTimeout(timer);
                                reject(new Error("DNS_RESOLUTION_FAILED"));
                        },
                );
        });
}

export async function resolveSafeAddress(
	hostname: string,
): Promise<{ address: string; family: 4 | 6 }> {
	const cleanHostname = normalizeHostname(hostname);

	if (!cleanHostname) {
		throw new Error("INVALID_MONITOR_URL");
	}

	if (isBlockedHostname(cleanHostname)) {
		throw new Error("PRIVATE_HOST_NOT_ALLOWED");
	}

	// If the hostname is already an IP address, validate it directly.
	if (ipaddr.isValid(cleanHostname)) {
		if (!isPublicIp(cleanHostname)) {
			throw new Error("PRIVATE_IP_NOT_ALLOWED");
		}

		return {
			address: cleanHostname,
			family: ipaddr.parse(cleanHostname).kind() === "ipv4" ? 4 : 6,
		};
	}

	// Resolve every address. Reject the hostname if even one
	// returned address is private, reserved or otherwise non-public.
	let addresses: LookupAddress[];

	try {
		addresses = await lookupWithTimeout(cleanHostname);
	} catch {
		throw new Error("DNS_RESOLUTION_FAILED");
	}

	if (addresses.length === 0) {
		throw new Error("DNS_RESOLUTION_FAILED");
	}

	const hasUnsafeAddress = addresses.some(
		(entry) => !isPublicIp(entry.address),
	);

	if (hasUnsafeAddress) {
		throw new Error("PRIVATE_IP_NOT_ALLOWED");
	}

	const selected = addresses[0];

	return {
		address: selected.address,
		family: ipaddr.parse(selected.address).kind() === "ipv4" ? 4 : 6,
	};
}

export async function validateMonitorUrl(input: string): Promise<string> {
	let parsedUrl: URL;

	try {
		parsedUrl = new URL(input);
	} catch {
		throw new Error("INVALID_MONITOR_URL");
	}

	if (!["http:", "https:"].includes(parsedUrl.protocol)) {
		throw new Error("UNSUPPORTED_URL_PROTOCOL");
	}

	if (parsedUrl.username || parsedUrl.password) {
		throw new Error("URL_CREDENTIALS_NOT_ALLOWED");
	}

	await resolveSafeAddress(parsedUrl.hostname);

	return parsedUrl.toString();
}
