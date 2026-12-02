import { describe, expect, test } from "bun:test";
import { createHmac } from "node:crypto";

import {
	AdministrationAclTokenInvalid,
	verifyAdministrationAclToken,
} from "./acl-token-verifier.js";
import { AppServer } from "./app.js";
import { ContextResolver } from "./context-resolver.js";
import { DualSignatureVerifier } from "./dual-signature-verifier.js";
import { InMemoryHttpClientTokenCache } from "./http-client.js";
import { getUnverifiedAdministrationAclTokenShopId } from "./mod.js";
import { InMemoryShopRepository, SimpleShop } from "./repository.js";
import { WebCryptoHmacSigner } from "./signer.js";

const SECRET = "shop-secret";
const SHOP_ID = "shop-1";
const APP_NAME = "MyApp";
const NOW = new Date("2026-06-15T12:00:00Z");
const NOW_IN_SECONDS = NOW.getTime() / 1000;

const validClaims = {
	iss: SHOP_ID,
	aud: `app:${APP_NAME}`,
	sub: "user-1",
	iat: NOW_IN_SECONDS,
	nbf: NOW_IN_SECONDS,
	exp: NOW_IN_SECONDS + 300,
	jti: "token-1",
	shopId: SHOP_ID,
	shopUrl: "https://shop.example.com",
	appName: APP_NAME,
	appVersion: "1.0.0",
	integrationId: "integration-1",
	permissions: ["product:read", "sales_channel:read"],
};

function encode(value: string | object): string {
	return Buffer.from(
		typeof value === "string" ? value : JSON.stringify(value),
	).toString("base64url");
}

interface TokenOptions {
	secret?: string;
	header?: object;
	algorithm?: string;
	payload?: string;
}

function createToken(
	claims: Record<string, unknown> = {},
	{
		secret = SECRET,
		header = { alg: "HS256", typ: "JWT" },
		algorithm = "sha256",
		payload = JSON.stringify({ ...validClaims, ...claims }),
	}: TokenOptions = {},
): string {
	const signingInput = `${encode(header)}.${encode(payload)}`;
	const signature = createHmac(algorithm, secret)
		.update(signingInput)
		.digest("base64url");

	return `${signingInput}.${signature}`;
}

function verify(token: string, options: { now?: Date } = {}) {
	return verifyAdministrationAclToken(token, {
		shopSecret: SECRET,
		shopId: SHOP_ID,
		appName: APP_NAME,
		now: NOW,
		...options,
	});
}

