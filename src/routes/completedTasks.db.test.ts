import { describe, test } from 'node:test';
import assert from 'node:assert';
import { Types } from 'mongoose';
import { createUser, insertTasks, makeTask } from '../test-utils/factories';
import { get, useTestApp } from '../test-utils/testApp';

useTestApp();

const NEW_YORK = 'America/New_York';
const PATH = '/tasks/days-with-completed-tasks';

type Task = ReturnType<typeof makeTask>;
interface Day {
	dateStr: string;
	completedTasksForDay: Task[];
}

// Saves the tasks for a user and the same ones, ids included, for someone else, who would show up as duplicates.
const seed = async (makeTasks: (userId: Types.ObjectId) => Task[]) => {
	const [user, other] = [await createUser(), await createUser()];
	const tasks = makeTasks(user._id);
	const copies = tasks.map((task) => ({ ...task, _id: new Types.ObjectId(), userId: other._id }));
	await insertTasks([...copies, ...tasks]);

	return async (query: Record<string, unknown> = {}) => {
		const { status, body } = await get(PATH, user.token, query);
		assert.strictEqual(status, 200, JSON.stringify(body));
		// Each day with its tasks' ids, in order
		const days: [string, string[]][] = body.data.map(({ dateStr, completedTasksForDay }: Day) => [
			dateStr,
			completedTasksForDay.map(({ id }) => id),
		]);
		return { days, ids: days.flatMap(([, ids]) => ids).sort(), body };
	};
};

