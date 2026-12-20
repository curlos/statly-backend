import { test } from 'node:test';
import assert from 'node:assert';
import { Response } from 'express';
import mongoose from 'mongoose';
import { CustomRequest } from '../interfaces/CustomRequest';
import { ownerOnly } from './ownerOnly';

const OWNER_ID = new mongoose.Types.ObjectId();

const run = (userId: mongoose.Types.ObjectId) => {
	let status: number | undefined;
	let nextCalled = false;
	const req = { user: { userId } } as unknown as CustomRequest;
	const res = {
		status(code: number) {
			status = code;
			return this;
		},
		json() {
			return this;
		},
	} as unknown as Response;
	ownerOnly(req, res, () => {
		nextCalled = true;
	});
	return { status, nextCalled };
};

test('ownerOnly lets the owner through', () => {
	process.env.OWNER_USER_ID = OWNER_ID.toString();
	assert.deepStrictEqual(run(OWNER_ID), { status: undefined, nextCalled: true });
});

test('ownerOnly blocks every other account', () => {
	process.env.OWNER_USER_ID = OWNER_ID.toString();
	assert.deepStrictEqual(run(new mongoose.Types.ObjectId()), { status: 403, nextCalled: false });
});

test('ownerOnly blocks everyone when OWNER_USER_ID is not set', () => {
	delete process.env.OWNER_USER_ID;
	assert.deepStrictEqual(run(OWNER_ID), { status: 403, nextCalled: false });
});
