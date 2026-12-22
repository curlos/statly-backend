import { afterEach, beforeEach, mock, test } from 'node:test';
import assert from 'node:assert';
import cloudinary from '../config/cloudinary';
import { PASSWORD } from '../test-utils/factories';
import { createTestAccount, testAccountBackup } from '../test-utils/testAccount';
import { call, get, importBackup, useTestApp } from '../test-utils/testApp';

useTestApp();

// The afternoon of the last day with focus records in the backup
const NOW = new Date('2026-11-10T18:00:00Z');
const TIMEZONE = 'America/New_York';

beforeEach(() => {
	mock.timers.enable({ apis: ['Date'], now: NOW });
	mock.method(cloudinary.api, 'delete_resources_by_prefix', async () => ({}));
});

afterEach(() => {
	mock.timers.reset();
	mock.restoreAll();
});

interface BackupDoc {
	id: string;
	name?: string;
	duration: number;
	completedTime?: string | null;
	projectId?: string;
	tasks: { projectId: string }[];
}

const backupDocs = (source: string) =>
	testAccountBackup.response.filter((doc) => doc.source === source) as unknown as BackupDoc[];

const sumDurations = (records: BackupDoc[]) => records.reduce((sum, { duration }) => sum + duration, 0);

// Saves everything the way the app's backup button does: every page of each route, split into files of 1000
const exportBackup = async (token: string) => {
	const getAllPages = async (path: string) => {
		const documents: unknown[] = [];
		let totalPages = 1;
		for (let page = 1; page <= totalPages; page++) {
			// Smaller pages than the app's 5000, so there is more than one
			const { body } = await get(path, token, { page, limit: 200 });
			documents.push(...body.data);
			totalPages = body.totalPages;
		}
		return documents;
	};

	const responses: [string, string, unknown[]][] = [
		['tasks', '/tasks/all', await getAllPages('/tasks/all')],
		['focus-records', '/focus-records/all', await getAllPages('/focus-records/all')],
		['projects', '/projects', (await get('/projects', token, { fullData: true })).body],
		[
			'project-groups',
			'/projects/project-groups',
			(await get('/projects/project-groups', token, { fullData: true })).body,
		],
		['user-settings', '/user-settings', [(await get('/user-settings', token)).body]],
	];

	return responses.flatMap(([fileName, apiEndpointName, documents]) => {
		const totalChunks = Math.ceil(documents.length / 1000);
		return Array.from({ length: totalChunks }, (_, i) => {
			const response = documents.slice(i * 1000, (i + 1) * 1000);
			return {
				fileName,
				apiEndpointName,
				chunkInfo: {
					chunkNumber: i + 1,
					totalChunks,
					itemsInChunk: response.length,
					totalItems: documents.length,
				},
				response,
			};
		});
	});
};

// The numbers a user sees around the app
const readNumbers = async (token: string, projectId: string) => {
	const timezone = TIMEZONE;
	const read = async (path: string, query: Record<string, unknown> = {}) => {
		const { status, body } = await get(path, token, { timezone, ...query });
		assert.strictEqual(status, 200, path);
		return body;
	};
	const settings = await read('/user-settings');
	for (const ownField of ['_id', 'userId', 'createdAt', 'updatedAt']) delete settings[ownField];

	// Weekly medals come in no particular order, so only which weeks earned them is compared
	const focusMedals: Record<string, { intervalsEarned: string[] }> = await read('/focus-records/medals', {
		interval: 'weekly',
	});
	Object.values(focusMedals).forEach(({ intervalsEarned }) => intervalsEarned.sort());

	// Projects with the same number of tasks can come in either order
	const tasksByProject = await read('/stats/tasks', { 'group-by': 'project' });
	tasksByProject.byProject.sort((a: { id: string }, b: { id: string }) => a.id.localeCompare(b.id));

	return {
		counts: await read('/user-settings/document-counts'),
		overview: await read('/stats/overview', { includeFirstData: true }),
		overviewOfProject: await read('/stats/overview', { 'projects-ticktick': projectId }),
		focusByProject: await read('/stats/focus', { 'group-by': 'project' }),
		focusByMonth: await read('/stats/focus', { 'group-by': 'month' }),
		tasksByProject,
		focusMedals,
		taskMedals: await read('/tasks/medals', { interval: 'daily' }),
		streaks: await read('/streaks/history'),
		settings,
	};
};

