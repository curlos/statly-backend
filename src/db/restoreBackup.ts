import { execFileSync, spawn } from 'child_process';
import { once } from 'events';
import fs from 'fs';
import os from 'os';
import path from 'path';
import readline from 'readline/promises';
import { parseArgs } from 'util';
import { serialize } from 'bson';
import dotenv from 'dotenv';
import { Db, Document, MongoClient, ObjectId } from 'mongodb';
import { startMongoServer } from '../test-utils/mongoServer';
import { isLocalHost } from '../test-utils/localOnly';

// Brings back data from a backup, for some users or for everyone. The steps are in backup/README.md of statly-private.
// npm run restore -- <backup file> --user <email> (once per user) or --everyone
//   --changed   Also puts back records that are different now. Without it, only missing ones.
//   --accounts  Also brings back accounts that no longer exist
//   --live      Asks for the address of the live database. Without it, only a database on this computer.
//   --database  Which database in the backup to use, if it has more than one

// The fields that make a record the same one, even if it was synced again and has a new _id
const COLLECTIONS: Record<string, string[]> = {
	focusRecords: ['id'],
	tasks: ['id'],
	projects: ['id'],
	projectGroups: ['id'],
	'user-settings': [],
	syncMetaDatas: ['syncType'],
	customImageFolders: ['name'],
	customImages: ['_id'],
};
// Belongs to nobody, so it's only restored along with everyone
const SHARED_COLLECTION = 'jsondatas';
const BATCH_SIZE = 1000;

interface Options {
	emails?: string[]; // Everyone if left out
	changed?: boolean;
	accounts?: boolean;
}

interface CollectionPlan {
	name: string;
	missing: Document[];
	changed: { currentId: unknown; record: Document }[];
}

export interface RestorePlan {
	collections: CollectionPlan[];
	accountsToAdd: Document[];
	skippedAccounts: string[];
	skippedDemos: string[];
	unknownEmails: string[];
}

const keyOf = (record: Document, fields: string[]) => fields.map((field) => String(record[field])).join('|');
const isSame = (a: Document, b: Document) =>
	Buffer.from(serialize({ ...a, _id: null })).equals(Buffer.from(serialize({ ...b, _id: null })));

// Finds the records of the backup that are missing from the current data, and the ones that are different in it.
const compareCollection = async (backup: Db, current: Db, name: string, keyFields: string[], filter: Document) => {
	const plan: CollectionPlan = { name, missing: [], changed: [] };
	const cursor = backup.collection(name).find(filter);

	const compareBatch = async (records: Document[]) => {
		const valuesOf = (field: string) => ({ $in: records.map((record) => record[field]) });
		const sameKeys = Object.fromEntries(keyFields.map((field) => [field, valuesOf(field)]));
		const existing = await current
			.collection(name)
			.find({ $or: [sameKeys, { _id: valuesOf('_id') }] } as Document)
			.toArray();
		const byKey = new Map(existing.map((record) => [keyOf(record, keyFields), record]));
		const usedIds = new Set(existing.map(({ _id }) => String(_id)));

		for (const record of records) {
			const match = byKey.get(keyOf(record, keyFields));
			// An image folder that was renamed since still has the _id, so the old one comes back next to it with a new _id
			if (!match)
				plan.missing.push(usedIds.has(String(record._id)) ? { ...record, _id: new ObjectId() } : record);
			else if (!isSame(match, record)) plan.changed.push({ currentId: match._id, record });
		}
	};

	let batch: Document[] = [];
	for await (const record of cursor) {
		batch.push(record);
		if (batch.length === BATCH_SIZE) {
			await compareBatch(batch);
			batch = [];
		}
	}
	if (batch.length > 0) await compareBatch(batch);
	return plan;
};

