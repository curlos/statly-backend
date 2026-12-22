import { describe, test } from 'node:test';
import assert from 'node:assert';
import { Types } from 'mongoose';
import { createUser, HOUR, insertFocusRecords, makeFocusRecord, MINUTE } from '../test-utils/factories';
import { get, useTestApp } from '../test-utils/testApp';

useTestApp();

const NEW_YORK = 'America/New_York';

type Record_ = ReturnType<typeof makeFocusRecord>;

// Saves the records for a user and the same ones, ids included, for someone else, who would show up as duplicates.
const seed = async (makeRecords: (userId: Types.ObjectId) => Record_[]) => {
	const [user, other] = [await createUser(), await createUser()];
	const records = makeRecords(user._id);
	const copies = records.map((record) => ({ ...record, _id: new Types.ObjectId(), userId: other._id }));
	await insertFocusRecords([...copies, ...records]);

	// The records found, oldest first, along with the totals
	return async (query: Record<string, unknown>) => {
		const { status, body } = await get('/focus-records', user.token, { 'sort-by': 'Oldest', ...query });
		assert.strictEqual(status, 200, JSON.stringify(body));
		const ids: string[] = body.data.map(({ id }: Record_) => id);
		assert.strictEqual(body.total, ids.length);
		return { ids, body };
	};
};