describe("Administration ACL token verification", () => {
	test("returns the claims of a valid token", async () => {
		await expect(verify(createToken())).resolves.toEqual(validClaims);
	});

	test("uses the current time by default", async () => {
		const nowInSeconds = Date.now() / 1000;
		const token = createToken({
			iat: nowInSeconds,
			nbf: nowInSeconds,
			exp: nowInSeconds + 300,
		});

		await expect(
			verifyAdministrationAclToken(token, {
				shopSecret: SECRET,
				shopId: SHOP_ID,
				appName: APP_NAME,
			}),
		).resolves.toMatchObject({ sub: "user-1" });
	});

	test("throws AdministrationAclTokenInvalid", async () => {
		await expect(verify("invalid")).rejects.toBeInstanceOf(
			AdministrationAclTokenInvalid,
		);
	});

	test("rejects a token signed with another secret", async () => {
		await expect(
			verify(createToken({}, { secret: "other-secret" })),
		).rejects.toThrow("Invalid token signature");
	});

	test("rejects a token with changed claims", async () => {
		const [header, , signature] = createToken().split(".");
		const forged = encode({ ...validClaims, permissions: ["order:delete"] });

		await expect(verify(`${header}.${forged}.${signature}`)).rejects.toThrow(
			"Invalid token signature",
		);
	});

	test("rejects an empty secret", async () => {
		await expect(
			verifyAdministrationAclToken(createToken({}, { secret: "" }), {
				shopSecret: "",
				shopId: SHOP_ID,
				appName: APP_NAME,
				now: NOW,
			}),
		).rejects.toThrow("Missing shop secret");
	});

	test("rejects an unsigned token with alg none", async () => {
		const token = `${encode({ alg: "none", typ: "JWT" })}.${encode(validClaims)}.`;

		await expect(verify(token)).rejects.toThrow(
			"Token algorithm must be HS256",
		);
	});

	test("rejects a token with alg none and a signature", async () => {
		const token = createToken({}, { header: { alg: "none", typ: "JWT" } });

		await expect(verify(token)).rejects.toThrow(
			"Token algorithm must be HS256",
		);
	});

	test("rejects a token signed with HS384", async () => {
		const token = createToken(
			{},
			{ header: { alg: "HS384", typ: "JWT" }, algorithm: "sha384" },
		);

		await expect(verify(token)).rejects.toThrow(
			"Token algorithm must be HS256",
		);
	});

	test("rejects a token without an algorithm", async () => {
		const token = createToken({}, { header: { typ: "JWT" } });

		await expect(verify(token)).rejects.toThrow(
			"Token algorithm must be HS256",
		);
	});

	const signedToken = createToken();
	const [signedHeader = "", signedPayload = ""] = signedToken.split(".");

	test.each([
		["an empty token", "", "Token must have three segments"],
		["two segments", `${signedHeader}.${signedPayload}`, "three segments"],
		["four segments", `${signedToken}.${signedPayload}`, "three segments"],
		[
			"a header that is not base64url",
			`!!!.${signedPayload}.signature`,
			"Token segment is not base64url",
		],
		[
			"a padded segment",
			`${signedHeader}=.${signedPayload}.signature`,
			"Token segment is not base64url",
		],
		[
			"a segment with an impossible length",
			`${signedHeader}.${signedPayload}.a`,
			"Token segment is not base64url",
		],
		[
			"a header that is not JSON",
			`${encode("not json")}.${signedPayload}.signature`,
			"Token segment is not valid JSON",
		],
		[
			"a header that is not an object",
			`${encode("[]")}.${signedPayload}.signature`,
			"Token segment is not an object",
		],
	])("rejects a malformed token with %s", async (_name, token, message) => {
		await expect(verify(token)).rejects.toThrow(message);
	});

	test("rejects a signed payload that is not JSON", async () => {
		await expect(
			verify(createToken({}, { payload: "not json" })),
		).rejects.toThrow("Token segment is not valid JSON");
	});

	test("rejects a signed payload that is not an object", async () => {
		await expect(verify(createToken({}, { payload: "[]" }))).rejects.toThrow(
			"Token segment is not an object",
		);
	});

	const invalidClaims: [string, Record<string, unknown>, string][] = [
		["issuer", { iss: "other-shop" }, "Token issuer mismatch"],
		["missing issuer", { iss: undefined }, "Token issuer mismatch"],
		["shopId claim", { shopId: "other-shop" }, "Token shopId mismatch"],
		["audience", { aud: "app:OtherApp" }, "Token audience mismatch"],
		["audience prefix", { aud: APP_NAME }, "Token audience mismatch"],
		["missing audience", { aud: undefined }, "Token audience mismatch"],
		["audience type", { aud: 1 }, "Token audience mismatch"],
		["audience list", { aud: ["app:OtherApp"] }, "Token audience mismatch"],
		["appName claim", { appName: "OtherApp" }, "Token appName mismatch"],
		["empty subject", { sub: "" }, "Token subject is empty"],
		["missing subject", { sub: undefined }, "Token subject is empty"],
		["subject type", { sub: 1 }, "Token subject is empty"],
		["shopUrl type", { shopUrl: null }, "must be strings"],
		["missing appVersion", { appVersion: undefined }, "must be strings"],
		["integrationId type", { integrationId: 1 }, "must be strings"],
		["iat type", { iat: "1" }, "must be finite numbers"],
		["missing nbf", { nbf: undefined }, "must be finite numbers"],
		["exp type", { exp: null }, "must be finite numbers"],
		["permissions type", { permissions: "product:read" }, "permissions"],
		["permission entry", { permissions: ["product:read", 1] }, "permissions"],
		["missing permissions", { permissions: undefined }, "permissions"],
		["null permissions", { permissions: null }, "permissions"],
	];

	test.each(invalidClaims)(
		"rejects a token with a wrong %s",
		async (_name, claims, message) => {
			await expect(verify(createToken(claims))).rejects.toThrow(message);
		},
	);

	test("rejects timestamps that are not finite", async () => {
		const payload = JSON.stringify(validClaims).replace(
			`"exp":${validClaims.exp}`,
			'"exp":1e999',
		);

		await expect(verify(createToken({}, { payload }))).rejects.toThrow(
			"must be finite numbers",
		);
	});

	test("accepts an audience list that contains the app", async () => {
		const aud = ["app:OtherApp", `app:${APP_NAME}`];

		await expect(verify(createToken({ aud }))).resolves.toMatchObject({ aud });
	});

	test("accepts an empty permission list", async () => {
		await expect(
			verify(createToken({ permissions: [] })),
		).resolves.toMatchObject({ permissions: [] });
	});

	test("accepts fractional timestamps", async () => {
		const claims = {
			iat: NOW_IN_SECONDS - 0.75,
			nbf: NOW_IN_SECONDS - 0.5,
			exp: NOW_IN_SECONDS + 299.25,
		};

		await expect(verify(createToken(claims))).resolves.toMatchObject(claims);
	});

	test("rejects an expired token", async () => {
		await expect(
			verify(createToken({ exp: NOW_IN_SECONDS - 1 })),
		).rejects.toThrow("Token has expired");
	});

	test("rejects a token that expires right now", async () => {
		await expect(verify(createToken({ exp: NOW_IN_SECONDS }))).rejects.toThrow(
			"Token has expired",
		);
	});

	test("accepts a token until it expires", async () => {
		await expect(
			verify(createToken({ exp: NOW_IN_SECONDS + 0.001 })),
		).resolves.toBeDefined();
	});

	test("rejects a token that is not valid yet", async () => {
		await expect(
			verify(createToken({ nbf: NOW_IN_SECONDS + 1 })),
		).rejects.toThrow("Token is not valid yet");
	});

	test("rejects a token that is not valid for a fraction of a second", async () => {
		await expect(
			verify(createToken({ nbf: NOW_IN_SECONDS + 0.001 })),
		).rejects.toThrow("Token is not valid yet");
	});

	test("rejects a token issued one second in the future", async () => {
		await expect(
			verify(createToken({ iat: NOW_IN_SECONDS + 1 })),
		).rejects.toThrow("Token was issued in the future");
	});

	test("rejects a token issued a fraction of a second in the future", async () => {
		await expect(
			verify(createToken({ iat: NOW_IN_SECONDS + 0.001 })),
		).rejects.toThrow("Token was issued in the future");
	});

	test("rejects a valid token when verified after it expired", async () => {
		const afterExpiry = new Date(NOW.getTime() + 301_000);

		await expect(verify(createToken(), { now: afterExpiry })).rejects.toThrow(
			"Token has expired",
		);
	});

	test("rejects a valid token when verified before it is valid", async () => {
		const beforeIssue = new Date(NOW.getTime() - 1_000);

		await expect(verify(createToken(), { now: beforeIssue })).rejects.toThrow(
			"Token was issued in the future",
		);
	});
});

