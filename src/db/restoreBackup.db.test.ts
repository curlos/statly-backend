import { afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert';
import mongoose, { Types } from 'mongoose';
import type { Db } from 'mongodb';
import { createUser } from '../test-utils/factories';
import { useTestApp } from '../test-utils/testApp';
import { applyRestore, describePlan, findBackupDb, planRestore } from './restoreBackup';

useTestApp();

type User = Awaited<ReturnType<typeof createUser>>;

let current: Db;
let backup: Db;
let ana: User;
let ben: User;

const task = (user: User, id: string, title = 'Made-up task') => ({
	_id: new Types.ObjectId(),
	id,
	userId: user._id,
	title,
});
const titles = async (user: User) =>
	(await current.collection('tasks').find({ userId: user._id }).sort({ id: 1 }).toArray()).map(({ title }) => title);
const restore = async (options: Parameters<typeof planRestore>[2]) => {
	const plan = await planRestore(backup, current, options);
	await applyRestore(current, plan, options);
	return plan;
};

// Two users with two tasks each, and a backup that is an exact copy
beforeEach(async () => {
	current = mongoose.connection.db as unknown as Db;
	backup = mongoose.connection.getClient().db(`${current.databaseName}-backup`) as unknown as Db;
	ana = await createUser({ email: 'ana@test.com' });
	ben = await createUser({ email: 'ben@test.com' });
	await current
		.collection('tasks')
		.insertMany([
			task(ana, '1', 'Ana 1'),
			task(ana, '2', 'Ana 2'),
			task(ben, '1', 'Ben 1'),
			task(ben, '2', 'Ben 2'),
		]);
	await current.collection('user-settings').insertMany([
		{ userId: ana._id, theme: 'dark' },
		{ userId: ben._id, theme: 'dark' },
	]);
	for (const name of ['users', 'tasks', 'user-settings']) {
		await backup.collection(name).insertMany(await current.collection(name).find().toArray());
	}
	// Older backups still have this collection, which no longer exists
	await backup.collection('jsondatas').insertOne({ name: 'medals', data: 1 });
});
afterEach(() => backup.dropDatabase());

describe('restoring a backup', () => {
	test('finds nothing to do when nothing was lost', async () => {
		const plan = await planRestore(backup, current, { emails: ['ana@test.com'] });
		assert.ok(plan.collections.every(({ missing, changed }) => missing.length + changed.length === 0));
	});

	test("brings back one user's missing records and leaves everyone else alone", async () => {
		await current.collection('tasks').deleteMany({});
		await current.collection('user-settings').deleteMany({});
		await restore({ emails: [' Ana@Test.com '] });
		assert.deepStrictEqual(await titles(ana), ['Ana 1', 'Ana 2']);
		assert.deepStrictEqual(await titles(ben), []);
		assert.strictEqual(await current.collection('user-settings').countDocuments(), 1);
		assert.strictEqual(await current.collection('jsondatas').countDocuments(), 0);
	});

	test('several users, or everyone, without the old shared data', async () => {
		await current.collection('tasks').deleteMany({});
		await restore({ emails: ['ana@test.com', 'ben@test.com'] });
		assert.strictEqual(await current.collection('tasks').countDocuments(), 4);

		await current.collection('tasks').deleteMany({});
		await restore({});
		assert.strictEqual(await current.collection('tasks').countDocuments(), 4);
		assert.strictEqual(await current.collection('jsondatas').countDocuments(), 0);
	});

	test('changed records are only counted, unless asked for', async () => {
		await current.collection('tasks').updateMany({ userId: ana._id }, { $set: { title: 'Broken' } });
		const plan = await restore({ emails: ['ana@test.com'] });
		assert.match(describePlan(plan, {}), /tasks: 0 missing, 2 different \(left as they are\)/);
		assert.deepStrictEqual(await titles(ana), ['Broken', 'Broken']);

		await restore({ emails: ['ana@test.com'], changed: true });
		assert.deepStrictEqual(await titles(ana), ['Ana 1', 'Ana 2']);
	});

	test("records synced again aren't added twice, and newer ones stay", async () => {
		await current.collection('tasks').deleteMany({ userId: ana._id });
		await current.collection('tasks').insertMany([task(ana, '1', 'Ana 1'), task(ana, '3', 'New since the backup')]);
		await restore({ emails: ['ana@test.com'], changed: true });
		assert.deepStrictEqual(await titles(ana), ['Ana 1', 'Ana 2', 'New since the backup']);
	});

	test('a deleted account is skipped, unless asked for', async () => {
		await current.collection('users').deleteOne({ _id: ana._id });
		await current.collection('tasks').deleteMany({ userId: ana._id });
		const plan = await restore({});
		assert.deepStrictEqual(plan.skippedAccounts, ['ana@test.com']);
		assert.deepStrictEqual(await titles(ana), []);

		await restore({ accounts: true });
		assert.deepStrictEqual(await titles(ana), ['Ana 1', 'Ana 2']);
		assert.ok(await current.collection('users').findOne({ email: 'ana@test.com' }));
	});

	test('an account whose email signed up again is never brought back over it', async () => {
		await current.collection('users').deleteOne({ _id: ana._id });
		await createUser({ email: 'ana@test.com' });
		const plan = await restore({ accounts: true });
		assert.deepStrictEqual(plan.skippedAccounts, ['ana@test.com']);
		assert.strictEqual(await current.collection('users').countDocuments(), 2);
	});

	test("never changes an account that exists, and lists emails that aren't in the backup", async () => {
		await current.collection('users').updateOne({ _id: ana._id }, { $set: { password: 'new' } });
		const plan = await restore({ emails: ['ana@test.com', 'nobody@test.com'], changed: true });
		assert.strictEqual((await current.collection('users').findOne({ _id: ana._id }))?.password, 'new');
		assert.deepStrictEqual(plan.unknownEmails, ['nobody@test.com']);
	});

	test('an image folder renamed since the backup stays, and the old one comes back next to it', async () => {
		const folder = { _id: new Types.ObjectId(), userId: ana._id, name: 'Old name' };
		await backup.collection('customImageFolders').insertOne(folder);
		await backup.collection('customImages').insertOne({ userId: ana._id, folder: 'Old name', imageUrl: 'made-up' });
		await current.collection('customImageFolders').insertOne({ ...folder, name: 'New name' });
		// The second time, there's nothing left to bring back
		for (const missing of [1, 0]) {
			const plan = await restore({ emails: ['ana@test.com'], changed: true });
			assert.strictEqual(
				plan.collections.find(({ name }) => name === 'customImageFolders')?.missing.length,
				missing
			);
			const names = await current.collection('customImageFolders').distinct('name');
			assert.deepStrictEqual(names, ['New name', 'Old name']);
			assert.strictEqual(await current.collection('customImages').countDocuments(), 1);
		}
	});

	test("a folder that took a deleted folder's name doesn't disappear", async () => {
		const [a, b] = ['A', 'B'].map((name) => ({ _id: new Types.ObjectId(), userId: ana._id, name }));
		await backup.collection('customImageFolders').insertMany([a, b]);
		await current.collection('customImageFolders').insertOne({ ...a, name: 'B' });
		await restore({ emails: ['ana@test.com'], changed: true });
		assert.deepStrictEqual(await current.collection('customImageFolders').distinct('name'), ['A', 'B']);
	});

	test('the demo account is skipped once its dates have moved', async () => {
		await backup.collection('users').updateOne({ _id: ana._id }, { $set: { isDemo: true, demoDaysShifted: 1 } });
		await current.collection('users').updateOne({ _id: ana._id }, { $set: { isDemo: true, demoDaysShifted: 5 } });
		await current.collection('tasks').deleteMany({});
		const plan = await restore({});
		assert.deepStrictEqual(plan.skippedDemos, ['ana@test.com']);
		assert.deepStrictEqual([await titles(ana), await titles(ben)], [[], ['Ben 1', 'Ben 2']]);

		// Its dates were put back and it's a normal account now
		await current.collection('users').updateOne({ _id: ana._id }, { $set: { isDemo: false, demoDaysShifted: 0 } });
		assert.deepStrictEqual((await planRestore(backup, current, {})).skippedDemos, ['ana@test.com']);
	});

	test('handles more records than it compares at once', async () => {
		await backup.collection('tasks').insertMany(Array.from({ length: 2500 }, (_, i) => task(ana, `many-${i}`)));
		await restore({ emails: ['ana@test.com'] });
		assert.strictEqual((await titles(ana)).length, 2502);
	});

	test('picks the database with focus records, and asks when the name is wrong', async () => {
		const client = mongoose.connection.getClient() as never;
		await assert.rejects(findBackupDb(client, backup.databaseName), /look like Statly: none/);
		await backup.collection('focusRecords').insertOne({ userId: ana._id, id: '1' });
		assert.strictEqual((await findBackupDb(client, backup.databaseName)).databaseName, backup.databaseName);
		await assert.rejects(findBackupDb(client, 'not-there'), /look like Statly: none/);
	});
});
