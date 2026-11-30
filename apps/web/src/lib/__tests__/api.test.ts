import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
	ApiError,
	apiFetch,
	loginRequest,
	setAccessToken,
} from "../api";

function jsonResponse(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "Content-Type": "application/json" },
	});
}

describe("Web API client", () => {
	const fetchMock = vi.fn<typeof fetch>();

	beforeEach(() => {
		setAccessToken(null);
		fetchMock.mockReset();
		vi.stubGlobal("fetch", fetchMock);
	});

	afterEach(() => {
		setAccessToken(null);
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
	});

	it("sends requests to the API URL with credentials and Authorization header when token exists", async () => {
		setAccessToken("token-abc");
		fetchMock.mockResolvedValueOnce(
			jsonResponse({ success: true, data: { ok: true } }),
		);

		const result = await apiFetch<{ ok: boolean }>("/monitors");

		expect(result).toEqual({ ok: true });
		expect(fetchMock).toHaveBeenCalledWith(
			"http://localhost:5000/api/v1/monitors",
			expect.objectContaining({
				credentials: "include",
				headers: expect.objectContaining({
					"Content-Type": "application/json",
					Authorization: "Bearer token-abc",
				}),
			}),
		);
	});

	it("omits Authorization header when access token is absent", async () => {
		fetchMock.mockResolvedValueOnce(
			jsonResponse({ success: true, data: { items: [] } }),
		);

		await apiFetch("/status-pages/public/demo");

		const init = fetchMock.mock.calls[0][1] as RequestInit;
		const headers = init.headers as Record<string, string>;
		expect(headers.Authorization).toBeUndefined();
	});

	it("refreshes the access token on 401 and retries the original request", async () => {
		setAccessToken("expired-token");

		fetchMock
			.mockResolvedValueOnce(jsonResponse({ message: "Expired" }, 401))
			.mockResolvedValueOnce(
				jsonResponse({
					success: true,
					data: { accessToken: "fresh-token" },
				}),
			)
			.mockResolvedValueOnce(
				jsonResponse({ success: true, data: { monitors: [] } }),
			);

		const data = await apiFetch<{ monitors: unknown[] }>("/monitors");

		expect(data).toEqual({ monitors: [] });
		expect(fetchMock).toHaveBeenCalledTimes(3);
		expect(fetchMock.mock.calls[1][0]).toBe(
			"http://localhost:5000/api/v1/auth/refresh",
		);
		expect(
			(fetchMock.mock.calls[2][1]?.headers as Record<string, string>)
				.Authorization,
		).toBe("Bearer fresh-token");
	});

	it("clears the session and throws 401 ApiError when refresh fails", async () => {
		setAccessToken("expired-token");

		fetchMock
			.mockResolvedValueOnce(jsonResponse({ message: "Expired" }, 401))
			.mockResolvedValueOnce(
				jsonResponse({ message: "Invalid refresh" }, 401),
			);

		await expect(apiFetch("/monitors")).rejects.toMatchObject({
			name: "ApiError",
			status: 401,
			message: "Your session has expired. Please log in again.",
		});

		// Subsequent call should have no Authorization header since session was cleared.
		fetchMock.mockResolvedValueOnce(
			jsonResponse({ success: true, data: { ok: true } }),
		);
		await apiFetch("/monitors");
		const headers = fetchMock.mock.calls[2][1]?.headers as Record<
			string,
			string
		>;
		expect(headers.Authorization).toBeUndefined();
	});

	it("shares a single refresh request across concurrent 401 responses", async () => {
		setAccessToken("expired-token");

		let resolveRefresh!: (res: Response) => void;
		const refreshGate = new Promise<Response>((resolve) => {
			resolveRefresh = resolve;
		});

		let callCount = 0;
		fetchMock.mockImplementation(async (input) => {
			const url = String(input);
			if (url.endsWith("/auth/refresh")) {
				return refreshGate;
			}
			callCount += 1;
			if (callCount <= 2) {
				return jsonResponse({ message: "Expired" }, 401);
			}
			return jsonResponse({ success: true, data: { id: url } });
		});

		const req1 = apiFetch("/monitors");
		const req2 = apiFetch("/incidents");

		await vi.waitFor(() => {
			const refreshCalls = fetchMock.mock.calls.filter(([u]) =>
				String(u).endsWith("/auth/refresh"),
			);
			expect(refreshCalls).toHaveLength(1);
		});

		resolveRefresh(
			jsonResponse({
				success: true,
				data: { accessToken: "shared-fresh-token" },
			}),
		);

		const [res1, res2] = await Promise.all([req1, req2]);
		expect(res1).toEqual({ id: "http://localhost:5000/api/v1/monitors" });
		expect(res2).toEqual({ id: "http://localhost:5000/api/v1/incidents" });

		const refreshCalls = fetchMock.mock.calls.filter(([u]) =>
			String(u).endsWith("/auth/refresh"),
		);
		expect(refreshCalls).toHaveLength(1);
	});

	it("parses API error message, status, and fieldErrors", async () => {
		fetchMock.mockResolvedValueOnce(
			jsonResponse(
				{
					success: false,
					message: "Validation failed",
					errors: {
						fieldErrors: {
							url: ["Invalid URL"],
							ignored: [123],
						},
					},
				},
				400,
			),
		);

		let caught: unknown;
		try {
			await apiFetch("/monitors", { method: "POST" });
		} catch (err) {
			caught = err;
		}

		expect(caught).toBeInstanceOf(ApiError);
		expect(caught).toMatchObject({
			status: 400,
			message: "Validation failed",
			fieldErrors: { url: ["Invalid URL"] },
		});
	});

	it("handles invalid JSON error responses gracefully", async () => {
		fetchMock.mockResolvedValueOnce(
			new Response("not-json", { status: 502 }),
		);

		await expect(apiFetch("/monitors")).rejects.toMatchObject({
			name: "ApiError",
			status: 502,
			message: "Something went wrong.",
			fieldErrors: {},
		});
	});

	describe("loginRequest", () => {
		it("stores access token and returns user on login success", async () => {
			fetchMock
				.mockResolvedValueOnce(
					jsonResponse({
						success: true,
						data: {
							accessToken: "login-token",
							user: {
								id: "u-1",
								name: "Alice",
								email: "alice@example.com",
							},
						},
					}),
				)
				.mockResolvedValueOnce(
					jsonResponse({ success: true, data: { ok: true } }),
				);

			const user = await loginRequest("alice@example.com", "secret");
			expect(user).toEqual({
				id: "u-1",
				name: "Alice",
				email: "alice@example.com",
			});

			await apiFetch("/monitors");
			expect(
				(fetchMock.mock.calls[1][1]?.headers as Record<string, string>)
					.Authorization,
			).toBe("Bearer login-token");
		});

		it("throws ApiError on login failure", async () => {
			fetchMock.mockResolvedValueOnce(
				jsonResponse({ message: "Invalid email or password" }, 401),
			);

			await expect(
				loginRequest("alice@example.com", "wrong"),
			).rejects.toMatchObject({
				name: "ApiError",
				status: 401,
				message: "Invalid email or password",
			});
		});

		it("throws 500 ApiError when login response omits accessToken", async () => {
			fetchMock.mockResolvedValueOnce(
				jsonResponse({
					success: true,
					data: { user: { id: "u-1" } },
				}),
			);

			await expect(
				loginRequest("alice@example.com", "secret"),
			).rejects.toMatchObject({
				name: "ApiError",
				status: 500,
				message: "The API did not return an access token.",
			});
		});
	});
});
