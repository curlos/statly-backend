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

useTestApp();

const NEW_YORK = 'America/New_York';
const AUCKLAND = 'Pacific/Auckland';
const GROUP_BYS = ['day', 'week', 'month', 'year', 'project', 'task', 'emotion', 'hour', 'timeline', 'record'];

type User = Awaited<ReturnType<typeof createUser>>;

const getStats = async (user: User, groupBy: string, query: Record<string, unknown> = {}) => {
	const { status, body } = await get('/stats/focus', user.token, { 'group-by': groupBy, timezone: 'UTC', ...query });
	assert.strictEqual(status, 200, JSON.stringify(body));
	return body;
};

// Only the hours with focus time, as { hour: seconds }
const getFocusedHours = async (user: User, query: Record<string, unknown> = {}) => {
	const { byHour } = await getStats(user, 'hour', query);
	return Object.fromEntries(
		byHour
			.filter(({ duration }: { duration: number }) => duration !== 0)
			.map(({ hour, duration }: { hour: number; duration: number }) => [hour, duration])
	);
};

const seed = (user: User, ...records: [string, string, Parameters<typeof makeFocusRecord>[3]?][]) =>
	insertFocusRecords(records.map(([start, end, fields]) => makeFocusRecord(user._id, start, end, fields)));

const crossesMidnight = true;

