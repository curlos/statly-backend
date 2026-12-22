import { describe, test } from 'node:test';
import assert from 'node:assert';
import {
	createUser,
	HOUR,
	insertFocusRecords,
	insertTasks,
	makeFocusRecord,
	makeTask,
	MINUTE,
} from '../test-utils/factories';
import { get, useTestApp } from '../test-utils/testApp';
import {
	DEFAULT_DAILY_FOCUS_HOURS_MEDALS,
	DEFAULT_MONTHLY_FOCUS_HOURS_MEDALS,
	DEFAULT_WEEKLY_FOCUS_HOURS_MEDALS,
	DEFAULT_YEARLY_FOCUS_HOURS_MEDALS,
} from '../utils/constants/medals.utils';

useTestApp();

const NEW_YORK = 'America/New_York';

type User = Awaited<ReturnType<typeof createUser>>;
type Medals = Record<string, { type: string; intervalsEarned: string[] }>;

const getMedals = async (
	kind: 'focus-records' | 'tasks',
	user: User,
	query: Record<string, unknown> = {}
): Promise<Medals> => {
	const { status, body } = await get(`/${kind}/medals`, user.token, { timezone: 'UTC', ...query });
	assert.strictEqual(status, 200, JSON.stringify(body));
	return body;
};

// Only the medals that were earned, as { name: periods }
const earned = (medals: Medals) =>
	Object.fromEntries(
		Object.entries(medals)
			.filter(([, { intervalsEarned }]) => intervalsEarned.length > 0)
			.map(([name, { intervalsEarned }]) => [name, intervalsEarned])
	);

// A session on one day that lasted this long. Its end doesn't matter, so it can be longer than a day.
const session = (user: User, start: string | Date, duration: number, fields = {}) =>
	makeFocusRecord(user._id, start, start, { duration, tasks: [{ duration } as object], ...fields });

const completeTasks = (user: User, completedTime: string, count: number, fields = {}) =>
	insertTasks(Array.from({ length: count }, () => makeTask(user._id, completedTime, fields)));

// The amount comes from the name people see ("Focus 1,500 Hours"), so a wrong amount in the app is noticed
const secondsIn = (name: string) => Number(name.match(/[\d,]+/)?.[0].replace(',', '')) * HOUR;

