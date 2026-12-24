import { createHmac } from 'crypto';
import type { Request } from 'express';
import LoginAttempt from '../models/LoginAttemptModel';

export const LOGIN_WINDOW_MS = 15 * 60 * 1000;
export const MAX_TRIES_PER_EMAIL = 10;
export const MAX_TRIES_PER_ADDRESS = 50;

// Vercel replaces this header with the visitor's real address. Anywhere else a visitor could make it up.
const getAddress = (req: Request) =>
	(process.env.VERCEL && req.headers['x-forwarded-for']?.toString()) || req.socket.remoteAddress || 'unknown';

const hash = (text: string) =>
	createHmac('sha256', process.env.JWT_SECRET as string)
		.update(text)
		.digest('hex');

// Adds a try to a count, starting over when the 15 minutes are up, and says if it's still within the limit.
const addTry = async (_id: string, limit: number) => {
	const now = new Date();
	const isRunning = { $gt: ['$expiresAt', now] };
	const attempt = await LoginAttempt.findOneAndUpdate(
		{ _id },
		[
			{
				$set: {
					count: { $cond: [isRunning, { $add: ['$count', 1] }, 1] },
					expiresAt: { $cond: [isRunning, '$expiresAt', new Date(now.getTime() + LOGIN_WINDOW_MS)] },
				},
			},
		],
		{ upsert: true, new: true }
	).lean();
	return attempt.count <= limit;
};

const removeTry = (_id: string) => LoginAttempt.updateOne({ _id }, { $inc: { count: -1 } });

// Counts a login before its password is checked, so many tries at the same moment can't get past the limit.
export const startLoginAttempt = async (req: Request, email: string) => {
	const address = getAddress(req);
	const emailKey = hash(`email:${email}|${address}`);
	const addressKey = hash(`address:${address}`);

	let isAllowed = await addTry(emailKey, MAX_TRIES_PER_EMAIL);
	if (isAllowed && !(await addTry(addressKey, MAX_TRIES_PER_ADDRESS))) {
		await removeTry(emailKey);
		isAllowed = false;
	}

	return {
		isAllowed,
		// The password was right: it doesn't count for the address, and the email starts over
		succeed: () => Promise.all([LoginAttempt.deleteOne({ _id: emailKey }), removeTry(addressKey)]),
	};
};