describe('GET /stats/focus', () => {
	describe('by day, week, month and year', () => {
		test('adds up the time and counts the sessions of each period, oldest first', async () => {
			const user = await createUser();
			await seed(
				user,
				['2025-01-06T10:00:00Z', '2025-01-06T14:00:00Z'], // Monday
				['2025-01-06T20:00:00Z', '2025-01-06T20:30:00Z'],
				['2025-01-05T10:00:00Z', '2025-01-05T13:00:00Z'], // Sunday
				['2024-12-31T10:00:00Z', '2024-12-31T12:00:00Z'],
				['2024-12-30T10:00:00Z', '2024-12-30T11:00:00Z'] // Monday
			);

			const day = await getStats(user, 'day');
			assert.deepStrictEqual(day.byDay, [
				{ date: '2024-12-30', duration: HOUR, count: 1 },
				{ date: '2024-12-31', duration: 2 * HOUR, count: 1 },
				{ date: '2025-01-05', duration: 3 * HOUR, count: 1 },
				{ date: '2025-01-06', duration: 4.5 * HOUR, count: 2 },
			]);
			const week = await getStats(user, 'week');
			assert.deepStrictEqual(week.byWeek, [
				{ date: 'December 30, 2024', duration: 6 * HOUR, count: 3 },
				{ date: 'January 06, 2025', duration: 4.5 * HOUR, count: 2 },
			]);
			const month = await getStats(user, 'month');
			assert.deepStrictEqual(month.byMonth, [
				{ date: 'December 2024', duration: 3 * HOUR, count: 2 },
				{ date: 'January 2025', duration: 7.5 * HOUR, count: 3 },
			]);
			const year = await getStats(user, 'year');
			assert.deepStrictEqual(year.byYear, [
				{ date: '2024', duration: 3 * HOUR, count: 2 },
				{ date: '2025', duration: 7.5 * HOUR, count: 3 },
			]);

			const summary = { totalDuration: 10.5 * HOUR, totalRecords: 5, dateRange: { start: null, end: null } };
			for (const result of [day, week, month, year]) {
				assert.deepStrictEqual(result.summary, summary);
			}
		});

		test('uses the calendar of the time zone', async () => {
			const user = await createUser();
			// 10 PM on Sunday Dec 31, 2023 in New York, but Monday Jan 1, 2024 in UTC
			await seed(user, ['2024-01-01T03:00:00Z', '2024-01-01T04:00:00Z']);
			const dates = async (timezone: string) => [
				(await getStats(user, 'day', { timezone })).byDay[0].date,
				(await getStats(user, 'week', { timezone })).byWeek[0].date,
				(await getStats(user, 'month', { timezone })).byMonth[0].date,
				(await getStats(user, 'year', { timezone })).byYear[0].date,
			];

			assert.deepStrictEqual(await dates('UTC'), ['2024-01-01', 'January 01, 2024', 'January 2024', '2024']);
			assert.deepStrictEqual(await dates(NEW_YORK), ['2023-12-31', 'December 25, 2023', 'December 2023', '2023']);
		});

		test('counts a session with several tasks once', async () => {
			const user = await createUser();
			await seed(user, [
				'2025-01-06T10:00:00Z',
				'2025-01-06T12:00:00Z',
				{
					tasks: [
						{ taskId: 'a', end: '2025-01-06T10:30:00Z' },
						{ taskId: 'b', start: '2025-01-06T11:00:00Z' },
					],
				},
			]);

			// 30 minutes on one task and 1 hour on the other; the 30 minutes in between had no task
			const { summary, byDay } = await getStats(user, 'day');
			assert.deepStrictEqual(byDay, [{ date: '2025-01-06', duration: 90 * MINUTE, count: 1 }]);
			assert.strictEqual(summary.totalDuration, 90 * MINUTE);
			assert.strictEqual(summary.totalRecords, 1);
		});
	});

	describe('sessions that cross midnight', () => {
		test('are split between both days, months and years', async () => {
			const user = await createUser();
			// 11 PM on Dec 31 to 12:30 AM on Jan 1 in New York
			await seed(user, ['2025-01-01T04:00:00Z', '2025-01-01T05:30:00Z', { crossesMidnight }]);
			const query = { timezone: NEW_YORK };

			const { summary, byDay } = await getStats(user, 'day', query);
			assert.deepStrictEqual(byDay, [
				{ date: '2024-12-31', duration: HOUR, count: 1 },
				{ date: '2025-01-01', duration: 30 * MINUTE, count: 1 },
			]);
			assert.strictEqual(summary.totalDuration, 90 * MINUTE);
			assert.strictEqual(summary.totalRecords, 1);
			assert.deepStrictEqual((await getStats(user, 'month', query)).byMonth, [
				{ date: 'December 2024', duration: HOUR, count: 1 },
				{ date: 'January 2025', duration: 30 * MINUTE, count: 1 },
			]);
			assert.deepStrictEqual((await getStats(user, 'year', query)).byYear, [
				{ date: '2024', duration: HOUR, count: 1 },
				{ date: '2025', duration: 30 * MINUTE, count: 1 },
			]);
			// Tuesday and Wednesday of the same week
			assert.deepStrictEqual((await getStats(user, 'week', query)).byWeek, [
				{ date: 'December 30, 2024', duration: 90 * MINUTE, count: 1 },
			]);
		});

		test('are split between two weeks from Sunday to Monday', async () => {
			const user = await createUser();
			await seed(user, ['2025-01-05T22:00:00Z', '2025-01-06T00:15:00Z', { crossesMidnight }]);

			assert.deepStrictEqual((await getStats(user, 'week')).byWeek, [
				{ date: 'December 30, 2024', duration: 2 * HOUR, count: 1 },
				{ date: 'January 06, 2025', duration: 15 * MINUTE, count: 1 },
			]);
		});

		test('give a whole day to a day in the middle', async () => {
			const user = await createUser();
			await seed(user, ['2025-01-01T23:00:00Z', '2025-01-03T02:00:00Z', { crossesMidnight }]);

			assert.deepStrictEqual((await getStats(user, 'day')).byDay, [
				{ date: '2025-01-01', duration: HOUR, count: 1 },
				{ date: '2025-01-02', duration: 24 * HOUR, count: 1 },
				{ date: '2025-01-03', duration: 2 * HOUR, count: 1 },
			]);
		});

		test('credit each task to the day it was worked on', async () => {
			const user = await createUser();
			await seed(user, [
				'2025-01-01T23:00:00Z',
				'2025-01-02T01:00:00Z',
				{
					crossesMidnight,
					tasks: [
						{ taskId: 'a', projectId: 'before', end: '2025-01-01T23:20:00Z' },
						{ taskId: 'b', projectId: 'both', start: '2025-01-01T23:50:00Z', end: '2025-01-02T00:05:00Z' },
						{ taskId: 'c', projectId: 'after', start: '2025-01-02T00:20:00Z' },
					],
				},
			]);
			const minutesPerDay = async (query = {}) =>
				(await getStats(user, 'day', query)).byDay.map((d: { duration: number }) => d.duration / MINUTE);

			// 20 + 10 before midnight, 5 + 40 after
			assert.deepStrictEqual(await minutesPerDay(), [30, 45]);
			assert.deepStrictEqual(await minutesPerDay({ 'projects-ticktick': 'both' }), [10, 5]);
			assert.deepStrictEqual(await minutesPerDay({ 'projects-ticktick': 'after' }), [0, 40]);
		});

		test('only count the part inside the chosen dates, whatever the grouping', async () => {
			const user = await createUser();
			// 1 hour on Jan 1 and 20 minutes on Jan 2
			await seed(user, [
				'2025-01-01T23:00:00Z',
				'2025-01-02T00:20:00Z',
				{ crossesMidnight, emotions: [{ emotion: 'joy', score: 1 }] },
			]);
			const keys = { day: 'byDay', week: 'byWeek', month: 'byMonth', year: 'byYear', record: 'byRecord' };
			const otherKeys = { project: 'byProject', task: 'byTask', emotion: 'byEmotion' };

			for (const [day, seconds] of [
				['January 1, 2025', HOUR],
				['January 2, 2025', 20 * MINUTE],
			] as const) {
				for (const dates of [
					{ 'start-date': day, 'end-date': day },
					{ 'interval-start-date': day, 'interval-end-date': day },
				]) {
					for (const [groupBy, key] of Object.entries({ ...keys, ...otherKeys })) {
						const body = await getStats(user, groupBy, dates);
						assert.deepStrictEqual(
							[
								body.summary.totalDuration,
								body[key].map(({ duration }: { duration: number }) => duration),
							],
							[seconds, [seconds]],
							`${groupBy} on ${day}`
						);
					}
				}
			}
		});

		test(
			'that started before and ended after the chosen day still count for it',
			{ todo: 'Known bug: a session that covers the whole chosen range is left out' },
			async () => {
				const user = await createUser();
				await seed(user, ['2025-01-01T23:00:00Z', '2025-01-03T02:00:00Z', { crossesMidnight }]);

				const { byDay } = await getStats(user, 'day', {
					'start-date': 'January 2, 2025',
					'end-date': 'January 2, 2025',
				});
				assert.deepStrictEqual(byDay, [{ date: '2025-01-02', duration: 24 * HOUR, count: 1 }]);
			}
		);
	});

	describe('sidebar dates and interval dates', () => {
		const seedFourDays = async () => {
			const user = await createUser();
			await seed(
				user,
				['2025-01-09T10:00:00Z', '2025-01-09T11:00:00Z'],
				['2025-01-10T00:00:00Z', '2025-01-10T02:00:00Z'],
				['2025-01-11T20:00:00Z', '2025-01-11T23:59:00Z'],
				['2025-01-12T00:00:00Z', '2025-01-12T04:00:00Z']
			);
			return user;
		};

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
				'interval dates written as 2025-01-10',
				{ 'interval-start-date': '2025-01-10', 'interval-end-date': '2025-01-11' },
				['10', '11'],
				['2025-01-10', '2025-01-11'],
			],
			[
				'interval dates inside the sidebar dates',
				{
					'start-date': 'Jan 9, 2025',
					'end-date': 'Jan 11, 2025',
					'interval-start-date': 'Jan 11, 2025',
					'interval-end-date': 'Jan 12, 2025',
				},
				['11'],
				['Jan 11, 2025', 'Jan 12, 2025'],
			],
			[
				'interval dates outside of the sidebar dates',
				{ 'end-date': 'Jan 10, 2025', 'interval-start-date': 'Jan 11, 2025' },
				[],
				['Jan 11, 2025', 'Jan 10, 2025'],
			],
		];
		for (const [name, query, days, [start, end]] of cases) {
			test(`filter by ${name}`, async () => {
				const { summary, byDay } = await getStats(await seedFourDays(), 'day', query);
				assert.deepStrictEqual(
					byDay.map(({ date }: { date: string }) => date.slice(-2)),
					days
				);
				assert.strictEqual(summary.totalRecords, days.length);
				assert.deepStrictEqual(summary.dateRange, { start, end });
			});
		}

		test(
			'cut off a session at the sidebar dates when the interval is wider',
			{ todo: 'Known bug: time outside of the sidebar dates counts when the interval dates are wider' },
			async () => {
				const user = await createUser();
				await seed(user, ['2025-01-09T23:00:00Z', '2025-01-10T01:00:00Z', { crossesMidnight }]);

				const { summary } = await getStats(user, 'day', {
					'start-date': 'Jan 10, 2025',
					'end-date': 'Jan 10, 2025',
					'interval-start-date': '2020-11-02',
					'interval-end-date': 'Jan 31, 2025',
				});
				assert.strictEqual(summary.totalDuration, HOUR);
			}
		);
	});

	describe('days when the clocks change', () => {
		// Nov 2, 2025 has 25 hours in New York and Mar 9, 2025 has 23
		for (const [day, start, end, hours] of [
			['2025-11-02', '2025-11-02T04:00:00Z', '2025-11-03T05:00:00Z', 25],
			['2025-03-09', '2025-03-09T05:00:00Z', '2025-03-10T04:00:00Z', 23],
		] as const) {
			test(`${day} is ${hours} hours long`, async () => {
				const user = await createUser();
				const hourBefore = new Date(new Date(start).getTime() - HOUR * 1000);
				const hourAfter = new Date(new Date(end).getTime() + HOUR * 1000);
				await seed(
					user,
					[hourBefore.toISOString(), start, { crossesMidnight }],
					[start, end, { crossesMidnight }],
					[end, hourAfter.toISOString()]
				);

				const query = { timezone: NEW_YORK, 'start-date': day, 'end-date': day };
				const { byDay, summary } = await getStats(user, 'day', query);
				assert.strictEqual(byDay.length, 1);
				assert.strictEqual(byDay[0].date, day);
				assert.strictEqual(byDay[0].duration, hours * HOUR);
				assert.strictEqual(summary.totalDuration, hours * HOUR);
			});
		}

		test('a session at the end of the day is split at the real midnight', async () => {
			const user = await createUser();
			// 11:30 PM on Nov 2 to 12:45 AM on Nov 3
			await seed(user, ['2025-11-03T04:30:00Z', '2025-11-03T05:45:00Z', { crossesMidnight }]);
			assert.deepStrictEqual((await getStats(user, 'day', { timezone: NEW_YORK })).byDay, [
				{ date: '2025-11-02', duration: 30 * MINUTE, count: 1 },
				{ date: '2025-11-03', duration: 45 * MINUTE, count: 1 },
			]);
		});

		test('the week the clocks go forward stays in one piece', async () => {
			const user = await createUser();
			await seed(
				user,
				['2025-03-03T05:00:00Z', '2025-03-03T06:00:00Z'], // Midnight on Monday
				['2025-03-10T03:00:00Z', '2025-03-10T03:30:00Z'] // 11 PM on Sunday
			);
			assert.deepStrictEqual((await getStats(user, 'week', { timezone: NEW_YORK })).byWeek, [
				{ date: 'March 03, 2025', duration: 90 * MINUTE, count: 2 },
			]);
		});

		test(
			'the week the clocks go back stays in one piece',
			{ todo: 'Known bug: the last hour of that Sunday gets its own week that starts on a Tuesday' },
			async () => {
				const user = await createUser();
				await seed(
					user,
					['2025-10-27T14:00:00Z', '2025-10-27T15:00:00Z'], // Monday
					['2025-11-03T04:15:00Z', '2025-11-03T04:45:00Z'] // 11:15 PM on Sunday
				);
				assert.deepStrictEqual((await getStats(user, 'week', { timezone: NEW_YORK })).byWeek, [
					{ date: 'October 27, 2025', duration: 90 * MINUTE, count: 2 },
				]);
			}
		);
	});

	describe('by project', () => {
		test('gives each project its time and share, longest first', async () => {
			const user = await createUser();
			await seed(
				user,
				[
					'2025-01-06T10:00:00Z',
					'2025-01-06T13:00:00Z',
					{
						tasks: [
							{ taskId: 'a', projectId: 'p1', end: '2025-01-06T11:00:00Z' },
							{ taskId: 'b', projectId: 'p2', start: '2025-01-06T11:00:00Z' },
						],
					},
				],
				['2025-01-07T10:00:00Z', '2025-01-07T13:00:00Z', { tasks: [{ taskId: 'c', projectId: 'p2' }] }]
			);

			// 1 hour and 5 hours of 6
			assert.deepStrictEqual(await getStats(user, 'project'), {
				summary: { totalDuration: 6 * HOUR, totalRecords: 2, dateRange: { start: null, end: null } },
				byProject: [
					{ id: 'p2', duration: 5 * HOUR, percentage: 83.33, type: 'project' },
					{ id: 'p1', duration: HOUR, percentage: 16.67, type: 'project' },
				],
			});
		});

		test('uses the app as the project when a session has none', async () => {
			const user = await createUser();
			await seed(user, [
				'2025-01-06T10:00:00Z',
				'2025-01-06T11:00:00Z',
				{ source: 'FocusRecordTide', tasks: [{ projectId: undefined }] },
			]);
			const { byProject } = await getStats(user, 'project');
			assert.deepStrictEqual(byProject, [
				{ id: 'FocusRecordTide', duration: HOUR, percentage: 100, type: 'project' },
			]);
		});

		test('also gives the tasks and their ancestors when nested', async () => {
			const user = await createUser();
			await insertTasks([
				makeTask(user._id, null, { id: 'parent', title: 'Parent' }),
				makeTask(user._id, null, {
					id: 'child',
					title: 'Child',
					parentId: 'parent',
					ancestorIds: ['child', 'parent'],
				}),
			]);
			await seed(user, ['2025-01-06T10:00:00Z', '2025-01-06T11:00:00Z', { tasks: [{ taskId: 'child' }] }]);

			const { byProject, byTask, ancestorTasksById } = await getStats(user, 'project', { nested: true });
			assert.deepStrictEqual(
				byProject.map(({ id }: { id: string }) => id),
				['project-1']
			);
			assert.deepStrictEqual(byTask, [
				{
					id: 'child',
					name: 'Child',
					projectId: 'project-1',
					duration: HOUR,
					percentage: 100,
					count: 1,
					type: 'task',
				},
			]);
			assert.deepStrictEqual(Object.keys(ancestorTasksById).sort(), ['child', 'parent']);
		});
	});

	describe('by task', () => {
		test('adds up each task across sessions, longest first, with its share', async () => {
			const user = await createUser();
			await seed(
				user,
				['2025-01-06T10:00:00Z', '2025-01-06T11:00:00Z', { tasks: [{ taskId: 'a', title: 'A' }] }],
				[
					'2025-01-07T10:00:00Z',
					'2025-01-07T12:00:00Z',
					{
						tasks: [
							{ taskId: 'a', title: 'A', end: '2025-01-07T11:00:00Z' },
							{ taskId: 'b', title: 'B', start: '2025-01-07T11:00:00Z' },
						],
					},
				]
			);

			const { summary, byTask } = await getStats(user, 'task');
			assert.deepStrictEqual(byTask, [
				{
					id: 'a',
					name: 'A',
					projectId: 'project-1',
					duration: 2 * HOUR,
					percentage: 66.67,
					count: 2,
					type: 'task',
				},
				{
					id: 'b',
					name: 'B',
					projectId: 'project-1',
					duration: HOUR,
					percentage: 33.33,
					count: 1,
					type: 'task',
				},
			]);
			assert.strictEqual(summary.totalDuration, 3 * HOUR);
			assert.strictEqual(summary.totalRecords, 2);
		});

		test('uses the current name of a TickTick task, and otherwise the name saved in the session', async () => {
			const user = await createUser();
			await insertTasks([
				makeTask(user._id, null, { id: 'renamed', title: 'New name' }),
				makeTask(user._id, null, { id: 'other-app', title: 'Not this' }),
			]);
			await seed(
				user,
				['2025-01-06T10:00:00Z', '2025-01-06T14:00:00Z', { tasks: [{ taskId: 'renamed', title: 'Old name' }] }],
				['2025-01-07T10:00:00Z', '2025-01-07T13:00:00Z', { tasks: [{ taskId: 'deleted', title: 'Deleted' }] }],
				[
					'2025-01-08T10:00:00Z',
					'2025-01-08T12:00:00Z',
					{ source: 'FocusRecordSession', tasks: [{ taskId: 'other-app', title: 'Reading' }] },
				],
				['2025-01-09T10:00:00Z', '2025-01-09T11:00:00Z', { tasks: [{ taskId: 'no-name', title: '' }] }]
			);

			const { byTask } = await getStats(user, 'task');
			assert.deepStrictEqual(
				byTask.map(({ name }: { name: string }) => name),
				['New name', 'Deleted', 'Reading', 'Unknown Task']
			);
		});

		test('includes every ancestor of the tasks', async () => {
			const user = await createUser();
			await insertTasks([
				makeTask(user._id, null, { id: 'top', title: 'Top' }),
				makeTask(user._id, null, {
					id: 'middle',
					title: 'Middle',
					parentId: 'top',
					ancestorIds: ['middle', 'top'],
				}),
				makeTask(user._id, null, {
					id: 'bottom',
					title: 'Bottom',
					parentId: 'middle',
					ancestorIds: ['bottom', 'middle', 'top'],
				}),
				makeTask(user._id, null, { id: 'unrelated' }),
			]);
			await seed(user, ['2025-01-06T10:00:00Z', '2025-01-06T11:00:00Z', { tasks: [{ taskId: 'bottom' }] }]);

			const projectId = 'project-1';
			assert.deepStrictEqual((await getStats(user, 'task')).ancestorTasksById, {
				top: { id: 'top', title: 'Top', parentId: null, ancestorIds: ['top'], projectId },
				middle: { id: 'middle', title: 'Middle', parentId: 'top', ancestorIds: ['middle', 'top'], projectId },
				bottom: {
					id: 'bottom',
					title: 'Bottom',
					parentId: 'middle',
					ancestorIds: ['bottom', 'middle', 'top'],
					projectId,
				},
			});
		});
	});

	describe('by emotion', () => {
		const seedEmotions = async () => {
			const user = await createUser();
			await seed(
				user,
				[
					'2025-01-06T10:00:00Z',
					'2025-01-06T12:00:00Z',
					{
						emotions: [
							{ emotion: 'joy', score: 0.9 },
							{ emotion: 'fear', score: 0.1 },
						],
						tasks: [{ taskId: 'a', projectId: 'p1' }],
					},
				],
				[
					'2025-01-07T10:00:00Z',
					'2025-01-07T11:00:00Z',
					{ emotions: [{ emotion: 'joy', score: 0.8 }], tasks: [{ taskId: 'b', projectId: 'p2' }] },
				],
				['2025-01-08T10:00:00Z', '2025-01-08T11:00:00Z', { tasks: [{ taskId: 'c', projectId: 'p1' }] }]
			);
			return user;
		};

		test('counts a session for each of its emotions, and under "none" without any', async () => {
			const { summary, byEmotion } = await getStats(await seedEmotions(), 'emotion');
			assert.deepStrictEqual(byEmotion, [
				{ id: 'joy', name: 'joy', duration: 3 * HOUR, percentage: 75, count: 2, type: 'emotion' },
				{ id: 'fear', name: 'fear', duration: 2 * HOUR, percentage: 50, count: 1, type: 'emotion' },
				{ id: 'none', name: 'none', duration: HOUR, percentage: 25, count: 1, type: 'emotion' },
			]);
			// Not counted twice in the total
			assert.strictEqual(summary.totalDuration, 4 * HOUR);
			assert.strictEqual(summary.totalRecords, 3);
		});

		test('gives the projects and tasks of each emotion when nested', async () => {
			const { byEmotionWithTasks } = await getStats(await seedEmotions(), 'emotion', { nested: true });
			const rows = (emotion: string, key: string) =>
				byEmotionWithTasks[emotion][key].map((row: { id: string; duration: number; percentage: number }) => [
					row.id,
					row.duration / HOUR,
					row.percentage,
				]);

			assert.deepStrictEqual(Object.keys(byEmotionWithTasks).sort(), ['fear', 'joy', 'none']);
			// Shares are of all the focus time, so 2 of 4 hours is 50
			assert.deepStrictEqual(rows('joy', 'byProject'), [
				['p1', 2, 50],
				['p2', 1, 25],
			]);
			assert.deepStrictEqual(rows('joy', 'byTask'), [
				['a', 2, 50],
				['b', 1, 25],
			]);
			assert.deepStrictEqual(rows('fear', 'byTask'), [['a', 2, 50]]);
			assert.deepStrictEqual(rows('none', 'byTask'), [['c', 1, 25]]);
		});
	});

	describe('by hour', () => {
		test('splits sessions between the hours they were in', async () => {
			const user = await createUser();
			await seed(
				user,
				['2025-01-06T10:30:00Z', '2025-01-06T12:15:20Z'],
				['2025-01-07T12:50:00Z', '2025-01-07T12:55:00Z']
			);

			const { summary, byHour } = await getStats(user, 'hour');
			assert.deepStrictEqual(
				byHour.map(({ hour }: { hour: number }) => hour),
				Array.from({ length: 24 }, (_, hour) => hour)
			);
			assert.deepStrictEqual(byHour[9], { hour: 9, duration: 0, count: 0 });
			assert.deepStrictEqual(byHour[10], { hour: 10, duration: 30 * MINUTE, count: 1 });
			assert.deepStrictEqual(byHour[11], { hour: 11, duration: HOUR, count: 1 });
			assert.deepStrictEqual(byHour[12], { hour: 12, duration: 20 * MINUTE + 20, count: 2 });
			assert.strictEqual(summary.totalDuration, HOUR + 50 * MINUTE + 20);
			assert.strictEqual(summary.totalRecords, 2);
		});

		test('uses the hours of the time zone, also with half hours', async () => {
			const user = await createUser();
			await seed(user, ['2025-01-06T10:00:00Z', '2025-01-06T11:00:00Z']);
			assert.deepStrictEqual(await getFocusedHours(user, { timezone: NEW_YORK }), { 5: HOUR });
			assert.deepStrictEqual(await getFocusedHours(user, { timezone: 'Asia/Kolkata' }), {
				15: 30 * MINUTE,
				16: 30 * MINUTE,
			});
		});

		test(
			'includes sessions that cross midnight',
			{ todo: 'Known bug: a session that crosses midnight is missing from the hours' },
			async () => {
				const user = await createUser();
				await seed(user, ['2025-01-06T22:30:00Z', '2025-01-07T00:20:00Z', { crossesMidnight }]);
				assert.deepStrictEqual(await getFocusedHours(user), { 0: 20 * MINUTE, 22: 30 * MINUTE, 23: HOUR });
			}
		);

		test(
			'skips the hour that did not exist when the clocks went forward',
			{ todo: 'Known bug: the skipped hour counts as an hour of focus' },
			async () => {
				const user = await createUser();
				// 1:30 AM to 3:30 AM in New York, which was only 1 hour
				await seed(user, ['2025-03-09T06:30:00Z', '2025-03-09T07:30:00Z']);
				assert.deepStrictEqual(await getFocusedHours(user, { timezone: NEW_YORK }), {
					1: 30 * MINUTE,
					3: 30 * MINUTE,
				});
			}
		);
	});

	test('timeline lists each task of each session in order', async () => {
		const user = await createUser();
		await seed(
			user,
			['2025-01-07T10:00:00Z', '2025-01-07T11:00:00Z', { id: 'later' }],
			[
				'2025-01-06T10:00:00Z',
				'2025-01-06T12:00:00Z',
				{
					id: 'earlier',
					tasks: [
						{ taskId: 'a', title: 'A', projectName: 'P', end: '2025-01-06T11:30:00Z' },
						{ taskId: 'b', title: 'B', projectName: 'P', start: '2025-01-06T11:30:00Z' },
					],
				},
			]
		);

		const { summary, records } = await getStats(user, 'timeline');
		assert.deepStrictEqual(
			records.map(({ id, taskId }: { id: string; taskId: string }) => [id, taskId]),
			[
				['earlier', 'a'],
				['earlier', 'b'],
				['later', 'task-1'],
			]
		);
		const { projectColor: _projectColor, ...first } = records[0];
		assert.deepStrictEqual(first, {
			id: 'earlier',
			taskId: 'a',
			taskName: 'A',
			projectId: 'project-1',
			projectName: 'P',
			startTime: '2025-01-06T10:00:00.000Z',
			endTime: '2025-01-06T11:30:00.000Z',
			duration: 90 * MINUTE,
		});
		assert.strictEqual(summary.totalDuration, 3 * HOUR);
		assert.strictEqual(summary.totalRecords, 2);
	});

	test('by record lists each session, oldest first', async () => {
		const user = await createUser();
		await seed(
			user,
			['2025-01-07T10:00:00Z', '2025-01-07T11:00:00Z'],
			['2025-01-06T10:00:00Z', '2025-01-06T12:00:00Z']
		);

		const { summary, byRecord } = await getStats(user, 'record', { 'start-date': 'Jan 1, 2025' });
		assert.deepStrictEqual(byRecord, [
			{
				date: '2025-01-06T10:00:00.000Z',
				startTime: '2025-01-06T10:00:00.000Z',
				endTime: '2025-01-06T12:00:00.000Z',
				duration: 2 * HOUR,
				count: 1,
			},
			{
				date: '2025-01-07T10:00:00.000Z',
				startTime: '2025-01-07T10:00:00.000Z',
				endTime: '2025-01-07T11:00:00.000Z',
				duration: HOUR,
				count: 1,
			},
		]);
		assert.deepStrictEqual(summary, {
			totalDuration: 3 * HOUR,
			totalRecords: 2,
			dateRange: { start: 'Jan 1, 2025', end: null },
		});
	});

	describe('filters', () => {
		// 1, 2, 4 and 8 hours, so a total says exactly which ones were counted
		const seedForFilters = async () => {
			const user = await createUser();
			await seed(
				user,
				[
					'2025-01-06T10:00:00Z',
					'2025-01-06T11:00:00Z',
					{
						note: 'Wrote the intro',
						tasks: [{ taskId: 'child', projectId: 'p1', ancestorIds: ['child', 'parent'] }],
					},
				],
				[
					'2025-01-07T10:00:00Z',
					'2025-01-07T12:00:00Z',
					{ emotions: [{ emotion: 'joy', score: 1 }], tasks: [{ taskId: 'parent', projectId: 'p2' }] },
				],
				[
					'2025-01-08T10:00:00Z',
					'2025-01-08T14:00:00Z',
					{
						source: 'FocusRecordForest',
						trackingMode: 'stopwatch',
						tasks: [{ taskId: 'x', projectId: 'p3' }],
					},
				],
				[
					'2025-01-09T20:00:00Z',
					'2025-01-10T04:00:00Z',
					{ crossesMidnight, tasks: [{ taskId: 'y', title: 'Night shift', projectId: 'p4' }] },
				]
			);
			return user;
		};

		const cases: [Record<string, unknown>, number][] = [
			[{ 'projects-ticktick': 'p1,p2' }, 3],
			[{ 'projects-ticktick': 'p1', 'projects-todoist': 'p2', categories: 'p3' }, 7],
			[{ 'projects-ticktick': 'nope' }, 0],
			[{ 'task-id': 'parent' }, 2],
			[{ 'task-id': 'parent', 'task-id-include-focus-records-from-subtasks': true }, 3],
			[{ 'focus-apps': 'forest-app' }, 4],
			[{ 'focus-apps': 'forest-app,TickTick' }, 15],
			[{ emotions: 'joy' }, 2],
			[{ emotions: 'none' }, 13],
			[{ emotions: 'joy,none' }, 15],
			[{ general: 'with-notes' }, 1],
			[{ general: 'without-notes' }, 14],
			[{ general: 'stopwatch-mode' }, 4],
			[{ general: 'crosses-midnight' }, 8],
			[{ search: 'INTRO, night' }, 9],
			[{ search: 'INTRO', 'search-case-sensitive': true }, 0],
			[{ 'projects-ticktick': 'p1,p2', emotions: 'joy' }, 2],
		];
		test('only count the sessions that match', async () => {
			const user = await seedForFilters();
			for (const [query, hours] of cases) {
				const { summary } = await getStats(user, 'day', query);
				assert.strictEqual(summary.totalDuration, hours * HOUR, JSON.stringify(query));
			}
		});

		test('by project or task leave out the other tasks of a session', async () => {
			const user = await createUser();
			await seed(user, [
				'2025-01-06T10:00:00Z',
				'2025-01-06T13:00:00Z',
				{
					tasks: [
						{ taskId: 'a', projectId: 'p1', end: '2025-01-06T11:00:00Z' },
						{ taskId: 'b', projectId: 'p2', start: '2025-01-06T11:00:00Z' },
					],
				},
			]);

			for (const query of [{ 'projects-ticktick': 'p1' }, { 'task-id': 'a' }]) {
				const { summary, byTask } = await getStats(user, 'task', query);
				assert.strictEqual(summary.totalDuration, HOUR);
				assert.deepStrictEqual(
					byTask.map((t: { id: string; percentage: number }) => [t.id, t.percentage]),
					[['a', 100]]
				);
				assert.deepStrictEqual((await getStats(user, 'day', query)).byDay, [
					{ date: '2025-01-06', duration: HOUR, count: 1 },
				]);
			}
		});
	});

	describe('the same dates in every year', () => {
		const range = (start: string, end: string) => ({ 'start-date': start, 'end-date': end, 'year-agnostic': true });

		test('match those months and days of any year', async () => {
			const user = await createUser();
			await seed(
				user,
				['2022-12-01T00:00:00Z', '2022-12-01T01:00:00Z'],
				['2024-12-31T10:00:00Z', '2024-12-31T12:00:00Z'],
				['2024-11-30T10:00:00Z', '2024-11-30T14:00:00Z'],
				['2025-01-03T10:00:00Z', '2025-01-03T18:00:00Z']
			);
			const years = async (query: Record<string, unknown>) =>
				(await getStats(user, 'year', query)).byYear.map((y: { date: string; duration: number }) => [
					y.date,
					y.duration / HOUR,
				]);

			assert.deepStrictEqual(await years(range('December 1, 2024', 'December 31, 2024')), [
				['2022', 1],
				['2024', 2],
			]);
			assert.deepStrictEqual(await years(range('December 25, 2024', 'January 5, 2025')), [
				['2024', 2],
				['2025', 8],
			]);
		});

		const clippingCases: [string, string, Record<string, unknown>, [string, string], number][] = [
			[
				'a session that crosses midnight inside of the dates counts in full',
				'Known bug: it counts as 0 when its month is after the first month of the range',
				range('March 1, 2025', 'May 31, 2025'),
				['2025-04-10T23:00:00Z', '2025-04-11T01:00:00Z'],
				2 * HOUR,
			],
			[
				'a session in January counts for a range that starts in December',
				'Known bug: it counts as 0 when it crosses midnight',
				range('December 25, 2024', 'January 5, 2025'),
				['2025-01-02T23:00:00Z', '2025-01-03T01:00:00Z'],
				2 * HOUR,
			],
			[
				'the last second of the last day counts',
				'Known bug: a session that goes past the last day loses a second',
				range('December 1, 2024', 'December 31, 2024'),
				['2024-12-31T23:00:00Z', '2025-01-01T01:00:00Z'],
				HOUR,
			],
			[
				'the first day starts at midnight in time zones ahead of UTC',
				'Known bug: the dates are a day early in time zones ahead of UTC',
				{ ...range('December 1, 2024', 'December 31, 2024'), timezone: AUCKLAND },
				['2024-11-30T10:00:00Z', '2024-11-30T12:00:00Z'], // 11 PM on Nov 30 to 1 AM on Dec 1
				HOUR,
			],
		];
		for (const [name, todo, query, [start, end], seconds] of clippingCases) {
			test(name, { todo }, async () => {
				const user = await createUser();
				await seed(user, [start, end, { crossesMidnight }]);
				assert.strictEqual((await getStats(user, 'day', query)).summary.totalDuration, seconds);
			});
		}
	});

	test('rejects a missing or unknown group-by', async () => {
		const { token } = await createUser();
		assert.strictEqual((await get('/stats/focus', token)).status, 400);
		assert.strictEqual((await get('/stats/focus', token, { 'group-by': '' })).status, 400);
		assert.strictEqual((await get('/stats/focus', token, { 'group-by': 'century' })).status, 400);
	});

	test('requires a login', async () => {
		assert.strictEqual((await get('/stats/focus', undefined, { 'group-by': 'day' })).status, 401);
	});

	test('is empty for a user without sessions', async () => {
		const user = await createUser();
		for (const groupBy of GROUP_BYS) {
			const { summary, byHour, ...groups } = await getStats(user, groupBy, { nested: true });
			assert.strictEqual(summary.totalDuration, 0);
			assert.strictEqual(summary.totalRecords, 0);
			assert.ok(!byHour || byHour.every(({ duration }: { duration: number }) => duration === 0));
			for (const group of Object.values(groups)) {
				assert.strictEqual(Object.keys(group as object).length, 0, groupBy);
			}
		}
	});

	test('never includes another user’s sessions or tasks', async () => {
		const [user, other] = [await createUser(), await createUser()];
		const day = (owner: User, hour: string, title: string) => [
			makeFocusRecord(owner._id, `2025-01-06T${hour}:00:00Z`, `2025-01-06T${hour}:30:00Z`, {
				id: 'same-record',
				tasks: [{ taskId: 'child', title, ancestorIds: ['child', 'parent'] }],
			}),
		];
		const tasks = (owner: User, title: string) => [
			makeTask(owner._id, null, { id: 'parent', title }),
			makeTask(owner._id, null, { id: 'child', title, parentId: 'parent', ancestorIds: ['child', 'parent'] }),
		];
		const getAll = () => Promise.all(GROUP_BYS.map((groupBy) => getStats(user, groupBy, { nested: true })));

		await insertFocusRecords(day(user, '10', 'Mine'));
		await insertTasks(tasks(user, 'Mine'));
		const before = await getAll();
		await insertFocusRecords(day(other, '15', 'Not mine'));
		await insertTasks(tasks(other, 'Not mine'));

		assert.strictEqual(before[0].summary.totalDuration, 30 * MINUTE);
		assert.deepStrictEqual(await getAll(), before);
	});
});
