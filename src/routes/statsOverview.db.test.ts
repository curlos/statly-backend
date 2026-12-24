import { afterEach, describe, mock, test } from 'node:test';
import assert from 'node:assert';
import {
	createUser,
	HOUR,
	insertFocusRecords,
	insertProjects,
	insertTasks,
	makeFocusRecord,
	makeProject,
	makeTask,
	MINUTE,
} from '../test-utils/factories';
import { get, useTestApp } from '../test-utils/testApp';

useTestApp();

const NEW_YORK = 'America/New_York';

type User = Awaited<ReturnType<typeof createUser>>;

afterEach(() => mock.timers.reset());

// Sets the clock before making the user, since the login token expires after an hour
const createUserAt = (now: string) => {
	mock.timers.enable({ apis: ['Date'], now: new Date(now) });
	return createUser();
};

const getOverview = async (user: User, query: Record<string, unknown> = {}) => {
	const { status, body } = await get('/stats/overview', user.token, { timezone: 'UTC', ...query });
	assert.strictEqual(status, 200, JSON.stringify(body));
	return body;
};

const seedFocus = (user: User, ...records: [string, string, Parameters<typeof makeFocusRecord>[3]?][]) =>
	insertFocusRecords(records.map(([start, end, fields]) => makeFocusRecord(user._id, start, end, fields)));
const seedTasks = (user: User, ...tasks: [string | null, Record<string, unknown>?][]) =>
	insertTasks(tasks.map(([completedTime, fields]) => makeTask(user._id, completedTime, fields)));

