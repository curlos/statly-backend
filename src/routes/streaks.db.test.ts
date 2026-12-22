import { afterEach, describe, mock, test } from 'node:test';
import assert from 'node:assert';
import { createSettings, createUser, HOUR, insertFocusRecords, makeFocusRecord, MINUTE } from '../test-utils/factories';
import { get, useTestApp } from '../test-utils/testApp';

useTestApp();

const NEW_YORK = 'America/New_York';
const AUCKLAND = 'Pacific/Auckland';
const NO_STREAK = { days: 0, from: null, to: null };

type User = Awaited<ReturnType<typeof createUser>>;

afterEach(() => mock.timers.reset());

const makeRing = (fields: Record<string, unknown> = {}) => ({
	id: 'ring-1',
	name: 'Ring 1',
	isActive: true,
	goalSeconds: HOUR,
	createdAt: '2025-01-01T00:00:00.000Z',
	updatedAt: '2025-01-01T00:00:00.000Z',
	...fields,
});

const saveRings = (user: User, rings: object[]) => createSettings(user._id, { pages: { focusHoursGoal: { rings } } });

// Every test takes place on Wednesday June 18, 2025, unless it picks another time
const createUserWithRings = async (rings: object[], now = '2025-06-18T18:00:00Z') => {
	mock.timers.enable({ apis: ['Date'], now: new Date(now) });
	const user = await createUser();
	await saveRings(user, rings);
	return user;
};

// Adds one session on each day of June 2025, given as { day: seconds }
const focusInJune = (
	user: User,
	secondsByDay: Record<number, number>,
	fields: Parameters<typeof makeFocusRecord>[3] = {},
	startHour = 12
) =>
	insertFocusRecords(
		Object.entries(secondsByDay).map(([day, seconds]) => {
			const start = Date.UTC(2025, 5, Number(day), startHour);
			return makeFocusRecord(user._id, new Date(start), new Date(start + seconds * 1000), fields);
		})
	);

const june = (day: number) => `2025-06-${String(day).padStart(2, '0')}`;
const streak = (days: number, from: number, to: number) => ({ days, from: june(from), to: june(to) });

const getStreaks = async (path: string, user: User, query: Record<string, unknown> = {}) => {
	const { status, body } = await get(`/streaks/${path}`, user.token, { timezone: 'UTC', ...query });
	assert.strictEqual(status, 200, JSON.stringify(body));
	return body;
};
const getHistory = async (user: User, query = {}) => (await getStreaks('history', user, query)).rings[0];
const getCombined = async (user: User, query = {}) => (await getStreaks('combined', user, query)).combinedStreaks;