// Works out what a restore would do, without changing anything.
export const planRestore = async (backup: Db, current: Db, { emails, accounts }: Options): Promise<RestorePlan> => {
	const wanted = emails?.map((email) => email.trim().toLowerCase());
	const users = await backup
		.collection('users')
		.find(wanted ? { email: { $in: wanted } } : {})
		.toArray();
	const unknownEmails = wanted?.filter((email) => !users.some((user) => user.email === email)) ?? [];

	const existing = await current
		.collection('users')
		.find({
			$or: [{ _id: { $in: users.map(({ _id }) => _id) } }, { email: { $in: users.map(({ email }) => email) } }],
		})
		.toArray();
	const existingById = new Map(existing.map((user) => [String(user._id), user]));
	const usedEmails = new Set(existing.map(({ email }) => email));

	const missingAccounts = users.filter(({ _id }) => !existingById.has(String(_id)));
	// An account can't come back if its email already belongs to a newer account
	const accountsToAdd = accounts ? missingAccounts.filter(({ email }) => !usedEmails.has(email)) : [];
	const skipped = missingAccounts.filter((user) => !accountsToAdd.includes(user));
	// The demo account's dates move forward every day, so older records would show up on the wrong days
	const demos = users.filter((user) => {
		const now = existingById.get(String(user._id));
		return now && (now.demoDaysShifted ?? 0) !== (user.demoDaysShifted ?? 0);
	});
	const userIds = users
		.filter((user) => !skipped.includes(user) && !demos.includes(user))
		.map(({ _id }) => _id as ObjectId);

	const collections: CollectionPlan[] = [];
	for (const [name, fields] of Object.entries(COLLECTIONS)) {
		collections.push(
			await compareCollection(backup, current, name, ['userId', ...fields], { userId: { $in: userIds } })
		);
	}
	if (!emails) collections.push(await compareCollection(backup, current, SHARED_COLLECTION, ['name'], {}));

	return {
		collections,
		accountsToAdd,
		skippedAccounts: skipped.map(({ email }) => email),
		skippedDemos: demos.map(({ email }) => email),
		unknownEmails,
	};
};

// Writes a plan to the database. Never deletes anything, and never changes an account that exists.
export const applyRestore = async (current: Db, plan: RestorePlan, { changed }: Options) => {
	if (plan.accountsToAdd.length > 0) await current.collection('users').insertMany(plan.accountsToAdd);

	for (const collection of plan.collections) {
		const writes = [
			...collection.missing.map((document) => ({ insertOne: { document } })),
			...(changed ? collection.changed : []).map(({ currentId, record }) => ({
				replaceOne: {
					filter: { _id: currentId as ObjectId },
					replacement: { ...record, _id: currentId as ObjectId },
				},
			})),
		];
		if (writes.length > 0) await current.collection(collection.name).bulkWrite(writes, { ordered: false });
	}
};

export const describePlan = (plan: RestorePlan, { changed }: Options) =>
	[
		...plan.unknownEmails.map((email) => `Not in this backup: ${email}`),
		...plan.skippedAccounts.map((email) => `Skipped, the account no longer exists or signed up again: ${email}`),
		...plan.skippedDemos.map((email) => `Skipped, the demo account's dates have moved since the backup: ${email}`),
		`Accounts to bring back: ${plan.accountsToAdd.length}`,
		...plan.collections.map(
			({ name, missing, changed: different }) =>
				`${name}: ${missing.length} missing, ${different.length} different${changed ? '' : ' (left as they are)'}`
		),
	].join('\n');

// Runs a MongoDB tool with the address in a private file, so it never shows up in a list of running programs.
const runTool = async (tool: 'mongodump' | 'mongorestore', uri: string, args: string[]) => {
	const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'statly-restore-'));
	const config = path.join(folder, 'config.yml');
	try {
		fs.writeFileSync(config, `uri: ${JSON.stringify(uri)}\n`, { mode: 0o600 });
		// Not execFileSync: the temporary database gets stuck when this program can't read its log messages in the meantime
		const child = spawn(tool, [`--config=${config}`, '--gzip', '--quiet', ...args], {
			stdio: ['ignore', 'inherit', 'inherit'],
		});
		const [code] = await once(child, 'close');
		if (code !== 0) throw new Error(`${tool} failed`);
	} finally {
		fs.rmSync(folder, { recursive: true });
	}
};