describe('filtering focus records', () => {
	const makeRecords = (userId: Types.ObjectId) => [
		makeFocusRecord(userId, '2026-03-10T10:00:00Z', '2026-03-10T11:00:00Z', {
			id: 'read',
			note: 'Loved the ending',
			emotions: [{ emotion: 'joy', score: 0.9 }],
			tasks: [{ taskId: 'book', title: 'Finish novel', projectId: 'reading', projectName: 'Library' }],
		}),
		makeFocusRecord(userId, '2026-03-10T12:00:00Z', '2026-03-10T13:00:00Z', {
			id: 'mixed',
			trackingMode: 'stopwatch',
			emotions: [
				{ emotion: 'anger', score: 0.6 },
				{ emotion: 'joy', score: 0.4 },
			],
			tasks: [
				{
					taskId: 'api',
					title: 'Build API',
					projectId: 'work',
					projectName: 'Job',
					ancestorIds: ['api', 'backend', 'app'],
					end: '2026-03-10T12:40:00Z',
				},
				{
					taskId: 'book',
					title: 'Finish novel',
					projectId: 'reading',
					projectName: 'Library',
					start: '2026-03-10T12:40:00Z',
				},
			],
		}),
		makeFocusRecord(userId, '2026-03-10T14:00:00Z', '2026-03-10T15:00:00Z', {
			id: 'app',
			note: undefined,
			emotions: undefined,
			tasks: [{ taskId: 'app', title: 'Plan app', projectId: 'work', projectName: 'Job' }],
		}),
		makeFocusRecord(userId, '2026-03-10T23:30:00Z', '2026-03-11T00:30:00Z', {
			id: 'chores',
			source: 'FocusRecordSession',
			crossesMidnight: true,
			note: 'Swept the floor',
			tasks: [{ taskId: 'sweep', title: 'Sweep', projectId: 'home', projectName: 'House' }],
		}),
	];

	const cases: [string, Record<string, string>, string[]][] = [
		['no filters', {}, ['read', 'mixed', 'app', 'chores']],
		['a project', { 'projects-ticktick': 'work' }, ['mixed', 'app']],
		[
			'several projects and a category',
			{ 'projects-ticktick': 'work', categories: 'home' },
			['mixed', 'app', 'chores'],
		],
		['a project without records', { 'projects-ticktick': 'nope' }, []],
		['a task', { 'task-id': 'app' }, ['app']],
		[
			'a task and its subtasks at any depth',
			{ 'task-id': 'app', 'task-id-include-focus-records-from-subtasks': 'true' },
			['mixed', 'app'],
		],
		['one focus app', { 'focus-apps': 'session-app' }, ['chores']],
		['several focus apps', { 'focus-apps': 'session-app,TickTick' }, ['read', 'mixed', 'app', 'chores']],
		['a focus app without records', { 'focus-apps': 'forest-app' }, []],
		['an emotion', { emotions: 'joy' }, ['read', 'mixed']],
		['any of several emotions', { emotions: 'anger,sadness' }, ['mixed']],
		['no emotions', { emotions: 'none' }, ['app', 'chores']],
		['no emotions or a certain one', { emotions: 'none,anger' }, ['mixed', 'app', 'chores']],
		['with notes', { general: 'with-notes' }, ['read', 'chores']],
		['without notes', { general: 'without-notes' }, ['mixed', 'app']],
		['pomodoros', { general: 'pomodoro-mode' }, ['read', 'app', 'chores']],
		['stopwatches', { general: 'stopwatch-mode' }, ['mixed']],
		['pomodoros and stopwatches', { general: 'pomodoro-mode,stopwatch-mode' }, ['read', 'mixed', 'app', 'chores']],
		['sessions crossing midnight', { general: 'crosses-midnight' }, ['chores']],
		[
			'several filters at once',
			{ 'projects-ticktick': 'reading', emotions: 'joy', general: 'with-notes' },
			['read'],
		],
		[
			'emotions and notes that are both either/or',
			{ emotions: 'none,anger', general: 'without-notes' },
			['mixed', 'app'],
		],
	];
	for (const [name, query, expected] of cases) {
		test(name, async () => {
			const list = await seed(makeRecords);
			assert.deepStrictEqual((await list(query)).ids, expected);
		});
	}

	test('a project filter only shows and counts the time of its tasks', async () => {
		const list = await seed(makeRecords);
		const { body } = await list({ 'projects-ticktick': 'work' });
		const mixed = body.data[0];
		assert.deepStrictEqual(
			mixed.tasks.map(({ taskId }: { taskId: string }) => taskId),
			['api']
		);
		assert.strictEqual(mixed.duration, 40 * MINUTE);
		// Both whole sessions are 2 hours, but only 40 + 60 minutes went to the project
		assert.strictEqual(body.totalDuration, 2 * HOUR);
		assert.strictEqual(body.onlyTasksTotalDuration, 100 * MINUTE);
	});

	test('a task filter only shows and counts the time of that task', async () => {
		const list = await seed(makeRecords);
		const { body } = await list({ 'task-id': 'book' });
		assert.deepStrictEqual(
			body.data.map(({ id, duration }: Record_) => [id, duration]),
			[
				['read', HOUR],
				['mixed', 20 * MINUTE],
			]
		);
		assert.strictEqual(body.onlyTasksTotalDuration, 80 * MINUTE);
	});

	test(
		'a session is left out when no single task fits both the task and project filters',
		{
			todo: 'Known bug: it is listed with no tasks and 0 time when different tasks fit each filter',
		},
		async () => {
			const list = await seed(makeRecords);
			assert.deepStrictEqual((await list({ 'task-id': 'api', 'projects-ticktick': 'reading' })).ids, []);
		}
	);

	test('each focus app only finds its own records', async () => {
		const apps = {
			TickTick: 'FocusRecordTickTick',
			'session-app': 'FocusRecordSession',
			'be-focused-app': 'FocusRecordBeFocused',
			'forest-app': 'FocusRecordForest',
			'tide-ios-app': 'FocusRecordTide',
		};
		const list = await seed((userId) =>
			Object.values(apps).map((source) =>
				makeFocusRecord(userId, '2026-03-10T10:00:00Z', '2026-03-10T11:00:00Z', { id: source, source })
			)
		);
		for (const [app, source] of Object.entries(apps)) {
			assert.deepStrictEqual((await list({ 'focus-apps': app })).ids, [source]);
		}
	});

	const searches: [string, Record<string, string>, string[]][] = [
		['a note', { search: 'loved' }, ['read']],
		['a task title', { search: 'plan' }, ['app']],
		['a project name', { search: 'house' }, ['chores']],
		['any term, wherever it is', { search: 'loved, job' }, ['read', 'mixed', 'app']],
		['every term, across different fields', { search: 'floor, house', 'search-match-all': 'true' }, ['chores']],
		['every term, with one missing', { search: 'floor, library', 'search-match-all': 'true' }, []],
		['whole words', { search: 'end', 'search-whole-word': 'true' }, []],
		['part of a word', { search: 'end' }, ['read']],
		['the exact case', { search: 'job', 'search-case-sensitive': 'true' }, []],
		['a regex', { search: '^(sweep|plan app)$', 'search-regex': 'true' }, ['app', 'chores']],
		['a broken regex as plain text', { search: '(loved', 'search-regex': 'true' }, []],
		['along with another filter', { search: 'novel', 'projects-ticktick': 'work' }, ['mixed']],
	];
	for (const [name, query, expected] of searches) {
		test(`searching ${name}`, async () => {
			const list = await seed(makeRecords);
			assert.deepStrictEqual((await list(query)).ids, expected);
		});
	}

	const withNote = (note: string) =>
		seed((userId) => [
			makeFocusRecord(userId, '2026-03-10T10:00:00Z', '2026-03-10T11:00:00Z', { id: 'one', note }),
		]);

	test(
		'whole word finds a word that ends in a symbol',
		{
			todo: 'Known bug: whole word never finds terms like "C++"',
		},
		async () => {
			const list = await withNote('Learned C++ today');
			assert.deepStrictEqual((await list({ search: 'C++', 'search-whole-word': 'true' })).ids, ['one']);
		}
	);

	test(
		'whole word finds a word that ends in an accent',
		{
			todo: 'Known bug: whole word treats accented letters as the end of a word',
		},
		async () => {
			const list = await withNote('Went to the café today');
			assert.deepStrictEqual((await list({ search: 'café', 'search-whole-word': 'true' })).ids, ['one']);
		}
	);

	test(
		'a regex that only JavaScript understands doesn’t fail the page',
		{
			todo: 'Known bug: it is checked as a JavaScript regex, then MongoDB refuses it and the request fails',
		},
		async () => {
			const list = await withNote('A note');
			assert.deepStrictEqual((await list({ search: '\\u0041 note', 'search-regex': 'true' })).ids, ['one']);
		}
	);
});

