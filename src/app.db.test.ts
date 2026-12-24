import { describe, test } from 'node:test';
import assert from 'node:assert';
import { spawnSync } from 'node:child_process';
import request from 'supertest';
import { getTestApp, useTestApp } from './test-utils/testApp';

const SITE = 'http://localhost:5173';

describe('the server setup', () => {
	useTestApp();

	const askPreflight = (origin: string) =>
		request(getTestApp())
			.options('/users/login')
			.set('origin', origin)
			.set('access-control-request-method', 'POST');

	test('lets the website send requests, and no other site', async () => {
		const allowed = await askPreflight(SITE);
		assert.strictEqual(allowed.status, 204);
		assert.strictEqual(allowed.headers['access-control-allow-origin'], SITE);

		const refused = await askPreflight('https://another-site.test');
		assert.ok(refused.status >= 400);
		assert.strictEqual(refused.headers['access-control-allow-origin'], undefined);
	});

	test('sends security headers', async () => {
		const { headers } = await request(getTestApp()).get('/');
		assert.strictEqual(headers['x-content-type-options'], 'nosniff');
		assert.ok(headers['strict-transport-security']);
		assert.ok(headers['content-security-policy']);
		assert.strictEqual(headers['x-powered-by'], undefined);
	});

	test('does not start without JWT_SECRET, and says so', () => {
		const { status, stderr } = spawnSync(process.execPath, ['-r', 'ts-node/register', 'src/app.ts'], {
			env: { ...process.env, JWT_SECRET: '', VERCEL: '1' },
			encoding: 'utf8',
		});
		assert.strictEqual(status, 1);
		assert.match(stderr, /JWT_SECRET is not defined/);
	});
});
