import './setupEnv';
import type { MongoMemoryReplSet } from 'mongodb-memory-server';
import mongoose from 'mongoose';
import { assertLocalMongoUri } from './localOnly';
import { startMongoServer } from './mongoServer';

// Each test file gets its own throwaway database on the temporary MongoDB that runTests.ts started (TEST_MONGO_URI), and deletes it afterwards. A file that's run on its own starts one itself.
const TEST_DB_PREFIX = 'statly-test-';
const STALE_AFTER_MS = 5 * 60 * 1000;

let ownServer: MongoMemoryReplSet | undefined;

// Clears out throwaway databases left behind by runs that were stopped, for when TEST_MONGO_URI is a MongoDB that keeps running. Only touches databases with this prefix that are well past any run's length.
const dropStaleTestDbs = async () => {
	try {
		const client = mongoose.connection.getClient();
		const { databases } = await client.db().admin().listDatabases();

		for (const { name } of databases) {
			const madeAt = Number(name.match(new RegExp(`^${TEST_DB_PREFIX}(\\d+)-\\d+$`))?.[1]);
			if (madeAt && Date.now() - madeAt > STALE_AFTER_MS) {
				await client.db(name).dropDatabase();
			}
		}
	} catch {
		// Not being able to tidy up shouldn't stop the tests
	}
};

// Fails when there's no database to use, so database tests are never skipped without anyone noticing.
export const connectTestDb = async () => {
	let uri = process.env.TEST_MONGO_URI;
	if (!uri) {
		ownServer = await startMongoServer();
		uri = ownServer.getUri();
	}
	assertLocalMongoUri(uri);

	// The name is an option so it replaces any database named in the URI, along with keeping its other options
	const dbName = `${TEST_DB_PREFIX}${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
	// Not waiting for each write to reach the disk makes the tests about twice as fast, and nothing here has to be kept
	await mongoose.connect(uri, { dbName, serverSelectionTimeoutMS: 5000, w: 1, journal: false });
	await dropStaleTestDbs();
};

export const clearTestDb = async () => {
	await Promise.all(Object.values(mongoose.connection.collections).map((collection) => collection.deleteMany({})));
};

export const disconnectTestDb = async () => {
	// Never drop anything that isn't one of these throwaway databases
	if (mongoose.connection.name?.startsWith(TEST_DB_PREFIX)) {
		await mongoose.connection.dropDatabase();
	}
	await mongoose.disconnect();
	await ownServer?.stop();
	ownServer = undefined;
};
