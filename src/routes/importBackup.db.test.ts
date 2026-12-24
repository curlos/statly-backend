import { afterEach, beforeEach, describe, mock, test } from 'node:test';
import assert from 'node:assert';
import CustomImageFolder from '../models/CustomImageFolderModel';
import CustomImage from '../models/CustomImageModel';
import UserSettings from '../models/UserSettingsModel';
import { createSettings, createUser } from '../test-utils/factories';
import { call, get, importBackup, useTestApp } from '../test-utils/testApp';
import { decrypt, encrypt } from '../utils/encryption.utils';

useTestApp();

type Doc = Record<string, unknown>;

// Documents as they look in a backup file
const focusRecord = (id: string, fields: Doc = {}): Doc => ({
	id,
	source: 'FocusRecordTickTick',
	startTime: '2026-03-02T10:00:00.000Z',
	endTime: '2026-03-02T11:00:00.000Z',
	duration: 3600,
	note: 'Original',
	tasks: [
		{
			taskId: 'task-1',
			title: 'Task 1',
			startTime: '2026-03-02T10:00:00.000Z',
			endTime: '2026-03-02T11:00:00.000Z',
			duration: 3600,
			projectId: 'project-1',
			projectName: 'Project 1',
			ancestorIds: ['task-1'],
		},
	],
	...fields,
});
const task = (id: string, fields: Doc = {}): Doc => ({
	id,
	source: 'TaskTickTick',
	taskType: 'full',
	title: 'Original',
	projectId: 'project-1',
	completedTime: '2026-03-02T10:00:00.000Z',
	ancestorIds: [id],
	ancestorSet: { [id]: true },
	...fields,
});
const project = (id: string, fields: Doc = {}): Doc => ({ id, source: 'ProjectTickTick', name: 'Original', ...fields });
const projectGroup = (id: string, fields: Doc = {}): Doc => ({
	id,
	source: 'ProjectGroupTickTick',
	name: 'Original',
	...fields,
});

const backupFile = (...response: unknown[]) => ({ fileName: 'backup', apiEndpointName: '/x', response });

// How to make each kind of document, the field these tests change, and where the app reads them from
const KINDS = [
	{ category: 'focusRecords', make: focusRecord, text: 'note', path: '/focus-records/all' },
	{ category: 'tasks', make: task, text: 'title', path: '/tasks/all' },
	{ category: 'projects', make: project, text: 'name', path: '/projects' },
	{ category: 'projectGroups', make: projectGroup, text: 'name', path: '/projects/project-groups' },
];

const readAll = async (path: string, token: string): Promise<Doc[]> => {
	const { body } = await get(path, token, { fullData: true });
	return (body.data ?? body).sort((a: Doc, b: Doc) => String(a.id).localeCompare(String(b.id)));
};
const readIds = async (path: string, token: string) => (await readAll(path, token)).map(({ id }) => id);

const counts = ({ created, modified, matched }: Record<string, number>) => ({ created, modified, matched });

let user: Awaited<ReturnType<typeof createUser>>;
let otherUser: Awaited<ReturnType<typeof createUser>>;

beforeEach(async () => {
	user = await createUser();
	otherUser = await createUser();
});

afterEach(() => mock.restoreAll());

