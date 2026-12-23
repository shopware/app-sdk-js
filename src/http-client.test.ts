import { describe, expect, mock, spyOn, test } from "bun:test";

import {
	ApiClientAuthenticationFailed,
	HttpClient,
	InMemoryHttpClientTokenCache,
} from "../src/http-client.js";
import { SimpleShop } from "../src/repository.js";

function createMockFetch(responseBody: string, options?: ResponseInit) {
	const mockImpl = mock(() =>
		Promise.resolve(new Response(responseBody, options)),
	);
	Object.assign(mockImpl, { preconnect: () => {} });
	return spyOn(global, "fetch").mockImplementation(
		mockImpl as unknown as typeof fetch,
	);
}

function createMockFetchImpl(responseBody: string, options?: ResponseInit) {
	const mockImpl = mock(() =>
		Promise.resolve(new Response(responseBody, options)),
	);
	Object.assign(mockImpl, { preconnect: () => {} });
	return mockImpl as unknown as typeof fetch;
}

describe("InMemoryHttpClientTokenCache", () => {
	test("it stores, retrieves, and clears tokens", async () => {
		const cache = new InMemoryHttpClientTokenCache();
		const shopId = "test-shop";
		const token = {
			token: "test-token",
			expiresIn: new Date(Date.now() + 3600 * 1000),
		};

		// Test setToken and getToken
		await cache.setToken(shopId, token);
		let cachedToken = await cache.getToken(shopId);
		expect(cachedToken).toEqual(token);

		// Test clearToken
		await cache.clearToken(shopId);
		cachedToken = await cache.getToken(shopId);
		expect(cachedToken).toBeNull();
	});
});