describe('GET /tasks/days-with-completed-tasks', () => {
	test('is empty for a new user', async () => {
		const { token } = await createUser();
		const { status, body } = await get(PATH, token);
		assert.strictEqual(status, 200);
		assert.deepStrictEqual(body.data, []);
		assert.deepStrictEqual([body.totalTasks, body.totalPages, body.hasMore], [0, 0, false]);
	});

	test('groups completed tasks by day in the time zone, earliest first in a day', async () => {
		const list = await seed((userId) => [
			makeTask(userId, '2026-03-11T03:30:00Z', { id: 'Mar 10, 11:30 PM' }),
			makeTask(userId, '2026-03-10T13:00:00Z', { id: 'Mar 10, 9 AM' }),
			makeTask(userId, '2026-03-11T12:00:00Z', { id: 'Mar 11, 8 AM' }),
			makeTask(userId, null, { id: 'not completed' }),
		]);
		const { days, body } = await list({ timezone: NEW_YORK });
		assert.deepStrictEqual(days, [
			['March 11, 2026', ['Mar 11, 8 AM']],
			['March 10, 2026', ['Mar 10, 9 AM', 'Mar 10, 11:30 PM']],
		]);
		assert.strictEqual(body.totalTasks, 3);

		assert.deepStrictEqual((await list({ timezone: 'UTC' })).days, [
			['March 11, 2026', ['Mar 10, 11:30 PM', 'Mar 11, 8 AM']],
			['March 10, 2026', ['Mar 10, 9 AM']],
		]);
	});

	// 2 tasks on Mar 10, 3 on Mar 12 and 1 on Mar 14
	const threeDays = (userId: Types.ObjectId) =>
		['12', '14', '10', '12', '10', '12'].map((day, i) =>
			makeTask(userId, `2026-03-${day}T1${i}:00:00Z`, { id: `task-${i}` })
		);
	const [mar10, mar12, mar14] = ['March 10, 2026', 'March 12, 2026', 'March 14, 2026'];

	const sorts: [string | undefined, string[]][] = [
		[undefined, [mar14, mar12, mar10]],
		['Newest', [mar14, mar12, mar10]],
		['Oldest', [mar10, mar12, mar14]],
		['Completed Tasks: Most-Least', [mar12, mar10, mar14]],
		['Completed Tasks: Least-Most', [mar14, mar10, mar12]],
	];
	for (const [sortBy, expected] of sorts) {
		test(`sorts days by ${sortBy ?? 'newest when no sort is given'}`, async () => {
			const list = await seed(threeDays);
			const { days } = await list({ 'sort-by': sortBy });
			assert.deepStrictEqual(
				days.map(([day]) => day),
				expected
			);
		});
	}

	test('pages are counted in days, with totals for every page', async () => {
		const list = await seed(threeDays);
		const pages: [number, string[], boolean][] = [
			[0, [mar14, mar12], true],
			[1, [mar10], false],
			[2, [], false],
		];
		for (const [page, expected, hasMore] of pages) {
			const { days, body } = await list({ page, 'max-days-per-page': 2 });
			assert.deepStrictEqual(
				days.map(([day]) => day),
				expected
			);
			assert.deepStrictEqual(
				[body.page, body.limit, body.totalTasks, body.totalPages, body.hasMore],
				[page, 2, 6, 2, hasMore]
			);
		}
	});

	test('has 7 days on a page by default', async () => {
		const list = await seed((userId) =>
			Array.from({ length: 8 }, (_, i) => makeTask(userId, `2026-03-1${i}T12:00:00Z`))
		);
		const { days, body } = await list();
		assert.strictEqual(days.length, 7);
		assert.strictEqual(body.hasMore, true);
	});

	// 'app' > 'backend' > 'api' in one project, and two tasks on their own
	const family = (userId: Types.ObjectId) => {
		const noon = '2026-03-10T12:00:00Z';
		return [
			makeTask(userId, noon, { id: 'app', title: 'Launch app', projectId: 'work' }),
			makeTask(userId, noon, {
				id: 'backend',
				title: 'Write backend',
				projectId: 'work',
				parentId: 'app',
				ancestorIds: ['backend', 'app'],
			}),
			makeTask(userId, noon, {
				id: 'api',
				title: 'Add login',
				content: 'Use tokens',
				projectId: 'work',
				parentId: 'backend',
				ancestorIds: ['api', 'backend', 'app'],
			}),
			makeTask(userId, noon, { id: 'book', title: 'Finish novel', projectId: 'reading' }),
			makeTask(userId, noon, { id: 'dishes', title: 'Do dishes', projectId: 'home', source: 'TaskTodoist' }),
		];
	};
	const everything = ['api', 'app', 'backend', 'book', 'dishes'];

	const filters: [string, Record<string, string>, string[]][] = [
		['no filters', {}, everything],
		['a project', { 'projects-ticktick': 'work' }, ['api', 'app', 'backend']],
		[
			'projects of both to-do list apps',
			{ 'projects-ticktick': 'reading', 'projects-todoist': 'home' },
			['book', 'dishes'],
		],
		['a project without tasks', { 'projects-ticktick': 'nope' }, []],
		['a task and its direct subtasks', { 'task-id': 'app' }, ['app', 'backend']],
		[
			'a task and all subtasks below it',
			{ 'task-id': 'app', 'task-id-include-completed-tasks-from-subtasks': 'true' },
			['api', 'app', 'backend'],
		],
		['a task without subtasks', { 'task-id': 'api' }, ['api']],
		['one to-do list app', { 'to-do-list-apps': 'Todoist' }, ['dishes']],
		['both to-do list apps', { 'to-do-list-apps': 'Todoist,TickTick' }, everything],
		['searching a title', { search: 'NOVEL' }, ['book']],
		['searching a description', { search: 'tokens' }, ['api']],
		['searching any term', { search: 'novel, dishes' }, ['book', 'dishes']],
		['searching every term', { search: 'login, tokens', 'search-match-all': 'true' }, ['api']],
		['searching every term with one missing', { search: 'login, novel', 'search-match-all': 'true' }, []],
		['searching whole words', { search: 'dish', 'search-whole-word': 'true' }, []],
		['searching the exact case', { search: 'Add', 'search-case-sensitive': 'true' }, ['api']],
		['searching a regex', { search: '^(do|finish) ', 'search-regex': 'true' }, ['book', 'dishes']],
		[
			'several filters at once',
			{ search: 'app, login, novel', 'projects-ticktick': 'work', 'task-id': 'backend' },
			['api'],
		],
	];
	for (const [name, query, expected] of filters) {
		test(`filters by ${name}`, async () => {
			const list = await seed(family);
			const { ids, body } = await list(query);
			assert.deepStrictEqual(ids, expected);
			assert.strictEqual(body.totalTasks, expected.length);
		});
	}

	describe('filters by date', () => {
		// New York is 4 hours behind UTC here, so its days start at 04:00 UTC
		const around = (userId: Types.ObjectId) => [
			makeTask(userId, '2026-03-10T03:59:59Z', { id: '1: end of Mar 9' }),
			makeTask(userId, '2026-03-10T04:00:00Z', { id: '2: start of Mar 10' }),
			makeTask(userId, '2026-03-12T03:59:59Z', { id: '3: end of Mar 11' }),
			makeTask(userId, '2026-03-12T04:00:00Z', { id: '4: start of Mar 12' }),
		];
		const all = ['1: end of Mar 9', '2: start of Mar 10', '3: end of Mar 11', '4: start of Mar 12'];
		const [start, end] = ['March 10, 2026', 'March 11, 2026'];

		const cases: [string, Record<string, string>, string[]][] = [
			['both ends are included', { 'start-date': start, 'end-date': end }, all.slice(1, 3)],
			['days follow the time zone', { 'start-date': start, 'end-date': end, timezone: 'UTC' }, all.slice(0, 2)],
			['only a start date', { 'start-date': start }, all.slice(1)],
			['only an end date', { 'end-date': end }, all.slice(0, 3)],
			['an interval', { 'interval-start-date': start, 'interval-end-date': end }, all.slice(1, 3)],
			['a range and an interval both apply', { 'start-date': start, 'interval-end-date': start }, [all[1]]],
			['a range and an interval that don’t overlap', { 'start-date': end, 'interval-end-date': start }, []],
		];
		for (const [name, query, expected] of cases) {
			test(name, async () => {
				const list = await seed(around);
				assert.deepStrictEqual((await list({ timezone: NEW_YORK, ...query })).ids, expected);
			});
		}

		const onDay = async (completedTime: string, day: string) => {
			const list = await seed((userId) => [makeTask(userId, completedTime)]);
			return (await list({ timezone: NEW_YORK, 'start-date': day, 'end-date': day })).ids.length;
		};

		test(
			'the last hour of the day clocks go back belongs to it',
			{
				todo: 'Known bug: a range ends 24 hours after its last day started, but this day has 25',
			},
			async () => {
				assert.strictEqual(await onDay('2026-11-02T04:30:00Z', 'November 1, 2026'), 1);
			}
		);

		test(
			'the first hour after the day clocks go forward doesn’t belong to it',
			{
				todo: 'Known bug: a range ends 24 hours after its last day started, but this day has 23',
			},
			async () => {
				assert.strictEqual(await onDay('2026-03-09T04:30:00Z', 'March 8, 2026'), 0);
			}
		);

		const anyYear = (userId: Types.ObjectId) =>
			['2022-06-30', '2023-12-25', '2024-01-05', '2024-06-01', '2025-12-24', '2026-01-06'].map((day) =>
				makeTask(userId, `${day}T10:00:00Z`, { id: day })
			);
		const anyYearCases: [string, Record<string, string>, string[]][] = [
			[
				'inside a year',
				{ 'start-date': 'June 1, 2026', 'end-date': 'June 30, 2026' },
				['2022-06-30', '2024-06-01'],
			],
			[
				'over the new year',
				{ 'start-date': 'December 25, 2025', 'end-date': 'January 5, 2026' },
				['2023-12-25', '2024-01-05'],
			],
			['with only a start date', { 'start-date': 'December 25, 2025' }, ['2023-12-25']],
			['with only an end date', { 'end-date': 'January 5, 2026' }, ['2024-01-05']],
		];
		for (const [name, query, expected] of anyYearCases) {
			test(`days of any year, ${name}`, async () => {
				const list = await seed(anyYear);
				assert.deepStrictEqual((await list({ ...query, 'year-agnostic': 'true' })).ids, expected);
			});
		}
	});

	test('includes the parents of the page’s tasks, even ones that aren’t completed', async () => {
		const list = await seed((userId) => [
			makeTask(userId, null, { id: 'app', title: 'App', projectId: 'work' }),
			makeTask(userId, null, {
				id: 'backend',
				title: 'Backend',
				projectId: 'work',
				parentId: 'app',
				ancestorIds: ['backend', 'app'],
			}),
			makeTask(userId, '2026-03-10T12:00:00Z', {
				id: 'api',
				title: 'API',
				projectId: 'work',
				parentId: 'backend',
				ancestorIds: ['api', 'backend', 'app'],
			}),
			makeTask(userId, null, { id: 'unrelated' }),
		]);
		const { ids, body } = await list();
		assert.deepStrictEqual(ids, ['api']);
		assert.deepStrictEqual(body.ancestorTasksById, {
			app: { id: 'app', title: 'App', parentId: null, ancestorIds: ['app'], projectId: 'work' },
			backend: {
				id: 'backend',
				title: 'Backend',
				parentId: 'app',
				ancestorIds: ['backend', 'app'],
				projectId: 'work',
			},
			api: {
				id: 'api',
				title: 'API',
				parentId: 'backend',
				ancestorIds: ['api', 'backend', 'app'],
				projectId: 'work',
			},
		});
	});

	test('never includes another user’s tasks or parents', async () => {
		const [user, other] = [await createUser(), await createUser()];
		for (const [owner, title] of [
			[other, 'Not yours'],
			[user, 'Mine'],
		] as const) {
			await insertTasks([
				makeTask(owner._id, null, { id: 'parent', title }),
				makeTask(owner._id, '2026-03-10T12:00:00Z', {
					id: 'child',
					title,
					parentId: 'parent',
					ancestorIds: ['child', 'parent'],
				}),
			]);
		}
		const { body } = await get(PATH, user.token);
		assert.strictEqual(body.totalTasks, 1);
		assert.deepStrictEqual(Object.keys(body.ancestorTasksById).sort(), ['child', 'parent']);
		assert.ok(!JSON.stringify(body).includes('Not yours'));
	});
});