describe('importing a backup', () => {
	for (const [source, category, path, doc] of [
		['FocusRecordTickTick', 'focusRecords', '/focus-records/all', focusRecord('1')],
		['FocusRecordBeFocused', 'focusRecords', '/focus-records/all', focusRecord('1')],
		['FocusRecordForest', 'focusRecords', '/focus-records/all', focusRecord('1', { isSuccess: true })],
		['FocusRecordTide', 'focusRecords', '/focus-records/all', focusRecord('1')],
		['FocusRecordSession', 'focusRecords', '/focus-records/all', focusRecord('1')],
		['TaskTickTick', 'tasks', '/tasks/all', task('1')],
		['TaskTodoist', 'tasks', '/tasks/all', task('1', { user_id: '5' })],
		['ProjectTickTick', 'projects', '/projects', project('1')],
		['ProjectTodoist', 'projects', '/projects', project('1')],
		['ProjectSession', 'projects', '/projects', project('1')],
		['ProjectGroupTickTick', 'projectGroups', '/projects/project-groups', projectGroup('1')],
	] as const) {
		test(`saves a ${source}`, async () => {
			const { status, body } = await importBackup(user.token, backupFile({ ...doc, source }));

			assert.strictEqual(status, 200);
			assert.deepStrictEqual(body.summary, {
				totalCreated: 1,
				totalModified: 0,
				totalMatched: 0,
				totalFailed: 0,
			});
			assert.strictEqual(body.details[category].created, 1);
			assert.strictEqual(body.errors, undefined);

			const [saved, ...others] = await readAll(path, user.token);
			assert.deepStrictEqual(others, []);
			assert.strictEqual(saved.id, '1');
			assert.strictEqual(saved.source, source);
			assert.strictEqual(saved.userId, user._id.toString());
		});
	}

	test('keeps a focus record’s times, note and tasks', async () => {
		await importBackup(user.token, backupFile(focusRecord('1')));
		const [saved] = await readAll('/focus-records/all', user.token);
		const { startTime, endTime, duration, note, tasks } = focusRecord('1');
		assert.deepStrictEqual(
			[saved.startTime, saved.endTime, saved.duration, saved.note, saved.tasks],
			[startTime, endTime, duration, note, tasks]
		);
	});

	test('several files with mixed documents are all imported', async () => {
		const { body } = await importBackup(
			user.token,
			backupFile(focusRecord('1'), focusRecord('2'), task('1')),
			backupFile(focusRecord('3'), project('1')),
			backupFile(projectGroup('1'))
		);

		assert.strictEqual(body.summary.totalCreated, 6);
		assert.deepStrictEqual(await readIds('/focus-records/all', user.token), ['1', '2', '3']);
		assert.deepStrictEqual(await readIds('/tasks/all', user.token), ['1']);
		assert.deepStrictEqual(await readIds('/projects', user.token), ['1']);
		assert.deepStrictEqual(await readIds('/projects/project-groups', user.token), ['1']);
	});

	for (const { category, make, text, path } of KINDS) {
		test(`importing ${category} again adds new ones, updates changed ones and leaves the rest`, async () => {
			await importBackup(user.token, backupFile(make('1'), make('2'), make('3')));

			const { body } = await importBackup(
				user.token,
				backupFile(make('1'), make('2'), make('3', { [text]: 'Changed' }), make('4'))
			);

			assert.deepStrictEqual(counts(body.details[category]), { created: 1, modified: 1, matched: 2 });
			assert.strictEqual(body.summary.totalCreated, 1);
			assert.strictEqual(body.summary.totalModified, 1);
			assert.strictEqual(body.summary.totalMatched, 2);
			const saved = await readAll(path, user.token);
			assert.deepStrictEqual(
				saved.map((doc) => [doc.id, doc[text]]),
				[
					['1', 'Original'],
					['2', 'Original'],
					['3', 'Changed'],
					['4', 'Original'],
				]
			);
		});

		test(`${category} from another account’s backup become the caller’s and the owner’s stay as they were`, async () => {
			await importBackup(otherUser.token, backupFile(make('1')));
			const theirs = await readAll(path, otherUser.token);

			const { body } = await importBackup(user.token, backupFile({ ...theirs[0], [text]: 'Changed' }));

			assert.strictEqual(body.details[category].created, 1);
			const [mine] = await readAll(path, user.token);
			assert.strictEqual(mine[text], 'Changed');
			assert.strictEqual(mine.userId, user._id.toString());
			assert.notStrictEqual(mine._id, theirs[0]._id);
			assert.deepStrictEqual(await readAll(path, otherUser.token), theirs);
		});
	}

	test(
		'importing the same tasks again doesn’t say anything failed',
		{ todo: 'Known bug: unchanged tasks are reported as duplicates and as 1 failed' },
		async () => {
			await importBackup(user.token, backupFile(task('1'), task('2')));
			const { body } = await importBackup(user.token, backupFile(task('1'), task('2')));
			assert.strictEqual(body.summary.totalFailed, 0);
			assert.strictEqual(body.errors, undefined);
		}
	);
});

