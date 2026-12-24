import { beforeEach, describe, test } from 'node:test';
import assert from 'node:assert';
import type { Types } from 'mongoose';
import ProjectGroupTickTick from '../models/ProjectGroupModel';
import UserSettings from '../models/UserSettingsModel';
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
import { decrypt, encrypt } from '../utils/encryption.utils';

useTestApp();

const COOKIE = 'my-ticktick-cookie';

let user: Awaited<ReturnType<typeof createUser>>;
let otherUser: Awaited<ReturnType<typeof createUser>>;

beforeEach(async () => {
	user = await createUser();
	otherUser = await createUser();
	await createSettings(user._id);
	await createSettings(otherUser._id, { theme: { color: 'green-500' } });
});

const getSettings = async (token = user.token) => (await get('/user-settings', token)).body;
const edit = (body: object, token = user.token) => call('PUT', '/user-settings/edit', { token, body });
const savedCookie = async (userId: Types.ObjectId) => (await UserSettings.findOne({ userId }).lean())!.tickTickCookie;

const makeRing = (id: string, fields: object = {}) => ({
	id,
	name: `Ring ${id}`,
	isActive: true,
	createdAt: '2026-03-02T10:00:00.000Z',
	updatedAt: '2026-03-02T10:00:00.000Z',
	...fields,
});

describe('reading settings', () => {
	test('gives each user their own', async () => {
		await edit({ theme: { color: 'red-500' } });
		assert.strictEqual((await getSettings()).theme.color, 'red-500');
		assert.strictEqual((await getSettings(otherUser.token)).theme.color, 'green-500');
	});

	test('says whether a TickTick cookie is set but never gives it', async () => {
		assert.strictEqual((await getSettings()).tickTickCookieSet, false);

		const encrypted = encrypt(COOKIE);
		await UserSettings.updateOne({ userId: user._id }, { tickTickCookie: encrypted });

		const { body, text } = await get('/user-settings', user.token);
		assert.strictEqual(body.tickTickCookieSet, true);
		assert.ok(!('tickTickCookie' in body));
		assert.ok(!text.includes(encrypted) && !text.includes(COOKIE));
	});

	test('is not found for a user without settings', async () => {
		const { token } = await createUser();
		assert.strictEqual((await get('/user-settings', token)).status, 404);
		assert.strictEqual((await edit({ autoSyncEnabled: true }, token)).status, 404);
		assert.strictEqual((await get('/user-settings', token)).status, 404);
	});

	test('every route needs a login', async () => {
		assert.strictEqual((await get('/user-settings')).status, 401);
		assert.strictEqual((await get('/user-settings/document-counts')).status, 401);
		assert.strictEqual((await call('PUT', '/user-settings/edit', { body: { theme: {} } })).status, 401);
	});
});

