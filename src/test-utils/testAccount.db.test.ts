import { test } from 'node:test';
import assert from 'node:assert';
import { get, useTestApp } from './testApp';
import { createTestAccount } from './testAccount';

useTestApp();

test('the test account has all of the backup’s data', async () => {
	const { token, imported } = await createTestAccount();
	assert.strictEqual(imported.summary.totalFailed, 0);

	const { body } = await get('/user-settings/document-counts', token);
	assert.deepStrictEqual(body, { focusRecords: 488, tasks: 414, projects: 6, projectGroups: 0 });
});