describe('importing an older backup with custom images', () => {
	const image = { source: 'CustomImage', imageUrl: 'https://images.test/a.webp', cloudinaryPublicId: 'a' };
	const folder = { source: 'CustomImageFolder', name: 'GENERAL' };

	test('skips them and imports the rest', async () => {
		const { status, body } = await importBackup(user.token, backupFile(image, folder, task('1')));

		assert.strictEqual(status, 200);
		assert.strictEqual(body.summary.totalCreated, 1);
		assert.strictEqual(body.summary.totalFailed, 0);
		assert.strictEqual(body.errors, undefined);
		assert.strictEqual(await CustomImage.collection.countDocuments(), 0);
		assert.strictEqual(await CustomImageFolder.collection.countDocuments(), 0);
	});

	test('is not an error when a file has nothing else', async () => {
		const { status, body } = await importBackup(user.token, backupFile(image));

		assert.strictEqual(status, 200);
		assert.strictEqual(body.summary.totalCreated, 0);
		assert.strictEqual(body.errors, undefined);
	});
});

describe('importing something that is wrong', () => {
	for (const [name, file] of [
		['not JSON', '{ not json'],
		['an empty file', ''],
		['JSON that is not a backup', { hello: 'world' }],
		['a bare list', [task('1')]],
		['a response that is not a list', { response: { 0: task('1') } }],
		['a backup without documents', backupFile()],
		['null', 'null'],
	] as const) {
		test(`${name} is refused on its own, and skipped next to a good file`, async () => {
			const alone = await importBackup(user.token, file);
			assert.strictEqual(alone.status, 400);
			assert.match(alone.body.message, /No documents found/);

			const { status, body } = await importBackup(user.token, file, backupFile(task('1')));
			assert.strictEqual(status, 200);
			assert.strictEqual(body.summary.totalCreated, 1);
			assert.strictEqual(body.errors.length, 1);
			assert.match(body.errors[0], /file-0\.json/);
		});
	}

	for (const [name, bad, category, error] of [
		['a focus record without an id', focusRecord('bad', { id: undefined }), 'focusRecords', /field: id/],
		['a focus record without an end', focusRecord('bad', { endTime: undefined }), 'focusRecords', /field: endTime/],
		['a focus record without tasks', focusRecord('bad', { tasks: undefined }), 'focusRecords', /field: tasks/],
		['a focus record with a bad date', focusRecord('bad', { startTime: 'soon' }), 'focusRecords', /Invalid date/],
		['a focus record with an empty date', focusRecord('bad', { endTime: null }), 'focusRecords', /Invalid date/],
		['a focus record with a text duration', focusRecord('bad', { duration: '1h' }), 'focusRecords', /Duration/],
		['a focus record whose tasks are no list', focusRecord('bad', { tasks: {} }), 'focusRecords', /Tasks must be/],
		['a task without an id', task('bad', { id: undefined }), 'tasks', /field: id/],
		['a task without a title', task('bad', { title: undefined }), 'tasks', /field: title/],
		['a task whose ancestors are no list', task('bad', { ancestorIds: 'a' }), 'tasks', /ancestorIds must be/],
		['a project without a name', project('bad', { name: undefined }), 'projects', /field: name/],
		['a project group without a name', projectGroup('bad', { name: undefined }), 'projectGroups', /field: name/],
	] as const) {
		test(`${name} is reported and the good documents are kept`, async () => {
			const { path, make } = KINDS.find((kind) => kind.category === category)!;

			const { status, body } = await importBackup(user.token, backupFile(make('1'), bad, make('2')));

			assert.strictEqual(status, 200);
			assert.strictEqual(body.details[category].created, 2);
			assert.strictEqual(body.details[category].failed, 1);
			assert.strictEqual(body.summary.totalFailed, 1);
			assert.strictEqual(body.errors.length, 1);
			assert.match(body.errors[0], error);
			assert.deepStrictEqual(await readIds(path, user.token), ['1', '2']);
		});
	}

	for (const [name, bad, make, path] of [
		['task', task('bad', { completedTime: 'soon' }), task, '/tasks/all'],
		[
			'task inside a focus record',
			focusRecord('bad', { tasks: [{ taskId: 'task-1', startTime: 'soon' }] }),
			focusRecord,
			'/focus-records/all',
		],
	] as const) {
		test(
			`a bad date in one ${name} doesn’t stop the good ones`,
			{ todo: 'Known bug: none of the documents of that kind are imported' },
			async () => {
				const { body } = await importBackup(user.token, backupFile(make('1'), bad, make('2')));
				assert.strictEqual(body.summary.totalFailed, 1);
				assert.deepStrictEqual(await readIds(path, user.token), ['1', '2']);
			}
		);
	}

	test('documents of an unknown kind are reported and the rest are kept', async () => {
		const { body } = await importBackup(
			user.token,
			backupFile({ id: 'a', source: 'SomethingElse' }, { id: 'b' }, null, 'text', task('1'))
		);

		assert.strictEqual(body.summary.totalCreated, 1);
		assert.strictEqual(body.errors.length, 4);
		assert.match(body.errors[0], /Unknown source type: SomethingElse/);
		assert.match(body.errors[1], /Unknown source type: missing/);
		assert.deepStrictEqual(await readIds('/tasks/all', user.token), ['1']);
	});

	test('a file over 4 MB is refused and nothing is imported', async () => {
		mock.method(console, 'error', () => undefined);
		const tooLarge = backupFile(task('1', { description: 'x'.repeat(4 * 1024 * 1024) }));

		const { status } = await importBackup(user.token, backupFile(task('2')), tooLarge);

		assert.ok(status >= 400, `answered ${status}`);
		assert.deepStrictEqual(await readIds('/tasks/all', user.token), []);
	});

	test('no files at all is refused', async () => {
		const { status, body } = await importBackup(user.token);
		assert.strictEqual(status, 400);
		assert.match(body.message, /No files provided/);
	});

	test('needs a login', async () => {
		assert.strictEqual((await call('POST', '/import/backup')).status, 401);
		assert.strictEqual((await importBackup('not-a-token', backupFile(task('1')))).status, 401);
	});
});

