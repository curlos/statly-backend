import { after, before, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { gunzipSync } from 'node:zlib';
import * as Sentry from '@sentry/node';
import axios from 'axios';
import mongoose, { Types } from 'mongoose';
import handler from '../../api/index';
import Project from '../models/ProjectModel';
import User from '../models/UserModel';
import { createUser } from '../test-utils/factories';
import { call, get, tokenFor, useTestApp } from '../test-utils/testApp';
import { hidePrivateText, reportError, startErrorReporting } from './errorReporting';

useTestApp();

// Joined here, since Sentry shows the lines of code around an error and this file's would contain them
const TITLE = ['Call', 'the', 'doctor'].join(' ');
const SEARCH = ['private', 'search'].join('-');

describe('hiding private text in error messages', () => {
	const cases: [string, string, string][] = [
		['an email', 'No user found with the email jo@example.com', 'No user found with the email [hidden]'],
		['a duplicate key', 'E11000 dup key: { email: "jo@example.com" }', 'E11000 dup key: { email: [hidden] }'],
		[
			'text with quotes in it',
			'Cast failed for value "my "secret" task" (string)',
			'Cast failed for value [hidden] (string)',
		],
		[
			'text over several lines',
			'Unexpected token, "line 1\nline 2" is not JSON',
			'Unexpected token, [hidden] is not JSON',
		],
		['a value in backticks', '`my note` is not a valid value', '[hidden] is not a valid value'],
		['a search in an address', 'GET /tasks?search=doctor failed', 'GET /tasks?[hidden] failed'],
		['a login token', `Bad token ${'a'.repeat(30)}.${'b'.repeat(30)}`, 'Bad token [hidden]'],
	];
	for (const [name, text, expected] of cases) {
		test(name, () => assert.strictEqual(hidePrivateText(text), expected));
	}

	test('keeps an ordinary message as it is', () => {
		const message = "Cannot read properties of undefined (reading 'length')";
		assert.strictEqual(hidePrivateText(message), message);
	});
});

// A pretend Sentry on this computer that keeps everything it's sent
describe('sending errors', () => {
	let received = '';
	const server = http.createServer((req, res) => {
		const chunks: Buffer[] = [];
		req.on('data', (chunk) => chunks.push(chunk));
		req.on('end', () => {
			const body = Buffer.concat(chunks);
			received += req.headers['content-encoding'] === 'gzip' ? gunzipSync(body) : body;
			res.end('{}');
		});
	});
	const sent = async () => {
		await Sentry.flush(2000);
		return received;
	};

	before(async () => {
		await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
		process.env.SENTRY_DSN = `http://key@127.0.0.1:${(server.address() as AddressInfo).port}/1`;
		startErrorReporting();
	});
	beforeEach(() => (received = ''));
	after(async () => {
		delete process.env.SENTRY_DSN;
		await Sentry.close();
		server.close();
	});

	test('a route that breaks is reported, without the login token, the search or the text it broke on', async (t) => {
		const { token } = await createUser();
		t.mock.method(Project, 'find', () => {
			throw new Error(`Cast failed for value "${TITLE}"`);
		});
		const { status } = await get('/projects', token, { search: SEARCH });
		assert.strictEqual(status, 500);

		const body = await sent();
		assert.match(body, /Cast failed for value \[hidden\]/);
		assert.match(body, /projectsRouter/);
		for (const secret of [TITLE, token, SEARCH, 'authorization']) {
			assert.ok(!body.includes(secret), `${secret} was sent`);
		}
	});

	test('an error made of plain data only says what kind of data it was', async () => {
		reportError({ title: TITLE });
		const body = await sent();
		assert.match(body, /Object captured as exception/);
		assert.ok(!body.includes(TITLE));
	});

	test('expected errors are not reported', async () => {
		reportError(Object.assign(new Error('Your TickTick login expired'), { statusCode: 401 }));
		reportError(new Error('TickTick cookie not set. Please add your TickTick cookie in settings.'));
		await call('GET', '/health', { headers: { origin: 'https://another-site.test' } });
		await call('POST', '/users/login', { body: { email: 'jo@example.com', password: 'wrong' } });
		assert.ok(!(await sent()).includes('"exception"'));
	});

	test('a TickTick address that stopped working is reported', async () => {
		reportError(Object.assign(new Error('Not found'), { statusCode: 404 }));
		assert.match(await sent(), /Not found/);
	});

	test('a database failure while checking the login is reported, and does not look like a bad login', async (t) => {
		t.mock.method(User, 'findById', () => {
			throw new Error('connection closed');
		});
		const { status, body } = await get('/users/logged-in-user', tokenFor(new Types.ObjectId()));
		assert.strictEqual(status, 500);
		assert.deepStrictEqual(body, { message: 'Server error' });
		assert.match(await sent(), /connection closed/);
	});

	test('requests to other services carry nothing from Sentry', async () => {
		let headers: http.IncomingHttpHeaders = {};
		const service = http.createServer((req, res) => {
			headers = req.headers;
			res.end('{}');
		});
		await new Promise<void>((resolve) => service.listen(0, '127.0.0.1', resolve));
		await axios.get(`http://127.0.0.1:${(service.address() as AddressInfo).port}`);
		service.close();
		assert.ok(headers.host);
		assert.ok(!headers['sentry-trace'] && !headers.baggage);
	});

	test('on Vercel, the server waits until the error is sent', async (t) => {
		const waitUntil = t.mock.fn();
		const key = Symbol.for('@vercel/request-context');
		const globals = globalThis as Record<symbol, unknown>;
		globals[key] = { get: () => ({ waitUntil }) };
		t.after(() => delete globals[key]);
		reportError(new Error('Something broke'));
		assert.strictEqual(waitUntil.mock.callCount(), 1);
	});
});

describe('the health check', () => {
	test('answers ok when the database answers', async () => {
		const { status, body } = await get('/health');
		assert.strictEqual(status, 200);
		assert.strictEqual(body.status, 'ok');
	});

	test('answers 503 when the database fails', async (t) => {
		t.mock.method(mongoose.connection.db!, 'admin', () => {
			throw new Error('connection closed');
		});
		assert.strictEqual((await get('/health')).status, 503);
	});

	test('answers 503 when the database never answers', async (t) => {
		t.mock.method(mongoose.connection.db!, 'admin', () => ({ ping: () => new Promise(() => {}) }));
		assert.strictEqual((await get('/health')).status, 503);
	});

	test('on Vercel, answers 503 instead of crashing when it cannot connect at all', async (t) => {
		// Node's test runner sometimes mixes up printed text with the results
		t.mock.method(console, 'log', () => {});
		t.mock.method(console, 'error', () => {});
		t.mock.method(mongoose, 'connect', () => Promise.reject(new Error('no servers found')));
		const answer: { status?: number; body?: unknown } = {};
		const res = {
			status: (code: number) => ((answer.status = code), res),
			json: (body: unknown) => (answer.body = body),
		};
		await handler({}, res);
		assert.strictEqual(answer.status, 503);
	});
});