// Picks Statly's database: the one with users and focus records. The backup holds every database of the MongoDB account, like other projects.
export const findBackupDb = async (client: MongoClient, name?: string) => {
	const { databases } = await client.db().admin().listDatabases();
	const names: string[] = [];
	for (const database of databases) {
		const count = (collection: string) => client.db(database.name).collection(collection).estimatedDocumentCount();
		const isStatly = (await count('users')) > 0 && (await count('focusRecords')) > 0;
		if (isStatly && (!name || name === database.name)) names.push(database.name);
	}
	if (names.length !== 1) {
		throw new Error(`Choose one with --database. Databases that look like Statly: ${names.join(', ') || 'none'}`);
	}
	return client.db(names[0]);
};

const askForLiveAddress = () => {
	console.log('Paste the address of the live database and press Enter (nothing shows while you paste):');
	return execFileSync('bash', ['-c', 'read -rs address; printf %s "$address"'], {
		stdio: ['inherit', 'pipe', 'inherit'],
	}).toString();
};

const main = async () => {
	const { values, positionals } = parseArgs({
		allowPositionals: true,
		options: {
			user: { type: 'string', multiple: true },
			everyone: { type: 'boolean' },
			changed: { type: 'boolean' },
			accounts: { type: 'boolean' },
			live: { type: 'boolean' },
			database: { type: 'string' },
		},
	});
	const [file] = positionals;
	if (positionals.length !== 1 || !fs.existsSync(file)) throw new Error('Give one backup file that exists');
	if (!values.user === !values.everyone) throw new Error('Choose either --user <email> or --everyone');

	dotenv.config();
	const uri = values.live ? askForLiveAddress() : process.env.ATLAS_URI || '';
	const client = new MongoClient(uri);
	const { srvHost, hosts } = client.options;
	const host = srvHost || hosts.map((address) => address.host).join(', ');
	if (!values.live && (srvHost || !hosts.every((address) => isLocalHost(address.host)))) {
		throw new Error("ATLAS_URI isn't a database on this computer. Use --live to restore the live one.");
	}

	const options: Options = { emails: values.user, changed: values.changed, accounts: values.accounts };
	const temporary = await startMongoServer();
	const backupClient = new MongoClient(temporary.getUri());
	// Ctrl+C stops the step that's running, so the cleanup below still deletes the private files
	process.on('SIGINT', () => void backupClient.close());
	try {
		console.log('Opening the backup...');
		await runTool('mongorestore', temporary.getUri(), [
			`--archive=${file}`,
			'--nsExclude=admin.*',
			'--nsExclude=config.*',
		]);
		const backup = await findBackupDb(backupClient, values.database);
		const current = client.db();
		// An address without a name goes to a database called "test"
		if (values.live && current.databaseName !== backup.databaseName) {
			throw new Error(`The address has to end with /${backup.databaseName}, not /${current.databaseName}`);
		}

		const plan = await planRestore(backup, current, options);
		console.log(`\nFrom "${backup.databaseName}" in the backup to "${current.databaseName}" on ${host}:`);
		console.log(describePlan(plan, options));

		const terminal = readline.createInterface({ input: process.stdin, output: process.stdout });
		const answer = await terminal.question('\nBring this back? Nothing gets deleted. (y/n) ');
		terminal.close();
		if (answer.trim().toLowerCase() !== 'y') {
			console.log('Nothing was changed.');
			return;
		}

		const copy = path.join(
			'mongo-backups',
			`before-restore-${new Date().toISOString().replace(/:/g, '')}.archive.gz`
		);
		fs.mkdirSync('mongo-backups', { recursive: true });
		await runTool('mongodump', uri, [`--db=${current.databaseName}`, `--archive=${copy}`]);
		console.log(`Saved the data as it was before in ${copy}. It isn't encrypted, so delete it once all is well.`);

		await applyRestore(current, plan, options);
		console.log('Done.');
	} finally {
		await Promise.all([client.close(), backupClient.close()]);
		await temporary.stop();
	}
};

if (require.main === module) {
	main().catch((error) => {
		console.error(error instanceof Error ? error.message : error);
		process.exit(1);
	});
}