describe('GET /streaks/history', () => {
	test('a streak grows by one for each day in a row that reached the goal', async () => {
		const user = await createUserWithRings([makeRing()]);
		await focusInJune(user, { 15: HOUR, 16: 2 * HOUR, 17: HOUR, 18: HOUR });

		assert.deepStrictEqual(await getHistory(user), {
			ringId: 'ring-1',
			ringName: 'Ring 1',
			currentStreak: streak(4, 15, 18),
			longestStreak: streak(4, 15, 18),
			allStreaks: [streak(4, 15, 18)],
			dailyDurationsMap: { [june(15)]: HOUR, [june(16)]: 2 * HOUR, [june(17)]: HOUR, [june(18)]: HOUR },
		});
	});

	test('several sessions in a day count together', async () => {
		const user = await createUserWithRings([makeRing()]);
		await focusInJune(user, { 17: 30 * MINUTE });
		await focusInJune(user, { 17: 30 * MINUTE }, {}, 20);
		assert.deepStrictEqual((await getHistory(user)).currentStreak, streak(1, 17, 17));
	});

	test('not having reached today’s goal yet does not break it', async () => {
		for (const today of [{}, { 18: 10 * MINUTE }] as Record<number, number>[]) {
			const user = await createUserWithRings([makeRing()]);
			await focusInJune(user, { 16: HOUR, 17: HOUR, ...today });
			assert.deepStrictEqual((await getHistory(user)).currentStreak, streak(2, 16, 17));
			mock.timers.reset();
		}
	});

	test('missing yesterday ends it, with or without some focus time', async () => {
		for (const yesterday of [{}, { 17: 10 * MINUTE }] as Record<number, number>[]) {
			const user = await createUserWithRings([makeRing()]);
			await focusInJune(user, { 15: HOUR, 16: HOUR, ...yesterday });
			const { currentStreak, longestStreak, allStreaks } = await getHistory(user);
			assert.deepStrictEqual(currentStreak, NO_STREAK);
			assert.deepStrictEqual(longestStreak, streak(2, 15, 16));
			assert.deepStrictEqual(allStreaks, [streak(2, 15, 16)]);
			mock.timers.reset();
		}
	});

	test('keeps the longest streak apart from the current one, and lists them all', async () => {
		const user = await createUserWithRings([makeRing()]);
		await focusInJune(user, {
			...{ 2: HOUR, 4: HOUR, 5: HOUR, 6: HOUR, 7: HOUR },
			...{ 8: 10 * MINUTE },
			...{ 10: HOUR, 17: HOUR, 18: HOUR },
		});
		const { currentStreak, longestStreak, allStreaks } = await getHistory(user);
		assert.deepStrictEqual(currentStreak, streak(2, 17, 18));
		assert.deepStrictEqual(longestStreak, streak(4, 4, 7));
		assert.deepStrictEqual(allStreaks, [streak(1, 2, 2), streak(4, 4, 7), streak(1, 10, 10), streak(2, 17, 18)]);
	});

	test('goals over 30 minutes can be missed by 5 minutes, and shorter ones cannot be missed at all', async () => {
		// [goal, seconds that are enough]
		const cases = [
			[6 * HOUR, 5 * HOUR + 55 * MINUTE],
			[HOUR, 55 * MINUTE],
			[30 * MINUTE + 1, 25 * MINUTE + 1],
			[30 * MINUTE, 30 * MINUTE],
			[10 * MINUTE, 10 * MINUTE],
		];
		for (const [goalSeconds, enough] of cases) {
			const user = await createUserWithRings([makeRing({ goalSeconds })]);
			await focusInJune(user, { 16: enough - 1, 17: enough });
			const { allStreaks } = await getHistory(user);
			assert.deepStrictEqual(allStreaks, [streak(1, 17, 17)], `goal of ${goalSeconds} seconds`);
			mock.timers.reset();
		}
	});

	test('the goal is 1 hour when the ring has none', async () => {
		const user = await createUserWithRings([makeRing({ goalSeconds: undefined })]);
		await focusInJune(user, { 16: 54 * MINUTE, 17: 55 * MINUTE });
		assert.deepStrictEqual((await getHistory(user)).currentStreak, streak(1, 17, 17));
	});

	test('a custom goal only changes its own day', async () => {
		const customDailyFocusGoal = { [june(15)]: 10 * MINUTE, [june(17)]: 3 * HOUR };
		const user = await createUserWithRings([makeRing({ customDailyFocusGoal })]);
		await focusInJune(user, { 14: 10 * MINUTE, 15: 10 * MINUTE, 16: HOUR, 17: 2 * HOUR });
		assert.deepStrictEqual((await getHistory(user)).allStreaks, [streak(2, 15, 16)]);
	});

	describe('optional days', () => {
		// June 15, 2025 was a Sunday
		const optionalSunday: [string, Record<string, unknown>][] = [
			['a day of the week that is off', { selectedDaysOfWeek: { sunday: false } }],
			['a rest day', { restDays: { [june(15)]: true } }],
			['an inactive period', { inactivePeriods: [{ startDate: june(15), endDate: june(15) }] }],
		];
		for (const [name, fields] of optionalSunday) {
			test(`${name} does not break a streak, and only counts when the goal was reached`, async () => {
				for (const [sunday, days] of [
					[{}, 3],
					[{ 15: 10 * MINUTE }, 3],
					[{ 15: HOUR }, 4],
				] as const) {
					const user = await createUserWithRings([makeRing(fields)]);
					await focusInJune(user, { 14: HOUR, ...sunday, 16: HOUR, 17: HOUR });
					assert.deepStrictEqual((await getHistory(user)).currentStreak, streak(days, 14, 17));
					mock.timers.reset();
				}
			});

			test(`${name} does not cover the day after it`, async () => {
				const user = await createUserWithRings([makeRing(fields)]);
				await focusInJune(user, { 14: HOUR, 17: HOUR });
				assert.deepStrictEqual((await getHistory(user)).allStreaks, [streak(1, 14, 14), streak(1, 17, 17)]);
			});
		}

		test('a rest day that was turned back off breaks the streak', async () => {
			const user = await createUserWithRings([makeRing({ restDays: { [june(16)]: false } })]);
			await focusInJune(user, { 15: HOUR, 17: HOUR });
			assert.deepStrictEqual((await getHistory(user)).currentStreak, streak(1, 17, 17));
		});

		test('a closed inactive period includes both its first and last day', async () => {
			const inactivePeriods = [{ startDate: june(5), endDate: june(15) }];
			const user = await createUserWithRings([makeRing({ inactivePeriods })]);
			await focusInJune(user, { 4: HOUR, 16: HOUR, 17: HOUR });
			assert.deepStrictEqual((await getHistory(user)).currentStreak, streak(3, 4, 17));
		});

		test('an open inactive period goes on until today', async () => {
			const inactivePeriods = [{ startDate: june(12), endDate: null }];
			const user = await createUserWithRings([makeRing({ inactivePeriods })]);
			await focusInJune(user, { 8: HOUR, 10: HOUR, 11: HOUR, 18: HOUR });
			assert.deepStrictEqual((await getHistory(user)).allStreaks, [streak(1, 8, 8), streak(3, 10, 18)]);
		});

		// June 17, 2025 was a Tuesday
		const optionalYesterday: [string, Record<string, unknown>][] = [
			['a day that is off', { selectedDaysOfWeek: { tuesday: false } }],
			['a rest day', { restDays: { [june(17)]: true } }],
			['the end of an inactive period', { inactivePeriods: [{ startDate: june(17), endDate: june(17) }] }],
			['part of an open inactive period', { inactivePeriods: [{ startDate: june(17), endDate: null }] }],
		];
		for (const [name, fields] of optionalYesterday) {
			test(
				`the current streak survives yesterday being ${name}`,
				{ todo: 'Known bug: the current streak shows 0 until today’s goal is reached' },
				async () => {
					const user = await createUserWithRings([makeRing(fields)]);
					await focusInJune(user, { 15: HOUR, 16: HOUR });
					assert.deepStrictEqual((await getHistory(user)).currentStreak, streak(2, 15, 16));
				}
			);
		}
	});

	describe('rings', () => {
		test('limited to some projects only count those, even within a session', async () => {
			const user = await createUserWithRings([makeRing({ projects: { p1: true, p2: true, p3: false } })]);
			const start = '2025-06-17T10:00:00Z';
			await insertFocusRecords([
				makeFocusRecord(user._id, start, '2025-06-17T14:00:00Z', {
					tasks: [
						{ taskId: 'a', projectId: 'p1', end: '2025-06-17T10:40:00Z' },
						{ taskId: 'b', projectId: 'p2', start: '2025-06-17T10:40:00Z', end: '2025-06-17T11:00:00Z' },
						{ taskId: 'c', projectId: 'p3', start: '2025-06-17T11:00:00Z' },
					],
				}),
			]);
			await focusInJune(user, { 16: HOUR }, { tasks: [{ projectId: 'p3' }] });

			const { currentStreak, dailyDurationsMap } = await getHistory(user);
			assert.deepStrictEqual(dailyDurationsMap, { [june(17)]: HOUR });
			assert.deepStrictEqual(currentStreak, streak(1, 17, 17));
		});

		test('each get their own streak, except for the ones turned off', async () => {
			const user = await createUserWithRings([
				makeRing({ id: 'short', name: 'Short', goalSeconds: 10 * MINUTE }),
				makeRing({ id: 'off', isActive: false }),
				makeRing({ id: 'long', name: 'Long', goalSeconds: 3 * HOUR }),
			]);
			await focusInJune(user, { 16: 10 * MINUTE, 17: 3 * HOUR });

			const { rings } = await getStreaks('history', user);
			assert.deepStrictEqual(
				rings.map((ring: { ringId: string; ringName: string; currentStreak: object }) => [
					ring.ringId,
					ring.ringName,
					ring.currentStreak,
				]),
				[
					['short', 'Short', streak(2, 16, 17)],
					['long', 'Long', streak(1, 17, 17)],
				]
			);
		});
	});

	describe('days and time zones', () => {
		test('a session that crosses midnight counts for both days', async () => {
			const user = await createUserWithRings([makeRing()]);
			await insertFocusRecords([
				makeFocusRecord(user._id, '2025-06-16T23:00:00Z', '2025-06-17T01:30:00Z', { crossesMidnight: true }),
			]);
			const { currentStreak, dailyDurationsMap } = await getHistory(user);
			assert.deepStrictEqual(dailyDurationsMap, { [june(16)]: HOUR, [june(17)]: 90 * MINUTE });
			assert.deepStrictEqual(currentStreak, streak(2, 16, 17));
		});

		test('days and today follow the time zone', async () => {
			// 11 PM on June 17 in New York
			const user = await createUserWithRings([makeRing()], '2025-06-18T03:00:00Z');
			// 9 PM on June 14 and 15 in New York
			await focusInJune(user, { 15: HOUR, 16: HOUR }, {}, 1);

			// June 17 was missed in UTC. In New York it was June 16, and it's still June 17.
			assert.deepStrictEqual((await getHistory(user, { timezone: NEW_YORK })).currentStreak, NO_STREAK);
			await focusInJune(user, { 17: HOUR }, {}, 1);
			assert.deepStrictEqual((await getHistory(user, { timezone: NEW_YORK })).currentStreak, streak(3, 14, 16));
			assert.deepStrictEqual((await getHistory(user)).currentStreak, streak(3, 15, 17));
		});

		test('goes on through the day the clocks go back', async () => {
			const user = await createUserWithRings([makeRing()], '2025-11-03T20:00:00Z');
			await insertFocusRecords([
				makeFocusRecord(user._id, '2025-11-01T16:00:00Z', '2025-11-01T17:00:00Z'),
				// 11 PM to midnight on the 25-hour day
				makeFocusRecord(user._id, '2025-11-03T04:00:00Z', '2025-11-03T04:59:00Z'),
				makeFocusRecord(user._id, '2025-11-03T16:00:00Z', '2025-11-03T17:00:00Z'),
			]);
			assert.deepStrictEqual((await getHistory(user, { timezone: NEW_YORK })).currentStreak, {
				days: 3,
				from: '2025-11-01',
				to: '2025-11-03',
			});
		});

		test(
			'days of the week that are off are right in New Zealand',
			{ todo: 'Known bug: time zones 12 or more hours ahead of UTC get the next day of the week' },
			async () => {
				// Noon in Auckland is midnight in UTC in June
				const user = await createUserWithRings(
					[makeRing({ selectedDaysOfWeek: { sunday: false } })],
					'2025-06-18T00:30:00Z'
				);
				await focusInJune(user, { 14: HOUR, 16: HOUR, 17: HOUR }, {}, 0);
				assert.deepStrictEqual(
					(await getHistory(user, { timezone: AUCKLAND })).currentStreak,
					streak(3, 14, 17)
				);
			}
		);
	});

	test('only counts the sessions that match the filters', async () => {
		const user = await createUserWithRings([makeRing()]);
		await focusInJune(user, { 16: HOUR });
		await focusInJune(user, { 17: HOUR }, { source: 'FocusRecordForest' });
		assert.deepStrictEqual(
			(await getHistory(user, { 'focus-apps': 'forest-app' })).currentStreak,
			streak(1, 17, 17)
		);
		assert.deepStrictEqual(
			(await getHistory(user, { 'end-date': 'June 16, 2025' })).longestStreak,
			streak(1, 16, 16)
		);
	});

	test('is all zeros without any sessions', async () => {
		const user = await createUserWithRings([makeRing()]);
		assert.deepStrictEqual(await getHistory(user), {
			ringId: 'ring-1',
			ringName: 'Ring 1',
			currentStreak: NO_STREAK,
			longestStreak: NO_STREAK,
			allStreaks: [],
			dailyDurationsMap: {},
		});
	});
});

