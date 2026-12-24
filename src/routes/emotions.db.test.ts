import { afterEach, beforeEach, describe, mock, test } from 'node:test';
import assert from 'node:assert';
import axios, { AxiosError, AxiosResponse } from 'axios';
import FocusRecord from '../models/FocusRecord';
import { createUser, insertFocusRecords, makeFocusRecord } from '../test-utils/factories';
import { call, get, useTestApp } from '../test-utils/testApp';

useTestApp();

type TestUser = Awaited<ReturnType<typeof createUser>>;

const JOY = [{ emotion: 'joy', score: 0.9 }];
const SADNESS = [{ emotion: 'sadness', score: 0.7 }];
const START = '2026-03-02T10:00:00Z';
const END = '2026-03-02T11:00:00Z';

let user: TestUser;
let otherUser: TestUser;

beforeEach(async () => {
	mock.method(console, 'log', () => undefined);
	mock.method(console, 'error', () => undefined);
	user = await createUser();
	otherUser = await createUser();
});

afterEach(() => mock.restoreAll());

const addRecord = async (owner: TestUser, fields: Record<string, unknown> = {}) => {
	const record: Omit<ReturnType<typeof makeFocusRecord>, 'note'> = makeFocusRecord(owner._id, START, END, fields);
	// The database would save undefined as null
	(['note', 'emotions'] as (keyof typeof record)[]).forEach((key) => {
		if (record[key] === undefined) delete (record as Record<string, unknown>)[key];
	});
	await insertFocusRecords([record as ReturnType<typeof makeFocusRecord>]);
	return record._id.toString();
};

const savedEmotions = async (owner: TestUser, _id: string) => {
	const record = await FocusRecord.findOne({ _id, userId: owner._id }).lean();
	return record!.emotions!.map(({ emotion, score }) => ({ emotion, score }));
};

const analyze = (recordIds: unknown, token = user.token) =>
	call('POST', '/focus-records/analyze-note-emotions', { token, body: { recordIds } });

// Stands in for the outside service that reads the notes
const mockService = (answer: () => unknown) => mock.method(axios, 'post', async () => answer());
const answerWith = (...results: object[]) => mockService(() => ({ data: { results } }));

describe('finding the records whose notes still need analyzing', () => {
	test('gives only records with a note and no emotions', async () => {
		const noEmotions = await addRecord(user, { note: 'Great run' });
		const nullEmotions = await addRecord(user, { note: 'Tired', emotions: null });
		const missingEmotions = await addRecord(user, { note: 'Fine', emotions: undefined });
		await addRecord(user, { note: 'Already done', emotions: JOY });
		await addRecord(user, { note: '' });
		await addRecord(user, { note: undefined });

		const { status, body } = await get('/focus-records/analyze-sentiment/ids', user.token);

		assert.strictEqual(status, 200);
		assert.deepStrictEqual(body.recordIds.sort(), [noEmotions, nullEmotions, missingEmotions].sort());
	});

	test(
		'doesn’t give a record whose note is null',
		{ todo: 'Known bug: it is given, though there is nothing to analyze' },
		async () => {
			await addRecord(user, { note: null });
			const { body } = await get('/focus-records/analyze-sentiment/ids', user.token);
			assert.deepStrictEqual(body, { recordIds: [] });
		}
	);

	test('never gives another user’s records', async () => {
		await addRecord(otherUser, { id: 'same-id', note: 'Private' });
		await addRecord(user, { id: 'same-id', note: 'Done', emotions: JOY });

		const { body } = await get('/focus-records/analyze-sentiment/ids', user.token);

		assert.deepStrictEqual(body, { recordIds: [] });
	});
});

