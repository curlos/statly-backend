import type { AddressInfo } from 'net';
import mongoose from 'mongoose';
import User from '../models/UserModel';
import { startMongoServer } from './mongoServer';
import { testAccountBackup } from './testAccount';

// Runs the real backend on an empty temporary MongoDB for the frontend's browser tests (`npm run e2e` starts it). setupEnv.ts has to be loaded first, so nothing here can reach the real database or a real service.
const DEMO_EMAIL = 'demo@example.com';

// Signs up an account, imports the test account's backup into it and turns it into the demo account that guests see.
const createDemoAccount = async (url: string) => {
	const registered = await fetch(`${url}/users/register`, {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ name: 'Demo User', email: DEMO_EMAIL, password: 'Demo1234!' }),
	});
	const { token } = (await registered.json()) as { token: string };

	const files = new FormData();
	files.append('fileToImport', new Blob([JSON.stringify(testAccountBackup)]), 'backup.json');
	const imported = await fetch(`${url}/import/backup`, {
		method: 'POST',
		headers: { authorization: `Bearer ${token}` },
		body: files,
	});
	if (!imported.ok) {
		throw new Error(`Could not import the demo account: ${await imported.text()}`);
	}

	const focusTimes = testAccountBackup.response.map(({ startTime }) => startTime as string).filter(Boolean);
	await User.updateOne(
		{ email: DEMO_EMAIL },
		{ $set: { isDemo: true, demoOriginalNewestFocusAt: new Date(focusTimes.sort().at(-1) as string) } }
	);
};

const main = async () => {
	const mongod = await startMongoServer();
	const stop = async () => {
		await mongod.stop();
		process.exit(0);
	};
	process.on('SIGINT', stop);
	process.on('SIGTERM', stop);

	await mongoose.connect(mongod.getUri(), { dbName: 'statly-e2e' });

	// The app reads which site may call it when it's imported
	process.env.MOBILE_ORIGIN = process.env.E2E_ORIGIN;
	const { default: app } = await import('../app');

	const server = app.listen(0, '127.0.0.1');
	await new Promise((resolve) => server.once('listening', resolve));
	await createDemoAccount(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);

	// Only opens the port the browser tests wait for once everything is ready
	app.listen(Number(process.env.E2E_PORT), '127.0.0.1', () =>
		console.log(`Test backend ready on port ${process.env.E2E_PORT}`)
	);
};

main().catch((error) => {
	console.error(error);
	process.exit(1);
});
