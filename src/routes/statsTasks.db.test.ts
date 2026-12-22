import { describe, test } from 'node:test';
import assert from 'node:assert';
import { createUser, insertTasks, makeTask } from '../test-utils/factories';
import { get, useTestApp } from '../test-utils/testApp';

useTestApp();

const NEW_YORK = 'America/New_York';
const GROUP_BYS = ['day', 'week', 'month', 'year', 'project', 'task'];

type User = Awaited<ReturnType<typeof createUser>>;

const getStats = async (user: User, groupBy: string, query: Record<string, unknown> = {}) => {
	const { status, body } = await get('/stats/tasks', user.token, { 'group-by': groupBy, timezone: 'UTC', ...query });
	assert.strictEqual(status, 200, JSON.stringify(body));
	return body;
};

const seed = (user: User, ...tasks: [string | null, Record<string, unknown>?][]) =>
	insertTasks(tasks.map(([completedTime, fields]) => makeTask(user._id, completedTime, fields)));

const getTaskIds = async (user: User, query: Record<string, unknown>) =>
	(await getStats(user, 'task', query)).byTask.map(({ id }: { id: string }) => id).sort();

describe('GET /stats/tasks', () => {
	test('counts the completed tasks of each day, week, month and year, oldest first', async () => {
		const user = await createUser();
		await seed(
			user,
			['2025-01-06T10:00:00Z'], // Monday
			['2025-01-06T20:00:00Z'],
			['2025-01-05T10:00:00Z'], // Sunday
			['2024-12-31T10:00:00Z'],
			['2024-12-30T10:00:00Z'], // Monday
			[null], // Not completed
			[null, { completedTime: null }]
		);

		const summary = { totalCount: 5, dateRange: { start: null, end: null } };
		assert.deepStrictEqual(await getStats(user, 'day'), {
			summary,
			byDay: [
				{ date: '2024-12-30', count: 1 },
				{ date: '2024-12-31', count: 1 },
				{ date: '2025-01-05', count: 1 },
				{ date: '2025-01-06', count: 2 },
			],
		});
		assert.deepStrictEqual(await getStats(user, 'week'), {
			summary,
			byWeek: [
				{ date: 'December 30, 2024', count: 3 },
				{ date: 'January 06, 2025', count: 2 },
			],
		});
		assert.deepStrictEqual(await getStats(user, 'month'), {
			summary,
			byMonth: [
				{ date: 'December 2024', count: 2 },
				{ date: 'January 2025', count: 3 },
			],
		});
		assert.deepStrictEqual(await getStats(user, 'year'), {
			summary,
			byYear: [
				{ date: '2024', count: 2 },
				{ date: '2025', count: 3 },
			],
		});
	});

	test('uses the calendar of the time zone', async () => {
		const user = await createUser();
		// 10 PM on Sunday Dec 31, 2023 in New York, but Monday Jan 1, 2024 in UTC
		await seed(user, ['2024-01-01T03:00:00Z']);
		const dates = async (timezone: string) => [
			(await getStats(user, 'day', { timezone })).byDay[0].date,
			(await getStats(user, 'week', { timezone })).byWeek[0].date,
			(await getStats(user, 'month', { timezone })).byMonth[0].date,
			(await getStats(user, 'year', { timezone })).byYear[0].date,
		];

		assert.deepStrictEqual(await dates('UTC'), ['2024-01-01', 'January 01, 2024', 'January 2024', '2024']);
		assert.deepStrictEqual(await dates(NEW_YORK), ['2023-12-31', 'December 25, 2023', 'December 2023', '2023']);
	});

	describe('by project', () => {
		test('gives each project its count and share, most first', async () => {
			const user = await createUser();
			await seed(
				user,
				['2025-01-06T10:00:00Z', { projectId: 'p1' }],
				['2025-01-06T10:00:00Z', { projectId: 'p2' }],
				['2025-01-07T10:00:00Z', { projectId: 'p2' }]
			);
			assert.deepStrictEqual(await getStats(user, 'project'), {
				summary: { totalCount: 3, dateRange: { start: null, end: null } },
				byProject: [
					{ id: 'p2', count: 2, percentage: 66.67, type: 'project' },
					{ id: 'p1', count: 1, percentage: 33.33, type: 'project' },
				],
			});
		});

		test('uses the app as the project when a task has none', async () => {
			const user = await createUser();
			await seed(user, ['2025-01-06T10:00:00Z', { source: 'TaskTodoist', projectId: null }]);
			assert.deepStrictEqual((await getStats(user, 'project')).byProject, [
				{ id: 'TaskTodoist', count: 1, percentage: 100, type: 'project' },
			]);
		});

		test('also gives the tasks and their ancestors when nested', async () => {
			const user = await createUser();
			await seed(
				user,
				[null, { id: 'parent' }],
				['2025-01-06T10:00:00Z', { id: 'child', parentId: 'parent', ancestorIds: ['child', 'parent'] }]
			);
			const { byProject, byTask, ancestorTasksById } = await getStats(user, 'project', { nested: true });
			assert.strictEqual(byProject.length, 1);
			assert.deepStrictEqual(
				byTask.map(({ id }: { id: string }) => id),
				['child']
			);
			assert.deepStrictEqual(Object.keys(ancestorTasksById).sort(), ['child', 'parent']);
		});
	});

	test('by task lists each completed task with its share and all of its ancestors', async () => {
		const user = await createUser();
		await seed(
			user,
			[null, { id: 'top', title: 'Top' }],
			[null, { id: 'middle', title: 'Middle', parentId: 'top', ancestorIds: ['middle', 'top'] }],
			[
				'2025-01-06T10:00:00Z',
				{ id: 'bottom', title: 'Bottom', parentId: 'middle', ancestorIds: ['bottom', 'middle', 'top'] },
			],
			['2025-01-06T10:00:00Z', { id: 'no-title', title: '' }],
			['2025-01-06T10:00:00Z', { id: 'alone', title: 'Alone' }]
		);

		const { summary, byTask, ancestorTasksById } = await getStats(user, 'task');
		assert.strictEqual(summary.totalCount, 3);
		const row = (id: string, name: string) => ({
			id,
			name,
			projectId: 'project-1',
			count: 1,
			percentage: 33.33,
			type: 'task',
		});
		assert.deepStrictEqual(
			byTask.sort((a: { id: string }, b: { id: string }) => a.id.localeCompare(b.id)),
			[row('alone', 'Alone'), row('bottom', 'Bottom'), row('no-title', 'Unknown Task')]
		);
		assert.deepStrictEqual(Object.keys(ancestorTasksById).sort(), ['alone', 'bottom', 'middle', 'no-title', 'top']);
		assert.deepStrictEqual(ancestorTasksById.middle, {
			id: 'middle',
			title: 'Middle',
			parentId: 'top',
			ancestorIds: ['middle', 'top'],
			projectId: 'project-1',
		});
	});

	describe('dates', () => {
		const cases: [string, Record<string, string>, string[], (string | null)[]][] = [
			['a start date only', { 'start-date': 'Jan 11, 2025' }, ['11', '12'], ['Jan 11, 2025', null]],
			['an end date only', { 'end-date': 'Jan 10, 2025' }, ['09', '10'], [null, 'Jan 10, 2025']],
			[
				'both dates, both included',
				{ 'start-date': 'Jan 10, 2025', 'end-date': 'Jan 11, 2025' },
				['10', '11'],
				['Jan 10, 2025', 'Jan 11, 2025'],
			],
			[
				'interval dates',
				{ 'interval-start-date': '2025-01-10', 'interval-end-date': '2025-01-11' },
				['10', '11'],
				['2025-01-10', '2025-01-11'],
			],
			[
				'interval dates and sidebar dates together',
				{
					'start-date': 'Jan 9, 2025',
					'end-date': 'Jan 11, 2025',
					'interval-start-date': 'Jan 11, 2025',
					'interval-end-date': 'Jan 12, 2025',
				},
				['11'],
				['Jan 11, 2025', 'Jan 12, 2025'],
			],
		];
		for (const [name, query, days, [start, end]] of cases) {
			test(`filter by ${name}`, async () => {
				const user = await createUser();
				await seed(
					user,
					['2025-01-09T10:00:00Z'],
					['2025-01-10T00:00:00Z'],
					['2025-01-11T23:59:59Z'],
					['2025-01-12T00:00:00Z']
				);
				const { summary, byDay } = await getStats(user, 'day', query);
				assert.deepStrictEqual(
					byDay.map(({ date }: { date: string }) => date.slice(-2)),
					days
				);
				assert.deepStrictEqual(summary, { totalCount: days.length, dateRange: { start, end } });
			});
		}

		test('start and end at midnight in the time zone', async () => {
			const user = await createUser();
			await seed(
				user,
				['2025-01-10T04:59:59Z', { id: 'before' }],
				['2025-01-10T05:00:00Z', { id: 'first' }],
				['2025-01-11T04:59:59Z', { id: 'last' }],
				['2025-01-11T05:00:00Z', { id: 'after' }]
			);
			const query = { timezone: NEW_YORK, 'start-date': 'Jan 10, 2025', 'end-date': 'Jan 10, 2025' };
			assert.deepStrictEqual(await getTaskIds(user, query), ['first', 'last']);
		});

		test('of every year match only the month and day', async () => {
			const user = await createUser();
			await seed(
				user,
				['2022-12-25T10:00:00Z', { id: 'dec-25' }],
				['2022-12-24T10:00:00Z', { id: 'dec-24' }],
				['2024-01-05T10:00:00Z', { id: 'jan-5' }],
				['2024-01-06T10:00:00Z', { id: 'jan-6' }]
			);
			const query = { 'start-date': 'Dec 25, 2024', 'end-date': 'Jan 5, 2025', 'year-agnostic': true };
			assert.deepStrictEqual(await getTaskIds(user, query), ['dec-25', 'jan-5']);
		});

		test(
			'of every year still keep the interval dates to their own year',
			{ todo: 'Known bug: the interval dates also match every year, unlike for focus time' },
			async () => {
				const user = await createUser();
				await seed(
					user,
					['2023-01-10T10:00:00Z', { id: 'two-years-ago' }],
					['2025-01-10T10:00:00Z', { id: 'this-year' }]
				);
				const query = {
					'start-date': 'Jan 1, 2025',
					'end-date': 'Jan 31, 2025',
					'year-agnostic': true,
					'interval-start-date': 'Jan 10, 2025',
					'interval-end-date': 'Jan 10, 2025',
				};
				assert.deepStrictEqual(await getTaskIds(user, query), ['this-year']);
			}
		);
	});

	describe('days when the clocks change', () => {
		test(
			'the last hour of the 25-hour day is part of it',
			{ todo: 'Known bug: an end date is always 24 hours long, so the last hour is left out' },
			async () => {
				const user = await createUser();
				await seed(user, ['2025-11-03T04:30:00Z', { id: 'at-11-30-pm' }]);
				const query = { timezone: NEW_YORK, 'start-date': 'Nov 2, 2025', 'end-date': 'Nov 2, 2025' };
				assert.deepStrictEqual(await getTaskIds(user, query), ['at-11-30-pm']);
			}
		);

		test(
			'the hour after the 23-hour day is not part of it',
			{ todo: 'Known bug: an end date is always 24 hours long, so it includes an hour of the next day' },
			async () => {
				const user = await createUser();
				await seed(user, ['2025-03-10T04:30:00Z', { id: 'next-day-at-12-30-am' }]);
				const query = { timezone: NEW_YORK, 'start-date': 'Mar 9, 2025', 'end-date': 'Mar 9, 2025' };
				assert.deepStrictEqual(await getTaskIds(user, query), []);
			}
		);

		test(
			'the week the clocks go back stays in one piece',
			{ todo: 'Known bug: the last hour of that Sunday gets its own week that starts on a Tuesday' },
			async () => {
				const user = await createUser();
				await seed(user, ['2025-10-27T14:00:00Z'], ['2025-11-03T04:15:00Z']); // Monday, and 11:15 PM on Sunday
				assert.deepStrictEqual((await getStats(user, 'week', { timezone: NEW_YORK })).byWeek, [
					{ date: 'October 27, 2025', count: 2 },
				]);
			}
		);
	});

	test('only counts the tasks that match the filters', async () => {
		const user = await createUser();
		await seed(
			user,
			['2025-01-06T10:00:00Z', { id: 'parent', projectId: 'p1', title: 'Write book' }],
			[
				'2025-01-06T10:00:00Z',
				{ id: 'child', projectId: 'p2', parentId: 'parent', ancestorIds: ['child', 'parent'] },
			],
			[
				'2025-01-06T10:00:00Z',
				{
					id: 'grandchild',
					projectId: 'p3',
					parentId: 'child',
					ancestorIds: ['grandchild', 'child', 'parent'],
					content: 'About the book',
				},
			],
			['2025-01-06T10:00:00Z', { id: 'todoist', projectId: 'p4', source: 'TaskTodoist' }]
		);

		const cases: [Record<string, unknown>, string[]][] = [
			[{ 'projects-ticktick': 'p1', 'projects-todoist': 'p4' }, ['parent', 'todoist']],
			[{ 'projects-ticktick': 'nope' }, []],
			[{ 'task-id': 'parent' }, ['child', 'parent']],
			[
				{ 'task-id': 'parent', 'task-id-include-focus-records-from-subtasks': true },
				['child', 'grandchild', 'parent'],
			],
			[{ 'to-do-list-apps': 'Todoist' }, ['todoist']],
			[{ search: 'BOOK' }, ['grandchild', 'parent']],
			[{ search: 'book', 'projects-ticktick': 'p1' }, ['parent']],
		];
		for (const [query, ids] of cases) {
			assert.deepStrictEqual(await getTaskIds(user, query), ids, JSON.stringify(query));
			assert.strictEqual((await getStats(user, 'day', query)).summary.totalCount, ids.length);
		}
	});

	test('rejects a missing or unknown group-by', async () => {
		const { token } = await createUser();
		assert.strictEqual((await get('/stats/tasks', token)).status, 400);
		// These only exist for focus time
		for (const groupBy of ['hour', 'emotion', 'timeline', 'record', 'century']) {
			assert.strictEqual((await get('/stats/tasks', token, { 'group-by': groupBy })).status, 400, groupBy);
		}
	});

	test('requires a login', async () => {
		assert.strictEqual((await get('/stats/tasks', undefined, { 'group-by': 'day' })).status, 401);
	});

	test('is empty for a user without completed tasks', async () => {
		const user = await createUser();
		for (const groupBy of GROUP_BYS) {
			const { summary, ...groups } = await getStats(user, groupBy, { nested: true });
			assert.strictEqual(summary.totalCount, 0);
			for (const group of Object.values(groups)) {
				assert.strictEqual(Object.keys(group as object).length, 0, groupBy);
			}
		}
	});

	test('never includes another user’s tasks', async () => {
		const [user, other] = [await createUser(), await createUser()];
		const tasksOf = (owner: User, title: string): Parameters<typeof insertTasks>[0] => [
			makeTask(owner._id, null, { id: 'parent', title }),
			makeTask(owner._id, '2025-01-06T10:00:00Z', {
				id: 'child',
				title,
				parentId: 'parent',
				ancestorIds: ['child', 'parent'],
			}),
		];
		const getAll = () => Promise.all(GROUP_BYS.map((groupBy) => getStats(user, groupBy, { nested: true })));

		await insertTasks(tasksOf(user, 'Mine'));
		const before = await getAll();
		await insertTasks(tasksOf(other, 'Not mine'));

		assert.strictEqual(before[0].summary.totalCount, 1);
		assert.deepStrictEqual(await getAll(), before);
	});
});