describe('filtering focus records by date', () => {
	// New York is 4 hours behind UTC here, so its days start at 04:00 UTC
	const makeRecords = (userId: Types.ObjectId) => [
		makeFocusRecord(userId, '2026-03-10T03:00:00Z', '2026-03-10T03:30:00Z', { id: 'Mar 9, 11 PM' }),
		makeFocusRecord(userId, '2026-03-10T04:00:00Z', '2026-03-10T05:00:00Z', { id: 'Mar 10, midnight' }),
		makeFocusRecord(userId, '2026-03-12T03:00:00Z', '2026-03-12T04:00:00Z', { id: 'Mar 11, 11 PM' }),
		makeFocusRecord(userId, '2026-03-12T04:00:00Z', '2026-03-12T05:00:00Z', { id: 'Mar 12, midnight' }),
	];
	const all = ['Mar 9, 11 PM', 'Mar 10, midnight', 'Mar 11, 11 PM', 'Mar 12, midnight'];
	const [start, end] = ['March 10, 2026', 'March 11, 2026'];

	const cases: [string, Record<string, string>, string[]][] = [
		['both ends are included', { 'start-date': start, 'end-date': end }, [all[1], all[2]]],
		['days follow the time zone', { 'start-date': start, 'end-date': end, timezone: 'UTC' }, [all[0], all[1]]],
		['only a start date', { 'start-date': start }, all.slice(1)],
		['only an end date', { 'end-date': end }, all.slice(0, 3)],
		['an interval', { 'interval-start-date': start, 'interval-end-date': end }, [all[1], all[2]]],
		['only an interval start', { 'interval-start-date': 'March 12, 2026' }, [all[3]]],
		['only an interval end', { 'interval-end-date': 'March 9, 2026' }, [all[0]]],
		['a range and an interval both apply', { 'start-date': start, 'interval-end-date': start }, [all[1]]],
		['a range and an interval that don’t overlap', { 'start-date': end, 'interval-end-date': start }, []],
	];
	for (const [name, query, expected] of cases) {
		test(name, async () => {
			const list = await seed(makeRecords);
			assert.deepStrictEqual((await list({ timezone: NEW_YORK, ...query })).ids, expected);
		});
	}

	test('days with a clock change end at their own midnight', async () => {
		const list = await seed((userId) => [
			makeFocusRecord(userId, '2026-03-09T03:30:00Z', '2026-03-09T03:50:00Z', { id: 'Mar 8, 11:30 PM' }),
			makeFocusRecord(userId, '2026-03-09T04:10:00Z', '2026-03-09T04:30:00Z', { id: 'Mar 9, 12:10 AM' }),
			makeFocusRecord(userId, '2026-11-02T04:30:00Z', '2026-11-02T04:50:00Z', { id: 'Nov 1, 11:30 PM' }),
			makeFocusRecord(userId, '2026-11-02T05:10:00Z', '2026-11-02T05:30:00Z', { id: 'Nov 2, 12:10 AM' }),
		]);
		const day = async (date: string) =>
			(await list({ 'start-date': date, 'end-date': date, timezone: NEW_YORK })).ids;
		assert.deepStrictEqual(await day('March 8, 2026'), ['Mar 8, 11:30 PM']);
		assert.deepStrictEqual(await day('November 1, 2026'), ['Nov 1, 11:30 PM']);
	});
});