describe('changing settings', () => {
	test('one page setting changes without touching the others', async () => {
		await edit({ 'pages.focusRecords.showMedals': true, 'pages.completedTasks.maxDaysPerPage': 14 });

		const { status, body } = await edit({ 'pages.focusRecords.maxFocusRecordsPerPage': 50 });

		assert.strictEqual(status, 200);
		assert.deepStrictEqual(body, await getSettings());
		assert.strictEqual(body.pages.focusRecords.maxFocusRecordsPerPage, 50);
		assert.strictEqual(body.pages.focusRecords.showMedals, true);
		assert.strictEqual(body.pages.completedTasks.maxDaysPerPage, 14);
		assert.strictEqual(
			(await getSettings(otherUser.token)).pages.focusRecords.maxFocusRecordsPerPage,
			25,
			'the other user keeps the default'
		);
	});

	test('saved settings of the removed Forest page survive saving all the pages', async () => {
		const forest = { landStyle: 'desert', hemisphere: 'southern', projectTrees: { 'project-1': 'oak' } };
		await edit({ 'pages.forest': forest });
		const { pages } = await getSettings();
		await edit({ pages: { ...pages, medals: { selectedMedalCardImage: { focus: 'a', tasks: 'b' } } } });

		const saved = (await getSettings()).pages;
		assert.strictEqual(saved.medals.selectedMedalCardImage.focus, 'a');
		assert.deepStrictEqual(saved.forest, forest);
	});

	test('forest settings can be changed one at a time, including each project’s tree', async () => {
		await edit({ 'pages.forest.landStyle': 'desert' });
		await edit({ 'pages.forest.projectTrees': { 'project-1': 'oak', 'project-2': 'pine' } });
		const { body } = await edit({ 'pages.forest.hemisphere': 'south' });

		const forest = {
			landStyle: 'desert',
			hemisphere: 'south',
			projectTrees: { 'project-1': 'oak', 'project-2': 'pine' },
		};
		assert.deepStrictEqual(body.pages.forest, forest);
		assert.deepStrictEqual((await getSettings()).pages.forest, forest);
	});

	test('focus goal rings can be added, changed and removed', async () => {
		await edit({
			'pages.focusHoursGoal.rings': [
				makeRing('a', { goalSeconds: 7200, projects: { 'project-1': true }, restDays: { '2026-03-01': true } }),
				makeRing('b'),
			],
		});
		const added = (await getSettings()).pages.focusHoursGoal.rings;
		assert.deepStrictEqual(
			added.map(({ id }: { id: string }) => id),
			['a', 'b']
		);
		assert.strictEqual(added[0].goalSeconds, 7200);
		assert.deepStrictEqual(added[0].projects, { 'project-1': true });
		assert.deepStrictEqual(added[0].restDays, { '2026-03-01': true });

		await edit({ 'pages.focusHoursGoal.rings': [makeRing('b', { name: 'Renamed', isActive: false })] });
		const changed = (await getSettings()).pages.focusHoursGoal.rings;
		assert.strictEqual(changed.length, 1);
		assert.strictEqual(changed[0].name, 'Renamed');
		assert.strictEqual(changed[0].isActive, false);
	});

	test('a TickTick cookie is saved encrypted and only reported as set', async () => {
		const { status, body, text } = await edit({ tickTickCookie: COOKIE });

		assert.strictEqual(status, 200);
		assert.strictEqual(body.tickTickCookieSet, true);
		assert.ok(!('tickTickCookie' in body));
		assert.ok(!text.includes(COOKIE));

		const saved = (await savedCookie(user._id))!;
		assert.ok(!saved.includes(COOKIE));
		assert.strictEqual(decrypt(saved), COOKIE);
		assert.strictEqual((await getSettings(otherUser.token)).tickTickCookieSet, false);
	});

	test('changing something else keeps the cookie, and an empty one removes it', async () => {
		await edit({ tickTickCookie: COOKIE });
		assert.strictEqual((await edit({ autoSyncEnabled: true })).body.tickTickCookieSet, true);
		assert.strictEqual(decrypt((await savedCookie(user._id))!), COOKIE);

		assert.strictEqual((await edit({ tickTickCookie: '' })).body.tickTickCookieSet, false);
		assert.strictEqual((await getSettings()).tickTickCookieSet, false);
	});

	test('values of the wrong type are refused and nothing changes', async () => {
		const before = await getSettings();
		for (const body of [
			{ 'pages.focusRecords.maxFocusRecordsPerPage': 'lots' },
			{ autoSyncEnabled: 'maybe' },
			{ tickTickCookie: 123 },
			{ tickTickCookie: false },
			{ tickTickCookie: { a: 1 } },
			{ 'pages.focusHoursGoal.rings': [makeRing('a', { goalSeconds: 'an hour' })] },
		]) {
			const { status, body: answer } = await edit(body);
			assert.strictEqual(status, 400, JSON.stringify(body));
			assert.ok(answer.message);
		}
		assert.deepStrictEqual(await getSettings(), before);
	});

	for (const [name, body] of [
		['a goal of 0 days', { 'pages.focusHoursGoal.combinedRingsSettings.goalDays': 0 }],
		['a ring without an id', { 'pages.focusHoursGoal.rings': [{ name: 'No id', isActive: true }] }],
	] as const) {
		test(`${name} is refused`, { todo: 'Known bug: 0 goal days and a ring without an id are saved' }, async () => {
			assert.strictEqual((await edit(body)).status, 400);
		});
	}

	test('a cookie is encrypted whatever it looks like', async () => {
		const cookie = 'ab'.repeat(100);
		await edit({ tickTickCookie: cookie });
		assert.strictEqual(decrypt((await savedCookie(user._id))!), cookie);
	});

	test('only settings can be changed, and anything else that is sent is ignored', async () => {
		const saved = () => UserSettings.findOne({ userId: user._id }).select('-updatedAt').lean();
		const before = await saved();
		const other = otherUser._id.toString();

		for (const body of [
			{ $set: { userId: other, tickTickCookie: 'plain' } },
			{ $unset: { theme: 1 } },
			{ $rename: { theme: 'pages' } },
			{ _id: other },
			{ source: 'x' },
			{ createdAt: '2020-01-01' },
			{ 'tickTickCookie.a': 'plain' },
			{ 'pages.$[]': 'x' },
			{ 'theme.__proto__.color': 'x' },
		]) {
			const { status } = await edit(body);
			assert.strictEqual(status, 200, JSON.stringify(body));
			assert.deepStrictEqual(await saved(), before, JSON.stringify(body));
		}
	});

	test('settings that don’t exist are ignored', async () => {
		const { status } = await edit({ notASetting: 'x', autoSyncEnabled: true });
		const settings = await getSettings();
		assert.strictEqual(status, 200);
		assert.ok(!('notASetting' in settings));
		assert.strictEqual(settings.autoSyncEnabled, true);
	});

	test('sending another user’s id is refused and changes neither user', async () => {
		const { status } = await edit({ userId: otherUser._id.toString(), theme: { color: 'red-500' } });
		assert.strictEqual(status, 400);
		assert.strictEqual((await getSettings()).theme.color, 'blue-500');
		assert.strictEqual((await getSettings(otherUser.token)).theme.color, 'green-500');
	});

	test('sending your own id along is fine', async () => {
		const { status } = await edit({ userId: user._id.toString(), theme: { color: 'red-500' } });
		assert.strictEqual(status, 200);
		assert.strictEqual((await getSettings()).theme.color, 'red-500');
	});
});