describe('GET /focus-records/medals', () => {
	test('gives a medal for each amount reached, with 5 minutes to spare', async () => {
		const user = await createUser();
		await insertFocusRecords([
			session(user, '2025-01-01T10:00:00Z', 55 * MINUTE - 1),
			session(user, '2025-01-02T10:00:00Z', 55 * MINUTE),
			session(user, '2025-01-03T10:00:00Z', 2 * HOUR + 54 * MINUTE),
			session(user, '2025-01-04T10:00:00Z', 9 * HOUR + 55 * MINUTE),
		]);

		const medals = await getMedals('focus-records', user, { interval: 'daily' });
		assert.deepStrictEqual(medals['Focus 1h'], {
			type: 'focus',
			intervalsEarned: ['January 4, 2025', 'January 3, 2025', 'January 2, 2025'],
		});
		assert.deepStrictEqual(medals['Focus 2h'].intervalsEarned, ['January 4, 2025', 'January 3, 2025']);
		for (const hours of [3, 4, 5, 6, 7, 8, 9, 10]) {
			assert.deepStrictEqual(medals[`Focus ${hours}h`].intervalsEarned, ['January 4, 2025'], `${hours}h`);
		}
		assert.strictEqual(Object.keys(medals).length, 10);
	});

	const DAY = 24 * HOUR * 1000;
	const everyMedal: [string, { name: string }[], (i: number) => Date][] = [
		['daily', DEFAULT_DAILY_FOCUS_HOURS_MEDALS, (i) => new Date(Date.UTC(2025, 0, 1, 12) + i * DAY)],
		['weekly', DEFAULT_WEEKLY_FOCUS_HOURS_MEDALS, (i) => new Date(Date.UTC(2025, 0, 1, 12) + i * 7 * DAY)],
		['monthly', DEFAULT_MONTHLY_FOCUS_HOURS_MEDALS, (i) => new Date(Date.UTC(2020, i, 10, 12))],
		['yearly', DEFAULT_YEARLY_FOCUS_HOURS_MEDALS, (i) => new Date(Date.UTC(1980 + i, 5, 1, 12))],
	];
	for (const [interval, medals, getDate] of everyMedal) {
		test(`every ${interval} medal is earned at its exact amount and not a second before`, async () => {
			const [exact, short] = [await createUser(), await createUser()];
			// One period for each medal, with just enough time for that medal
			await insertFocusRecords(
				medals.flatMap(({ name }, i) => [
					session(exact, getDate(i), secondsIn(name) - 5 * MINUTE),
					session(short, getDate(i), secondsIn(name) - 5 * MINUTE - 1),
				])
			);

			const exactMedals = await getMedals('focus-records', exact, { interval });
			const shortMedals = await getMedals('focus-records', short, { interval });
			// They go from most to least time, so the first is earned once, the second twice, and so on
			medals.forEach(({ name }, i) => {
				assert.strictEqual(exactMedals[name].intervalsEarned.length, i + 1, name);
				assert.strictEqual(shortMedals[name].intervalsEarned.length, i, name);
			});
		});
	}

	test('adds up the time of the whole week, month or year', async () => {
		const user = await createUser();
		await insertFocusRecords([
			session(user, '2024-12-30T10:00:00Z', 3 * HOUR), // Monday
			session(user, '2025-01-05T10:00:00Z', 2 * HOUR), // Sunday
			session(user, '2025-01-06T10:00:00Z', 3 * HOUR), // Monday
		]);
		const getPeriods = async (interval: string) => earned(await getMedals('focus-records', user, { interval }));

		const weekly = await getPeriods('weekly');
		assert.deepStrictEqual(weekly['Focus 5h'], ['Dec 30, 2024 - Jan 5, 2025']);
		assert.deepStrictEqual(weekly['Focus 1h'].sort(), ['Dec 30, 2024 - Jan 5, 2025', 'Jan 6, 2025 - Jan 12, 2025']);
		assert.deepStrictEqual(await getPeriods('monthly'), {
			'Focus 5h': ['January 2025'],
			'Focus 1h': ['January 2025', 'December 2024'],
		});
		assert.deepStrictEqual(await getPeriods('yearly'), {
			'Focus 5h': ['2025'],
			'Focus 1h': ['2025', '2024'],
		});
	});

	const newestFirst: [string, string[], object][] = [
		[
			'daily',
			['February 10, 2025', 'January 6, 2025', 'September 30, 2024', 'April 1, 2024', 'December 4, 2023'],
			{},
		],
		['monthly', ['February 2025', 'January 2025', 'September 2024', 'April 2024', 'December 2023'], {}],
		['yearly', ['2025', '2024', '2023'], {}],
		[
			'weekly',
			[
				'Feb 10, 2025 - Feb 16, 2025',
				'Jan 6, 2025 - Jan 12, 2025',
				'Sep 30, 2024 - Oct 6, 2024',
				'Apr 1, 2024 - Apr 7, 2024',
				'Dec 4, 2023 - Dec 10, 2023',
			],
			{ todo: 'Known bug: weeks come in a random order' },
		],
	];
	for (const [interval, expected, options] of newestFirst) {
		test(`lists the ${interval} periods from newest to oldest`, options, async () => {
			const user = await createUser();
			const days = ['2024-09-30', '2025-02-10', '2023-12-04', '2025-01-06', '2024-04-01'];
			await insertFocusRecords(days.map((day) => session(user, `${day}T10:00:00Z`, HOUR)));
			const medals = await getMedals('focus-records', user, { interval });
			assert.deepStrictEqual(medals['Focus 1h'].intervalsEarned, expected);
		});
	}

	test('splits a session that crosses midnight between the periods', async () => {
		const user = await createUser();
		// 1 hour on New Year's Eve and 2 hours on New Year's Day in New York
		await insertFocusRecords([
			makeFocusRecord(user._id, '2025-01-01T04:00:00Z', '2025-01-01T07:00:00Z', { crossesMidnight: true }),
		]);
		const getPeriods = async (interval: string) =>
			earned(await getMedals('focus-records', user, { interval, timezone: NEW_YORK }));

		assert.deepStrictEqual(await getPeriods('daily'), {
			'Focus 2h': ['January 1, 2025'],
			'Focus 1h': ['January 1, 2025', 'December 31, 2024'],
		});
		assert.deepStrictEqual(await getPeriods('monthly'), { 'Focus 1h': ['January 2025', 'December 2024'] });
		assert.deepStrictEqual(await getPeriods('yearly'), { 'Focus 1h': ['2025', '2024'] });
		assert.deepStrictEqual(await getPeriods('weekly'), { 'Focus 1h': ['Dec 30, 2024 - Jan 5, 2025'] });
	});

	test(
		'the week the clocks go back stays in one piece',
		{ todo: 'Known bug: the last hour of that Sunday gets its own week that starts on a Tuesday' },
		async () => {
			const user = await createUser();
			await insertFocusRecords([
				session(user, '2025-10-27T14:00:00Z', 4 * HOUR + 30 * MINUTE), // Monday
				session(user, '2025-11-03T04:15:00Z', 30 * MINUTE), // 11:15 PM on Sunday
			]);
			const medals = await getMedals('focus-records', user, { interval: 'weekly', timezone: NEW_YORK });
			assert.deepStrictEqual(medals['Focus 5h'].intervalsEarned, ['Oct 27, 2025 - Nov 2, 2025']);
		}
	);

	describe('filters', () => {
		test('only count the matching sessions, and only the matching tasks in them', async () => {
			const user = await createUser();
			await insertFocusRecords([
				makeFocusRecord(user._id, '2025-01-06T10:00:00Z', '2025-01-06T13:00:00Z', {
					tasks: [
						{ taskId: 'a', projectId: 'p1', end: '2025-01-06T11:00:00Z' },
						{ taskId: 'b', projectId: 'p2', start: '2025-01-06T11:00:00Z' },
					],
				}),
				session(user, '2025-01-08T10:00:00Z', 4 * HOUR, { source: 'FocusRecordTide', note: 'Piano' }),
			]);

			const cases: [Record<string, unknown>, string, string][] = [
				[{ 'projects-ticktick': 'p1' }, 'Focus 1h', 'January 6, 2025'],
				[{ 'task-id': 'b' }, 'Focus 2h', 'January 6, 2025'],
				[{ 'end-date': 'Jan 6, 2025' }, 'Focus 3h', 'January 6, 2025'],
				[{ 'start-date': 'Jan 7, 2025' }, 'Focus 4h', 'January 8, 2025'],
				[{ 'focus-apps': 'tide-ios-app' }, 'Focus 4h', 'January 8, 2025'],
				[{ search: 'piano' }, 'Focus 4h', 'January 8, 2025'],
			];
			for (const [query, best, period] of cases) {
				const medals = earned(await getMedals('focus-records', user, query));
				assert.strictEqual(Object.keys(medals)[0], best, JSON.stringify(query));
				assert.deepStrictEqual(medals['Focus 1h'], [period], JSON.stringify(query));
			}
		});

		test('by the same dates in every year', async () => {
			const user = await createUser();
			await insertFocusRecords(
				['2022-12-05', '2024-12-05', '2024-11-05'].map((day) => session(user, `${day}T10:00:00Z`, HOUR))
			);
			const query = { 'start-date': 'Dec 1, 2024', 'end-date': 'Dec 31, 2024', 'year-agnostic': true };
			assert.deepStrictEqual(earned(await getMedals('focus-records', user, query)), {
				'Focus 1h': ['December 5, 2024', 'December 5, 2022'],
			});
		});

		test(
			'by date leave out the part of a session on other days',
			{ todo: 'Known bug: a day outside of the dates can earn a medal when a session crosses midnight' },
			async () => {
				const user = await createUser();
				await insertFocusRecords([
					makeFocusRecord(user._id, '2025-01-01T23:00:00Z', '2025-01-02T02:00:00Z', {
						crossesMidnight: true,
					}),
				]);
				const query = { 'start-date': 'Jan 1, 2025', 'end-date': 'Jan 1, 2025' };
				assert.deepStrictEqual(earned(await getMedals('focus-records', user, query)), {
					'Focus 1h': ['January 1, 2025'],
				});
			}
		);
	});
});

