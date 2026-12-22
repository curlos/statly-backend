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
	DEFAULT_TOTAL_COMPLETED_TASKS_CHALLENGES,
	DEFAULT_TOTAL_FOCUS_HOURS_CHALLENGES,
} from '../utils/constants/challenges.utils';

useTestApp();

const NEW_YORK = 'America/New_York';

type User = Awaited<ReturnType<typeof createUser>>;
type Kind = 'focus-records' | 'tasks';
interface Challenge {
	name: string;
	type: string;
	completedDate: string | null;
}

const getChallenges = async (kind: Kind, user: User, query: Record<string, unknown> = {}): Promise<Challenge[]> => {
	const { status, body } = await get(`/${kind}/challenges`, user.token, { timezone: 'UTC', ...query });
	assert.strictEqual(status, 200, JSON.stringify(body));
	return body;
};

// Only the completed ones, as { name: date }
const getCompleted = async (...args: Parameters<typeof getChallenges>) =>
	Object.fromEntries(
		(await getChallenges(...args))
			.filter(({ completedDate }) => completedDate !== null)
			.map(({ name, completedDate }) => [name, completedDate])
	);

// A session on one day that lasted this long. Its end doesn't matter, so it can be longer than a day.
const session = (user: User, start: string | Date, duration: number, fields = {}) =>
	makeFocusRecord(user._id, start, start, { duration, tasks: [{ duration } as object], ...fields });

const completeTasks = (user: User, completedTime: string, count: number, fields = {}) =>
	insertTasks(Array.from({ length: count }, () => makeTask(user._id, completedTime, fields)));

// The amount comes from the name people see ("Focus 1,500 Hours"), so a wrong amount in the app is noticed
const secondsIn = (name: string) => Number(name.match(/[\d,]+/)?.[0].replace(',', '')) * HOUR;