describe('GET /stats/overview', () => {
	test('counts everything the user has, and today separately', async () => {
		const user = await createUserAt('2025-06-15T18:00:00Z');
		await insertProjects([makeProject(user._id, 'project-1'), makeProject(user._id, 'project-2')]);
		await seedTasks(user, ['2025-06-15T09:00:00Z'], ['2025-06-15T10:00:00Z'], ['2025-06-10T10:00:00Z'], [null]);
		await seedFocus(
			user,
			['2025-06-15T10:00:00Z', '2025-06-15T11:00:00Z'],
			['2025-06-12T10:00:00Z', '2025-06-12T12:00:00Z']
		);

		assert.deepStrictEqual(await getOverview(user), {
			totalTasksCount: 4,
			totalCompletedTasksCount: 3,
			totalProjectsCount: 2,
			totalFocusRecordCount: 2,
			totalFocusDuration: 3 * HOUR,
			activeDays: 3, // June 10, 12 and 15
			todayCompletedTasksCount: 2,
			todayFocusRecordCount: 1,
			todayFocusDuration: HOUR,
		});
	});

	test('is all zeros for a new user', async () => {
		const user = await createUser();
		assert.deepStrictEqual(await getOverview(user, { includeFirstData: true }), {
			totalTasksCount: 0,
			totalCompletedTasksCount: 0,
			totalProjectsCount: 0,
			totalFocusRecordCount: 0,
			totalFocusDuration: 0,
			activeDays: 0,
			todayCompletedTasksCount: 0,
			todayFocusRecordCount: 0,
			todayFocusDuration: 0,
			firstCompletedTaskDate: null,
			firstFocusRecordDate: null,
		});
	});

	describe('today', () => {
		test('is the current day in the time zone', async () => {
			// 11 PM on June 14 in New York and 3 PM on June 15 in Auckland
			const user = await createUserAt('2025-06-15T03:00:00Z');
			await seedTasks(user, ['2025-06-14T20:00:00Z'], ['2025-06-14T10:00:00Z'], ['2025-06-15T02:00:00Z']);
			await seedFocus(user, ['2025-06-14T20:00:00Z', '2025-06-14T21:00:00Z']);

			const today = async (timezone: string) => {
				const body = await getOverview(user, { timezone });
				return [body.todayCompletedTasksCount, body.todayFocusRecordCount, body.todayFocusDuration];
			};
			assert.deepStrictEqual(await today('UTC'), [1, 0, 0]);
			assert.deepStrictEqual(await today(NEW_YORK), [3, 1, HOUR]);
			// June 15 starts at 12 PM UTC on June 14 there
			assert.deepStrictEqual(await today('Pacific/Auckland'), [2, 1, HOUR]);
		});

		test('only gets its part of a session that started yesterday', async () => {
			const user = await createUserAt('2025-06-15T18:00:00Z');
			await seedFocus(user, ['2025-06-14T23:00:00Z', '2025-06-15T00:20:00Z', { crossesMidnight: true }]);

			const { todayFocusDuration, todayFocusRecordCount, totalFocusDuration } = await getOverview(user);
			assert.strictEqual(todayFocusDuration, 20 * MINUTE);
			assert.strictEqual(todayFocusRecordCount, 1);
			assert.strictEqual(totalFocusDuration, 80 * MINUTE);
		});

		test('does not depend on the dates picked in the filters, but does on the other filters', async () => {
			const user = await createUserAt('2025-06-15T18:00:00Z');
			await seedTasks(user, ['2025-06-15T09:00:00Z', { projectId: 'p1' }]);
			const dates = { 'start-date': 'Jan 1, 2020', 'end-date': 'Jan 2, 2020' };

			const body = await getOverview(user, dates);
			assert.strictEqual(body.todayCompletedTasksCount, 1);
			assert.strictEqual(body.totalCompletedTasksCount, 0);
			assert.strictEqual((await getOverview(user, { 'projects-ticktick': 'p2' })).todayCompletedTasksCount, 0);
		});

		test(
			'includes its last hour on the 25-hour day',
			{ todo: 'Known bug: today is always 24 hours long, so the last hour is left out' },
			async () => {
				// 11:50 PM on Nov 2 in New York
				const user = await createUserAt('2025-11-03T04:50:00Z');
				await seedTasks(user, ['2025-11-03T04:30:00Z']);
				await seedFocus(user, ['2025-11-03T04:10:00Z', '2025-11-03T04:40:00Z']);
				await seedFocus(user, ['2025-11-03T04:40:00Z', '2025-11-03T05:10:00Z', { crossesMidnight: true }]);

				const body = await getOverview(user, { timezone: NEW_YORK });
				// 30 minutes, and the 20 before midnight of the other session
				assert.deepStrictEqual([body.todayCompletedTasksCount, body.todayFocusDuration], [1, 50 * MINUTE]);
			}
		);

		test('is left out with skipTodayStats', async () => {
			const user = await createUser();
			const body = await getOverview(user, { skipTodayStats: true });
			assert.deepStrictEqual(
				Object.keys(body).filter((key) => key.startsWith('today')),
				[]
			);
			assert.strictEqual(body.totalTasksCount, 0);
		});
	});

	describe('active days', () => {
		test('count a day with tasks and focus time once', async () => {
			const user = await createUser();
			await seedTasks(user, ['2025-01-06T10:00:00Z'], ['2025-01-06T11:00:00Z'], ['2025-01-07T10:00:00Z']);
			await seedFocus(
				user,
				['2025-01-06T12:00:00Z', '2025-01-06T13:00:00Z'],
				['2025-01-09T12:00:00Z', '2025-01-09T13:00:00Z']
			);
			assert.strictEqual((await getOverview(user)).activeDays, 3);
		});

		test('are days in the time zone', async () => {
			const user = await createUser();
			// Both on Jan 6 in UTC, but 8 PM on Jan 5 and 11 AM on Jan 6 in New York
			await seedTasks(user, ['2025-01-06T01:00:00Z']);
			await seedFocus(user, ['2025-01-06T16:00:00Z', '2025-01-06T17:00:00Z']);
			assert.strictEqual((await getOverview(user)).activeDays, 1);
			assert.strictEqual((await getOverview(user, { timezone: NEW_YORK })).activeDays, 2);
		});

		test(
			'are never more than the days that were picked',
			{ todo: 'Known bug: a session from the evening before also counts that evening as an active day' },
			async () => {
				const user = await createUser();
				await seedFocus(user, ['2025-01-05T23:00:00Z', '2025-01-06T01:00:00Z', { crossesMidnight: true }]);
				await seedTasks(user, ['2025-01-06T10:00:00Z']);
				const query = { 'start-date': 'Jan 6, 2025', 'end-date': 'Jan 6, 2025' };
				assert.strictEqual((await getOverview(user, query)).activeDays, 1);
			}
		);
	});

	test('includeFirstData gives the first completed task and session, whatever the filters', async () => {
		const user = await createUser();
		await seedTasks(user, ['2022-03-04T10:00:00Z'], ['2021-03-04T10:00:00Z'], [null, { completedTime: null }]);
		await seedFocus(
			user,
			['2023-05-06T10:00:00Z', '2023-05-06T11:00:00Z'],
			['2020-05-06T10:00:00Z', '2020-05-06T11:00:00Z']
		);

		const body = await getOverview(user, { includeFirstData: true, 'start-date': 'Jan 1, 2023' });
		assert.strictEqual(body.firstCompletedTaskDate, '2021-03-04T10:00:00.000Z');
		assert.strictEqual(body.firstFocusRecordDate, '2020-05-06T10:00:00.000Z');
		assert.ok(!('firstFocusRecordDate' in (await getOverview(user))));
	});

	describe('filters', () => {
		test('by date keep what happened on those days', async () => {
			const user = await createUser();
			await seedTasks(
				user,
				['2025-01-06T10:00:00Z'],
				// Made on the 6th but completed later
				['2025-01-20T10:00:00Z', { createdTime: new Date('2025-01-06T10:00:00Z') }],
				[null, { modifiedTime: new Date('2025-01-07T10:00:00Z') }],
				['2025-01-20T10:00:00Z']
			);
			await seedFocus(
				user,
				['2025-01-05T23:30:00Z', '2025-01-06T01:00:00Z', { crossesMidnight: true }],
				['2025-01-20T10:00:00Z', '2025-01-20T12:00:00Z']
			);

			const query = { 'start-date': 'Jan 6, 2025', 'end-date': 'Jan 7, 2025' };
			const body = await getOverview(user, query);
			assert.strictEqual(body.totalTasksCount, 3);
			assert.strictEqual(body.totalCompletedTasksCount, 1);
			assert.strictEqual(body.totalFocusRecordCount, 1);
			assert.strictEqual(body.totalFocusDuration, HOUR); // Only the part after midnight
		});

		test('by the same dates in every year', async () => {
			const user = await createUser();
			await seedTasks(user, ['2022-12-05T10:00:00Z'], ['2024-12-05T10:00:00Z'], ['2024-11-05T10:00:00Z']);
			await seedFocus(
				user,
				['2021-12-31T10:00:00Z', '2021-12-31T11:00:00Z'],
				['2024-01-01T10:00:00Z', '2024-01-01T12:00:00Z']
			);
			const query = { 'start-date': 'Dec 1, 2024', 'end-date': 'Dec 31, 2024', 'year-agnostic': true };
			const body = await getOverview(user, query);
			assert.strictEqual(body.totalCompletedTasksCount, 2);
			assert.strictEqual(body.totalFocusDuration, HOUR);
			assert.strictEqual(body.activeDays, 3);
		});

		test('by project, task, app, emotion and search', async () => {
			const user = await createUser();
			await insertProjects([makeProject(user._id, 'p1'), makeProject(user._id, 'p2')]);
			await seedTasks(
				user,
				['2025-01-06T10:00:00Z', { id: 'a', projectId: 'p1', title: 'Read' }],
				['2025-01-06T10:00:00Z', { id: 'b', projectId: 'p1', parentId: 'a', ancestorIds: ['b', 'a'] }],
				['2025-01-06T10:00:00Z', { id: 'c', projectId: 'p2', source: 'TaskTodoist' }]
			);
			await seedFocus(
				user,
				['2025-01-06T10:00:00Z', '2025-01-06T11:00:00Z', { tasks: [{ taskId: 'a', projectId: 'p1' }] }],
				[
					'2025-01-07T10:00:00Z',
					'2025-01-07T12:00:00Z',
					{ tasks: [{ taskId: 'c', projectId: 'p2' }], source: 'FocusRecordTide', note: 'Read a lot' },
				],
				[
					'2025-01-08T10:00:00Z',
					'2025-01-08T14:00:00Z',
					{
						tasks: [{ taskId: 'b', projectId: 'p1', ancestorIds: ['b', 'a'] }],
						emotions: [{ emotion: 'joy', score: 1 }],
					},
				]
			);

			// [completed tasks, projects, hours]
			const cases: [Record<string, unknown>, [number, number, number]][] = [
				[{}, [3, 2, 7]],
				[{ 'projects-ticktick': 'p1' }, [2, 1, 5]],
				[{ 'task-id': 'c' }, [1, 2, 2]],
				[{ 'task-id': 'a', 'task-id-include-focus-records-from-subtasks': true }, [2, 2, 5]],
				[{ 'to-do-list-apps': 'Todoist' }, [1, 2, 7]],
				[{ 'focus-apps': 'tide-ios-app' }, [3, 2, 2]],
				[{ emotions: 'joy' }, [3, 2, 4]],
				[{ search: 'read' }, [1, 2, 2]],
			];
			for (const [query, expected] of cases) {
				const body = await getOverview(user, query);
				assert.deepStrictEqual(
					[body.totalCompletedTasksCount, body.totalProjectsCount, body.totalFocusDuration / HOUR],
					expected,
					JSON.stringify(query)
				);
			}
		});

		test(
			'by project only count that project’s part of a session',
			{ todo: 'Known bug: the time of every other task in the session counts too' },
			async () => {
				const user = await createUserAt('2025-06-15T18:00:00Z');
				await seedFocus(user, [
					'2025-06-15T10:00:00Z',
					'2025-06-15T13:00:00Z',
					{
						tasks: [
							{ taskId: 'a', projectId: 'p1', end: '2025-06-15T11:00:00Z' },
							{ taskId: 'b', projectId: 'p2', start: '2025-06-15T11:00:00Z' },
						],
					},
				]);
				const body = await getOverview(user, { 'projects-ticktick': 'p1' });
				assert.deepStrictEqual([body.totalFocusDuration, body.todayFocusDuration], [HOUR, HOUR]);
			}
		);
	});

	test('requires a login', async () => {
		assert.strictEqual((await get('/stats/overview')).status, 401);
	});

	test('never includes another user’s data', async () => {
		const user = await createUserAt('2025-06-15T18:00:00Z');
		const other = await createUser();
		const seedAll = async (owner: User, day: string) => {
			await insertProjects([makeProject(owner._id, 'same')]);
			await seedTasks(owner, [`${day}T10:00:00Z`, { id: 'same' }]);
			await seedFocus(owner, [`${day}T10:00:00Z`, `${day}T11:00:00Z`, { id: 'same' }]);
		};

		await seedAll(user, '2025-06-15');
		const before = await getOverview(user, { includeFirstData: true });
		await seedAll(other, '2025-06-01');

		assert.strictEqual(before.totalTasksCount, 1);
		assert.deepStrictEqual(await getOverview(user, { includeFirstData: true }), before);
	});
});

