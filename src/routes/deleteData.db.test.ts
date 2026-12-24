import { beforeEach, describe, test } from 'node:test';
import assert from 'node:assert';
import type { Types } from 'mongoose';
import FocusRecord from '../models/FocusRecord';
import Project from '../models/ProjectModel';
import ProjectGroupTickTick from '../models/ProjectGroupModel';
import SyncMetadata from '../models/SyncMetadataModel';
import Task from '../models/TaskModel';
import {
	createSettings,
	createUser,
	insertFocusRecords,
	insertProjects,
	insertTasks,
	makeFocusRecord,
	makeProject,
	makeTask,
} from '../test-utils/factories';
import { call, get, useTestApp } from '../test-utils/testApp';

useTestApp();

const FOCUS_SYNCS = [
	'beFocusedFocusRecords',
	'forestFocusRecords',
	'sessionFocusRecords',
	'tickTickFocusRecords',
	'tideFocusRecords',
];
const TASK_SYNCS = ['tickTickTasks', 'todoistTasks'];
const PROJECT_SYNCS = ['sessionProjects', 'tickTickProjects', 'todoistProjects'];
const PROJECT_GROUP_SYNCS = ['tickTickProjectGroups'];
const ALL_SYNCS = [...FOCUS_SYNCS, ...TASK_SYNCS, ...PROJECT_SYNCS, ...PROJECT_GROUP_SYNCS];

// Everything a user starts with. Both users have exactly the same ids.
const EVERYTHING = {
	focusRecords: ['f1', 'f2', 'f3'],
	tasks: ['t1', 't2', 't3'],
	projects: ['p1', 'p2'],
	projectGroups: ['g1'],
	syncs: [...ALL_SYNCS].sort(),
};

const seed = async (userId: Types.ObjectId) => {
	await insertFocusRecords(
		EVERYTHING.focusRecords.map((id) =>
			makeFocusRecord(userId, '2026-03-02T10:00:00Z', '2026-03-02T11:00:00Z', { id })
		)
	);
	await insertTasks(EVERYTHING.tasks.map((id) => makeTask(userId, '2026-03-02T10:00:00Z', { id })));
	await insertProjects(EVERYTHING.projects.map((id) => makeProject(userId, id)));
	await ProjectGroupTickTick.create({ id: 'g1', userId, name: 'Group 1' });
	await SyncMetadata.insertMany(ALL_SYNCS.map((syncType) => ({ userId, syncType, lastSyncTime: new Date() })));
	await createSettings(userId, { theme: { color: 'red-500' } });
};

// What a user has left
const remaining = async (userId: Types.ObjectId) => {
	const ids = (documents: { id?: string }[]) => documents.map(({ id }) => id).sort();
	return {
		focusRecords: ids(await FocusRecord.find({ userId }).lean()),
		tasks: ids(await Task.find({ userId }).lean()),
		projects: ids(await Project.find({ userId }).lean()),
		projectGroups: ids(await ProjectGroupTickTick.find({ userId }).lean()),
		syncs: (await SyncMetadata.find({ userId }).lean()).map(({ syncType }) => syncType).sort(),
	};
};

const without = (syncs: string[]) => EVERYTHING.syncs.filter((sync) => !syncs.includes(sync));

