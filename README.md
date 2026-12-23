# Shopware App Server SDK in TypeScript

This SDK is written in pure Typescript with portability in mind being able to use it on Node (20+), Deno, Cloudflare Worker or other runtimes.

## Features

- Provides registration process for app
- Verify and signing of requests / responses
- preconfigured API Client
- Complete Registration Handshake between Shopware and this
- Verify the signed Administration ACL token of app iframes

## How to use it?

```bash
npm install @shopware-ag/app-server-sdk --save
```

## Example

<details>
  <summary>Bun Plain</summary>

```typescript
import { AppServer, InMemoryShopRepository } from '@shopware-ag/app-server-sdk'
import { createNotificationResponse } from '@shopware-ag/app-server-sdk/helper/app-actions'

const app = new AppServer({
    appName: 'MyApp',
    appSecret: 'my-secret',
    authorizeCallbackUrl: 'http://localhost:3000/authorize/callback',
}, new InMemoryShopRepository());

const server = Bun.serve({
    port: 3000,
    async fetch(request) {
        const { pathname } = new URL(request.url);
        if (pathname === '/authorize') {
            return app.registration.authorize(request);
        } else if (pathname === '/authorize/callback') {
            return app.registration.authorizeCallback(request);
        } else if (pathname === '/app/product') {
            const context = await app.contextResolver.fromAPI(request);

            // do something with payload, and http client

            const notification = createNotificationResponse('success', 'Product created');

            // sign the response, with the shop secret
            await app.signer.signResponse(notification, context.shop.getShopSecret());

            return resp;
        }

        return new Response('Not found', { status: 404 });
    },
});

console.log(`Listening on localhost:${server.port}`);
```

</details>

Checkout the [examples](./examples) folder for more examples using:

- [Cloudflare Worker with Hono](./examples/cloudflare-hono)
- [Deno with Hono](./examples/deno-hono)
- [Node with Hono](./examples/node-hono)

or use clone them as a starting point for your own project.

```bash
# Node.js
npx tiged shopware/app-sdk-js/examples/node-hono demo-app

# Bun
npx tiged shopware/app-sdk-js/examples/bun-hono demo-app

# Deno
npx tiged shopware/app-sdk-js/examples/deno-hono demo-app

# Cloudflare Worker
npx tiged shopware/app-sdk-js/examples/cloudflare-hono demo-app
```

and then `cd demo-app` and `npm install` to install the dependencies.

The Hono integration supports Hono 4 and 5. Hono 5 uses a different signed
cookie format, so iframe cookies issued with Hono 4 must be refreshed by
reopening the app after upgrading.

## Administration ACL token

An app iframe in the Administration can request a short-lived signed token with `sw.context.getAclToken()` of the Meteor Admin SDK and send it in the `x-shopware-auth` header to your backend. The token contains the privileges the current user has for your app, your backend verifies it without a request to the shop.

```typescript
import { AdministrationAclTokenInvalid } from '@shopware-ag/app-server-sdk'

try {
    const { shop, payload: claims } = await app.contextResolver.fromAdministrationAclToken(request, 'MyApp');

    if (!claims.permissions.includes('sales_channel:read')) {
        return new Response('Forbidden', { status: 403 });
    }
} catch (error) {
    if (error instanceof AdministrationAclTokenInvalid) {
        return new Response('Unauthorized', { status: 401 });
    }

    throw error;
}
```

`fromAdministrationAclToken` loads the shop of the token from your repository and verifies the token with the secret of this shop, or with the previous secret shortly after a secret rotation. A missing header or an unknown shop throws a plain `Error`. The iframe calls your backend cross-origin, so your CORS configuration has to allow the `x-shopware-auth` header.

To verify a token without a request, use `verifyAdministrationAclToken`. The `shopSecret` is the secret of the shop (`shop.getShopSecret()`), not the `appSecret` of your app configuration. It throws `AdministrationAclTokenInvalid` if the token is not valid, there is no clock tolerance.

```typescript
import {
    getUnverifiedAdministrationAclTokenShopId,
    verifyAdministrationAclToken,
} from '@shopware-ag/app-server-sdk'

const shop = await app.repository.getShopById(
    getUnverifiedAdministrationAclTokenShopId(token),
);

if (shop === null) {
    return new Response('Unauthorized', { status: 401 });
}

const claims = await verifyAdministrationAclToken(token, {
    shopSecret: shop.getShopSecret(),
    shopId: shop.getShopId(),
    appName: 'MyApp',
});
```

`getUnverifiedAdministrationAclTokenShopId` reads the shop id of the token without verifying it. Only use it to load the shop whose secret verifies the token.