describe('GET /tasks/medals', () => {
	// Just enough tasks in one period, and one too few in another
	const cases: [string, string, number, [string, string], [string, string]][] = [
		['daily', 'Complete 5 Tasks', 5, ['2025-01-06', 'January 6, 2025'], ['2025-01-07', 'January 7, 2025']],
		[
			'weekly',
			'Complete 10 Tasks',
			10,
			['2025-01-12', 'Jan 6, 2025 - Jan 12, 2025'],
			['2025-01-13', 'Jan 13, 2025 - Jan 19, 2025'],
		],
		['monthly', 'Complete 100 Tasks', 100, ['2025-01-31', 'January 2025'], ['2025-02-01', 'February 2025']],
		['yearly', 'Complete 200 Tasks', 200, ['2024-12-31', '2024'], ['2025-01-01', '2025']],
	];
	for (const [interval, name, count, [enoughDay, enoughLabel], [shortDay, shortLabel]] of cases) {
		test(`the ${interval} medal for ${count} tasks takes exactly ${count}`, async () => {
			const user = await createUser();
			await completeTasks(user, `${enoughDay}T10:00:00Z`, count);
			await completeTasks(user, `${shortDay}T10:00:00Z`, count - 1);

			const medals = await getMedals('tasks', user, { interval });
			assert.deepStrictEqual(medals[name], { type: 'tasks', intervalsEarned: [enoughLabel] });
			assert.deepStrictEqual(medals['Complete 1 Task'].intervalsEarned.sort(), [shortLabel, enoughLabel].sort());
		});
	}

	test('uses the day in the time zone', async () => {
		const user = await createUser();
		await completeTasks(user, '2025-01-06T03:00:00Z', 1);
		assert.deepStrictEqual(earned(await getMedals('tasks', user, { timezone: NEW_YORK })), {
			'Complete 1 Task': ['January 5, 2025'],
		});
	});

	test('only counts the tasks that match the filters', async () => {
		const user = await createUser();
		await completeTasks(user, '2025-01-06T10:00:00Z', 4, { projectId: 'p1' });
		await completeTasks(user, '2025-01-06T10:00:00Z', 1, { projectId: 'p2', title: 'Piano' });
		await completeTasks(user, '2024-01-06T10:00:00Z', 5, { source: 'TaskTodoist' });

		const cases: [Record<string, unknown>, Record<string, string[]>][] = [
			[{ 'projects-ticktick': 'p1' }, { 'Complete 1 Task': ['January 6, 2025'] }],
			[{ search: 'piano' }, { 'Complete 1 Task': ['January 6, 2025'] }],
			[
				{ 'to-do-list-apps': 'Todoist' },
				{ 'Complete 5 Tasks': ['January 6, 2024'], 'Complete 1 Task': ['January 6, 2024'] },
			],
			[
				{ 'start-date': 'Jan 6, 2025', 'end-date': 'Jan 6, 2025' },
				{ 'Complete 5 Tasks': ['January 6, 2025'], 'Complete 1 Task': ['January 6, 2025'] },
			],
		];
		for (const [query, expected] of cases) {
			assert.deepStrictEqual(earned(await getMedals('tasks', user, query)), expected, JSON.stringify(query));
		}
	});
});

