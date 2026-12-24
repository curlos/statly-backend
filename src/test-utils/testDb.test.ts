import { after, before, describe, test } from 'node:test';
import assert from 'node:assert';
import axios from 'axios';
import { MongoClient } from 'mongodb';
import mongoose from 'mongoose';
import type { MongoMemoryReplSet } from 'mongodb-memory-server';
import { startMongoServer } from './mongoServer';
import { connectTestDb } from './testDb';

const TEST_DB_PREFIX = 'statly-test-';
const ATLAS_URI = 'mongodb+srv://user:pass@cluster0.abcde.mongodb.net/statly';

describe('the throwaway test database', () => {
	const runUri = process.env.TEST_MONGO_URI;
	let ownServer: MongoMemoryReplSet | undefined;
	let uri = '';

	before(async () => {
		ownServer = runUri ? undefined : await startMongoServer();
		uri = runUri || ownServer!.getUri();
	});

	after(async () => {
		if (runUri) process.env.TEST_MONGO_URI = runUri;
		else delete process.env.TEST_MONGO_URI;
		await ownServer?.stop();
	});

	test('fails when the MongoDB it was told to use is not running', async () => {
		process.env.TEST_MONGO_URI = 'mongodb://127.0.0.1:1/some-database';
		await assert.rejects(connectTestDb());
		await mongoose.disconnect();
	});

	test('refuses an Atlas address', async () => {
		process.env.TEST_MONGO_URI = ATLAS_URI;
		await assert.rejects(connectTestDb(), /only run on a MongoDB on this computer/);
	});

	test('refuses a remote server hidden behind a local one', async () => {
		process.env.TEST_MONGO_URI = 'mongodb://localhost:27017,db.example.com:27017/statly';
		await assert.rejects(connectTestDb(), /db\.example\.com/);
	});

	test('keeps the rest of the URI but always uses its own throwaway database', async () => {
		const withDatabase = new URL(uri);
		withDatabase.pathname = '/a-real-database';
		process.env.TEST_MONGO_URI = withDatabase.toString();
		await connectTestDb();
		try {
			assert.ok(mongoose.connection.name?.startsWith(TEST_DB_PREFIX), `connected to ${mongoose.connection.name}`);
		} finally {
			await mongoose.disconnect();
		}
	});

	test('clears out throwaway databases left behind by runs that were stopped, but only old ones', async () => {
		process.env.TEST_MONGO_URI = uri;
		const client = await new MongoClient(uri).connect();
		const oldName = `${TEST_DB_PREFIX}${Date.now() - 10 * 60 * 1000}-1`;
		const recentName = `${TEST_DB_PREFIX}${Date.now()}-2`;
		const notOursName = `not-a-test-database-${Date.now() - 10 * 60 * 1000}-3`;
		let ownName: string | undefined;

		try {
			for (const name of [oldName, recentName, notOursName]) {
				await client.db(name).collection('something').insertOne({ a: 1 });
			}

			await connectTestDb();
			ownName = mongoose.connection.name;

			const names = (await client.db().admin().listDatabases()).databases.map((database) => database.name);
			assert.ok(!names.includes(oldName), 'the old throwaway database is gone');
			assert.ok(names.includes(recentName), 'a recent one could belong to a run that is still going');
			assert.ok(names.includes(notOursName), 'anything not named like a throwaway database is left alone');
		} finally {
			await mongoose.disconnect();
			// Never any other database, since other tests are using theirs at the same time
			for (const name of [oldName, recentName, notOursName, ownName]) {
				if (name) await client.db(name).dropDatabase();
			}
			await client.close();
		}
	});
});

describe('what every test is kept away from', () => {
	test('no connection can reach Atlas, whichever way it is made', async () => {
		const refused = /only run on a MongoDB on this computer/;
		await assert.rejects(new MongoClient('mongodb://db.example.com:27017').connect(), refused);
		await assert.rejects(new MongoClient(ATLAS_URI).connect(), refused);
		await assert.rejects(mongoose.createConnection(ATLAS_URI).asPromise(), refused);
	});

	test('no request can leave this computer', async () => {
		await assert.rejects(axios.get('http://example.com'), /Tests can't connect to example\.com/);
		await assert.rejects(axios.get('https://example.com'), /Tests can't connect to example\.com/);
	});

	test('none of the real .env values are loaded', async () => {
		await import('../app');
		assert.match(process.env.ATLAS_URI!, /never-connect/);
		assert.strictEqual(process.env.JWT_SECRET, 'test-secret');
		assert.strictEqual(process.env.CLOUDINARY_API_SECRET, 'test');
		assert.ok(!process.env.TICKTICK_API_COOKIE);
	});
});
