import './setupEnv';
import { after, before, beforeEach } from 'node:test';
import type { Express } from 'express';
import jwt from 'jsonwebtoken';
import type { Types } from 'mongoose';
import request from 'supertest';
import { clearTestDb, connectTestDb, disconnectTestDb } from './testDb';

type Id = Types.ObjectId | string;
type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

interface CallOptions {
	token?: string;
	query?: Record<string, unknown>;
	body?: object;
	headers?: Record<string, string>;
}

let app: Express;

// Sets up the real app on an empty throwaway database for a test file, and empties the database before each test.
export const useTestApp = () => {
	before(async () => {
		await connectTestDb();
		app = (await import('../app')).default;
	});
	beforeEach(clearTestDb);
	after(disconnectTestDb);
};

export const getTestApp = () => app;

// Calls a route the way the frontend does, over HTTP.
export const call = async (
	method: Method,
	path: string,
	{ token, query = {}, body, headers = {} }: CallOptions = {}
) => {
	const req = request(app)[method.toLowerCase() as 'get'](path).query(query).set(headers);
	if (token) req.set('authorization', `Bearer ${token}`);
	const res = await (body ? req.send(body) : req);
	return { status: res.status, body: res.body, text: res.text };
};

export const get = (path: string, token?: string, query?: Record<string, unknown>) =>
	call('GET', path, { token, query });

export const tokenFor = (userId: Id, options: jwt.SignOptions = { expiresIn: '1h' }) =>
	jwt.sign({ userId }, process.env.JWT_SECRET as string, options);

export const guestTokenFor = (userId: Id) =>
	jwt.sign({ userId, isGuest: true }, process.env.JWT_SECRET as string, { expiresIn: '1h' });

// Uploads documents to the import route as backup files, like the app's import does.
export const importBackup = async (token: string, ...files: unknown[]) => {
	const req = request(app).post('/import/backup').set('authorization', `Bearer ${token}`);
	files.forEach((file, i) =>
		req.attach(
			'fileToImport',
			Buffer.from(typeof file === 'string' ? file : JSON.stringify(file)),
			`file-${i}.json`
		)
	);
	const res = await req;
	return { status: res.status, body: res.body };
};