describe('a session crossing midnight only counts the part inside the range', () => {
	// 11 PM on Mar 10 to 2 AM on Mar 11 in New York, switching tasks at 12:30 AM
	const makeRecords = (userId: Types.ObjectId) => [
		makeFocusRecord(userId, '2026-03-11T03:00:00Z', '2026-03-11T06:00:00Z', {
			id: 'night',
			crossesMidnight: true,
			tasks: [
				{ taskId: 'first', end: '2026-03-11T04:30:00Z' },
				{ taskId: 'second', start: '2026-03-11T04:30:00Z' },
			],
		}),
	];
	const [mar10, mar11] = ['March 10, 2026', 'March 11, 2026'];

	const cases: [string, Record<string, string>, number, number[]][] = [
		['no range', {}, 180, [90, 90]],
		['the day it started', { 'start-date': mar10, 'end-date': mar10 }, 60, [60, 0]],
		['the day it ended', { 'start-date': mar11, 'end-date': mar11 }, 120, [30, 90]],
		['both days', { 'start-date': mar10, 'end-date': mar11 }, 180, [90, 90]],
		['only an end date', { 'end-date': mar10 }, 60, [60, 0]],
		['only a start date', { 'start-date': mar11 }, 120, [30, 90]],
		[
			'an interval inside the range',
			{ 'start-date': mar10, 'end-date': mar11, 'interval-start-date': mar11, 'interval-end-date': mar11 },
			120,
			[30, 90],
		],
		['one of its tasks', { 'start-date': mar11, 'end-date': mar11, 'task-id': 'first' }, 30, [30]],
	];
	for (const [name, query, minutes, taskMinutes] of cases) {
		test(name, async () => {
			const list = await seed(makeRecords);
			const { body } = await list({ timezone: NEW_YORK, ...query });
			assert.strictEqual(body.total, 1);
			assert.strictEqual(body.data[0].duration, minutes * MINUTE);
			assert.strictEqual(body.onlyTasksTotalDuration, minutes * MINUTE);
			assert.deepStrictEqual(
				body.data[0].tasks.map(({ duration }: { duration: number }) => duration / MINUTE),
				taskMinutes
			);
		});
	}

	test(
		'a range inside a wider interval',
		{
			todo: 'Known bug: only the interval cuts the session, so time outside the sidebar’s dates is counted',
		},
		async () => {
			const list = await seed(makeRecords);
			const { body } = await list({
				timezone: NEW_YORK,
				'start-date': mar10,
				'end-date': mar10,
				'interval-start-date': 'March 1, 2026',
				'interval-end-date': 'March 31, 2026',
			});
			assert.strictEqual(body.totalDuration, HOUR);
		}
	);

	test(
		'a session without tasks',
		{
			todo: 'Known bug: it counts as 0 time as soon as there is a date range',
		},
		async () => {
			const list = await seed((userId) => [
				makeFocusRecord(userId, '2026-03-10T23:00:00Z', '2026-03-11T01:00:00Z', {
					crossesMidnight: true,
					tasks: [],
				}),
			]);
			const { body } = await list({ 'start-date': mar10, 'end-date': mar10 });
			assert.strictEqual(body.totalDuration, HOUR);
		}
	);

	test(
		'a session that started before the range and ended after it',
		{
			todo: 'Known bug: a session running through a whole day is missing from that day',
		},
		async () => {
			const list = await seed((userId) => [
				makeFocusRecord(userId, '2026-03-09T23:00:00Z', '2026-03-11T01:00:00Z', { crossesMidnight: true }),
			]);
			const { body } = await list({ 'start-date': mar10, 'end-date': mar10 });
			assert.strictEqual(body.totalDuration, 24 * HOUR);
		}
	);
});