describe("Administration ACL token shop id", () => {
	test("reads the shop id of the token", () => {
		expect(getUnverifiedAdministrationAclTokenShopId(createToken())).toBe(
			SHOP_ID,
		);
	});

	test("reads the shop id without verifying the signature", () => {
		const token = createToken({}, { secret: "other-secret" });

		expect(getUnverifiedAdministrationAclTokenShopId(token)).toBe(SHOP_ID);
	});

	test.each([
		["missing", undefined],
		["empty", ""],
		["not a string", 1],
	])("rejects a token with an issuer that is %s", (_name, iss) => {
		expect(() =>
			getUnverifiedAdministrationAclTokenShopId(createToken({ iss })),
		).toThrow("Token issuer is empty");
	});

	test("rejects a malformed token", () => {
		expect(() => getUnverifiedAdministrationAclTokenShopId("invalid")).toThrow(
			AdministrationAclTokenInvalid,
		);
	});
});

describe("Administration ACL token with secret rotation", () => {
	const signer = new WebCryptoHmacSigner();
	const verifier = new DualSignatureVerifier(signer, () => NOW);

	function createShop(rotatedAt: Date | null) {
		const shop = new SimpleShop(
			SHOP_ID,
			"https://shop.example.com",
			"new-secret",
		);
		shop.setPreviousShopSecret("old-secret");
		shop.setSecretsRotatedAt(rotatedAt);

		return shop;
	}

	test("authenticates a token signed with the current secret", async () => {
		const shop = createShop(new Date(NOW.getTime() - 1_000));

		await expect(
			verifier.authenticateAclToken(
				createToken({}, { secret: "new-secret" }),
				shop,
				APP_NAME,
			),
		).resolves.toEqual(validClaims);
	});

	test("authenticates a token signed with the previous secret inside the rotation window", async () => {
		const shop = createShop(new Date(NOW.getTime() - 59_000));

		await expect(
			verifier.authenticateAclToken(
				createToken({}, { secret: "old-secret" }),
				shop,
				APP_NAME,
			),
		).resolves.toEqual(validClaims);
	});

	test("rejects a token signed with the previous secret at the end of the rotation window", async () => {
		const shop = createShop(new Date(NOW.getTime() - 60_000));

		await expect(
			verifier.authenticateAclToken(
				createToken({}, { secret: "old-secret" }),
				shop,
				APP_NAME,
			),
		).rejects.toThrow("Invalid token signature");
	});

	test("rejects a token signed with the previous secret after the rotation window", async () => {
		const shop = createShop(new Date(NOW.getTime() - 10 * 60_000));

		await expect(
			verifier.authenticateAclToken(
				createToken({}, { secret: "old-secret" }),
				shop,
				APP_NAME,
			),
		).rejects.toThrow("Invalid token signature");
	});

	test("rejects a token signed with the previous secret without a rotation timestamp", async () => {
		const shop = createShop(null);

		await expect(
			verifier.authenticateAclToken(
				createToken({}, { secret: "old-secret" }),
				shop,
				APP_NAME,
			),
		).rejects.toThrow("Invalid token signature");
	});

	test("rejects a token signed with an old secret when there is no previous secret", async () => {
		const shop = new SimpleShop(
			SHOP_ID,
			"https://shop.example.com",
			"new-secret",
		);
		shop.setSecretsRotatedAt(new Date(NOW.getTime() - 1_000));

		await expect(
			verifier.authenticateAclToken(
				createToken({}, { secret: "old-secret" }),
				shop,
				APP_NAME,
			),
		).rejects.toThrow("Invalid token signature");
	});

	test("rejects a token signed with neither secret", async () => {
		const shop = createShop(new Date(NOW.getTime() - 1_000));

		await expect(
			verifier.authenticateAclToken(
				createToken({}, { secret: "other-secret" }),
				shop,
				APP_NAME,
			),
		).rejects.toThrow("Invalid token signature");
	});

	test("rejects a token for another shop", async () => {
		const shop = createShop(null);

		await expect(
			verifier.authenticateAclToken(
				createToken(
					{ iss: "other-shop", shopId: "other-shop" },
					{ secret: "new-secret" },
				),
				shop,
				APP_NAME,
			),
		).rejects.toThrow("Token issuer mismatch");
	});

	test("rejects a token for another app", async () => {
		const shop = createShop(null);

		await expect(
			verifier.authenticateAclToken(
				createToken({}, { secret: "new-secret" }),
				shop,
				"OtherApp",
			),
		).rejects.toThrow("Token audience mismatch");
	});

	test("checks the validity of the token with the clock of the verifier", async () => {
		const shop = createShop(null);
		const lateVerifier = new DualSignatureVerifier(
			signer,
			() => new Date(NOW.getTime() + 301_000),
		);

		await expect(
			lateVerifier.authenticateAclToken(
				createToken({}, { secret: "new-secret" }),
				shop,
				APP_NAME,
			),
		).rejects.toThrow("Token has expired");
	});
});