describe('GET /streaks/today', () => {
	const getToday = async (user: User, query = {}) =>
		(await getStreaks('today', user, query)).rings.map(
			({ todayData }: { todayData: { ringId: string; totalFocusDurationForDay: number } }) => [
				todayData.ringId,
				todayData.totalFocusDurationForDay,
			]
		);

	test('gives today’s focus time for each active ring', async () => {
		const user = await createUserWithRings([
			makeRing({ id: 'everything' }),
			makeRing({ id: 'off', isActive: false }),
			makeRing({ id: 'p1', projects: { p1: true } }),
			makeRing({ id: 'p3', projects: { p3: true } }),
		]);
		await focusInJune(user, { 17: 5 * HOUR, 18: HOUR }, { tasks: [{ projectId: 'p1' }] });
		await focusInJune(user, { 18: 2 * HOUR }, { tasks: [{ projectId: 'p2' }] }, 14);

		assert.deepStrictEqual(await getToday(user), [
			['everything', 3 * HOUR],
			['p1', HOUR],
			['p3', 0],
		]);
	});

	test('only counts the part after midnight of a session from yesterday', async () => {
		const user = await createUserWithRings([makeRing()]);
		await insertFocusRecords([
			makeFocusRecord(user._id, '2025-06-17T23:00:00Z', '2025-06-18T00:20:00Z', { crossesMidnight: true }),
		]);
		assert.deepStrictEqual(await getToday(user), [['ring-1', 20 * MINUTE]]);
	});

	test('is today in the time zone', async () => {
		// 11 PM on June 17 in New York
		const user = await createUserWithRings([makeRing()], '2025-06-18T03:00:00Z');
		await focusInJune(user, { 17: HOUR }); // 8 AM on June 17 in New York
		assert.deepStrictEqual(await getToday(user), [['ring-1', 0]]);
		assert.deepStrictEqual(await getToday(user, { timezone: NEW_YORK }), [['ring-1', HOUR]]);
	});

	test('includes the last hour of the 25-hour day', async () => {
		// 11:50 PM on Nov 2 in New York
		const user = await createUserWithRings([makeRing()], '2025-11-03T04:50:00Z');
		await insertFocusRecords([makeFocusRecord(user._id, '2025-11-03T04:10:00Z', '2025-11-03T04:40:00Z')]);
		assert.deepStrictEqual(await getToday(user, { timezone: NEW_YORK }), [['ring-1', 30 * MINUTE]]);
	});
});

