import { describe, test } from 'node:test';
import assert from 'node:assert';
import FocusRecord from '../models/FocusRecord';
import {
	createUser,
	HOUR,
	insertFocusRecords,
	insertTasks,
	makeFocusRecord,
	makeTask,
	MINUTE,
} from '../test-utils/factories';
import { call, get, guestTokenFor, useTestApp } from '../test-utils/testApp';

// The server runs in UTC, and finding a session's completed tasks uses the server's days
process.env.TZ = 'UTC';

useTestApp();

const ids = (body: { data: { id: string }[] }) => body.data.map(({ id }) => id);

describe('GET /focus-records', () => {
	// 'short' is the oldest and 30 minutes, 'long' is 2 hours, 'middle' is the newest and 1 hour
	const seedThree = async () => {
		const user = await createUser();
		await insertFocusRecords([
			makeFocusRecord(user._id, '2026-03-11T10:00:00Z', '2026-03-11T12:00:00Z', {
				id: 'long',
				note: 'hello big world',
				emotions: [
					{ emotion: 'joy', score: 0.5 },
					{ emotion: 'anger', score: 0.3 },
				],
			}),
			makeFocusRecord(user._id, '2026-03-10T10:00:00Z', '2026-03-10T10:30:00Z', {
				id: 'short',
				note: 'hi 🎉',
				emotions: [{ emotion: 'joy', score: 0.9 }],
			}),
			makeFocusRecord(user._id, '2026-03-12T10:00:00Z', '2026-03-12T11:00:00Z', { id: 'middle' }),
		]);
		return user;
	};

	test('is empty for a new user', async () => {
		const { token } = await createUser();
		const { status, body } = await get('/focus-records', token);
		assert.strictEqual(status, 200);
		assert.deepStrictEqual(body.data, []);
		assert.deepStrictEqual(
			[body.total, body.totalPages, body.hasMore, body.totalDuration, body.onlyTasksTotalDuration],
			[0, 0, false, 0, 0]
		);
	});

	const sorts: [string, string[]][] = [
		['Newest', ['middle', 'long', 'short']],
		['Oldest', ['short', 'long', 'middle']],
		['Focus Time: Most-Least', ['long', 'middle', 'short']],
		['Focus Time: Least-Most', ['short', 'middle', 'long']],
		// By each record's first emotion, and none counts as 0
		['Emotional Intensity: High-Low', ['short', 'long', 'middle']],
		['Emotional Intensity: Low-High', ['middle', 'long', 'short']],
	];
	for (const [sortBy, expected] of sorts) {
		test(`sorts by ${sortBy}`, async () => {
			const { token } = await seedThree();
			const { body } = await get('/focus-records', token, { 'sort-by': sortBy });
			assert.deepStrictEqual(ids(body), expected);
		});
	}

	test('is newest first by default', async () => {
		const { token } = await seedThree();
		assert.deepStrictEqual(ids((await get('/focus-records', token)).body), ['middle', 'long', 'short']);
	});

	test('gives one page at a time, with totals for every page', async () => {
		const { token } = await seedThree();
		const pages: [number, string[], boolean][] = [
			[0, ['middle', 'long'], true],
			[1, ['short'], false],
			[2, [], false],
		];
		for (const [page, expected, hasMore] of pages) {
			const { body } = await get('/focus-records', token, { page, limit: 2 });
			assert.deepStrictEqual(ids(body), expected);
			assert.deepStrictEqual(
				[body.page, body.limit, body.total, body.totalPages, body.hasMore],
				[page, 2, 3, 2, hasMore]
			);
			assert.strictEqual(body.totalDuration, 3.5 * HOUR);
		}
	});

	test('has 25 records on a page by default', async () => {
		const user = await createUser();
		await insertFocusRecords(
			Array.from({ length: 26 }, () => makeFocusRecord(user._id, '2026-03-10T10:00:00Z', '2026-03-10T11:00:00Z'))
		);
		const { body } = await get('/focus-records', user.token);
		assert.strictEqual(body.data.length, 25);
		assert.strictEqual(body.hasMore, true);
	});

	test('counts a session’s whole time and the time of its tasks separately', async () => {
		const user = await createUser();
		await insertFocusRecords([
			makeFocusRecord(user._id, '2026-03-10T10:00:00Z', '2026-03-10T11:00:00Z', {
				tasks: [
					{ end: '2026-03-10T10:20:00Z' },
					{ start: '2026-03-10T10:30:00Z', end: '2026-03-10T10:55:00Z' },
				],
			}),
			makeFocusRecord(user._id, '2026-03-10T12:00:00Z', '2026-03-10T12:30:00Z', { tasks: [] }),
		]);
		const { body } = await get('/focus-records', user.token);
		assert.strictEqual(body.totalDuration, 90 * MINUTE);
		assert.strictEqual(body.onlyTasksTotalDuration, 45 * MINUTE);
	});

	test('counts the records with each emotion, on every page, only when asked', async () => {
		const { token } = await seedThree();
		const query = { 'show-emotion-count': 'true', limit: 1 };
		assert.deepStrictEqual((await get('/focus-records', token, query)).body.emotionCounts, {
			joy: 2,
			anger: 1,
			none: 1,
		});
		assert.deepStrictEqual(
			(await get('/focus-records', token, { ...query, emotions: 'anger' })).body.emotionCounts,
			{
				joy: 1,
				anger: 1,
			}
		);
		assert.deepStrictEqual((await get('/focus-records', token)).body.emotionCounts, {});
	});

	test('counts the words and characters of the notes, on every page, only when asked', async () => {
		const { token } = await seedThree();
		// "hello big world" is 15 characters and "hi 🎉" is 4
		assert.deepStrictEqual(
			(await get('/focus-records', token, { 'show-note-stats': 'true', limit: 1 })).body.noteStats,
			{ totalCharacters: 19, totalWords: 5 }
		);
		assert.deepStrictEqual((await get('/focus-records', token)).body.noteStats, {
			totalCharacters: 0,
			totalWords: 0,
		});
	});

	test(
		'counts words separated by new lines or several spaces',
		{
			todo: 'Known bug: words are only split on single spaces',
		},
		async () => {
			const user = await createUser();
			await insertFocusRecords([
				makeFocusRecord(user._id, '2026-03-10T10:00:00Z', '2026-03-10T11:00:00Z', {
					note: 'one\ntwo\nthree  four',
				}),
			]);
			const { body } = await get('/focus-records', user.token, { 'show-note-stats': 'true' });
			assert.strictEqual(body.noteStats.totalWords, 4);
		}
	);

	test('shows tasks completed during a session or up to 10 minutes around it', async () => {
		const user = await createUser();
		await insertFocusRecords([
			makeFocusRecord(user._id, '2026-03-10T10:00:00Z', '2026-03-10T11:00:00Z', { id: 'march' }),
			makeFocusRecord(user._id, '2026-01-05T10:00:00Z', '2026-01-05T11:00:00Z', { id: 'january' }),
		]);
		await insertTasks([
			makeTask(user._id, '2026-03-10T11:10:00Z', { title: 'Just after' }),
			makeTask(user._id, '2026-03-10T10:30:00Z', { title: 'Won’t do', status: -1 }),
			makeTask(user._id, '2026-03-10T09:50:00Z', { title: 'Just before' }),
			makeTask(user._id, '2026-03-10T09:49:59Z', { title: 'Too early' }),
			makeTask(user._id, '2026-03-10T11:10:01Z', { title: 'Too late' }),
			makeTask(user._id, '2026-01-05T10:30:00Z', { title: 'In January' }),
			makeTask(user._id, null, { title: 'Never completed' }),
		]);
		const { body } = await get('/focus-records', user.token);
		assert.deepStrictEqual(ids(body), ['march', 'january']);
		assert.deepStrictEqual(body.data[0].completedTasks, [
			{ title: 'Just before', status: 2 },
			{ title: 'Won’t do', status: -1 },
			{ title: 'Just after', status: 2 },
		]);
		assert.deepStrictEqual(body.data[1].completedTasks, [{ title: 'In January', status: 2 }]);
	});

	test(
		'shows tasks completed after midnight in a session that crosses it',
		{
			todo: 'Known bug: tasks completed after midnight UTC are missing',
		},
		async () => {
			const user = await createUser();
			await insertFocusRecords([makeFocusRecord(user._id, '2026-03-10T23:00:00Z', '2026-03-11T00:30:00Z')]);
			await insertTasks([
				makeTask(user._id, '2026-03-10T23:30:00Z', { title: 'Before midnight' }),
				makeTask(user._id, '2026-03-11T00:20:00Z', { title: 'After midnight' }),
			]);
			const { body } = await get('/focus-records', user.token);
			assert.deepStrictEqual(
				body.data[0].completedTasks.map(({ title }: { title: string }) => title),
				['Before midnight', 'After midnight']
			);
		}
	);

	test('includes the parents of a session’s tasks', async () => {
		const user = await createUser();
		await insertTasks([
			makeTask(user._id, null, { id: 'app', title: 'App', projectId: 'work' }),
			makeTask(user._id, null, {
				id: 'api',
				title: 'API',
				projectId: 'work',
				parentId: 'app',
				ancestorIds: ['api', 'app'],
			}),
			makeTask(user._id, null, { id: 'unrelated' }),
		]);
		await insertFocusRecords([
			makeFocusRecord(user._id, '2026-03-10T10:00:00Z', '2026-03-10T11:00:00Z', {
				tasks: [{ taskId: 'api' }, { taskId: 'deleted-task' }],
			}),
		]);
		const { body } = await get('/focus-records', user.token);
		assert.deepStrictEqual(body.ancestorTasksById, {
			app: { id: 'app', title: 'App', parentId: null, ancestorIds: ['app'], projectId: 'work' },
			api: { id: 'api', title: 'API', parentId: 'app', ancestorIds: ['api', 'app'], projectId: 'work' },
		});
	});

	test('never includes anything of another user', async () => {
		const [user, other] = [await createUser(), await createUser()];
		for (const [owner, name] of [
			[other, 'Not yours'],
			[user, 'Mine'],
		] as const) {
			await insertTasks([
				makeTask(owner._id, '2026-03-10T10:30:00Z', { id: 'task-1', title: name }),
				makeTask(owner._id, '2026-03-10T10:40:00Z', { id: 'task-2', title: name }),
			]);
			await insertFocusRecords([
				makeFocusRecord(owner._id, '2026-03-10T10:00:00Z', '2026-03-10T11:00:00Z', {
					id: 'same-id',
					note: name,
					emotions: [{ emotion: 'joy', score: 1 }],
				}),
			]);
		}
		const { body } = await get('/focus-records', user.token, {
			'show-emotion-count': 'true',
			'show-note-stats': 'true',
		});
		assert.strictEqual(body.total, 1);
		assert.strictEqual(body.totalDuration, HOUR);
		assert.deepStrictEqual(body.emotionCounts, { joy: 1 });
		assert.deepStrictEqual(body.noteStats, { totalCharacters: 4, totalWords: 1 });
		assert.strictEqual(body.data[0].completedTasks.length, 2);
		assert.ok(!JSON.stringify(body).includes('Not yours'));
	});
});