describe("Administration ACL token context", async () => {
	const app = new AppServer(
		{
			appName: APP_NAME,
			appSecret: "manifest-secret",
			authorizeCallbackUrl: "test",
		},
		new InMemoryShopRepository(),
	);
	app.requestVerifier = new DualSignatureVerifier(app.signer, () => NOW);

	await app.repository.createShop(SHOP_ID, "https://shop.example.com", SECRET);

	const rotatedShop = new SimpleShop(
		"rotated-shop",
		"https://rotated.example.com",
		"new-secret",
	);
	rotatedShop.setPreviousShopSecret("old-secret");
	rotatedShop.setSecretsRotatedAt(new Date(NOW.getTime() - 1_000));
	await app.repository.updateShop(rotatedShop);

	const contextResolver = new ContextResolver(
		app,
		new InMemoryHttpClientTokenCache(),
	);

	function request(token?: string) {
		return new Request("https://my-app.com/admin/products", {
			headers: token === undefined ? {} : { "x-shopware-auth": token },
		});
	}

	test("resolves the shop and the verified claims", async () => {
		const context = await contextResolver.fromAdministrationAclToken(
			request(createToken()),
			APP_NAME,
		);

		expect(context.shop.getShopId()).toBe(SHOP_ID);
		expect(context.payload).toEqual(validClaims);
	});

	test("resolves a shop whose secret was rotated with the previous secret", async () => {
		const claims = { iss: "rotated-shop", shopId: "rotated-shop" };

		const context = await contextResolver.fromAdministrationAclToken(
			request(createToken(claims, { secret: "old-secret" })),
			APP_NAME,
		);

		expect(context.shop.getShopId()).toBe("rotated-shop");
		expect(context.payload.permissions).toEqual(validClaims.permissions);
	});

	test("resolves a shop whose secret was rotated with the current secret", async () => {
		const claims = { iss: "rotated-shop", shopId: "rotated-shop" };

		const context = await contextResolver.fromAdministrationAclToken(
			request(createToken(claims, { secret: "new-secret" })),
			APP_NAME,
		);

		expect(context.shop.getShopId()).toBe("rotated-shop");
	});

	test("rejects a missing header", async () => {
		await expect(
			contextResolver.fromAdministrationAclToken(request(), APP_NAME),
		).rejects.toThrow("Missing x-shopware-auth header");
	});

	test("rejects an unknown shop", async () => {
		const token = createToken({ iss: "unknown", shopId: "unknown" });

		await expect(
			contextResolver.fromAdministrationAclToken(request(token), APP_NAME),
		).rejects.toThrow("Cannot find shop by id unknown");
	});

	test("rejects a token without issuer", async () => {
		await expect(
			contextResolver.fromAdministrationAclToken(
				request(createToken({ iss: undefined })),
				APP_NAME,
			),
		).rejects.toThrow("Token issuer is empty");
	});

	test("rejects a malformed token", async () => {
		await expect(
			contextResolver.fromAdministrationAclToken(request("invalid"), APP_NAME),
		).rejects.toBeInstanceOf(AdministrationAclTokenInvalid);
	});

	test("rejects a token signed with another secret", async () => {
		await expect(
			contextResolver.fromAdministrationAclToken(
				request(createToken({}, { secret: "other-secret" })),
				APP_NAME,
			),
		).rejects.toThrow("Invalid token signature");
	});

	test("rejects a token for another app", async () => {
		await expect(
			contextResolver.fromAdministrationAclToken(
				request(createToken()),
				"OtherApp",
			),
		).rejects.toThrow("Token audience mismatch");
	});
});