describe('importing settings', () => {
	const settings = (fields: Doc = {}) => ({ source: 'UserSettings', ...fields });
	const getSettings = async (token = user.token) => (await get('/user-settings', token)).body;

	test('changes what is in the backup and keeps the rest, for the caller only', async () => {
		await createSettings(user._id, { autoSyncEnabled: true, defaultDateRangeInterval: 'This Week' });
		await createSettings(otherUser._id, { defaultDateRangeInterval: 'This Month' });

		const { body } = await importBackup(
			user.token,
			backupFile(
				settings({
					userId: otherUser._id,
					defaultDateRangeInterval: 'Today',
					pages: { forest: { landStyle: 'desert', projectTrees: { 'project-1': 'oak' } } },
				})
			)
		);

		assert.deepStrictEqual(counts(body.details.userSettings), { created: 0, modified: 1, matched: 0 });
		const saved = await getSettings();
		assert.strictEqual(saved.defaultDateRangeInterval, 'Today');
		assert.strictEqual(saved.pages.forest.landStyle, 'desert');
		assert.deepStrictEqual(saved.pages.forest.projectTrees, { 'project-1': 'oak' });
		assert.strictEqual(saved.autoSyncEnabled, true);
		assert.strictEqual((await getSettings(otherUser.token)).defaultDateRangeInterval, 'This Month');
	});

	test('keeps the TickTick cookie the caller already has', async () => {
		await createSettings(user._id, { tickTickCookie: encrypt('my-cookie') });
		// Backups only say whether a cookie was set
		await importBackup(user.token, backupFile(settings({ tickTickCookieSet: false })));

		assert.strictEqual((await getSettings()).tickTickCookieSet, true);
		const saved = await UserSettings.findOne({ userId: user._id }).lean();
		assert.strictEqual(decrypt(saved!.tickTickCookie!), 'my-cookie');
	});

	test('never changes the TickTick cookie', async () => {
		const savedCookie = async () => (await UserSettings.findOne({ userId: user._id }).lean())!.tickTickCookie;

		await importBackup(user.token, backupFile(settings({ tickTickCookie: 'from-a-file' })));
		assert.strictEqual(await savedCookie(), '');

		await UserSettings.updateOne({ userId: user._id }, { tickTickCookie: encrypt('my-cookie') });
		await importBackup(user.token, backupFile(settings({ tickTickCookie: 'from-a-file' })));
		assert.strictEqual(decrypt((await savedCookie())!), 'my-cookie');
	});

	test('ignores operators and fields that can’t be changed', async () => {
		await createSettings(user._id);
		await createSettings(otherUser._id, { autoSyncEnabled: false });
		await importBackup(
			user.token,
			backupFile(
				settings({
					userId: otherUser._id,
					_id: otherUser._id,
					$set: { tickTickCookie: 'x' },
					autoSyncEnabled: true,
				})
			)
		);

		const saved = await UserSettings.findOne({ userId: user._id }).lean();
		assert.strictEqual(saved!.tickTickCookie, '');
		assert.strictEqual(saved!.autoSyncEnabled, true);
		assert.strictEqual((await getSettings(otherUser.token)).autoSyncEnabled, false);
	});

	test('a backup of an account with a cookie doesn’t make the caller’s look connected', async () => {
		await importBackup(user.token, backupFile(settings({ tickTickCookieSet: true })));
		assert.strictEqual((await getSettings()).tickTickCookieSet, false);
	});

	test('creates settings for a user without any', async () => {
		await importBackup(user.token, backupFile(settings({ defaultDateRangeInterval: 'Today' })));
		const saved = await getSettings();
		assert.strictEqual(saved.defaultDateRangeInterval, 'Today');
		assert.strictEqual(saved.userId, user._id.toString());
	});

	test(
		'settings that didn’t exist yet are counted as created',
		{ todo: 'Known bug: they are counted as modified' },
		async () => {
			const { body } = await importBackup(user.token, backupFile(settings()));
			assert.deepStrictEqual(counts(body.details.userSettings), { created: 1, modified: 0, matched: 0 });
		}
	);

	test('only the first of several is used, with a warning', async () => {
		const { body } = await importBackup(
			user.token,
			backupFile(settings({ defaultDateRangeInterval: 'Today' }), settings({ defaultDateRangeInterval: 'All' }))
		);
		assert.strictEqual((await getSettings()).defaultDateRangeInterval, 'Today');
		assert.match(body.errors[0], /Only the first one will be imported/);
	});

	test('invalid settings are reported, change nothing and don’t stop the rest', async () => {
		await createSettings(user._id, { defaultDateRangeInterval: 'This Week' });

		const { status, body } = await importBackup(
			user.token,
			backupFile(settings({ defaultDateRangeInterval: 'Today', autoSyncEnabled: 'maybe' }), task('1'))
		);

		assert.strictEqual(status, 200);
		assert.strictEqual(body.details.userSettings.failed, 1);
		assert.strictEqual(body.details.tasks.created, 1);
		assert.strictEqual((await getSettings()).defaultDateRangeInterval, 'This Week');
	});
});
