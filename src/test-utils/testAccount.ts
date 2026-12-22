import fs from 'fs';
import path from 'path';
import { PASSWORD } from './factories';
import { call, importBackup } from './testApp';

// The demo account's data, exported once with the app's own backup routes: 488 focus records, 414 tasks and 6 projects from 2024-11 to 2026-11, plus its settings.
export const testAccountBackup: { fileName: string; response: Record<string, unknown>[] } = JSON.parse(
	fs.readFileSync(path.join(__dirname, 'fixtures/test-account-backup.json'), 'utf-8')
);

// Signs up a new account and fills it by importing the backup, like a user restoring one.
export const createTestAccount = async (email = 'john@test.com') => {
	const { body } = await call('POST', '/users/register', { body: { name: 'John Smith', email, password: PASSWORD } });
	const imported = await importBackup(body.token, testAccountBackup);
	if (imported.status !== 200 || imported.body.summary.totalFailed > 0) {
		throw new Error(`Could not import the test account: ${JSON.stringify(imported.body)}`);
	}
	return { token: body.token as string, userId: body.user._id as string, email, imported: imported.body };
};