describe('GET /focus-records/challenges', () => {
	test('are completed on the day the total got there, to the second', async () => {
		const user = await createUser();
		// Saved out of order. The totals are 59:59, 1h, 5h 30m and 10h.
		await insertFocusRecords([
			session(user, '2025-02-03T10:00:00Z', 4 * HOUR + 30 * MINUTE),
			session(user, '2024-12-31T10:00:00Z', HOUR - 1),
			session(user, '2025-03-10T10:00:00Z', 4 * HOUR + 30 * MINUTE),
			session(user, '2025-01-02T10:00:00Z', 1),
		]);
		assert.deepStrictEqual(await getCompleted('focus-records', user), {
			'Focus 1 Hour': 'January 2, 2025',
			'Focus 5 Hours': 'February 3, 2025',
			'Focus 10 Hours': 'March 10, 2025',
		});
	});

	test('one day can complete several', async () => {
		const user = await createUser();
		await insertFocusRecords([session(user, '2025-01-02T10:00:00Z', 50 * HOUR)]);
		const date = 'January 2, 2025';
		assert.deepStrictEqual(await getCompleted('focus-records', user), {
			'Focus 1 Hour': date,
			'Focus 5 Hours': date,
			'Focus 10 Hours': date,
			'Focus 25 Hours': date,
			'Focus 50 Hours': date,
		});
	});

	test('every challenge is completed at its exact amount and not a second before', async () => {
		const [exact, short] = [await createUser(), await createUser()];
		const smallestFirst = [...DEFAULT_TOTAL_FOCUS_HOURS_CHALLENGES].reverse();
		// Each day brings the total to exactly the next challenge, or one second less
		const sessions = (user: User, missing: number) =>
			smallestFirst.map(({ name }, i) => {
				const previousTotal = i === 0 ? 0 : secondsIn(smallestFirst[i - 1].name) - missing;
				const day = new Date(Date.UTC(2025, 0, 1 + i, 12));
				return session(user, day, secondsIn(name) - missing - previousTotal);
			});
		await insertFocusRecords([...sessions(exact, 0), ...sessions(short, 1)]);

		const label = (i: number) =>
			new Date(Date.UTC(2025, 0, 1 + i)).toLocaleDateString('en-US', { dateStyle: 'long', timeZone: 'UTC' });
		const exactDates = await getCompleted('focus-records', exact);
		const shortDates = await getCompleted('focus-records', short);
		smallestFirst.forEach(({ name }, i) => {
			assert.strictEqual(exactDates[name], label(i), name);
			// A day later, and the biggest one never
			assert.strictEqual(shortDates[name], i === smallestFirst.length - 1 ? undefined : label(i + 1), name);
		});
	});

	test('a session that crosses midnight can complete one on its second day', async () => {
		const user = await createUser();
		// 30 minutes on Jan 1 and 40 on Jan 2 in New York
		await insertFocusRecords([
			makeFocusRecord(user._id, '2025-01-02T04:30:00Z', '2025-01-02T05:40:00Z', { crossesMidnight: true }),
		]);
		assert.deepStrictEqual(await getCompleted('focus-records', user, { timezone: NEW_YORK }), {
			'Focus 1 Hour': 'January 2, 2025',
		});
	});

	describe('filters', () => {
		test('only count the matching sessions, and only the matching tasks in them', async () => {
			const user = await createUser();
			await insertFocusRecords([
				makeFocusRecord(user._id, '2025-01-06T10:00:00Z', '2025-01-06T12:00:00Z', {
					tasks: [
						{ taskId: 'a', projectId: 'p1', end: '2025-01-06T10:30:00Z' },
						{ taskId: 'b', projectId: 'p2', start: '2025-01-06T10:30:00Z' },
					],
				}),
				session(user, '2025-01-08T10:00:00Z', HOUR, {
					source: 'FocusRecordTide',
					tasks: [{ projectId: 'p1', duration: HOUR }],
				}),
			]);

			const cases: [Record<string, unknown>, string | null][] = [
				[{}, 'January 6, 2025'],
				[{ 'projects-ticktick': 'p1' }, 'January 8, 2025'],
				[{ 'projects-ticktick': 'p2' }, 'January 6, 2025'],
				[{ 'task-id': 'a' }, null],
				[{ 'start-date': 'Jan 7, 2025' }, 'January 8, 2025'],
				[{ 'end-date': 'Jan 5, 2025' }, null],
				[{ 'focus-apps': 'tide-ios-app' }, 'January 8, 2025'],
			];
			for (const [query, date] of cases) {
				const completed = await getCompleted('focus-records', user, query);
				assert.strictEqual(completed['Focus 1 Hour'] ?? null, date, JSON.stringify(query));
			}
		});

		test('by date leave out the part of a session on other days', async () => {
			const user = await createUser();
			await insertFocusRecords([
				makeFocusRecord(user._id, '2025-01-01T22:00:00Z', '2025-01-02T00:30:00Z', { crossesMidnight: true }),
			]);
			assert.deepStrictEqual(await getCompleted('focus-records', user, { 'start-date': 'Jan 2, 2025' }), {});
			assert.deepStrictEqual(await getCompleted('focus-records', user, { 'end-date': 'Jan 1, 2025' }), {
				'Focus 1 Hour': 'January 1, 2025',
			});
		});

		test(
			'by the same dates in every year count every year',
			{ todo: 'Known bug: only the year of the picked dates counts, unlike for completed tasks' },
			async () => {
				const user = await createUser();
				await insertFocusRecords([
					session(user, '2022-12-05T10:00:00Z', HOUR),
					session(user, '2024-12-05T10:00:00Z', 4 * HOUR),
				]);
				const query = { 'start-date': 'Dec 1, 2024', 'end-date': 'Dec 31, 2024', 'year-agnostic': true };
				assert.deepStrictEqual(await getCompleted('focus-records', user, query), {
					'Focus 1 Hour': 'December 5, 2022',
					'Focus 5 Hours': 'December 5, 2024',
				});
			}
		);
	});
});