describe('GET /streaks/combined', () => {
	const workAndReading = (work: Record<string, unknown> = {}, reading: Record<string, unknown> = {}) => [
		makeRing({ id: 'work', name: 'Work', projects: { work: true }, ...work }),
		makeRing({ id: 'reading', name: 'Reading', projects: { reading: true }, goalSeconds: 20 * MINUTE, ...reading }),
	];
	const work = (user: User, days: Record<number, number>) =>
		focusInJune(user, days, { tasks: [{ projectId: 'work' }] });
	const read = (user: User, days: Record<number, number>) =>
		focusInJune(user, days, { tasks: [{ projectId: 'reading' }] }, 16);

	test('a day only counts when every active ring reached its goal', async () => {
		const user = await createUserWithRings([
			...workAndReading(),
			makeRing({ id: 'off', isActive: false, goalSeconds: 20 * HOUR }),
		]);
		await work(user, { 13: HOUR, 14: HOUR, 15: HOUR, 16: 55 * MINUTE, 17: HOUR });
		await read(user, { 13: 20 * MINUTE, 14: 20 * MINUTE, 15: 19 * MINUTE, 16: 20 * MINUTE, 17: 20 * MINUTE });

		const { combinedStreaks, combinedGoalMetMap, rings } = await getStreaks('combined', user);
		assert.deepStrictEqual(combinedStreaks, {
			currentStreak: streak(2, 16, 17),
			longestStreak: streak(2, 16, 17),
			allStreaks: [streak(2, 13, 14), streak(2, 16, 17)],
		});
		assert.deepStrictEqual(combinedGoalMetMap, {
			[june(13)]: true,
			[june(14)]: true,
			[june(15)]: false,
			[june(16)]: true,
			[june(17)]: true,
		});
		assert.deepStrictEqual(
			rings.map((ring: { ringId: string; goalSeconds: number; dailyDurationsMap: Record<string, number> }) => [
				ring.ringId,
				ring.goalSeconds,
				ring.dailyDurationsMap[june(15)],
			]),
			[
				['work', HOUR, HOUR],
				['reading', 20 * MINUTE, 19 * MINUTE],
			]
		);
	});

	test('a day without any time for one of the rings breaks it', async () => {
		const user = await createUserWithRings(workAndReading());
		await work(user, { 15: HOUR, 16: HOUR, 17: HOUR });
		await read(user, { 15: HOUR, 17: HOUR });
		assert.deepStrictEqual(await getCombined(user), {
			currentStreak: streak(1, 17, 17),
			longestStreak: streak(1, 17, 17),
			allStreaks: [streak(1, 15, 15), streak(1, 17, 17)],
		});
	});

	test('today does not break it when only one ring is done', async () => {
		const user = await createUserWithRings(workAndReading());
		await work(user, { 16: HOUR, 17: HOUR, 18: HOUR });
		await read(user, { 16: HOUR, 17: HOUR });
		assert.deepStrictEqual((await getCombined(user)).currentStreak, streak(2, 16, 17));
	});

	test('missing yesterday ends it', async () => {
		const user = await createUserWithRings([makeRing()]);
		await focusInJune(user, { 13: HOUR, 14: HOUR, 16: HOUR });
		const { currentStreak, longestStreak } = await getCombined(user);
		assert.deepStrictEqual(currentStreak, NO_STREAK);
		assert.deepStrictEqual(longestStreak, streak(2, 13, 14));
	});

	test('a ring’s optional day does not break or count, but the other rings still have to reach theirs', async () => {
		for (const optional of [
			{ selectedDaysOfWeek: { monday: false } },
			{ restDays: { [june(16)]: true } },
			{ inactivePeriods: [{ startDate: june(16), endDate: june(16) }] },
		]) {
			const user = await createUserWithRings(workAndReading({}, optional));
			await read(user, { 15: HOUR, 17: HOUR });
			await work(user, { 15: HOUR, 16: HOUR, 17: HOUR });
			assert.deepStrictEqual((await getCombined(user)).currentStreak, streak(2, 15, 17));
			mock.timers.reset();

			const lazyUser = await createUserWithRings(workAndReading({}, optional));
			await read(lazyUser, { 15: HOUR, 17: HOUR });
			await work(lazyUser, { 15: HOUR, 16: 10 * MINUTE, 17: HOUR });
			assert.deepStrictEqual((await getCombined(lazyUser)).currentStreak, streak(1, 17, 17));
			mock.timers.reset();
		}
	});

	test('uses each ring’s custom goal for a day', async () => {
		const user = await createUserWithRings(workAndReading({ customDailyFocusGoal: { [june(17)]: 10 * MINUTE } }));
		await work(user, { 16: 10 * MINUTE, 17: 10 * MINUTE });
		await read(user, { 16: HOUR, 17: HOUR });
		assert.deepStrictEqual((await getCombined(user)).allStreaks, [streak(1, 17, 17)]);
	});

	test(
		'a rest day without any sessions does not break it',
		{ todo: 'Known bug: it breaks the combined streak, though not the streak of a single ring' },
		async () => {
			const user = await createUserWithRings([makeRing({ restDays: { [june(16)]: true } })]);
			await focusInJune(user, { 14: HOUR, 15: HOUR, 17: HOUR });
			assert.deepStrictEqual((await getCombined(user)).currentStreak, streak(3, 14, 17));
		}
	);

	test(
		'it survives yesterday being a rest day without any sessions',
		{ todo: 'Known bug: the current streak shows 0 until today’s goals are reached' },
		async () => {
			const user = await createUserWithRings([makeRing({ restDays: { [june(17)]: true } })]);
			await focusInJune(user, { 15: HOUR, 16: HOUR });
			assert.deepStrictEqual((await getCombined(user)).currentStreak, streak(2, 15, 16));
		}
	);
});

