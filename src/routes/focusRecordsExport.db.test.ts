import { describe, test } from 'node:test';
import assert from 'node:assert';
import type { Types } from 'mongoose';
import {
	createSettings,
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

interface ExportedRecord {
	id: string;
	tasks: { taskId: string; title: string }[];
}
interface Group {
	groupName: string;
	totalDuration: number;
	records: ExportedRecord[];
	emotionCounts: Record<string, number>;
}

// 'morning' is 40 minutes on 'api', a subtask of 'app', then 20 on 'book', whose task was deleted. 'noon' is 30 on 'app'.
const seedFor = async (userId: Types.ObjectId, name = '') => {
	await insertProjects([
		makeProject(userId, 'work', { name: `Work${name}` }),
		makeProject(userId, 'reading', { name: `Reading${name}` }),
	]);
	await insertTasks([
		makeTask(userId, null, { id: 'app', title: `App${name}`, projectId: 'work' }),
		makeTask(userId, null, {
			id: 'api',
			title: `API${name}`,
			projectId: 'work',
			parentId: 'app',
			ancestorIds: ['api', 'app'],
		}),
	]);
	await insertFocusRecords([
		makeFocusRecord(userId, '2026-03-10T10:00:00Z', '2026-03-10T11:00:00Z', {
			id: 'morning',
			note: 'two words',
			emotions: [{ emotion: 'joy', score: 1 }],
			tasks: [
				{
					taskId: 'api',
					title: 'Old API name',
					projectId: 'work',
					projectName: 'Old work name',
					ancestorIds: ['api', 'app'],
					end: '2026-03-10T10:40:00Z',
				},
				{
					taskId: 'book',
					title: `Novel${name}`,
					projectId: 'reading',
					projectName: 'Reading',
					start: '2026-03-10T10:40:00Z',
				},
			],
		}),
		makeFocusRecord(userId, '2026-03-10T12:00:00Z', '2026-03-10T12:30:00Z', {
			id: 'noon',
			tasks: [{ taskId: 'app', title: 'App', projectId: 'work', projectName: 'Work' }],
		}),
	]);
};

const seed = async () => {
	const [user, other] = [await createUser(), await createUser()];
	await seedFor(other._id, ' (not yours)');
	await createSettings(other._id, { pages: { focusRecords: { onlyExportTasksWithNoParent: false } } });
	await seedFor(user._id);
	return user;
};

const exportRecords = async (token: string, query: Record<string, unknown> = {}) => {
	const { status, body } = await get('/focus-records/export', token, query);
	assert.strictEqual(status, 200, JSON.stringify(body));
	assert.ok(!JSON.stringify(body).includes('not yours'));
	return body;
};

// Each group's name, minutes and record ids
const summarize = (grouped: Record<string, Group>) =>
	Object.fromEntries(
		Object.entries(grouped).map(([id, { groupName, totalDuration, records }]) => [
			id,
			[groupName, totalDuration / MINUTE, records.map((record) => record.id)],
		])
	);

const taskTitles = (records: ExportedRecord[]) => records.map(({ tasks }) => tasks.map(({ title }) => title));

describe('GET /focus-records/export without groups', () => {
	test('has every record, newest first, with totals', async () => {
		const { token } = await seed();
		const body = await exportRecords(token);
		assert.deepStrictEqual(
			body.records.map(({ id }: ExportedRecord) => id),
			['noon', 'morning']
		);
		assert.strictEqual(body.totalRecords, 2);
		assert.strictEqual(body.totalDuration, 1.5 * HOUR);
		assert.deepStrictEqual(body.emotionCounts, { joy: 1, none: 1 });
		assert.deepStrictEqual(body.noteStats, { totalCharacters: 9, totalWords: 2 });
	});

	test('isn’t cut into pages', async () => {
		const user = await createUser();
		await insertFocusRecords(
			Array.from({ length: 30 }, () => makeFocusRecord(user._id, '2026-03-10T10:00:00Z', '2026-03-10T11:00:00Z'))
		);
		assert.strictEqual((await exportRecords(user.token, { limit: 5, page: 1 })).records.length, 30);
	});

	test('titles have the task’s current name, its parents and its project', async () => {
		const { token } = await seed();
		const { records } = await exportRecords(token, { 'sort-by': 'Oldest' });
		assert.deepStrictEqual(taskTitles(records), [
			['**API** > App - (Work)', '**Novel** - (Reading)'],
			['**App** - (Work)'],
		]);
	});

	test('a deleted project keeps the name saved with the record, and focus apps use their own', async () => {
		const user = await createUser();
		await insertFocusRecords([
			makeFocusRecord(user._id, '2026-03-10T10:00:00Z', '2026-03-10T11:00:00Z', {
				tasks: [
					{ taskId: 'a', title: 'A', projectId: 'gone', projectName: 'Garden' },
					{ taskId: 'b', title: 'B', projectId: 'FocusRecordForest', projectName: 'x' },
					{ taskId: 'c', title: 'C', projectId: 'FocusRecordBeFocused', projectName: 'x' },
				],
			}),
		]);
		const { records } = await exportRecords(user.token);
		assert.deepStrictEqual(taskTitles(records), [['**A** - (Garden)', '**B** - (Forest)', '**C** - (Be Focused)']]);
	});

	test('follows the page’s filters and cuts sessions to the date range', async () => {
		const user = await seed();
		await insertFocusRecords([
			makeFocusRecord(user._id, '2026-03-20T23:15:00Z', '2026-03-21T01:00:00Z', {
				id: 'night',
				crossesMidnight: true,
				tasks: [{ taskId: 'walk', projectId: 'health' }],
			}),
		]);
		const work = await exportRecords(user.token, { 'projects-ticktick': 'work', search: 'novel' });
		assert.deepStrictEqual(taskTitles(work.records), [['**API** > App - (Work)']]);
		assert.strictEqual(work.totalDuration, 40 * MINUTE);

		const day = await exportRecords(user.token, { 'start-date': 'March 20, 2026', 'end-date': 'March 20, 2026' });
		assert.deepStrictEqual([day.totalRecords, day.totalDuration], [1, 45 * MINUTE]);
	});
});

describe('GET /focus-records/export with groups', () => {
	test('by project, each group only has its own tasks and time', async () => {
		const { token } = await seed();
		const { grouped, totalRecords, totalDuration } = await exportRecords(token, { 'group-by': 'project' });
		assert.deepStrictEqual(summarize(grouped), {
			work: ['Work', 70, ['noon', 'morning']],
			reading: ['Reading', 20, ['morning']],
		});
		assert.deepStrictEqual(taskTitles(grouped.work.records), [['**App** - (Work)'], ['**API** > App - (Work)']]);
		assert.deepStrictEqual(grouped.work.emotionCounts, { joy: 1, none: 1 });
		assert.deepStrictEqual(grouped.reading.emotionCounts, { joy: 1 });
		assert.deepStrictEqual([totalRecords, totalDuration], [2, 1.5 * HOUR]);
	});

	test('by project, focus apps, deleted projects and tasks without a project get a group', async () => {
		const user = await createUser();
		const [start, end] = ['2026-03-10T10:00:00Z', '2026-03-10T11:00:00Z'];
		await insertFocusRecords([
			makeFocusRecord(user._id, start, end, { id: 'one', tasks: [{ projectId: 'FocusRecordTide' }] }),
			makeFocusRecord(user._id, start, end, { id: 'two', tasks: [{ projectId: 'gone' }] }),
			makeFocusRecord(user._id, start, end, { id: 'three', tasks: [{ projectId: '' }] }),
		]);
		const { grouped } = await exportRecords(user.token, { 'group-by': 'project' });
		assert.deepStrictEqual(summarize(grouped), {
			FocusRecordTide: ['Tide', 60, ['one']],
			gone: ['gone', 60, ['two']],
			'no-project-id': ['No Project ID', 60, ['three']],
		});
	});

	test('by emotion, a session is in the group of each of its emotions', async () => {
		const user = await seed();
		await insertFocusRecords([
			makeFocusRecord(user._id, '2026-03-10T14:00:00Z', '2026-03-10T14:10:00Z', {
				id: 'afternoon',
				emotions: [
					{ emotion: 'joy', score: 0.5 },
					{ emotion: 'fear', score: 0.4 },
				],
			}),
		]);
		const { grouped } = await exportRecords(user.token, { 'group-by': 'emotion' });
		assert.deepStrictEqual(summarize(grouped), {
			joy: ['JOY', 70, ['afternoon', 'morning']],
			fear: ['FEAR', 10, ['afternoon']],
			none: ['NONE', 30, ['noon']],
		});
	});

	describe('by task', () => {
		const withSubtasks = { 'task-id-include-focus-records-from-subtasks': 'true' };
		const saveSetting = (userId: Types.ObjectId, onlyExportTasksWithNoParent: boolean) =>
			createSettings(userId, { pages: { focusRecords: { onlyExportTasksWithNoParent } } });

		const app = ['App', 30, ['noon']];
		const appWithSubtasks = ['App', 70, ['noon', 'morning']];
		const api = ['API', 40, ['morning']];
		const cases: [string, boolean | undefined, object, Record<string, unknown[]>][] = [
			['leaves subtasks out by default', undefined, {}, { app }],
			['leaves subtasks out when the setting is on', true, {}, { app }],
			['adds subtasks to their parent’s group when asked', true, withSubtasks, { app: appWithSubtasks }],
			['gives subtasks their own group when the setting is off', false, {}, { app, api }],
			['can do both', false, withSubtasks, { app: appWithSubtasks, api }],
		];
		for (const [name, setting, query, expected] of cases) {
			test(name, async () => {
				const user = await seed();
				if (setting !== undefined) await saveSetting(user._id, setting);
				const { grouped } = await exportRecords(user.token, { 'group-by': 'task', ...query });
				const { book, ...groups } = summarize(grouped);
				assert.deepStrictEqual(groups, expected);
				// A deleted task can't be known to have a parent, so it always has a group
				assert.deepStrictEqual(book.slice(1), [20, ['morning']]);
			});
		}

		test('a deleted task’s group has the name saved with the record', async () => {
			const { token } = await seed();
			const { grouped } = await exportRecords(token, { 'group-by': 'task' });
			assert.strictEqual(grouped.book.groupName, 'Novel');
		});
	});
});