describe('both medal routes', () => {
	const kinds = ['focus-records', 'tasks'] as const;

	test('are daily unless asked, and reject an unknown interval', async () => {
		const user = await createUser();
		for (const kind of kinds) {
			assert.deepStrictEqual(await getMedals(kind, user), await getMedals(kind, user, { interval: 'daily' }));
			for (const interval of ['hourly', 'day', 'Daily']) {
				assert.strictEqual((await get(`/${kind}/medals`, user.token, { interval })).status, 400, interval);
			}
		}
	});

	test('list every medal as not earned for a new user', async () => {
		const user = await createUser();
		for (const kind of kinds) {
			for (const interval of ['daily', 'weekly', 'monthly', 'yearly']) {
				const medals = await getMedals(kind, user, { interval });
				assert.ok(Object.keys(medals).length >= 10);
				assert.deepStrictEqual(earned(medals), {});
			}
		}
	});

	test('require a login', async () => {
		for (const kind of kinds) {
			assert.strictEqual((await get(`/${kind}/medals`)).status, 401);
		}
	});

	test('never count another user’s sessions or tasks', async () => {
		const [user, other] = [await createUser(), await createUser()];
		const add = async (owner: User) => {
			await insertFocusRecords([session(owner, '2025-01-06T10:00:00Z', HOUR, { id: 'same' })]);
			await insertTasks([makeTask(owner._id, '2025-01-06T10:00:00Z', { id: 'same' })]);
			await completeTasks(owner, '2025-01-06T10:00:00Z', 3);
		};
		await add(user);
		await add(other);

		assert.deepStrictEqual(earned(await getMedals('focus-records', user)), { 'Focus 1h': ['January 6, 2025'] });
		// 4 of their own; 8 together would be enough for the next medal
		assert.deepStrictEqual(earned(await getMedals('tasks', user)), { 'Complete 1 Task': ['January 6, 2025'] });
	});
});