test('a user moves everything to a new account with a backup and deletes the old one', async () => {
	const records = backupDocs('FocusRecordTickTick');
	const tasks = backupDocs('TaskTickTick');
	const projects = backupDocs('ProjectTickTick');
	const books = projects.find(({ name }) => name === 'Books')!;

	// They sign up, import their data, group some projects and change a few settings
	const first = await createTestAccount('first@test.com');
	await importBackup(first.token, {
		response: [{ id: 'group-1', source: 'ProjectGroupTickTick', name: 'Learning' }],
	});
	const edited = await call('PUT', '/user-settings/edit', {
		token: first.token,
		body: {
			'pages.focusRecords.maxFocusRecordsPerPage': 50,
			'pages.forest.projectTrees': { [books.id]: 'oak' },
		},
	});
	assert.strictEqual(edited.status, 200);

	// The app shows what is in their backup
	const before = await readNumbers(first.token, books.id);
	assert.deepStrictEqual(before.counts, {
		focusRecords: records.length,
		tasks: tasks.length,
		projects: projects.length,
		projectGroups: 1,
	});
	assert.strictEqual(before.overview.totalFocusRecordCount, records.length);
	assert.strictEqual(before.overview.totalFocusDuration, sumDurations(records));
	assert.strictEqual(before.overview.totalTasksCount, tasks.length);
	assert.strictEqual(
		before.overview.totalCompletedTasksCount,
		tasks.filter(({ completedTime }) => completedTime).length
	);

	// Every record in the backup has exactly one task, so its whole duration belongs to that task's project
	const booksRecords = records.filter((record) => record.tasks[0].projectId === books.id);
	assert.strictEqual(before.overviewOfProject.totalFocusRecordCount, booksRecords.length);
	assert.strictEqual(before.overviewOfProject.totalFocusDuration, sumDurations(booksRecords));
	assert.strictEqual(
		before.overviewOfProject.totalTasksCount,
		tasks.filter(({ projectId }) => projectId === books.id).length
	);
	const booksTotal = before.focusByProject.byProject.find(({ id }: { id: string }) => id === books.id);
	assert.strictEqual(booksTotal.duration, sumDurations(booksRecords));

	// They export it all and import it into a new account
	const files = await exportBackup(first.token);
	assert.deepStrictEqual(
		files.map(({ fileName }) => fileName),
		['tasks', 'focus-records', 'projects', 'project-groups', 'user-settings']
	);
	const { body: signedUp } = await call('POST', '/users/register', {
		body: { name: 'Second Account', email: 'second@test.com', password: PASSWORD },
	});
	const imported = await importBackup(signedUp.token, ...files);
	assert.strictEqual(imported.status, 200);
	assert.strictEqual(imported.body.summary.totalFailed, 0);
	assert.strictEqual(imported.body.errors, undefined);

	// Every number is the same in the new account
	assert.deepStrictEqual(await readNumbers(signedUp.token, books.id), before);

	// They delete the old account, which leaves the new one as it was
	const deleted = await call('DELETE', '/users/delete-account', { token: first.token, body: { password: PASSWORD } });
	assert.strictEqual(deleted.status, 200);
	const { body: leftovers } = await get('/user-settings/document-counts', first.token);
	assert.deepStrictEqual(leftovers, { focusRecords: 0, tasks: 0, projects: 0, projectGroups: 0 });
	const login = (email: string) => call('POST', '/users/login', { body: { email, password: PASSWORD } });
	assert.notStrictEqual((await login('first@test.com')).status, 200);
	assert.strictEqual((await login('second@test.com')).status, 200);
	assert.deepStrictEqual(await readNumbers(signedUp.token, books.id), before);
});
