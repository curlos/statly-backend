import { describe, test } from 'node:test';
import assert from 'node:assert';
import type { Types } from 'mongoose';
import ProjectGroup from '../models/ProjectGroupModel';
import { createUser, insertProjects, makeProject } from '../test-utils/factories';
import { get, useTestApp } from '../test-utils/testApp';

useTestApp();

const makeGroup = (userId: Types.ObjectId, id: string, name: string) => ({
	id,
	userId,
	source: 'ProjectGroupTickTick',
	name,
	sortOrder: 5,
	viewMode: 'list',
});

const byId = (a: { id: string }, b: { id: string }) => a.id.localeCompare(b.id);

describe('GET /projects', () => {
	const seed = async () => {
		const [user, other] = [await createUser(), await createUser()];
		await insertProjects([
			makeProject(user._id, 'work', { name: 'Work', groupId: 'group-1', sortOrder: 5, viewMode: 'kanban' }),
			makeProject(user._id, 'old', { name: 'Old', closed: true, source: 'ProjectTodoist' }),
			makeProject(other._id, 'work', { name: 'Not yours' }),
			makeProject(other._id, 'secret', { name: 'Not yours' }),
		]);
		return user;
	};

	test('gives the user’s own projects, closed ones too, with only the main fields', async () => {
		const user = await seed();
		const { status, body } = await get('/projects', user.token);
		assert.strictEqual(status, 200);
		const projects = body.map(({ _id, ...project }: { _id: string; id: string }) => project).sort(byId);
		assert.deepStrictEqual(projects, [
			{ id: 'old', source: 'ProjectTodoist', name: 'Old', color: '#ff0000', closed: true },
			{
				id: 'work',
				source: 'ProjectTickTick',
				name: 'Work',
				color: '#ff0000',
				closed: false,
				groupId: 'group-1',
			},
		]);
	});

	test('gives every field with fullData, still only for the user’s own', async () => {
		const user = await seed();
		const { body } = await get('/projects', user.token, { fullData: 'true' });
		assert.deepStrictEqual(body.map(({ id }: { id: string }) => id).sort(), ['old', 'work']);
		const work = body.find(({ id }: { id: string }) => id === 'work');
		assert.strictEqual(work.name, 'Work');
		assert.strictEqual(work.sortOrder, 5);
		assert.strictEqual(work.viewMode, 'kanban');
	});
});

describe('GET /projects/project-groups', () => {
	const seed = async () => {
		const [user, other] = [await createUser(), await createUser()];
		await ProjectGroup.collection.insertMany([
			makeGroup(user._id, 'group-1', 'Mine'),
			makeGroup(other._id, 'group-1', 'Not yours'),
			makeGroup(other._id, 'group-2', 'Not yours'),
		]);
		return user;
	};

	test('gives the user’s own groups with only the main fields', async () => {
		const user = await seed();
		const { status, body } = await get('/projects/project-groups', user.token);
		assert.strictEqual(status, 200);
		assert.strictEqual(body.length, 1);
		const { _id, ...group } = body[0];
		assert.deepStrictEqual(group, { id: 'group-1', source: 'ProjectGroupTickTick', name: 'Mine' });
	});

	test('gives every field with fullData, still only for the user’s own', async () => {
		const user = await seed();
		const { body } = await get('/projects/project-groups', user.token, { fullData: 'true' });
		assert.strictEqual(body.length, 1);
		assert.strictEqual(body[0].name, 'Mine');
		assert.strictEqual(body[0].sortOrder, 5);
		assert.strictEqual(body[0].viewMode, 'list');
	});
});

test('a new user has no projects or groups', async () => {
	const { token } = await createUser();
	for (const path of ['/projects', '/projects/project-groups']) {
		assert.deepStrictEqual((await get(path, token)).body, []);
	}
});

test('needs a login', async () => {
	for (const path of ['/projects', '/projects/project-groups']) {
		assert.strictEqual((await get(path)).status, 401);
	}
});
