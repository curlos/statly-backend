import { afterEach, describe, mock, test } from 'node:test';
import assert from 'node:assert';
import { Types } from 'mongoose';
import Project, { ProjectTickTick } from '../models/ProjectModel';
import { insertProjects, makeProject } from '../test-utils/factories';
import { useTestApp } from '../test-utils/testApp';
import { executeBatchedBulkWrite } from './bulkWrite.utils';

useTestApp();

const userId = new Types.ObjectId();

const upsert = (id: string, name: string) => ({
	updateOne: { filter: { id, userId }, update: { $set: { id, userId, name } }, upsert: true },
});

const savedNames = async () => {
	const projects = await Project.find({ userId }).sort({ id: 1 }).lean();
	return projects.map(({ name }) => name);
};

describe('writing many changes at once', () => {
	afterEach(() => mock.restoreAll());

	// 1 byte is less than any change, so each one gets a batch of its own
	for (const [name, maxBatchBytes] of [
		['in one batch', undefined],
		['split into many batches', 1],
	] as const) {
		test(`the totals add up ${name}`, async () => {
			await insertProjects([
				makeProject(userId, 'changed', { name: 'Old' }),
				makeProject(userId, 'same', { name: 'Same' }),
				makeProject(userId, 'removed'),
			]);

			const result = await executeBatchedBulkWrite(
				[
					{ insertOne: { document: { id: 'inserted', userId, name: 'Inserted' } } },
					upsert('new-1', 'New 1'),
					upsert('new-2', 'New 2'),
					upsert('changed', 'Changed'),
					upsert('same', 'Same'),
					{ deleteOne: { filter: { id: 'removed', userId } } },
				],
				ProjectTickTick,
				maxBatchBytes
			);

			assert.strictEqual(result.insertedCount, 1);
			assert.strictEqual(result.upsertedCount, 2);
			assert.strictEqual(result.matchedCount, 2);
			assert.strictEqual(result.modifiedCount, 1);
			assert.strictEqual(result.deletedCount, 1);
			assert.deepStrictEqual(await savedNames(), ['Changed', 'Inserted', 'New 1', 'New 2', 'Same']);
		});
	}

	test('no batch is bigger than the limit unless a single change is', async () => {
		const bulkWrite = mock.method(ProjectTickTick, 'bulkWrite');
		// Each small change is between 200 and 400 characters, so 2 fit in 1000 but the big one never does
		const changes = [upsert('a', 'A'), upsert('b', 'B'), upsert('big', 'x'.repeat(2000)), upsert('c', 'C')];

		await executeBatchedBulkWrite(changes, ProjectTickTick, 1000);

		const batches = bulkWrite.mock.calls.map((call) => call.arguments[0] as unknown[]);
		assert.ok(batches.length > 1, 'it was split');
		assert.deepStrictEqual(batches.flat(), changes);
		for (const batch of batches) {
			assert.ok(batch.length === 1 || JSON.stringify(batch).length <= 1000 + batch.length + 1);
		}
		assert.strictEqual((await savedNames()).length, 4);
	});

	test('nothing to write gives all zeros', async () => {
		assert.deepStrictEqual(await executeBatchedBulkWrite([], ProjectTickTick), {
			upsertedCount: 0,
			insertedCount: 0,
			modifiedCount: 0,
			deletedCount: 0,
			matchedCount: 0,
		});
	});
});
