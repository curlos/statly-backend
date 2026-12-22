import { beforeEach, describe, test } from 'node:test';
import assert from 'node:assert';
import type { Response } from 'express';
import { Types } from 'mongoose';
import type { CustomRequest } from '../interfaces/CustomRequest';
import ApiCallStatus from '../models/ApiCallStatusModel';
import { useTestApp } from '../test-utils/testApp';
import { withSyncLock } from './withSyncLock';

useTestApp();

const MINUTE_MS = 60 * 1000;
const ENDPOINT = '/sync/fake';

type Handler = ReturnType<typeof withSyncLock>;

// Calls the route handler for a user and gives back what it answered
const run = (handler: Handler, userId: Types.ObjectId, body: object = {}) =>
	new Promise<{ status: number; body: Record<string, unknown> }>((resolve, reject) => {
		let status = 200;
		const res = {
			status: (code: number) => {
				status = code;
				return res;
			},
			json: (answer: Record<string, unknown>) => resolve({ status, body: answer }),
		};
		handler({ user: { userId }, body } as unknown as CustomRequest, res as unknown as Response).catch(reject);
	});

// A sync that keeps going until the test lets it finish
const makeSlowSync = () => {
	let finish = () => {};
	let markStarted = () => {};
	const finished = new Promise<void>((resolve) => (finish = resolve));
	const started = new Promise<void>((resolve) => (markStarted = resolve));
	const syncFunction = async () => {
		markStarted();
		await finished;
		return { synced: true };
	};
	return { syncFunction, started, finish };
};

const quickSync = (endpoint = ENDPOINT) => withSyncLock({ endpoint, syncFunction: async () => ({ synced: true }) });

const insertLock = (userId: Types.ObjectId, minutesAgo: number) =>
	ApiCallStatus.create({
		userId,
		apiEndpoint: ENDPOINT,
		isInProgress: true,
		startedAt: new Date(Date.now() - minutesAgo * MINUTE_MS),
	});

describe('only one sync at a time', () => {
	let userId: Types.ObjectId;

	beforeEach(async () => {
		userId = new Types.ObjectId();
		await ApiCallStatus.init();
	});

	test('runs the sync for the caller, answers with its result and can run again after', async () => {
		const calls: unknown[][] = [];
		const handler = withSyncLock({
			endpoint: ENDPOINT,
			extractParams: (req) => [req.body.projectId],
			syncFunction: async (...args) => {
				calls.push(args);
				return { count: calls.length };
			},
		});

		assert.deepStrictEqual(await run(handler, userId, { projectId: 'a' }), { status: 200, body: { count: 1 } });
		assert.deepStrictEqual(await run(handler, userId, { projectId: 'b' }), { status: 200, body: { count: 2 } });
		assert.deepStrictEqual(calls, [
			[userId, 'a'],
			[userId, 'b'],
		]);
	});

	test('a second sync is refused while the first is running, and allowed once it finishes', async () => {
		const { syncFunction, started, finish } = makeSlowSync();
		const first = run(withSyncLock({ endpoint: ENDPOINT, syncFunction }), userId);
		await started;

		try {
			const second = await run(quickSync(), userId);
			assert.strictEqual(second.status, 409);
			assert.strictEqual(second.body.message, 'Sync already in progress');
			assert.ok(second.body.startedAt);
			// Being refused doesn't unlock it
			assert.strictEqual((await run(quickSync(), userId)).status, 409);
		} finally {
			finish();
		}

		assert.strictEqual((await first).status, 200);
		assert.strictEqual((await run(quickSync(), userId)).status, 200);
	});

	test(
		'only one of two syncs started at the same moment runs',
		{ todo: 'Known bug: both can run, since checking the lock and taking it are separate steps' },
		async () => {
			// A finished sync, so the lock already exists like it does for anyone who synced before
			await run(quickSync(), userId);
			let runs = 0;
			const handler = withSyncLock({
				endpoint: ENDPOINT,
				syncFunction: async () => {
					runs++;
					await new Promise((resolve) => setTimeout(resolve, 200));
				},
			});

			const answers = await Promise.all([run(handler, userId), run(handler, userId)]);

			assert.strictEqual(runs, 1);
			assert.deepStrictEqual(answers.map(({ status }) => status).sort(), [200, 409]);
		}
	);

	test('other users and other syncs are not blocked', async () => {
		const { syncFunction, started, finish } = makeSlowSync();
		const first = run(withSyncLock({ endpoint: ENDPOINT, syncFunction }), userId);
		await started;

		try {
			assert.strictEqual((await run(quickSync(), new Types.ObjectId())).status, 200);
			assert.strictEqual((await run(quickSync('/sync/another'), userId)).status, 200);
			// Neither of them unlocked the one that's still running
			assert.strictEqual((await run(quickSync(), userId)).status, 409);
		} finally {
			finish();
		}
		await first;
	});

	test('a sync that got stuck stops blocking after 10 minutes', async () => {
		await insertLock(userId, 9);
		assert.strictEqual((await run(quickSync(), userId)).status, 409);

		const stuckUserId = new Types.ObjectId();
		await insertLock(stuckUserId, 11);
		assert.strictEqual((await run(quickSync(), stuckUserId)).status, 200);
	});

	test('taking over a stuck sync blocks others again while it runs', async () => {
		await insertLock(userId, 11);
		const { syncFunction, started, finish } = makeSlowSync();
		const takeover = run(withSyncLock({ endpoint: ENDPOINT, syncFunction }), userId);
		await started;

		try {
			assert.strictEqual((await run(quickSync(), userId)).status, 409);
		} finally {
			finish();
		}
		await takeover;
	});

	for (const [name, thrown, status, message] of [
		['an error', new Error('It broke'), 500, 'It broke'],
		['an error with a status code', Object.assign(new Error('Sign in'), { statusCode: 401 }), 401, 'Sign in'],
		['something that is not an error', 'oops', 500, 'Could not sync'],
	] as const) {
		test(`a sync that throws ${name} answers ${status} and can be tried again`, async () => {
			const handler = withSyncLock({
				endpoint: ENDPOINT,
				errorMessage: 'Could not sync',
				syncFunction: async () => {
					throw thrown;
				},
			});

			assert.deepStrictEqual(await run(handler, userId), { status, body: { message } });
			assert.strictEqual((await run(quickSync(), userId)).status, 200);
		});
	}

	test('can be tried again when reading the request fails', async () => {
		const handler = withSyncLock({
			endpoint: ENDPOINT,
			extractParams: () => {
				throw new Error('Bad request');
			},
			syncFunction: async () => assert.fail('should not sync'),
		});

		assert.deepStrictEqual(await run(handler, userId), { status: 500, body: { message: 'Bad request' } });
		assert.strictEqual((await run(quickSync(), userId)).status, 200);
	});
});
