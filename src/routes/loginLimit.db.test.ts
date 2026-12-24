import { afterEach, beforeEach, describe, mock, test } from 'node:test';
import assert from 'node:assert';
import LoginAttempt from '../models/LoginAttemptModel';
import { createUser, PASSWORD } from '../test-utils/factories';
import { call, useTestApp } from '../test-utils/testApp';

const EMAIL = 'john@test.com';
const HOME = '203.0.113.1';
const CAFE = '203.0.113.2';
const MINUTE = 60 * 1000;
const WAIT = { message: 'Too many tries. Please wait 15 minutes and try again.' };

const login = (password: string, { email = EMAIL, address = HOME } = {}) =>
	call('POST', '/users/login', { body: { email, password }, headers: { 'x-forwarded-for': address } });

// Tries the wrong password a number of times and returns every status
const tryWrong = async (times: number, options?: Parameters<typeof login>[1]) => {
	const statuses: number[] = [];
	for (let i = 0; i < times; i++) statuses.push((await login('Wrong1!a', options)).status);
	return statuses;
};
const refused = (times: number) => Array(times).fill(401);

describe('trying many passwords', () => {
	useTestApp();
	beforeEach(async () => {
		await createUser({ email: EMAIL });
	});
	afterEach(() => mock.timers.reset());

	const waitFor = (ms: number) => mock.timers.enable({ apis: ['Date'], now: Date.now() + ms });

	test('the 10th wrong password still gets a normal answer, and after that even the right one has to wait', async () => {
		assert.deepStrictEqual(await tryWrong(10), refused(10));

		for (const password of ['Wrong1!a', PASSWORD]) {
			const { status, body } = await login(password);
			assert.strictEqual(status, 429);
			assert.deepStrictEqual(body, WAIT);
		}
	});

	test('the right password on the 10th try still logs in', async () => {
		await tryWrong(9);
		assert.strictEqual((await login(PASSWORD)).status, 200);
	});

	test('logging in starts the count over', async () => {
		await tryWrong(9);
		await login(PASSWORD);
		assert.deepStrictEqual(await tryWrong(11), [...refused(10), 429]);
	});

	test('the wait is over 15 minutes after the first wrong password, and trying in between does not make it longer', async () => {
		await tryWrong(10);

		waitFor(14 * MINUTE);
		assert.strictEqual((await login(PASSWORD)).status, 429);
		mock.timers.reset();
		waitFor(15 * MINUTE + 1000);
		assert.strictEqual((await login(PASSWORD)).status, 200);
	});

	test('after the wait there are 10 new tries', async () => {
		await tryWrong(11);
		waitFor(16 * MINUTE);
		assert.deepStrictEqual(await tryWrong(11), [...refused(10), 429]);
	});

	test('only that email from that address has to wait', async () => {
		await createUser({ email: 'jane@test.com' });
		await tryWrong(11);

		assert.strictEqual((await login(PASSWORD, { address: CAFE })).status, 200);
		assert.strictEqual((await login(PASSWORD, { email: 'jane@test.com' })).status, 200);
	});

	test('the casing of the email and spaces around it are the same email', async () => {
		await tryWrong(5);
		await tryWrong(5, { email: ' JOHN@test.com ' });
		assert.strictEqual((await login(PASSWORD)).status, 429);
	});

	test('an email without an account gets the same answers', async () => {
		assert.deepStrictEqual(await tryWrong(11, { email: 'nobody@test.com' }), [...refused(10), 429]);
	});

	test('many tries at the same moment do not get past the limit', async () => {
		const answers = await Promise.all(Array.from({ length: 25 }, () => login('Wrong1!a')));
		assert.strictEqual(answers.filter(({ status }) => status === 401).length, 10);
		assert.strictEqual(answers.filter(({ status }) => status === 429).length, 15);
	});

	test('an address has 50 tries for all emails together', async () => {
		for (let i = 0; i < 5; i++) await tryWrong(10, { email: `user-${i}@test.com` });

		const { status, body } = await login(PASSWORD);
		assert.strictEqual(status, 429);
		assert.deepStrictEqual(body, WAIT);
		assert.strictEqual((await login(PASSWORD, { address: CAFE })).status, 200);
	});

	test('right passwords do not count for the address, and logging in does not clear its wrong ones', async () => {
		for (let i = 0; i < 4; i++) await tryWrong(10, { email: `user-${i}@test.com` });
		for (let i = 0; i < 15; i++) assert.strictEqual((await login(PASSWORD)).status, 200);

		assert.deepStrictEqual(await tryWrong(11, { email: 'user-5@test.com' }), [...refused(10), 429]);
		assert.strictEqual((await login(PASSWORD)).status, 429);
	});

	test('missing fields and invalid emails are not counted', async () => {
		for (let i = 0; i < 12; i++) await login('');
		await tryWrong(12, { email: 'john' });
		assert.strictEqual(await LoginAttempt.countDocuments(), 0);
	});

	test('the address in the header only counts on Vercel, since anyone can make it up elsewhere', async () => {
		process.env.VERCEL = '';
		try {
			for (let i = 0; i < 10; i++) await login('Wrong1!a', { address: `203.0.113.${i}` });
			assert.strictEqual((await login(PASSWORD, { address: CAFE })).status, 429);
		} finally {
			process.env.VERCEL = '1';
		}
	});

	test('no email or address is saved, and MongoDB deletes the counts by itself', async () => {
		await tryWrong(1);

		const saved = await LoginAttempt.find().lean();
		assert.strictEqual(saved.length, 2);
		assert.ok(!JSON.stringify(saved).includes(EMAIL) && !JSON.stringify(saved).includes(HOME));
		assert.ok(saved.every(({ expiresAt }) => expiresAt.getTime() <= Date.now() + 15 * MINUTE));

		await LoginAttempt.createIndexes();
		const indexes = await LoginAttempt.collection.indexes();
		assert.ok(indexes.some(({ key, expireAfterSeconds }) => key.expiresAt === 1 && expireAfterSeconds === 0));
	});
});