describe('analyzing notes', () => {
	test('saves the emotions of each note, which then no longer need analyzing', async () => {
		const happy = await addRecord(user, { note: 'Great run' });
		const sad = await addRecord(user, { note: 'Bad day' });
		const service = answerWith(
			{ id: happy, skipped: false, emotions: JOY },
			{ id: sad, skipped: false, emotions: SADNESS }
		);

		const { status, body } = await analyze([happy, sad]);

		assert.strictEqual(status, 200);
		assert.deepStrictEqual(body, { analyzed: 2, failed: 0 });
		assert.deepStrictEqual(await savedEmotions(user, happy), JOY);
		assert.deepStrictEqual(await savedEmotions(user, sad), SADNESS);

		const { records } = (service.mock.calls[0].arguments as unknown[])[1] as {
			records: { id: string; note: string }[];
		};
		assert.deepStrictEqual(records.map(({ note }) => note).sort(), ['Bad day', 'Great run']);

		const { body: left } = await get('/focus-records/analyze-sentiment/ids', user.token);
		assert.deepStrictEqual(left, { recordIds: [] });
	});

	test('counts the notes the service failed on or skipped without saving anything for them', async () => {
		const good = await addRecord(user, { note: 'Great run' });
		const failed = await addRecord(user, { note: 'Too long' });
		const skipped = await addRecord(user, { note: '...' });
		answerWith(
			{ id: good, skipped: false, emotions: JOY },
			{ id: failed, skipped: false, emotions: [{ emotion: 'error', score: 0 }] },
			{ id: skipped, skipped: true, emotions: SADNESS }
		);

		const { status, body } = await analyze([good, failed, skipped]);

		assert.strictEqual(status, 200);
		assert.deepStrictEqual(body, { analyzed: 1, failed: 1 });
		assert.deepStrictEqual(await savedEmotions(user, good), JOY);
		assert.deepStrictEqual(await savedEmotions(user, failed), []);
		assert.deepStrictEqual(await savedEmotions(user, skipped), []);
	});

	for (const [name, makeError, message] of [
		[
			'answers with an error',
			() => new AxiosError('Down', undefined, undefined, {}, { status: 503 } as AxiosResponse),
			/503/,
		],
		['never answers', () => new AxiosError('timeout', 'ECONNABORTED', undefined, {}), /No response received/],
		['fails in some other way', () => new Error('Something else'), /Something else/],
	] as const) {
		test(`says every note failed when the service ${name}`, async () => {
			const first = await addRecord(user, { note: 'Great run', emotions: SADNESS });
			const second = await addRecord(user, { note: 'Bad day' });
			mockService(() => {
				throw makeError();
			});

			const { status, body } = await analyze([first, second]);

			assert.strictEqual(status, 500);
			assert.match(body.message, message);
			assert.strictEqual(body.analyzed, 0);
			assert.strictEqual(body.failed, 2);
			assert.deepStrictEqual(await savedEmotions(user, first), SADNESS);
			assert.deepStrictEqual(await savedEmotions(user, second), []);
		});
	}

	test('another user’s notes are never sent to the service', async () => {
		const mine = await addRecord(user, { id: 'same-id', note: 'Mine' });
		const theirs = await addRecord(otherUser, { id: 'same-id', note: 'Private' });
		const service = answerWith({ id: mine, skipped: false, emotions: JOY });

		const { body } = await analyze([mine, theirs]);

		assert.strictEqual(body.analyzed, 1);
		assert.ok(!JSON.stringify(service.mock.calls[0].arguments).includes('Private'));
		assert.deepStrictEqual(await savedEmotions(otherUser, theirs), []);
	});

	test('only the records that were sent are changed, whatever ids the service answers with', async () => {
		const sent = await addRecord(user, { note: 'Mine' });
		const notSent = await addRecord(user, { note: 'Also mine' });
		const theirs = await addRecord(otherUser, { note: 'Private' });
		answerWith(
			...[sent, notSent, theirs, 'not-an-id', undefined].map((id) => ({ id, skipped: false, emotions: JOY }))
		);

		const { status, body } = await analyze([sent]);

		assert.strictEqual(status, 200);
		assert.deepStrictEqual(body, { analyzed: 1, failed: 0 });
		assert.deepStrictEqual(await savedEmotions(user, sent), JOY);
		assert.deepStrictEqual(await savedEmotions(user, notSent), []);
		assert.deepStrictEqual(await savedEmotions(otherUser, theirs), []);
	});

	test('asking only for another user’s records finds nothing', async () => {
		const theirs = await addRecord(otherUser, { note: 'Private' });
		const service = answerWith();

		const { status, body } = await analyze([theirs]);

		assert.strictEqual(status, 500);
		assert.strictEqual(body.message, 'No records found with provided IDs');
		assert.strictEqual(service.mock.callCount(), 0);
	});

	for (const [name, recordIds] of [
		['missing', undefined],
		['empty', []],
		['not a list', 'abc'],
	] as const) {
		test(`refuses record ids that are ${name}`, async () => {
			const service = answerWith();
			const { status, body } = await analyze(recordIds);
			assert.strictEqual(status, 400);
			assert.match(body.message, /recordIds array is required/);
			assert.strictEqual(service.mock.callCount(), 0);
		});
	}

	test('something that isn’t an id is an error and nothing is sent', async () => {
		const service = answerWith();
		const { status, body } = await analyze(['not-an-id']);
		assert.ok(status >= 400);
		assert.strictEqual(body.analyzed, 0);
		assert.strictEqual(service.mock.callCount(), 0);
	});

	test('both routes need a login', async () => {
		assert.strictEqual((await get('/focus-records/analyze-sentiment/ids')).status, 401);
		assert.strictEqual((await call('POST', '/focus-records/analyze-note-emotions')).status, 401);
	});
});