describe('GET /stats/source-counts', () => {
	test('counts the user’s sessions and tasks from each app', async () => {
		const [user, other] = [await createUser(), await createUser()];
		for (const owner of [user, other]) {
			await seedFocus(
				owner,
				['2025-01-06T10:00:00Z', '2025-01-06T11:00:00Z', { id: 'a' }],
				['2025-01-07T10:00:00Z', '2025-01-07T11:00:00Z', { id: 'b' }],
				['2025-01-08T10:00:00Z', '2025-01-08T11:00:00Z', { id: 'c', source: 'FocusRecordForest' }]
			);
			await seedTasks(owner, ['2025-01-06T10:00:00Z', { id: 'a' }], [null, { id: 'b', source: 'TaskTodoist' }]);
		}

		const { status, body } = await get('/stats/source-counts', user.token);
		assert.strictEqual(status, 200);
		assert.deepStrictEqual(body, { FocusRecordTickTick: 2, FocusRecordForest: 1, TaskTickTick: 1, TaskTodoist: 1 });
	});

	test('is empty for a new user and requires a login', async () => {
		const { token } = await createUser();
		assert.deepStrictEqual((await get('/stats/source-counts', token)).body, {});
		assert.strictEqual((await get('/stats/source-counts')).status, 401);
	});
});