describe('GET /tasks/all', () => {
	test('gives every task of the user, latest completed first, then by when they were made', async () => {
		const [user, other] = [await createUser(), await createUser()];
		for (const owner of [other, user]) {
			const title = owner === user ? 'Mine' : 'Not yours';
			await insertTasks([
				makeTask(owner._id, null, { id: 'made first', title, createdTime: new Date('2026-01-01T00:00:00Z') }),
				makeTask(owner._id, null, { id: 'made last', title, createdTime: new Date('2026-05-01T00:00:00Z') }),
				makeTask(owner._id, '2026-03-10T12:00:00Z', { id: 'done first', title }),
				makeTask(owner._id, '2026-03-12T12:00:00Z', { id: 'done last', title }),
			]);
		}
		const ids = (body: { data: Task[] }) => body.data.map(({ id }) => id);

		const { status, body } = await get('/tasks/all', user.token);
		assert.strictEqual(status, 200);
		assert.deepStrictEqual(ids(body), ['done last', 'done first', 'made last', 'made first']);
		assert.ok(body.data.every(({ title }: Task) => title === 'Mine'));
		assert.deepStrictEqual([body.page, body.total, body.totalPages], [1, 4, 1]);

		// These pages start at 1
		const second = (await get('/tasks/all', user.token, { page: 2, limit: 3 })).body;
		assert.deepStrictEqual(ids(second), ['made first']);
		assert.deepStrictEqual([second.page, second.limit, second.total, second.totalPages], [2, 3, 4, 2]);
	});
});

test('needs a login', async () => {
	for (const path of [PATH, `${PATH}/export`, '/tasks/all']) {
		assert.strictEqual((await get(path)).status, 401);
	}
});