describe("HTTP Client", async () => {
	test("getToken", async () => {
		const mockFetch = createMockFetch(
			'{"access_token": "test", "expires_in": 3600}',
		);

		const client = new HttpClient(new SimpleShop("blaa", "test", "test"));
		await expect(client.getToken()).resolves.toBe("test");

		// We fetched already once the token, so the second time we should get it from the storage
		await client.getToken();

		expect(mockFetch.mock.calls).toBeArrayOfSize(1);

		mockFetch.mockRestore();
	});

	test("getToken: gets a new token when the shop has new credentials", async () => {
		const mockFetch = spyOn(global, "fetch")
			.mockImplementationOnce(
				createMockFetchImpl('{"access_token": "old", "expires_in": 3600}'),
			)
			.mockImplementationOnce(
				createMockFetchImpl('{"access_token": "new", "expires_in": 3600}'),
			);

		const cache = new InMemoryHttpClientTokenCache();

		const shop = new SimpleShop("blaa", "test", "test");
		shop.setShopCredentials("old-client", "secret");
		await expect(new HttpClient(shop, cache).getToken()).resolves.toBe("old");

		// A reinstall keeps the shop ID, but Shopware creates new API credentials
		const reinstalled = new SimpleShop("blaa", "test", "test");
		reinstalled.setShopCredentials("new-client", "secret");
		const client = new HttpClient(reinstalled, cache);
		await expect(client.getToken()).resolves.toBe("new");
		await expect(client.getToken()).resolves.toBe("new");

		expect(mockFetch.mock.calls).toBeArrayOfSize(2);

		mockFetch.mockRestore();
	});

	test("getToken: failed request", async () => {
		const mockFetch = createMockFetch('{"error": "invalid_grant"}', {
			status: 400,
		});

		const client = new HttpClient(new SimpleShop("blaa", "test", "test"));
		await expect(client.getToken()).rejects.toThrowError(
			"The api client authentication to shop with id: blaa",
		);

		mockFetch.mockRestore();
	});

	test("getToken: expired refetch", async () => {
		const mockFetch = createMockFetch(
			'{"access_token": "test", "expires_in": -500}',
		);

		const client = new HttpClient(new SimpleShop("blaa", "test", "test"));
		await expect(client.getToken()).resolves.toBe("test");

		expect(mockFetch.mock.calls).toBeArrayOfSize(1);

		await expect(client.getToken()).resolves.toBe("test");

		expect(mockFetch.mock.calls).toBeArrayOfSize(2);

		mockFetch.mockRestore();
	});

	test("get, post, put, patch, delete", async () => {
		const mockFetch = spyOn(global, "fetch").mockImplementationOnce(
			createMockFetchImpl('{"access_token": "test", "expires_in": 5000}'),
		);

		const client = new HttpClient(new SimpleShop("blaa", "test", "test"));

		mockFetch.mockImplementation(createMockFetchImpl('{"data": "test"}'));

		await expect(client.get("/test")).resolves.toEqual({
			body: { data: "test" },
			headers: new Headers(),
			statusCode: 200,
		});
		await expect(client.post("/test", { data: "test" })).resolves.toEqual({
			body: { data: "test" },
			headers: new Headers(),
			statusCode: 200,
		});
		await expect(client.put("/test", { data: "test" })).resolves.toEqual({
			body: { data: "test" },
			headers: new Headers(),
			statusCode: 200,
		});
		await expect(client.patch("/test", { data: "test" })).resolves.toEqual({
			body: { data: "test" },
			headers: new Headers(),
			statusCode: 200,
		});
		await expect(client.delete("/test")).resolves.toEqual({
			body: { data: "test" },
			headers: new Headers(),
			statusCode: 200,
		});

		expect(mockFetch.mock.calls).toBeArrayOfSize(6);

		mockFetch.mockRestore();
	});

	test("401: gets a new token once and keeps the options", async () => {
		const timeout = spyOn(AbortSignal, "timeout");
		const mockFetch = spyOn(global, "fetch")
			.mockImplementationOnce(
				createMockFetchImpl('{"access_token": "old", "expires_in": 5000}'),
			)
			.mockImplementationOnce(createMockFetchImpl("{}", { status: 401 }))
			.mockImplementationOnce(
				createMockFetchImpl('{"access_token": "new", "expires_in": 5000}'),
			)
			.mockImplementationOnce(createMockFetchImpl('{"data": "test"}'));

		const client = new HttpClient(new SimpleShop("blaa", "test", "test"));
		const response = await client.get("/test", {}, { timeout: 1234 });

		expect(response.body).toEqual({ data: "test" });
		expect(mockFetch.mock.calls).toBeArrayOfSize(4);
		expect(mockFetch.mock.lastCall?.[1]?.headers).toEqual({
			Authorization: "Bearer new",
		});
		expect(timeout.mock.calls).toEqual([[1234], [1234]]);

		mockFetch.mockRestore();
		timeout.mockRestore();
	});

	test("401: gives up when the new token is refused too", async () => {
		let requests = 0;
		const mockFetch = spyOn(global, "fetch").mockImplementation((async (
			url: string,
		) => {
			if (url.endsWith("/api/oauth/token")) {
				return new Response('{"access_token": "test", "expires_in": 5000}');
			}
			// Ends the endless loop this test guards against.
			if (++requests > 5) throw new Error("Still retrying");
			return new Response("{}", { status: 401 });
		}) as unknown as typeof fetch);

		const client = new HttpClient(new SimpleShop("blaa", "test", "test"));

		await expect(client.get("/test")).rejects.toThrowError(
			"unexpected response with HTTP status 401",
		);
		expect(requests).toBe(2);

		mockFetch.mockRestore();
	});

	test("post: send a body data form data", async () => {
		const mockFetch = createMockFetch(
			'{"access_token": "test", "expires_in": 5000}',
		);

		const client = new HttpClient(new SimpleShop("blaa", "test", "test"));

		const form = new FormData();
		form.append("test", "test");

		await client.post("/test", form);

		expect(mockFetch.mock.calls).toBeArrayOfSize(2);

		expect(mockFetch.mock.lastCall?.[0]).toBe("test/api/test");
		expect(mockFetch.mock.lastCall?.[1]).toEqual({
			body: form,
			redirect: "manual",
			headers: {
				Authorization: "Bearer test",
				accept: "application/json",
			},
			method: "POST",
			signal: null,
		});

		mockFetch.mockRestore();
	});

	test("post: regular object", async () => {
		const mockFetch = createMockFetch(
			'{"access_token": "test", "expires_in": 5000}',
		);

		const client = new HttpClient(new SimpleShop("blaa", "test", "test"));

		const form = { test: "test" };

		await client.post("/test", form);

		expect(mockFetch.mock.calls).toBeArrayOfSize(2);

		expect(mockFetch.mock.lastCall?.[0]).toBe("test/api/test");
		expect(mockFetch.mock.lastCall?.[1]).toEqual({
			body: JSON.stringify(form),
			redirect: "manual",
			headers: {
				Authorization: "Bearer test",
				accept: "application/json",
				"content-type": "application/json",
			},
			method: "POST",
			signal: null,
		});

		mockFetch.mockRestore();
	});

	test("get: request failed", async () => {
		const mockFetch = spyOn(global, "fetch").mockImplementationOnce(
			createMockFetchImpl('{"access_token": "test", "expires_in": 5000}'),
		);

		const client = new HttpClient(new SimpleShop("blaa", "test", "test"));

		mockFetch.mockImplementation(
			createMockFetchImpl('{"errors": [{"detail": "test"}]}', { status: 400 }),
		);

		await expect(client.get("/test")).rejects.toThrowError(
			"Request failed with error: test for shop with id: bla",
		);

		mockFetch.mockRestore();
	});

	test("get: non-Shopware error response does not crash while formatting the error", async () => {
		const mockFetch = spyOn(global, "fetch").mockImplementationOnce(
			createMockFetchImpl('{"access_token": "test", "expires_in": 5000}'),
		);

		const shop = new SimpleShop(
			"TeStShOpId1",
			"https://shop.example",
			"shop-secret",
		);
		shop.setShopCredentials("client-id", "client-secret");
		const client = new HttpClient(shop);

		// A gateway/WAF in front of the shop can return a non-OK response that isn't shaped like a Shopware error.
		mockFetch.mockImplementation(
			createMockFetchImpl(
				'{"code": "gateway_error", "msg": "upstream timeout"}',
				{
					status: 502,
				},
			),
		);

		await expect(client.get("/test")).rejects.toThrowError(
			"Request failed with error: unexpected response with HTTP status 502 for shop with id: TeStShOpId1",
		);

		mockFetch.mockRestore();
	});

	test("get: non-JSON error response does not crash while formatting the error", async () => {
		const mockFetch = spyOn(global, "fetch").mockImplementationOnce(
			createMockFetchImpl('{"access_token": "test", "expires_in": 5000}'),
		);

		const shop = new SimpleShop(
			"TeStShOpId1",
			"https://shop.example",
			"shop-secret",
		);
		shop.setShopCredentials("client-id", "client-secret");
		const client = new HttpClient(shop);

		// A proxy/gateway can also return a non-JSON body (e.g. an HTML error page).
		mockFetch.mockImplementation(
			createMockFetchImpl("<html>Gateway Timeout</html>", { status: 504 }),
		);

		await expect(client.get("/test")).rejects.toThrowError(
			"Request failed with error: unexpected response with HTTP status 504 for shop with id: TeStShOpId1",
		);

		mockFetch.mockRestore();
	});

	test("getToken: throws when the shop's OAuth response has an unexpected shape", async () => {
		// A misconfigured shop URL (wrong host, storefront-only endpoint, reverse-proxy/WAF rule) can route
		// the OAuth request to something that answers 200 OK with a body that isn't a Shopware token response.
		const mockFetch = spyOn(global, "fetch").mockImplementationOnce(
			createMockFetchImpl('{"code": -5, "msg": "API method does not exist"}'),
		);

		const shop = new SimpleShop(
			"TeStShOpId1",
			"https://shop.example",
			"shop-secret",
		);
		shop.setShopCredentials("client-id", "client-secret");
		const client = new HttpClient(shop);

		try {
			await client.getToken();
			throw new Error("Expected getToken to fail");
		} catch (error) {
			expect(error).toBeInstanceOf(ApiClientAuthenticationFailed);
			expect((error as Error).message).toContain(
				"The api client authentication to shop with id: TeStShOpId1",
			);
		}

		mockFetch.mockRestore();
	});

	test("test authentification gets redirect", async () => {
		const mockFetch = spyOn(global, "fetch").mockImplementationOnce(
			createMockFetchImpl("", { status: 301 }),
		);

		const client = new HttpClient(new SimpleShop("blaa", "test", "test"));

		await expect(client.get("/test")).rejects.toThrowError(
			"Request failed with error: Got a redirect response from the URL, the URL should point to the Shop without redirect for shop with id: blaa",
		);

		mockFetch.mockRestore();
	});

	test("gets redirect on a api route", async () => {
		const mockFetchFunc = (input: any, init: any) => {
			if (input === "test/api/oauth/token") {
				return Promise.resolve(
					new Response('{"access_token": "test", "expires_in": 5000}'),
				);
			}
			return Promise.resolve(new Response("", { status: 301 }));
		};
		Object.assign(mockFetchFunc, { preconnect: () => {} });
		const mockFetch = spyOn(global, "fetch").mockImplementation(
			mockFetchFunc as typeof fetch,
		);

		const client = new HttpClient(new SimpleShop("blaa", "test", "test"));

		await expect(client.post("/test", {})).rejects.toThrowError(
			"Request failed with error: Got a redirect response from the URL, the URL should point to the Shop without redirect for shop with id: blaa",
		);

		mockFetch.mockRestore();
	});

	test("timeout: successful request with timeout option", async () => {
		const mockFetch = spyOn(global, "fetch").mockImplementationOnce(
			createMockFetchImpl('{"access_token": "test", "expires_in": 5000}'),
		);

		const client = new HttpClient(new SimpleShop("blaa", "test", "test"));

		mockFetch.mockImplementation(createMockFetchImpl('{"data": "test"}'));

		const result = await client.get("/test", {}, { timeout: 5000 });

		expect(result).toEqual({
			body: { data: "test" },
			headers: new Headers(),
			statusCode: 200,
		});

		// Verify that the signal was passed to fetch
		expect(mockFetch.mock.lastCall?.[1]?.signal).toBeDefined();

		mockFetch.mockRestore();
	});

	test("timeout: request times out and throws error", async () => {
		const mockFetch = spyOn(global, "fetch").mockImplementationOnce(
			createMockFetchImpl('{"access_token": "test", "expires_in": 5000}'),
		);

		const client = new HttpClient(new SimpleShop("blaa", "test", "test"));

		// Mock fetch to simulate timeout
		const abortErrorImpl = mock(() => {
			const abortError = new Error("The operation was aborted");
			abortError.name = "AbortError";
			return Promise.reject(abortError);
		});
		Object.assign(abortErrorImpl, { preconnect: () => {} });
		mockFetch.mockImplementation(abortErrorImpl as unknown as typeof fetch);

		await expect(client.get("/test", {}, { timeout: 1 })).rejects.toThrow(
			"The operation was aborted",
		);

		mockFetch.mockRestore();
	});

	test("defaultTimeout: uses default timeout when no timeout option provided", async () => {
		const mockFetch = spyOn(global, "fetch").mockImplementationOnce(
			createMockFetchImpl('{"access_token": "test", "expires_in": 5000}'),
		);

		const client = new HttpClient(
			new SimpleShop("blaa", "test", "test"),
			new InMemoryHttpClientTokenCache(),
			3000,
		);

		mockFetch.mockImplementation(createMockFetchImpl('{"data": "test"}'));

		await client.get("/test");

		// Verify that the signal was passed to fetch (indicating default timeout was used)
		expect(mockFetch.mock.lastCall?.[1]?.signal).toBeDefined();

		mockFetch.mockRestore();
	});

	test("defaultTimeout: explicit timeout overrides default timeout", async () => {
		const mockFetch = spyOn(global, "fetch").mockImplementationOnce(
			createMockFetchImpl('{"access_token": "test", "expires_in": 5000}'),
		);

		const client = new HttpClient(
			new SimpleShop("blaa", "test", "test"),
			new InMemoryHttpClientTokenCache(),
			3000,
		);

		mockFetch.mockImplementation(createMockFetchImpl('{"data": "test"}'));

		await client.get("/test", {}, { timeout: 5000 });

		// Verify that the signal was passed to fetch
		expect(mockFetch.mock.lastCall?.[1]?.signal).toBeDefined();

		mockFetch.mockRestore();
	});
});
