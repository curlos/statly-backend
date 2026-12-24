import { before, describe, test } from 'node:test';
import assert from 'node:assert';
import type { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { createUser } from '../test-utils/factories';
import { call, getTestApp, guestTokenFor, tokenFor, useTestApp } from '../test-utils/testApp';

// The only routes that work without logging in. Every other route is checked below, including ones added later.
const PUBLIC_ROUTES = ['GET /', 'GET /health', 'POST /users/register', 'POST /users/login', 'POST /users/guest'];

const SYNC_WOULD_RUN = 299;
const ANY_ID = '65a000000000000000000001';

interface Layer {
	name: string;
	regexp: RegExp & { fast_slash?: boolean };
	handle: { stack?: Layer[] };
	route?: { path: unknown; methods: Record<string, boolean>; stack: { handle: unknown }[] };
}

interface Route {
	name: string;
	method: Parameters<typeof call>[0];
	url: string;
	handlers: { handle: unknown }[];
}

// Express 4 only keeps the path a router was mounted on as a regular expression, like /^\/tasks\/?(?=\/|$)/i
const mountPath = ({ regexp }: Layer) => {
	if (regexp.fast_slash) return '';
	const path = regexp.source.replace('^', '').replace('\\/?(?=\\/|$)', '').replace(/\\(.)/g, '$1');
	assert.match(path, /^(\/[\w-]+)+$/, `Can't tell where the router at ${regexp} is mounted`);
	return path;
};

const findRoutes = (stack: Layer[], prefix = ''): Route[] =>
	stack.flatMap((layer) => {
		if (!layer.route) return layer.handle.stack ? findRoutes(layer.handle.stack, prefix + mountPath(layer)) : [];

		const { path, methods, stack: handlers } = layer.route;
		assert.ok(typeof path === 'string', `Can't check a route whose path isn't text: ${path}`);
		const fullPath = path === '/' && prefix ? prefix : prefix + path;
		return (
			Object.keys(methods)
				.flatMap((method) => (method === '_all' ? ['get', 'post'] : [method]))
				// Browsers ask these before a request, without a token
				.filter((method) => method !== 'options')
				.map((method) => ({
					name: `${method.toUpperCase()} ${fullPath}`,
					method: method.toUpperCase() as Route['method'],
					url: fullPath.replace(/:\w+/g, ANY_ID),
					handlers,
				}))
		);
	});

describe('every route of the app', () => {
	let routes: Route[];
	let privateRoutes: Route[];

	useTestApp();
	before(() => {
		routes = findRoutes(getTestApp()._router.stack);
		privateRoutes = routes.filter(({ name }) => !PUBLIC_ROUTES.includes(name));

		// Whatever happens in a test, no sync can start: the last step of each sync route only answers that it was reached
		for (const { url, handlers } of routes) {
			if (url.startsWith('/sync/')) {
				handlers[handlers.length - 1].handle = (_req: Request, res: Response, _next: NextFunction) =>
					res.status(SYNC_WOULD_RUN).json({});
			}
		}
	});

	// Calls every given route and lists the ones that didn't answer as expected, by name
	const assertAllAnswer = async (toCheck: Route[], token: string | undefined, status: number, message?: string) => {
		assert.ok(toCheck.length > 0, 'there were no routes to check');
		const wrong: string[] = [];
		for (const { name, method, url } of toCheck) {
			const res = await call(method, url, { token, body: method === 'GET' ? undefined : {} });
			if (res.status !== status || (message && res.body.message !== message)) {
				wrong.push(`${name} answered ${res.status} ${res.body?.message ?? ''}`);
			}
		}
		assert.deepStrictEqual(wrong, [], `These routes should answer ${status}`);
	};

	test('are all found, including the public ones', () => {
		const names = routes.map(({ name }) => name);

		assert.ok(names.length >= 50, `only found ${names.length} routes`);
		assert.deepStrictEqual(
			PUBLIC_ROUTES.filter((name) => !names.includes(name)),
			[]
		);
		for (const name of ['GET /tasks/all', 'PUT /users/update-profile', 'POST /sync/ticktick/all']) {
			assert.ok(names.includes(name), `${name} was not found`);
		}
	});

	test('refuse a request without a token, except the public ones', async () => {
		await assertAllAnswer(privateRoutes, undefined, 401);
	});

	test('refuse a token signed with another secret, except the public ones', async () => {
		const { _id } = await createUser();
		const token = jwt.sign({ userId: _id }, 'another-secret', { expiresIn: '1h' });
		await assertAllAnswer(privateRoutes, token, 401);
	});

	test('refuse an expired token, except the public ones', async () => {
		const { _id } = await createUser();
		await assertAllAnswer(privateRoutes, tokenFor(_id, { expiresIn: -60 }), 401);
	});

	test('refuse the token of an account that no longer exists, except the public ones', async () => {
		await assertAllAnswer(privateRoutes, tokenFor(ANY_ID), 401, 'Invalid token');
	});

	test('refuse a token from before the password was changed, except the public ones', async () => {
		const { token } = await createUser({ tokenVersion: 1 });
		await assertAllAnswer(privateRoutes, token, 401, 'Invalid token');
	});

	test('no longer include the ones for custom images', async () => {
		const { token } = await createUser();
		for (const [method, path] of [
			['GET', '/custom-images'],
			['POST', '/custom-images/upload'],
			['GET', '/custom-image-folders'],
			['POST', '/custom-image-folders'],
		] as const) {
			assert.strictEqual((await call(method, path, { token })).status, 404, `${method} ${path}`);
		}
	});

	test('refuse a token that has no real user id in it, except the public ones', async () => {
		await assertAllAnswer(privateRoutes, tokenFor('not-an-id'), 401);
	});

	test('refuse a guest who tries to change something, except the public ones', async () => {
		const { _id } = await createUser({ isDemo: true });
		const writes = privateRoutes.filter(({ method }) => method !== 'GET');
		await assertAllAnswer(writes, guestTokenFor(_id), 403, 'Not available in guest mode');
	});

	test("only let the owner's account sync the old apps", async (t) => {
		const owner = await createUser();
		const previousOwner = process.env.OWNER_USER_ID;
		process.env.OWNER_USER_ID = owner._id.toString();
		t.after(() => {
			if (previousOwner === undefined) delete process.env.OWNER_USER_ID;
			else process.env.OWNER_USER_ID = previousOwner;
		});
		const { token } = await createUser();
		// Every app other than TickTick is an old one
		const oldAppSyncs = privateRoutes.filter(
			({ method, url }) => method !== 'GET' && url.startsWith('/sync/') && !url.startsWith('/sync/ticktick/')
		);

		await assertAllAnswer(oldAppSyncs, token, 403, 'Not available for this account');
		await assertAllAnswer(oldAppSyncs, owner.token, SYNC_WOULD_RUN);
	});
});
