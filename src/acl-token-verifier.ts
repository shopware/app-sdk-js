import { WebCryptoHmacSigner } from "./signer.js";

/**
 * AdministrationAclTokenClaims are the claims of the signed token the Administration issues for an app iframe
 */
export interface AdministrationAclTokenClaims {
	iss: string;
	aud: string | string[];
	sub: string;
	iat: number;
	nbf: number;
	exp: number;
	jti: string;
	shopId: string;
	shopUrl: string;
	appName: string;
	appVersion: string;
	integrationId: string;
	permissions: string[];
}

export interface AdministrationAclTokenVerificationOptions {
	/**
	 * The secret of the shop, see ShopInterface.getShopSecret()
	 */
	shopSecret: string;
	shopId: string;
	appName: string;
	now?: Date;
}

/**
 * AdministrationAclTokenInvalid is thrown when the token is malformed, not signed by the shop or not valid for this app
 */
export class AdministrationAclTokenInvalid extends Error {}

type RawClaims = Partial<Record<keyof AdministrationAclTokenClaims, unknown>>;

/**
 * Verifies the signature and the claims of an Administration ACL token and returns its claims
 */
export async function verifyAdministrationAclToken(
	token: string,
	{
		shopSecret,
		shopId,
		appName,
		now = new Date(),
	}: AdministrationAclTokenVerificationOptions,
): Promise<AdministrationAclTokenClaims> {
	if (shopSecret === "") {
		throw new AdministrationAclTokenInvalid("Missing shop secret");
	}

	const [encodedHeader, encodedPayload, encodedSignature] = splitToken(token);

	if (decodeJsonObject(encodedHeader).alg !== "HS256") {
		throw new AdministrationAclTokenInvalid("Token algorithm must be HS256");
	}

	const key = await new WebCryptoHmacSigner().getKeyForSecret(shopSecret);
	const validSignature = await crypto.subtle.verify(
		"HMAC",
		key,
		decodeBase64Url(encodedSignature),
		new TextEncoder().encode(`${encodedHeader}.${encodedPayload}`),
	);

	if (!validSignature) {
		throw new AdministrationAclTokenInvalid("Invalid token signature");
	}

	const claims: RawClaims = decodeJsonObject(encodedPayload);

	if (claims.iss !== shopId) {
		throw new AdministrationAclTokenInvalid("Token issuer mismatch");
	}

	if (claims.shopId !== shopId) {
		throw new AdministrationAclTokenInvalid("Token shopId mismatch");
	}

	const audience = `app:${appName}`;

	if (
		claims.aud !== audience &&
		!(Array.isArray(claims.aud) && claims.aud.includes(audience))
	) {
		throw new AdministrationAclTokenInvalid("Token audience mismatch");
	}

	if (claims.appName !== appName) {
		throw new AdministrationAclTokenInvalid("Token appName mismatch");
	}

	if (typeof claims.sub !== "string" || claims.sub === "") {
		throw new AdministrationAclTokenInvalid("Token subject is empty");
	}

	if (
		typeof claims.shopUrl !== "string" ||
		typeof claims.appVersion !== "string" ||
		typeof claims.integrationId !== "string"
	) {
		throw new AdministrationAclTokenInvalid(
			"Token shopUrl, appVersion and integrationId must be strings",
		);
	}

	if (
		!isFiniteNumber(claims.iat) ||
		!isFiniteNumber(claims.nbf) ||
		!isFiniteNumber(claims.exp)
	) {
		throw new AdministrationAclTokenInvalid(
			"Token iat, nbf and exp must be finite numbers",
		);
	}

	const nowInSeconds = now.getTime() / 1000;

	if (claims.iat > nowInSeconds) {
		throw new AdministrationAclTokenInvalid("Token was issued in the future");
	}

	if (claims.nbf > nowInSeconds) {
		throw new AdministrationAclTokenInvalid("Token is not valid yet");
	}

	if (claims.exp <= nowInSeconds) {
		throw new AdministrationAclTokenInvalid("Token has expired");
	}

	if (
		!Array.isArray(claims.permissions) ||
		!claims.permissions.every((permission) => typeof permission === "string")
	) {
		throw new AdministrationAclTokenInvalid("Invalid token permissions");
	}

	return claims as unknown as AdministrationAclTokenClaims;
}

/**
 * Reads the shop id from the token without verifying it. Only use it to pick the shop whose secret verifies the token
 */
export function getUnverifiedAdministrationAclTokenShopId(
	token: string,
): string {
	const [, encodedPayload] = splitToken(token);
	const { iss } = decodeJsonObject(encodedPayload);

	if (typeof iss !== "string" || iss === "") {
		throw new AdministrationAclTokenInvalid("Token issuer is empty");
	}

	return iss;
}

function splitToken(token: string): [string, string, string] {
	const segments = token.split(".");

	if (segments.length !== 3) {
		throw new AdministrationAclTokenInvalid("Token must have three segments");
	}

	return segments as [string, string, string];
}

function decodeBase64Url(segment: string) {
	if (!/^[A-Za-z0-9_-]*$/.test(segment)) {
		throw new AdministrationAclTokenInvalid("Token segment is not base64url");
	}

	try {
		const binary = atob(segment.replace(/-/g, "+").replace(/_/g, "/"));

		return Uint8Array.from(binary, (char) => char.charCodeAt(0));
	} catch {
		throw new AdministrationAclTokenInvalid("Token segment is not base64url");
	}
}

function decodeJsonObject(segment: string): Record<string, unknown> {
	const bytes = decodeBase64Url(segment);
	let value: unknown;

	try {
		value = JSON.parse(new TextDecoder().decode(bytes));
	} catch {
		throw new AdministrationAclTokenInvalid("Token segment is not valid JSON");
	}

	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		throw new AdministrationAclTokenInvalid("Token segment is not an object");
	}

	return value as Record<string, unknown>;
}

function isFiniteNumber(value: unknown): value is number {
	return typeof value === "number" && Number.isFinite(value);
}
