import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { Hono } from "hono";
import { setSignedCookie } from "hono/cookie";

import { AppServer } from "../app.js";
import { InMemoryShopRepository } from "../repository.js";
import { configureAppServer } from "./hono.js";

describe("Hono", async () => {
	let repo = new InMemoryShopRepository();

	beforeEach(async () => {
		await repo.createShop("a", "a", "a");
	});

	afterEach(async () => {
		repo = new InMemoryShopRepository();
	});

	test("configure by functions", async () => {
		const hono = new Hono();

		configureAppServer(hono, {
			appName: () => "test",
			appSecret: () => "test",
			shopRepository: () => repo,
		});

		const resp = await hono.fetch(new Request("http://localhost/app/register"));

		expect(resp.status).toBe(400);
	});

	test("register", async () => {
		const hono = new Hono();

		configureAppServer(hono, {
			appName: "test",
			appSecret: "test",
			shopRepository: repo,
		});

		const resp = await hono.fetch(new Request("http://localhost/app/register"));

		expect(resp.status).toBe(400);
	});

	test("register: success", async () => {
		const hono = new Hono();

		configureAppServer(hono, {
			appName: "My App",
			appSecret: "my-secret",
			shopRepository: repo,
		});

		const resp = await hono.fetch(
			new Request(
				"http://localhost/app/register?shop-id=123&shop-url=https://my-shop.com&timestamp=1234567890",
				{
					headers: new Headers({
						"shopware-app-signature":
							"96c91f86c822e11444b7a57b54ef125ed86b1a639c5360d45c5397daa8c3f70b",
					}),
				},
			),
		);

		expect(resp.status).toBe(200);

		const body = (await resp.json()) as { proof: string };

		expect(body).toBeObject();

		expect(body.proof).not.toBeNull();
	});

	test("registerConfirm", async () => {
		const hono = new Hono();

		configureAppServer(hono, {
			appName: "test",
			appSecret: "test",
			shopRepository: repo,
		});

		const resp = await hono.fetch(
			new Request("http://localhost/app/register/confirm", {
				method: "POST",
				body: "{}",
			}),
		);

		expect(resp.status).toBe(400);
	});

	test("signature failure", async () => {
		const hono = new Hono();

		configureAppServer(hono, {
			appName: "test",
			appSecret: "test",
			shopRepository: repo,
		});

		hono.get("/app/test", (c) => c.text("ok"));

		const resp = await hono.fetch(
			new Request(
				"http://localhost/app/test?shopware-shop-signature=invalid&shop-id=a",
			),
		);

		expect(resp.status).toBe(400);
		expect(await resp.text()).toBe('{"message":"Invalid request"}');
	});

	test("signature success", async () => {
		const hono = new Hono();

		configureAppServer(hono, {
			appName: "test",
			appSecret: "test",
			shopRepository: repo,
		});

		hono.get("/app/test", (c) => c.text("ok"));

		const resp = await hono.fetch(
			new Request(
				"http://localhost/app/test?shopware-shop-signature=8b523d99aeef5b456288fcec48236c3367a914c6b2c9fded63d81257ac019b25&shop-id=a",
			),
		);

		expect(resp.status).toBe(200);
		expect(await resp.text()).toBe("ok");
		expect(resp.headers.get("shopware-app-signature")).toBe(
			"4a43a105ccce57e8e38d4a1f7b3565d743b1e15fb1fec36f41fdf20164fa1c8b",
		);
	});

	test("app activate", async () => {
		const hono = new Hono();

		configureAppServer(hono, {
			appName: "test",
			appSecret: "test",
			shopRepository: repo,
		});

		const resp = await hono.fetch(
			new Request("http://localhost/app/activate", {
				method: "POST",
				body: "{}",
			}),
		);

		expect(resp.status).toBe(500);
	});

	test("app deactivate", async () => {
		const hono = new Hono();

		configureAppServer(hono, {
			appName: "test",
			appSecret: "test",
			shopRepository: repo,
		});

		const resp = await hono.fetch(
			new Request("http://localhost/app/deactivate", {
				method: "POST",
				body: "{}",
			}),
		);

		expect(resp.status).toBe(500);
	});

	test("app delete", async () => {
		const hono = new Hono();

		configureAppServer(hono, {
			appName: "test",
			appSecret: "test",
			shopRepository: repo,
		});

		const resp = await hono.fetch(
			new Request("http://localhost/app/delete", {
				method: "POST",
				body: "{}",
			}),
		);

		expect(resp.status).toBe(500);
	});

	test("app iframe cookie missing", async () => {
		const hono = new Hono();

		configureAppServer(hono, {
			appName: "test",
			appSecret: "test",
			shopRepository: repo,
			appIframeEnable: true,
		});

		hono.get("/client-api/test", (c) => {
			return c.json({});
		});

		const resp = await hono.fetch(
			new Request("http://localhost/client-api/test"),
		);

		expect(resp.status).toBe(400);
		const j = (await resp.json()) as { message: string };
		expect(j.message).toBe("Shop not found");
	});

	test("app iframe validation not existing", async () => {
		const hono = new Hono();

		configureAppServer(hono, {
			appName: "test",
			appSecret: "test",
			shopRepository: new InMemoryShopRepository(),
			appIframeEnable: true,
		});

		hono.get("/client-api/test", (c) => {
			return c.json({ id: c.get("shop").getShopId() });
		});

		const cookieApp = new Hono();
		cookieApp.get("/", async (c) => {
			await setSignedCookie(c, "shop", "a", "test");
			return c.text("ok");
		});
		const cookieResponse = await cookieApp.request("/");
		const cookie = cookieResponse.headers.get("set-cookie");
		expect(cookie).not.toBeNull();

		const resp = await hono.fetch(
			new Request("http://localhost/client-api/test", {
				headers: {
					Cookie: cookie!.split(";")[0]!,
				},
			}),
		);

		expect(resp.status).toBe(400);
		const j = (await resp.json()) as { message: string };
		expect(j.message).toBe("Shop not found");
	});

	test("app iframe validation success", async () => {
		const hono = new Hono();

		configureAppServer(hono, {
			appName: "test",
			appSecret: "test",
			shopRepository: repo,
			appIframeEnable: true,
			appIframeRedirects: { "/app/iframe": "/client" },
		});

		hono.get("/client-api/test", (c) => {
			expect(c.get("context")).toBeDefined();
			return c.json({ id: c.get("shop").getShopId() });
		});

		const redirect = await hono.fetch(
			new Request(
				"http://localhost/app/iframe?shop-id=a&shopware-shop-signature=8b523d99aeef5b456288fcec48236c3367a914c6b2c9fded63d81257ac019b25",
			),
		);
		expect(redirect.status).toBe(302);
		const cookie = redirect.headers.get("set-cookie");
		expect(cookie).not.toBeNull();

		const resp = await hono.fetch(
			new Request("http://localhost/client-api/test", {
				headers: {
					Cookie: cookie!.split(";")[0]!,
				},
			}),
		);

		expect(resp.status).toBe(200);

		const j = (await resp.json()) as { id: string };

		expect(j.id).toBe("a");
	});

	test("app iframe rejects an invalid cookie", async () => {
		const hono = new Hono();

		configureAppServer(hono, {
			appName: "test",
			appSecret: "test",
			shopRepository: repo,
			appIframeEnable: true,
		});

		hono.get("/client-api/test", (c) => c.json({}));
		const resp = await hono.fetch(
			new Request("http://localhost/client-api/test", {
				headers: { Cookie: "shop=a.invalid" },
			}),
		);

		expect(resp.status).toBe(400);
	});

	test("redirect with cookie", async () => {
		const hono = new Hono();

		configureAppServer(hono, {
			appName: "test",
			appSecret: "test",
			shopRepository: repo,
			appIframeEnable: true,
			appIframeRedirects: {
				"/app/relative": "/client",
				"/app/absolute": "https://example.com",
			},
		});

		const relative = await hono.fetch(
			new Request(
				"http://localhost/app/relative?shop-id=a&shopware-shop-signature=8b523d99aeef5b456288fcec48236c3367a914c6b2c9fded63d81257ac019b25",
			),
		);

		expect(relative.status).toBe(302);
		expect(relative.headers.get("Location")).toBe(
			"http://localhost/client?shop-id=a&shopware-shop-signature=8b523d99aeef5b456288fcec48236c3367a914c6b2c9fded63d81257ac019b25",
		);

		const relativeCookie = relative.headers.get("set-cookie") as string;
		expect(relativeCookie).toContain("SameSite=None");
		expect(relativeCookie).toContain("Secure");
		expect(relativeCookie).toContain("Partitioned");
		expect(relativeCookie).toContain("Path=/");

		const absolute = await hono.fetch(
			new Request(
				"http://localhost/app/absolute?shop-id=a&shopware-shop-signature=8b523d99aeef5b456288fcec48236c3367a914c6b2c9fded63d81257ac019b25",
			),
		);

		expect(absolute.status).toBe(302);
		expect(absolute.headers.get("Location")).toBe(
			"https://example.com/?shop-id=a&shopware-shop-signature=8b523d99aeef5b456288fcec48236c3367a914c6b2c9fded63d81257ac019b25",
		);

		const absoluteCookie = absolute.headers.get("set-cookie") as string;
		expect(absoluteCookie).toContain("SameSite=None");
		expect(absoluteCookie).toContain("Secure");
		expect(absoluteCookie).toContain("Partitioned");
		expect(absoluteCookie).toContain("Path=/");
	});

	test("buildBaseUrl with HTTPS force", async () => {
		const originalEnv = process.env.SHOPWARE_APP_SDK_FORCE_HTTPS;

		// Test with force HTTPS - successful register should have HTTPS confirmation URL
		process.env.SHOPWARE_APP_SDK_FORCE_HTTPS = "true";
		const honoHttps = new Hono();
		configureAppServer(honoHttps, {
			appName: "My App",
			appSecret: "my-secret",
			shopRepository: repo,
			enforceDoubleSignature: false,
		});

		const resp = await honoHttps.fetch(
			new Request(
				"http://localhost/app/register?shop-id=123&shop-url=https://my-shop.com&timestamp=1234567890",
				{
					headers: new Headers({
						"shopware-app-signature":
							"96c91f86c822e11444b7a57b54ef125ed86b1a639c5360d45c5397daa8c3f70b",
					}),
				},
			),
		);

		expect(resp.status).toBe(200);

		const body = (await resp.json()) as {
			proof: string;
			secret: string;
			confirmation_url: string;
		};

		expect(body).toBeObject();
		expect(body.proof).not.toBeNull();
		expect(body.confirmation_url).toStartWith("https://");

		// Restore original env
		if (originalEnv) {
			process.env.SHOPWARE_APP_SDK_FORCE_HTTPS = originalEnv;
		} else {
			delete process.env.SHOPWARE_APP_SDK_FORCE_HTTPS;
		}
	});

	test("configure with AppServer instance", async () => {
		const hono = new Hono();

		// Create an AppServer instance directly
		const appServer = new AppServer(
			{
				appName: "My App",
				appSecret: "my-secret",
				authorizeCallbackUrl: "http://localhost/app/register/confirm",
				enforceDoubleSignature: false,
			},
			repo,
		);

		// Configure the Hono server with the AppServer instance
		configureAppServer(hono, {
			appServer: appServer as unknown as AppServer,
		});

		// Test that the registration endpoint works
		const resp = await hono.fetch(
			new Request(
				"http://localhost/app/register?shop-id=123&shop-url=https://my-shop.com&timestamp=1234567890",
				{
					headers: new Headers({
						"shopware-app-signature":
							"96c91f86c822e11444b7a57b54ef125ed86b1a639c5360d45c5397daa8c3f70b",
					}),
				},
			),
		);

		expect(resp.status).toBe(200);

		const body = (await resp.json()) as { proof: string };

		expect(body).toBeObject();
		expect(body.proof).not.toBeNull();
	});
});
