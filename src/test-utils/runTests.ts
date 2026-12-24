import { ChildProcess, spawn } from 'child_process';
import fs from 'fs';
import path from 'path';
import { assertLocalMongoUri } from './localOnly';
import { startMongoServer } from './mongoServer';

// Runs the tests on one temporary MongoDB: `npm test` for all of them, `npm test -- <files>` for some. Options need a `=`, like `--test-name-pattern=streak`.
// TEST_MONGO_URI uses a MongoDB that's already running on this computer instead.
// Node applies this to each test and to each whole file
const TEST_TIMEOUT_MS = 60_000;
// GitHub's computers are slower
const RUN_TIMEOUT_MS = (process.env.CI ? 10 : 3) * 60_000;

const findTestFiles = () =>
	(fs.readdirSync('src', { recursive: true }) as string[])
		.filter((file) => file.endsWith('.test.ts'))
		.map((file) => path.join('src', file))
		.sort();

const main = async () => {
	const args = process.argv.slice(2);
	const flags = args.filter((arg) => arg.startsWith('--'));
	const files = args.filter((arg) => !arg.startsWith('--'));

	const configuredUri = process.env.TEST_MONGO_URI;
	if (configuredUri) {
		assertLocalMongoUri(configuredUri);
	}

	let child: ChildProcess | undefined = undefined as ChildProcess | undefined;
	const stopTests = () => {
		if (!child?.pid) {
			process.exit(1);
		}
		try {
			process.kill(-child.pid, 'SIGKILL');
		} catch {
			// Already finished
		}
	};
	process.on('SIGINT', stopTests);
	process.on('SIGTERM', stopTests);
	process.on('SIGHUP', stopTests);

	const timer = setTimeout(() => {
		console.error(`The tests were stopped: they took longer than ${RUN_TIMEOUT_MS / 60_000} minutes.`);
		stopTests();
	}, RUN_TIMEOUT_MS);

	const mongod = configuredUri ? undefined : await startMongoServer();

	child = spawn(
		process.execPath,
		[
			...['-r', 'ts-node/register', '-r', './src/test-utils/setupEnv.ts'],
			...['--test', `--test-timeout=${TEST_TIMEOUT_MS}`, ...flags],
			...(files.length > 0 ? files : findTestFiles()),
		],
		// Its own process group, so the time limit also stops the test files it started
		{
			stdio: 'inherit',
			detached: true,
			env: { ...process.env, TEST_MONGO_URI: configuredUri || mongod?.getUri() },
		}
	);

	const exitCode = await new Promise<number>((resolve) => child?.on('close', (code) => resolve(code ?? 1)));
	clearTimeout(timer);
	await mongod?.stop();
	process.exit(exitCode);
};

main().catch((error) => {
	console.error(error);
	process.exit(1);
});