describe('filtering by days of any year', () => {
	const hourAt = (userId: Types.ObjectId, start: string) =>
		makeFocusRecord(userId, start, new Date(new Date(start).getTime() + HOUR * 1000), { id: start.slice(0, 10) });
	const makeRecords = (userId: Types.ObjectId) =>
		[
			'2022-06-30T10:00:00Z',
			'2023-12-25T10:00:00Z',
			'2024-01-05T10:00:00Z',
			'2024-06-01T10:00:00Z',
			'2025-12-24T10:00:00Z',
			'2026-01-06T10:00:00Z',
		].map((start) => hourAt(userId, start));

	const cases: [string, string | undefined, string | undefined, string[]][] = [
		['a range inside a year', 'June 1, 2026', 'June 30, 2026', ['2022-06-30', '2024-06-01']],
		['a range over the new year', 'December 25, 2025', 'January 5, 2026', ['2023-12-25', '2024-01-05']],
		['only a start date', 'December 25, 2025', undefined, ['2023-12-25']],
		['only an end date', undefined, 'January 5, 2026', ['2024-01-05']],
	];
	for (const [name, start, end, expected] of cases) {
		test(name, async () => {
			const list = await seed(makeRecords);
			const query = { 'start-date': start, 'end-date': end, 'year-agnostic': 'true' };
			assert.deepStrictEqual((await list(query)).ids, expected);
		});
	}

	test('days follow the time zone', async () => {
		// 10 PM on Jun 30 in New York
		const list = await seed((userId) => [hourAt(userId, '2024-07-01T02:00:00Z')]);
		const june = { 'start-date': 'June 1, 2026', 'end-date': 'June 30, 2026', 'year-agnostic': 'true' };
		assert.strictEqual((await list({ ...june, timezone: NEW_YORK })).body.total, 1);
		assert.strictEqual((await list({ ...june, timezone: 'UTC' })).body.total, 0);
	});

	interface Crossing {
		name: string;
		range: [string, string];
		session: [string, string];
		hours: number;
		timezone?: string;
		todo?: string;
	}
	const wrongYear = 'Known bug: the range is put in the wrong year, so the session counts as 0 time';
	const crossings: Crossing[] = [
		{
			name: 'leaving the range',
			range: ['June 1, 2026', 'June 30, 2026'],
			session: ['2022-06-30T23:00:00Z', '2022-07-01T01:00:00Z'],
			hours: 1,
		},
		{
			name: 'entering the range',
			range: ['June 1, 2026', 'June 30, 2026'],
			session: ['2022-05-31T23:00:00Z', '2022-06-01T01:00:00Z'],
			hours: 1,
		},
		{
			name: 'entering January from the year before',
			range: ['January 1, 2026', 'January 31, 2026'],
			session: ['2022-12-31T23:00:00Z', '2023-01-01T01:00:00Z'],
			hours: 1,
		},
		{
			name: 'on New Year’s Eve, in a range over the new year',
			range: ['December 25, 2025', 'January 5, 2026'],
			session: ['2022-12-31T23:00:00Z', '2023-01-01T01:00:00Z'],
			hours: 2,
		},
		{
			name: 'in a later month than the range starts in',
			range: ['March 1, 2026', 'May 31, 2026'],
			session: ['2022-04-05T23:00:00Z', '2022-04-06T01:00:00Z'],
			hours: 2,
			todo: wrongYear,
		},
		{
			name: 'in January, in a range over the new year',
			range: ['December 25, 2025', 'January 5, 2026'],
			session: ['2023-01-02T23:00:00Z', '2023-01-03T01:00:00Z'],
			hours: 2,
			todo: wrongYear,
		},
		{
			name: 'in a time zone ahead of UTC',
			range: ['January 10, 2026', 'January 12, 2026'],
			// 11 PM on Jan 12 to 1 AM on Jan 13 in Tokyo
			session: ['2023-01-12T14:00:00Z', '2023-01-12T16:00:00Z'],
			hours: 1,
			timezone: 'Asia/Tokyo',
			todo: 'Known bug: the range is a day early in time zones ahead of UTC',
		},
	];
	for (const { name, range, session, hours, timezone = 'UTC', todo } of crossings) {
		test(`a session crossing midnight ${name}`, { todo }, async () => {
			const list = await seed((userId) => [
				makeFocusRecord(userId, session[0], session[1], { crossesMidnight: true }),
			]);
			const { body } = await list({
				'start-date': range[0],
				'end-date': range[1],
				'year-agnostic': 'true',
				timezone,
			});
			assert.strictEqual(body.total, 1);
			// The range ends at 23:59:59, so the last second of its last day may be missing
			assert.ok(Math.abs(body.totalDuration - hours * HOUR) <= 1, `counted ${body.totalDuration} seconds`);
		});
	}
});