describe('every streaks route', () => {
	const emptyCombined = {
		combinedStreaks: { currentStreak: NO_STREAK, longestStreak: NO_STREAK, allStreaks: [] },
		combinedGoalMetMap: {},
		rings: [],
	};

	test('is empty without settings, rings or active rings', async () => {
		const withoutSettings = await createUser();
		const withoutRings = await createUser();
		await createSettings(withoutRings._id);
		const withoutActiveRings = await createUser();
		await saveRings(withoutActiveRings, [makeRing({ isActive: false })]);

		for (const user of [withoutSettings, withoutRings, withoutActiveRings]) {
			await insertFocusRecords([makeFocusRecord(user._id, '2025-06-17T10:00:00Z', '2025-06-17T12:00:00Z')]);
			assert.deepStrictEqual(await getStreaks('today', user), { rings: [] });
			assert.deepStrictEqual(await getStreaks('history', user), { rings: [] });
			assert.deepStrictEqual(await getStreaks('combined', user), emptyCombined);
		}
	});

	test('requires a login', async () => {
		for (const path of ['today', 'history', 'combined']) {
			assert.strictEqual((await get(`/streaks/${path}`)).status, 401, path);
		}
	});

	test('never uses another user’s sessions or rings', async () => {
		const user = await createUserWithRings([makeRing()]);
		const other = await createUser();
		const getAll = () => Promise.all(['today', 'history', 'combined'].map((path) => getStreaks(path, user)));

		await focusInJune(user, { 17: HOUR }, { id: 'same' });
		const before = await getAll();
		await saveRings(other, [makeRing({ goalSeconds: 5 * HOUR }), makeRing({ id: 'ring-2' })]);
		await focusInJune(other, { 16: HOUR }, { id: 'same' });
		await focusInJune(other, { 18: HOUR }, { id: 'same-2' });

		assert.deepStrictEqual(before[1].rings[0].currentStreak, streak(1, 17, 17));
		assert.deepStrictEqual(await getAll(), before);
	});
});