describe('GET /focus-records/all', () => {
	test('gives every record of the user, newest first, one page at a time', async () => {
		const [user, other] = [await createUser(), await createUser()];
		for (const owner of [other, user]) {
			await insertFocusRecords(
				['01', '03', '02'].map((day) =>
					makeFocusRecord(owner._id, `2026-03-${day}T10:00:00Z`, `2026-03-${day}T11:00:00Z`, {
						id: `Mar ${day}`,
						note: owner === user ? 'Mine' : 'Not yours',
					})
				)
			);
		}

		const { status, body } = await get('/focus-records/all', user.token);
		assert.strictEqual(status, 200);
		assert.deepStrictEqual(ids(body), ['Mar 03', 'Mar 02', 'Mar 01']);
		assert.ok(body.data.every(({ note }: { note: string }) => note === 'Mine'));
		assert.deepStrictEqual([body.page, body.total, body.totalPages], [1, 3, 1]);

		// These pages start at 1
		const second = (await get('/focus-records/all', user.token, { page: 2, limit: 2 })).body;
		assert.deepStrictEqual(ids(second), ['Mar 01']);
		assert.deepStrictEqual([second.page, second.limit, second.total, second.totalPages], [2, 2, 3, 2]);
	});
});

describe('POST /focus-records/revalidate-crosses-midnight', () => {
	const revalidate = (token: string, body: object) =>
		call('POST', '/focus-records/revalidate-crosses-midnight', { token, body });

	// In New York 'evening' is 7 to 9 PM, 'night' is 11 PM to 1 AM and 'day' is 10 to 11 AM
	const seed = async () => {
		const [user, other] = [await createUser(), await createUser()];
		for (const { _id } of [other, user]) {
			await insertFocusRecords([
				makeFocusRecord(_id, '2026-03-10T23:00:00Z', '2026-03-11T01:00:00Z', {
					id: 'evening',
					crossesMidnight: true,
				}),
				makeFocusRecord(_id, '2026-03-11T03:00:00Z', '2026-03-11T05:00:00Z', { id: 'night' }),
				makeFocusRecord(_id, '2026-03-11T14:00:00Z', '2026-03-11T15:00:00Z', { id: 'day' }),
			]);
		}
		const crossing = async (userId: typeof user._id) =>
			(await FocusRecord.find({ userId, crossesMidnight: true }).lean()).map(({ id }) => id);
		return { user, other, crossing };
	};

	test('works out which sessions cross midnight in the new time zone', async () => {
		const { user, other, crossing } = await seed();
		const { status, body } = await revalidate(user.token, { timezone: 'America/New_York' });
		assert.strictEqual(status, 200);
		assert.deepStrictEqual(body, { updated: 2, unchanged: 1, failed: 0, falseToTrue: 1, trueToFalse: 1 });
		assert.deepStrictEqual(await crossing(user._id), ['night']);
		assert.deepStrictEqual(await crossing(other._id), ['evening']);
	});

	test('changes nothing the second time', async () => {
		const { user } = await seed();
		await revalidate(user.token, { timezone: 'America/New_York' });
		const { body } = await revalidate(user.token, { timezone: 'America/New_York' });
		assert.deepStrictEqual(body, { updated: 0, unchanged: 3, failed: 0, falseToTrue: 0, trueToFalse: 0 });
	});

	test('needs a time zone', async () => {
		const { user, crossing } = await seed();
		assert.strictEqual((await revalidate(user.token, {})).status, 400);
		assert.deepStrictEqual(await crossing(user._id), ['evening']);
	});

	test('isn’t allowed for guests', async () => {
		const { user, crossing } = await seed();
		const { status } = await revalidate(guestTokenFor(user._id), { timezone: 'America/New_York' });
		assert.strictEqual(status, 403);
		assert.deepStrictEqual(await crossing(user._id), ['evening']);
	});
});

test('needs a login', async () => {
	for (const path of ['/focus-records', '/focus-records/all', '/focus-records/export']) {
		assert.strictEqual((await get(path)).status, 401);
	}
	assert.strictEqual((await call('POST', '/focus-records/revalidate-crosses-midnight')).status, 401);
});