describe('GET /tasks/challenges', () => {
	test('are completed on the day the total got there', async () => {
		const user = await createUser();
		// The totals are 9, 10, 24 and 100
		await completeTasks(user, '2025-03-10T10:00:00Z', 76);
		await completeTasks(user, '2024-12-31T10:00:00Z', 9);
		await completeTasks(user, '2025-01-02T10:00:00Z', 1);
		await completeTasks(user, '2025-02-03T10:00:00Z', 14);
		await insertTasks([makeTask(user._id, null)]);

		assert.deepStrictEqual(await getCompleted('tasks', user), {
			'Complete 1 Task': 'December 31, 2024',
			'Complete 10 Tasks': 'January 2, 2025',
			'Complete 25 Tasks': 'March 10, 2025',
			'Complete 50 Tasks': 'March 10, 2025',
			'Complete 100 Tasks': 'March 10, 2025',
		});
	});

	test('use the day in the time zone', async () => {
		const user = await createUser();
		await completeTasks(user, '2025-01-06T03:00:00Z', 1);
		assert.deepStrictEqual(await getCompleted('tasks', user, { timezone: NEW_YORK }), {
			'Complete 1 Task': 'January 5, 2025',
		});
	});

	test('only count the tasks that match the filters', async () => {
		const user = await createUser();
		await completeTasks(user, '2022-01-06T10:00:00Z', 1, { projectId: 'p1' });
		await completeTasks(user, '2023-02-06T10:00:00Z', 1, { projectId: 'p2', title: 'Piano' });
		await completeTasks(user, '2024-01-06T10:00:00Z', 1, { projectId: 'p2', source: 'TaskTodoist' });

		const cases: [Record<string, unknown>, string][] = [
			[{}, 'January 6, 2022'],
			[{ 'projects-ticktick': 'p2' }, 'February 6, 2023'],
			[{ search: 'piano' }, 'February 6, 2023'],
			[{ 'to-do-list-apps': 'Todoist' }, 'January 6, 2024'],
			[{ 'start-date': 'Jan 1, 2024' }, 'January 6, 2024'],
			[{ 'start-date': 'Jan 1, 2024', 'end-date': 'Jan 31, 2024', 'year-agnostic': true }, 'January 6, 2022'],
		];
		for (const [query, date] of cases) {
			const completed = await getCompleted('tasks', user, query);
			assert.deepStrictEqual(completed, { 'Complete 1 Task': date }, JSON.stringify(query));
		}
	});
});

describe('both challenge routes', () => {
	const kinds: [Kind, string, { name: string }[]][] = [
		['focus-records', 'focus', DEFAULT_TOTAL_FOCUS_HOURS_CHALLENGES],
		['tasks', 'tasks', DEFAULT_TOTAL_COMPLETED_TASKS_CHALLENGES],
	];

	test('list every challenge from most to least, not completed for a new user', async () => {
		const user = await createUser();
		for (const [kind, type, all] of kinds) {
			const challenges = await getChallenges(kind, user);
			assert.deepStrictEqual(
				challenges.map(({ name }) => name),
				all.map(({ name }) => name)
			);
			assert.ok(challenges.every((challenge) => challenge.type === type && challenge.completedDate === null));
		}
	});

	test('require a login', async () => {
		for (const [kind] of kinds) {
			assert.strictEqual((await get(`/${kind}/challenges`)).status, 401);
		}
	});

	test('never count another user’s sessions or tasks', async () => {
		const [user, other] = [await createUser(), await createUser()];
		const add = async (owner: User, day: string) => {
			await insertFocusRecords([session(owner, `${day}T10:00:00Z`, 3 * HOUR, { id: 'same' })]);
			await insertTasks([makeTask(owner._id, `${day}T10:00:00Z`, { id: 'same' })]);
			await completeTasks(owner, `${day}T10:00:00Z`, 5);
		};
		await add(user, '2025-01-06');
		await add(other, '2025-01-01');

		// Together they would be enough for the next challenges, and the first ones would be 5 days earlier
		assert.deepStrictEqual(await getCompleted('focus-records', user), { 'Focus 1 Hour': 'January 6, 2025' });
		assert.deepStrictEqual(await getCompleted('tasks', user), { 'Complete 1 Task': 'January 6, 2025' });
	});
});
