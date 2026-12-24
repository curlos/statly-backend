import { before, describe, test } from 'node:test';
import assert from 'node:assert';
import mongoose, { Model, Types } from 'mongoose';
import { useTestApp } from '../test-utils/testApp';

useTestApp();

type AnyModel = Model<Record<string, unknown>>;

const OPERATIONS: Record<string, (model: AnyModel, filter: Record<string, unknown>) => PromiseLike<unknown>> = {
	find: (model, filter) => model.find(filter),
	findOne: (model, filter) => model.findOne(filter),
	exists: (model, filter) => model.exists(filter),
	countDocuments: (model, filter) => model.countDocuments(filter),
	updateOne: (model, filter) => model.updateOne(filter, { $set: { id: 'changed' } }),
	updateMany: (model, filter) => model.updateMany(filter, { $set: { id: 'changed' } }),
	replaceOne: (model, filter) => model.replaceOne(filter, { id: 'changed' }),
	findOneAndUpdate: (model, filter) => model.findOneAndUpdate(filter, { $set: { id: 'changed' } }),
	findOneAndReplace: (model, filter) => model.findOneAndReplace(filter, { id: 'changed' }),
	findOneAndDelete: (model, filter) => model.findOneAndDelete(filter),
	deleteOne: (model, filter) => model.deleteOne(filter),
	deleteMany: (model, filter) => model.deleteMany(filter),
};

// Every model that stores whose document it is
const OWNED_MODELS = [
	'FocusRecord',
	'FocusRecordTickTick',
	'FocusRecordBeFocused',
	'FocusRecordForest',
	'FocusRecordTide',
	'FocusRecordSession',
	'Task',
	'TaskTickTick',
	'TaskTodoist',
	'Project',
	'ProjectTickTick',
	'ProjectTodoist',
	'ProjectSession',
	'ProjectGroupTickTick',
	'SyncMetadata',
	'UserSettings',
	'CustomImage',
	'CustomImageFolder',
	'ApiCallStatus',
];

describe('queries that don’t say whose documents they are for', () => {
	const owner = new Types.ObjectId();
	const other = new Types.ObjectId();

	// Fails when a new model stores a userId but isn't in the list above
	before(() => {
		const withUserId = Object.values(mongoose.models).filter((model) => model.schema.path('userId'));
		assert.deepStrictEqual(withUserId.map((model) => model.modelName).sort(), [...OWNED_MODELS].sort());
	});

	for (const name of OWNED_MODELS) {
		test(`are refused on ${name} and change nothing`, async () => {
			const model = mongoose.models[name] as AnyModel;
			await model.collection.insertOne({ userId: owner, id: 'original', source: name });

			for (const [operation, run] of Object.entries(OPERATIONS)) {
				for (const filter of [{}, { id: 'original' }, { userId: undefined }]) {
					await assert.rejects(
						async () => await run(model, filter),
						/requires userId in filter/,
						`${operation} with ${JSON.stringify(filter)}`
					);
				}
			}

			const documents = await model.collection.find().toArray();
			assert.deepStrictEqual(
				documents.map(({ id }) => id),
				['original']
			);
		});

		test(`are allowed on ${name} once they do, and only find that user’s`, async () => {
			const model = mongoose.models[name] as AnyModel;
			await model.collection.insertMany([
				{ userId: owner, id: 'same-id', source: name },
				{ userId: other, id: 'same-id', source: name },
			]);

			assert.strictEqual(await model.countDocuments({ userId: owner }), 1);
			await model.deleteMany({ userId: owner });

			const left = await model.collection.find().toArray();
			assert.deepStrictEqual(
				left.map(({ userId }) => String(userId)),
				[String(other)]
			);
		});
	}
});
