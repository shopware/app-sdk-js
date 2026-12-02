import {
	type AdministrationAclTokenClaims,
	getUnverifiedAdministrationAclTokenShopId,
} from "./acl-token-verifier.js";
import type { AppServer } from "./app.js";
import {
	HttpClient,
	type HttpClientTokenCacheInterface,
} from "./http-client.js";
import type { ShopInterface } from "./repository.js";

const ADMINISTRATION_ACL_TOKEN_HEADER = "x-shopware-auth";

/**
 * ContextResolver is a helper class to create a Context object from a request.
 * The context contains the shop, the payload and an instance of the HttpClient
 */
export class ContextResolver<Shop extends ShopInterface = ShopInterface> {
	constructor(
		private app: AppServer<Shop>,
		private httpClientTokenCache: HttpClientTokenCacheInterface,
	) {}

	/**
	 * Create a context from a request body
	 */
	public async fromAPI<Payload = unknown>(
		req: Request,
	): Promise<Context<Shop, Payload>> {
		const webHookContent = await req.text();
		const webHookBody = JSON.parse(webHookContent);

		if (
			webHookBody.source === undefined ||
			webHookBody.source.shopId === undefined
		) {
			throw new Error("Invalid request");
		}

		const shop = await this.app.repository.getShopById(
			webHookBody.source.shopId,
		);

		if (shop === null) {
			throw new Error(`Cannot find shop by id ${webHookBody.source.shopId}`);
		}

		await this.app.requestVerifier.authenticatePostRequest(
			req,
			webHookContent,
			shop,
		);

		return new Context<Shop, Payload>(
			shop as Shop,
			webHookBody,
			new HttpClient(shop, this.httpClientTokenCache),
		);
	}

	/**
	 * Create a context from a request query parameters
	 * This is usually a module request from the shopware admin
	 */
	public async fromBrowser<Payload = unknown>(
		req: Request,
	): Promise<Context<Shop, Payload>> {
		const url = new URL(req.url);

		const shopId = url.searchParams.get("shop-id");

		if (shopId === null) {
			throw new Error("Missing shop-id query parameter");
		}

		const shop = await this.app.repository.getShopById(shopId);

		if (shop === null) {
			throw new Error(`Cannot find shop by id ${shopId}`);
		}

		await this.app.requestVerifier.authenticateGetRequest(req, shop);

		const paramsObject: Record<string, string> = {};

		url.searchParams.forEach((value, key) => {
			paramsObject[key] = value;
		});

		return new Context<Shop, Payload>(
			shop as Shop,
			paramsObject as Payload,
			new HttpClient(shop, this.httpClientTokenCache),
		);
	}

	/**
	 * Create a context from the Administration ACL token in the x-shopware-auth header
	 * This is usually a request from an app iframe in the shopware admin to the app backend
	 * The payload contains the verified claims of the token
	 */
	public async fromAdministrationAclToken(
		req: Request,
		appName: string,
	): Promise<Context<Shop, AdministrationAclTokenClaims>> {
		const token = req.headers.get(ADMINISTRATION_ACL_TOKEN_HEADER);

		if (token === null) {
			throw new Error(`Missing ${ADMINISTRATION_ACL_TOKEN_HEADER} header`);
		}

		const shopId = getUnverifiedAdministrationAclTokenShopId(token);
		const shop = await this.app.repository.getShopById(shopId);

		if (shop === null) {
			throw new Error(`Cannot find shop by id ${shopId}`);
		}

		const claims = await this.app.requestVerifier.authenticateAclToken(
			token,
			shop,
			appName,
		);

		return new Context<Shop, AdministrationAclTokenClaims>(
			shop,
			claims,
			new HttpClient(shop, this.httpClientTokenCache),
		);
	}
}

/**
 * Context is the parsed data from the request
 */
export class Context<
	Shop extends ShopInterface = ShopInterface,
	Payload = unknown,
> {
	constructor(
		public shop: Shop,
		public payload: Payload,
		public httpClient: HttpClient,
	) {}
}