describe('counting documents', () => {
	test('is all zeros for a new user', async () => {
		const { body } = await get('/user-settings/document-counts', user.token);
		assert.deepStrictEqual(body, { focusRecords: 0, tasks: 0, projects: 0, projectGroups: 0 });
	});

	test('counts only the caller’s, even when another user has the same ids', async () => {
		const add = async (userId: Types.ObjectId, focusRecords: number, tasks: number, projects: number) => {
			const ids = (count: number) => Array.from({ length: count }, (_, i) => `same-id-${i}`);
			await insertFocusRecords(
				ids(focusRecords).map((id) =>
					makeFocusRecord(userId, '2026-03-02T10:00:00Z', '2026-03-02T11:00:00Z', { id })
				)
			);
			await insertTasks(ids(tasks).map((id) => makeTask(userId, null, { id })));
			await insertProjects(ids(projects).map((id) => makeProject(userId, id)));
			await ProjectGroupTickTick.create({ id: 'same-id', userId, name: 'Group' });
		};
		await add(user._id, 4, 3, 2);
		await add(otherUser._id, 5, 6, 7);

		const { body } = await get('/user-settings/document-counts', user.token);
		assert.deepStrictEqual(body, { focusRecords: 4, tasks: 3, projects: 2, projectGroups: 1 });
	});
});