describe('GET /stats/rankings', () => {
	const getRankings = async (user: User, query: Record<string, unknown>) => {
		const { status, body } = await get('/stats/rankings', user.token, { timezone: 'UTC', ...query });
		assert.strictEqual(status, 200, JSON.stringify(body));
		return body;
	};

	test('ranks weeks, months and years', async () => {
		const user = await createUser();
		// 2 in the week of Jan 6 2025, 1 in the week of Dec 30 2024
		await seedTasks(user, ['2025-01-06T10:00:00Z'], ['2025-01-12T10:00:00Z'], ['2024-12-31T10:00:00Z']);
		const rows = async (interval: string) =>
			(await getRankings(user, { type: 'tasks', interval })).rankings.map(
				({ date, count }: { date: string; count: number }) => [date, count]
			);

		assert.deepStrictEqual(await rows('week'), [
			['January 06, 2025', 2],
			['December 30, 2024', 1],
		]);
		assert.deepStrictEqual(await rows('month'), [
			['January 2025', 2],
			['December 2024', 1],
		]);
		assert.deepStrictEqual(await rows('year'), [
			['2025', 2],
			['2024', 1],
		]);
	});

	test('gives 10 per page unless asked, at most 100, and treats bad pages as the first', async () => {
		const user = await createUser();
		// One task on each of 101 days in a row
		const days = Array.from({ length: 101 }, (_, i) => new Date(Date.UTC(2025, 0, 1 + i, 12)).toISOString());
		await seedTasks(user, ...days.map((day): [string] => [day]));
		const page = async (query: Record<string, unknown>) => {
			const body = await getRankings(user, { type: 'tasks', interval: 'day', ...query });
			return [body.page, body.rankings.length, body.rankings[0].rank, body.totalPages];
		};

		assert.deepStrictEqual(await page({}), [1, 10, 1, 11]);
		assert.deepStrictEqual(await page({ page: 11 }), [11, 1, 101, 11]);
		assert.deepStrictEqual(await page({ limit: 500 }), [1, 100, 1, 2]);
		assert.deepStrictEqual(await page({ page: -3, limit: 'abc' }), [1, 10, 1, 11]);
	});

	test('uses the time zone and filters, and only the user’s own sessions', async () => {
		const [user, other] = [await createUser(), await createUser()];
		for (const owner of [user, other]) {
			await seedFocus(
				owner,
				['2025-01-06T03:00:00Z', '2025-01-06T04:00:00Z', { id: 'a', tasks: [{ projectId: 'p1' }] }],
				['2025-01-06T20:00:00Z', '2025-01-06T22:00:00Z', { id: 'b', tasks: [{ projectId: 'p2' }] }]
			);
		}
		const query = { type: 'focus', interval: 'day', timezone: NEW_YORK };

		assert.deepStrictEqual((await getRankings(user, query)).rankings, [
			{ rank: 1, date: '2025-01-06', count: 1, duration: 2 * HOUR },
			{ rank: 2, date: '2025-01-05', count: 1, duration: HOUR },
		]);
		assert.deepStrictEqual((await getRankings(user, { ...query, 'projects-ticktick': 'p1' })).rankings, [
			{ rank: 1, date: '2025-01-05', count: 1, duration: HOUR },
		]);
	});
});