describe('deleting data', () => {
	let user: Awaited<ReturnType<typeof createUser>>;
	let otherUser: Awaited<ReturnType<typeof createUser>>;

	beforeEach(async () => {
		user = await createUser();
		otherUser = await createUser();
		await seed(user._id);
		await seed(otherUser._id);
	});

	for (const { path, deletedCount, syncsDeleted, left } of [
		{
			path: '/delete/focus-records',
			deletedCount: 3,
			syncsDeleted: 5,
			left: { focusRecords: [], syncs: without(FOCUS_SYNCS) },
		},
		{ path: '/delete/tasks', deletedCount: 3, syncsDeleted: 2, left: { tasks: [], syncs: without(TASK_SYNCS) } },
		{
			path: '/delete/projects',
			deletedCount: 2,
			syncsDeleted: 3,
			left: { projects: [], syncs: without(PROJECT_SYNCS) },
		},
		{
			path: '/delete/project-groups',
			deletedCount: 1,
			syncsDeleted: 1,
			left: { projectGroups: [], syncs: without(PROJECT_GROUP_SYNCS) },
		},
	]) {
		test(`${path} deletes only those, with their sync times, and only for the caller`, async () => {
			const { status, body } = await call('DELETE', path, { token: user.token });

			assert.strictEqual(status, 200);
			assert.strictEqual(body.deletedCount, deletedCount);
			assert.strictEqual(body.syncMetadataDeleted, syncsDeleted);
			assert.deepStrictEqual(await remaining(user._id), { ...EVERYTHING, ...left });
			assert.deepStrictEqual(await remaining(otherUser._id), EVERYTHING);

			// Nothing is left to delete, which isn't an error
			const again = await call('DELETE', path, { token: user.token });
			assert.strictEqual(again.status, 200);
			assert.strictEqual(again.body.deletedCount, 0);
		});
	}

	test('/delete/all deletes everything but the settings, and only for the caller', async () => {
		const { status, body } = await call('DELETE', '/delete/all', { token: user.token });

		assert.strictEqual(status, 200);
		assert.deepStrictEqual(body.deletedCounts, {
			focusRecords: 3,
			tasks: 3,
			projects: 2,
			projectGroups: 1,
			syncMetadata: 11,
		});
		assert.deepStrictEqual(await remaining(user._id), {
			focusRecords: [],
			tasks: [],
			projects: [],
			projectGroups: [],
			syncs: [],
		});
		assert.strictEqual((await get('/user-settings', user.token)).body.theme.color, 'red-500');
		assert.deepStrictEqual(await remaining(otherUser._id), EVERYTHING);
	});

	test('one focus record can be deleted, leaving the rest and the other user’s with the same id', async () => {
		const { status, body } = await call('DELETE', '/delete/focus-record/f2', { token: user.token });

		assert.strictEqual(status, 200);
		assert.strictEqual(body.deletedCount, 1);
		assert.deepStrictEqual(await remaining(user._id), { ...EVERYTHING, focusRecords: ['f1', 'f3'] });
		assert.deepStrictEqual(await remaining(otherUser._id), EVERYTHING);
	});

	test('a focus record that doesn’t exist or belongs to someone else is not found', async () => {
		await insertFocusRecords([
			makeFocusRecord(otherUser._id, '2026-03-02T10:00:00Z', '2026-03-02T11:00:00Z', { id: 'theirs' }),
		]);

		for (const id of ['nope', 'theirs']) {
			const { status, body } = await call('DELETE', `/delete/focus-record/${id}`, { token: user.token });
			assert.strictEqual(status, 404);
			assert.strictEqual(body.message, 'Focus record not found');
		}
		assert.deepStrictEqual((await remaining(otherUser._id)).focusRecords, ['f1', 'f2', 'f3', 'theirs']);
	});

	test('several tasks can be deleted by id, ignoring ones the caller doesn’t have', async () => {
		await insertTasks([makeTask(otherUser._id, '2026-03-02T10:00:00Z', { id: 'theirs' })]);

		const { status, body } = await call('POST', '/delete/tasks/bulk-delete', {
			token: user.token,
			body: { taskIds: ['t1', 't3', 'nope', 'theirs'] },
		});

		assert.strictEqual(status, 200);
		assert.strictEqual(body.deletedCount, 2);
		assert.deepStrictEqual(await remaining(user._id), { ...EVERYTHING, tasks: ['t2'] });
		assert.deepStrictEqual((await remaining(otherUser._id)).tasks, ['t1', 't2', 't3', 'theirs']);
	});

	test('deleting tasks by id needs a list with something in it', async () => {
		for (const body of [{}, { taskIds: [] }, { taskIds: 't1' }, { taskIds: null }]) {
			const answer = await call('POST', '/delete/tasks/bulk-delete', { token: user.token, body });
			assert.strictEqual(answer.status, 400, JSON.stringify(body));
			assert.strictEqual(answer.body.message, 'taskIds must be a non-empty array');
		}
		// Something that isn't an id never matches everything
		const { status } = await call('POST', '/delete/tasks/bulk-delete', {
			token: user.token,
			body: { taskIds: [{ $ne: '' }] },
		});
		assert.ok(status >= 400);
		assert.deepStrictEqual(await remaining(user._id), EVERYTHING);
	});

	test('every route needs a login', async () => {
		for (const path of ['focus-record/f1', 'focus-records', 'tasks', 'projects', 'project-groups', 'all']) {
			assert.strictEqual((await call('DELETE', `/delete/${path}`)).status, 401, path);
		}
		const bulk = await call('POST', '/delete/tasks/bulk-delete', { body: { taskIds: ['t1'] } });
		assert.strictEqual(bulk.status, 401);
		assert.deepStrictEqual(await remaining(user._id), EVERYTHING);
	});
});
