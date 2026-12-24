import { afterEach, beforeEach, describe, mock, test } from 'node:test';
import assert from 'node:assert';
import { Writable } from 'node:stream';
import jwt from 'jsonwebtoken';
import { Types } from 'mongoose';
import request from 'supertest';
import cloudinary from '../config/cloudinary';
import User from '../models/UserModel';
import { createUser, PASSWORD } from '../test-utils/factories';
import { call, get, getTestApp, tokenFor, useTestApp } from '../test-utils/testApp';

const NEW_PASSWORD = 'Bb2@bbbb';

const WEAK_PASSWORDS = [
	{ password: 'Aa1!aaa', problem: 'is 7 characters', message: 'Password must be at least 8 characters long' },
	{
		password: 'AA1!AAAA',
		problem: 'has no lowercase letter',
		message: 'Password must contain at least one lowercase letter',
	},
	{
		password: 'aa1!aaaa',
		problem: 'has no uppercase letter',
		message: 'Password must contain at least one uppercase letter',
	},
	{ password: 'Aaa!aaaa', problem: 'has no number', message: 'Password must contain at least one number' },
	{
		password: 'Aa1aaaaa',
		problem: 'has no special character',
		message: 'Password must contain at least one special character (@$!%*?&)',
	},
	{
		password: 'Aa1#aaaa',
		problem: "has a special character that isn't on the list",
		message: 'Password must contain at least one special character (@$!%*?&)',
	},
];

const INVALID_EMAILS = ['john', 'john@test', '@test.com', 'john@', 'jo hn@test.com', 'john@@test.com', '   '];

const register = (body: object) => call('POST', '/users/register', { body });
const login = (email: string, password: string) => call('POST', '/users/login', { body: { email, password } });
const updateProfile = (token: string, body: object) => call('PUT', '/users/update-profile', { token, body });
const updatePassword = (token: string, body: object) => call('PUT', '/users/update-password', { token, body });

describe('user accounts', () => {
	useTestApp();

	describe('registering', () => {
		const VALID = { name: 'John Smith', email: 'john@test.com', password: PASSWORD };

		test('makes an account whose token and password both work', async () => {
			const { status, body } = await register(VALID);

			assert.strictEqual(status, 201);
			const me = await get('/users/logged-in-user', body.token);
			assert.strictEqual(me.status, 200);
			assert.strictEqual(me.body._id, body.user._id);
			assert.strictEqual(me.body.name, 'John Smith');
			assert.strictEqual(me.body.email, 'john@test.com');
			assert.strictEqual(me.body.isGuest, false);
			assert.strictEqual((await login('john@test.com', PASSWORD)).status, 200);
		});

		test('returns only the profile along with the token', async () => {
			const { body } = await register(VALID);

			assert.deepStrictEqual(Object.keys(body).sort(), ['token', 'user']);
			assert.deepStrictEqual(Object.keys(body.user).sort(), ['_id', 'createdAt', 'email', 'name']);
		});

		test('never saves the password as it was typed', async () => {
			await register(VALID);

			const saved = await User.findOne({ email: 'john@test.com' }).lean();
			assert.ok(saved?.password);
			assert.ok(!JSON.stringify(saved).includes(PASSWORD));
		});

		test('trims the name and email and lowercases the email', async () => {
			const { body } = await register({ ...VALID, name: '  John Smith ', email: '  John.Smith@Test.COM ' });

			const me = await get('/users/logged-in-user', body.token);
			assert.strictEqual(me.body.name, 'John Smith');
			assert.strictEqual(me.body.email, 'john.smith@test.com');
			const saved = await User.findById(body.user._id).lean();
			assert.strictEqual(saved?.displayEmail, 'John.Smith@Test.COM', 'the typed casing is kept for display');
		});

		test('refuses an email that is taken, in any casing', async () => {
			await createUser({ email: 'john@test.com' });

			for (const email of ['john@test.com', 'JOHN@Test.com', ' john@test.com ']) {
				const { status, body } = await register({ ...VALID, email });
				assert.strictEqual(status, 400, email);
				assert.strictEqual(body.message, 'User with this email already exists');
			}
			assert.strictEqual(await User.countDocuments(), 1);
		});

		for (const field of ['name', 'email', 'password']) {
			test(`needs the ${field}`, async () => {
				for (const value of [undefined, '']) {
					const { status, body } = await register({ ...VALID, [field]: value });
					assert.strictEqual(status, 400);
					assert.strictEqual(body.message, 'Name, email, and password are required.');
				}
				assert.strictEqual(await User.countDocuments(), 0);
			});
		}

		test('refuses a name that is only spaces', async () => {
			const { status, body } = await register({ ...VALID, name: '   ' });

			assert.strictEqual(status, 400);
			assert.strictEqual(body.message, 'Name cannot be empty or only whitespace.');
			assert.strictEqual(await User.countDocuments(), 0);
		});

		test('refuses values that are not text', async () => {
			for (const field of ['name', 'email', 'password']) {
				for (const value of [123, ['a'], { $ne: null }]) {
					const { status, body } = await register({ ...VALID, [field]: value });
					assert.strictEqual(status, 400, `${field}: ${JSON.stringify(value)}`);
					assert.strictEqual(body.message, 'Name, email, and password must be text.');
				}
			}
			assert.strictEqual(await User.countDocuments(), 0);
		});

		test('refuses an invalid email', async () => {
			for (const email of INVALID_EMAILS) {
				const { status, body } = await register({ ...VALID, email });
				assert.strictEqual(status, 400, email);
				assert.strictEqual(body.message, 'Please provide a valid email address.', email);
			}
			assert.strictEqual(await User.countDocuments(), 0);
		});

		for (const { password, problem, message } of WEAK_PASSWORDS) {
			test(`refuses a password that ${problem}`, async () => {
				const { status, body } = await register({ ...VALID, password });

				assert.strictEqual(status, 400);
				assert.strictEqual(body.message, message);
				assert.strictEqual(await User.countDocuments(), 0);
			});
		}

		for (const { colorMode, savedAs, colors } of [
			{ colorMode: undefined, savedAs: 'dark', colors: ['#fa114f', '#a6ff00', '#00fff6'] },
			{ colorMode: 'dark', savedAs: 'dark', colors: ['#fa114f', '#a6ff00', '#00fff6'] },
			{ colorMode: 'light', savedAs: 'light', colors: ['#dc2626', '#16a34a', '#0891b2'] },
		]) {
			test(`starts with 3 rings in ${savedAs} mode colors when the color mode is ${colorMode}`, async () => {
				const { body } = await register({ ...VALID, colorMode });

				const { body: settings } = await get('/user-settings', body.token);
				assert.strictEqual(settings.theme.colorMode, savedAs);
				assert.strictEqual(settings.theme.color, 'yellow-500');
				const { rings } = settings.pages.focusHoursGoal;
				assert.deepStrictEqual(
					rings.map(({ name, color, isActive }: Record<string, unknown>) => ({ name, color, isActive })),
					[
						{ name: 'Ring 1', color: colors[0], isActive: true },
						{ name: 'Ring 2', color: colors[1], isActive: false },
						{ name: 'Ring 3', color: colors[2], isActive: false },
					]
				);
				assert.strictEqual(new Set(rings.map(({ id }: { id: string }) => id)).size, 3, 'each has its own id');
				for (const ring of rings) {
					assert.strictEqual(ring.goalSeconds, 3600);
					assert.strictEqual(ring.goalDays, 7);
					assert.deepStrictEqual(Object.values(ring.selectedDaysOfWeek), Array(7).fill(true));
				}
			});
		}

		test(
			"doesn't leave a half-made account behind when its settings can't be saved",
			{ todo: 'Known bug: the user is saved before the settings, so the email stays taken without any settings' },
			async () => {
				const { status } = await register({ ...VALID, colorMode: { not: 'text' } });

				assert.ok(status >= 400);
				assert.strictEqual(await User.countDocuments(), 0);
			}
		);
	});

	describe('logging in', () => {
		test('gives a token for the right account', async () => {
			const john = await createUser({ email: 'john@test.com' });
			await createUser({ email: 'jane@test.com' });

			const { status, body } = await login('john@test.com', PASSWORD);

			assert.strictEqual(status, 200);
			const me = await get('/users/logged-in-user', body.token);
			assert.strictEqual(me.body._id, john._id.toString());
			assert.strictEqual(me.body.isGuest, false);
		});

		test('returns only the profile along with the token', async () => {
			const john = await createUser({ email: 'john@test.com', profilePic: 'https://images.test/john.jpg' });

			const { body } = await login('john@test.com', PASSWORD);

			assert.deepStrictEqual(Object.keys(body).sort(), ['token', 'user']);
			assert.deepStrictEqual(body.user, {
				_id: john._id.toString(),
				email: 'john@test.com',
				name: 'Test User',
				profilePic: 'https://images.test/john.jpg',
				createdAt: john.createdAt.toISOString(),
			});
		});

		test('refuses an email or password that is not text', async () => {
			await createUser({ email: 'john@test.com' });

			for (const value of [123, ['john@test.com'], { $ne: null }]) {
				for (const body of [
					{ email: value, password: PASSWORD },
					{ email: 'john@test.com', password: value },
				]) {
					const res = await call('POST', '/users/login', { body });
					assert.strictEqual(res.status, 400, JSON.stringify(body));
					assert.deepStrictEqual(res.body, { message: 'Email and password must be text' });
				}
			}
		});

		test("doesn't say what went wrong inside the server", async (t) => {
			t.mock.method(User, 'findOne', () => {
				throw new Error('connection to 10.0.0.1 closed');
			});

			const { status, body } = await login('john@test.com', PASSWORD);

			assert.strictEqual(status, 500);
			assert.deepStrictEqual(body, { message: 'Server error' });
		});

		test('ignores the casing of the email and spaces around it', async () => {
			const john = await createUser({ email: 'john@test.com' });

			const { status, body } = await login('  JOHN@Test.com ', PASSWORD);

			assert.strictEqual(status, 200);
			assert.strictEqual(body.user._id, john._id.toString());
		});

		test("answers the same for a wrong password and an unknown email, so it doesn't tell who has an account", async () => {
			await createUser({ email: 'john@test.com' });

			const wrongPassword = await login('john@test.com', NEW_PASSWORD);
			const unknownEmail = await login('nobody@test.com', PASSWORD);

			assert.strictEqual(wrongPassword.status, 401);
			assert.deepStrictEqual(wrongPassword.body, { message: 'Invalid email or password' });
			assert.deepStrictEqual(unknownEmail, wrongPassword);
		});

		test('minds the casing of the password and spaces around it', async () => {
			await createUser({ email: 'john@test.com' });

			for (const password of [PASSWORD.toLowerCase(), ` ${PASSWORD}`, `${PASSWORD} `]) {
				assert.strictEqual((await login('john@test.com', password)).status, 401, `"${password}"`);
			}
		});

		test('needs an email and a password', async () => {
			for (const body of [{}, { email: 'john@test.com' }, { password: PASSWORD }, { email: '', password: '' }]) {
				const res = await call('POST', '/users/login', { body });
				assert.strictEqual(res.status, 400);
				assert.strictEqual(res.body.message, 'Email and password are required');
			}
		});

		test('refuses something that is not an email', async () => {
			const { status, body } = await login('john', PASSWORD);

			assert.strictEqual(status, 400);
			assert.strictEqual(body.message, 'Please provide a valid email address.');
		});
	});

	describe('getting the logged-in user', () => {
		test('returns only the profile, without the password', async () => {
			const createdAt = new Date('2025-01-02T03:04:05.000Z');
			const john = await createUser({
				email: 'john@test.com',
				name: 'John',
				profilePic: 'https://images.test/john.jpg',
				createdAt,
			});

			const { status, body } = await get('/users/logged-in-user', john.token);

			assert.strictEqual(status, 200);
			assert.deepStrictEqual(body, {
				_id: john._id.toString(),
				email: 'john@test.com',
				name: 'John',
				profilePic: 'https://images.test/john.jpg',
				createdAt: '2025-01-02T03:04:05.000Z',
				isGuest: false,
			});
		});

		test('refuses a missing, broken, foreign, expired or empty token', async () => {
			const { _id } = await createUser();
			const normalHeader = tokenFor(_id).split('.')[0];
			const tokens = {
				missing: undefined,
				broken: 'not-a-token',
				foreign: jwt.sign({ userId: _id }, 'another-secret'),
				expired: tokenFor(_id, { expiresIn: -60 }),
				'without a user id': jwt.sign({}, process.env.JWT_SECRET as string),
				'with unreadable contents': `${normalHeader}.bm90LWpzb24.made-up`,
			};

			for (const [name, token] of Object.entries(tokens)) {
				const { status, body } = await get('/users/logged-in-user', token);
				assert.strictEqual(status, 401, name);
				assert.deepStrictEqual(Object.keys(body), ['message'], name);
			}
		});

		test('answers with the message that logs people out when the token expired or the account was deleted', async () => {
			const { _id } = await createUser();

			for (const token of [tokenFor(_id, { expiresIn: -60 }), tokenFor(new Types.ObjectId())]) {
				const { status, body } = await get('/users/logged-in-user', token);
				assert.strictEqual(status, 401);
				assert.strictEqual(body.message, 'Invalid token');
			}
		});
	});

	describe('updating the profile', () => {
		let john: Awaited<ReturnType<typeof createUser>>;
		let jane: Awaited<ReturnType<typeof createUser>>;

		beforeEach(async () => {
			john = await createUser({ name: 'John', email: 'john@test.com' });
			jane = await createUser({ name: 'Jane', email: 'jane@test.com' });
		});

		const profileOf = async (token: string) => {
			const { body } = await get('/users/logged-in-user', token);
			return { name: body.name, email: body.email, profilePic: body.profilePic };
		};
		const JOHN = { name: 'John', email: 'john@test.com', profilePic: undefined };
		const JANE = { name: 'Jane', email: 'jane@test.com', profilePic: undefined };

		test('changes the name without a password, trimmed, and only for that user', async () => {
			const { status, body } = await updateProfile(john.token, { name: '  Johnny ' });

			assert.strictEqual(status, 200);
			assert.strictEqual(body.name, 'Johnny');
			assert.ok(!('password' in body));
			assert.deepStrictEqual(await profileOf(john.token), { ...JOHN, name: 'Johnny' });
			assert.deepStrictEqual(await profileOf(jane.token), JANE);
		});

		test('changes the email with the current password, and the new email is the one that logs in', async () => {
			const { status, body } = await updateProfile(john.token, {
				email: ' Johnny@Test.com ',
				currentPassword: PASSWORD,
			});

			assert.strictEqual(status, 200);
			assert.strictEqual(body.email, 'johnny@test.com');
			assert.strictEqual((await login('johnny@test.com', PASSWORD)).status, 200);
			assert.strictEqual((await login('john@test.com', PASSWORD)).status, 401);
			assert.deepStrictEqual(await profileOf(jane.token), JANE);
		});

		for (const { why, fields, status, message } of [
			{
				why: 'a new email without the current password',
				fields: { email: 'new@test.com' },
				status: 400,
				message: 'Current password required to change email',
			},
			{
				why: 'a new email with the wrong password',
				fields: { email: 'new@test.com', currentPassword: NEW_PASSWORD },
				status: 401,
				message: 'Invalid current password',
			},
			{
				why: "someone else's email, in any casing",
				fields: { email: 'JANE@test.com', currentPassword: PASSWORD },
				status: 400,
				message: 'Email already in use',
			},
			{
				why: 'an invalid email',
				fields: { email: 'john@test', currentPassword: PASSWORD },
				status: 400,
				message: 'Please provide a valid email address',
			},
		]) {
			test(`refuses ${why}, and then doesn't change the name either`, async () => {
				const res = await updateProfile(john.token, { name: 'Johnny', ...fields });

				assert.strictEqual(res.status, status);
				assert.strictEqual(res.body.message, message);
				assert.deepStrictEqual(await profileOf(john.token), JOHN);
			});
		}

		test("refuses a name that is only spaces, and then doesn't change the email either", async () => {
			const res = await updateProfile(john.token, {
				name: '   ',
				email: 'new@test.com',
				currentPassword: PASSWORD,
			});

			assert.strictEqual(res.status, 400);
			assert.strictEqual(res.body.message, 'Name cannot be empty');
			assert.deepStrictEqual(await profileOf(john.token), JOHN);
		});

		test('changes nothing and needs no password when everything is the same', async () => {
			for (const body of [{}, { name: 'John', email: 'john@test.com' }, { email: 'JOHN@test.com' }]) {
				const res = await updateProfile(john.token, body);
				assert.strictEqual(res.status, 200);
				assert.strictEqual(res.body.email, 'john@test.com');
			}
			assert.deepStrictEqual(await profileOf(john.token), JOHN);
		});

		test("accepts the user's own email with a space after it", async () => {
			const res = await updateProfile(john.token, { email: 'john@test.com ', currentPassword: PASSWORD });

			assert.strictEqual(res.status, 200);
			assert.strictEqual(res.body.email, 'john@test.com');
		});

		test('refuses values that are not text', async () => {
			for (const fields of [
				{ name: { a: 1 } },
				{ email: ['new@test.com'], currentPassword: PASSWORD },
				{ email: 'new@test.com', currentPassword: 123 },
			]) {
				const res = await updateProfile(john.token, fields);
				assert.strictEqual(res.status, 400, JSON.stringify(fields));
				assert.strictEqual(res.body.message, 'Name, email and password must be text');
			}
			assert.deepStrictEqual(await profileOf(john.token), JOHN);
		});

		describe('with a picture', () => {
			const PICTURE_URL = 'https://images.test/new.jpg';
			let uploads: { folder: string; content: Buffer }[];
			let uploadError: Error | undefined;

			beforeEach(() => {
				uploads = [];
				uploadError = undefined;
				// Stands in for Cloudinary: collects what it's sent, then answers with the picture's address
				const uploadStream = (options: { folder: string }, done: (error?: Error, result?: object) => void) => {
					const chunks: Buffer[] = [];
					return new Writable({
						write(chunk, _encoding, next) {
							chunks.push(chunk);
							next();
						},
						final(next) {
							uploads.push({ folder: options.folder, content: Buffer.concat(chunks) });
							next();
							done(uploadError, uploadError ? undefined : { secure_url: PICTURE_URL });
						},
					});
				};
				mock.method(cloudinary.uploader, 'upload_stream', uploadStream as never);
			});
			afterEach(() => mock.restoreAll());

			const sendPicture = (content: Buffer, contentType: string, fields: Record<string, string> = {}) =>
				request(getTestApp())
					.put('/users/update-profile')
					.set('authorization', `Bearer ${john.token}`)
					.field(fields)
					.attach('profilePic', content, { filename: 'me.jpg', contentType });

			const MB = 1024 * 1024;
			const JPG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
			const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
			const WEBP = Buffer.from('RIFF1234WEBPVP8 ');
			const filled = (start: Buffer, size: number) => Buffer.concat([start, Buffer.alloc(size - start.length)]);

			const WRONG_TYPE = 'Please choose a JPG, PNG or WebP picture';
			const REFUSED = [
				{ what: 'text', content: Buffer.from('hello'), type: 'text/plain', message: WRONG_TYPE },
				{
					what: 'text that claims to be a JPG',
					content: Buffer.from('hello'),
					type: 'image/jpeg',
					message: WRONG_TYPE,
				},
				{ what: 'an SVG', content: Buffer.from('<svg></svg>'), type: 'image/svg+xml', message: WRONG_TYPE },
				{
					what: 'a GIF that claims to be a PNG',
					content: Buffer.from('GIF89a1234567'),
					type: 'image/png',
					message: WRONG_TYPE,
				},
				{
					what: 'a sound file that starts like a WebP',
					content: Buffer.from('RIFF1234WAVEfmt '),
					type: 'image/webp',
					message: WRONG_TYPE,
				},
				{ what: 'an empty file', content: Buffer.alloc(0), type: 'image/png', message: WRONG_TYPE },
				{
					what: 'a picture over 5 MB',
					content: filled(JPG, 5 * MB + 1),
					type: 'image/jpeg',
					message: 'Image size must be less than 5MB',
				},
			];

			test("uploads it to the user's own folder and saves its address along with the name", async () => {
				const res = await sendPicture(JPG, 'image/jpeg', { name: 'Johnny' });

				assert.strictEqual(res.status, 200);
				assert.strictEqual(res.body.profilePic, PICTURE_URL);
				assert.strictEqual(uploads.length, 1);
				assert.ok(uploads[0].content.equals(JPG));
				// Deleting an account deletes everything in this folder
				assert.ok(uploads[0].folder.startsWith(`Statly/users/${john._id}/`));
				assert.deepStrictEqual(await profileOf(john.token), {
					...JOHN,
					name: 'Johnny',
					profilePic: PICTURE_URL,
				});
				assert.deepStrictEqual(await profileOf(jane.token), JANE);
			});

			test('accepts JPG, PNG and WebP, whatever type the browser says it is', async () => {
				for (const content of [JPG, PNG, WEBP]) {
					assert.strictEqual((await sendPicture(content, 'text/plain')).status, 200);
				}
				assert.strictEqual(uploads.length, 3);
			});

			test('accepts an image just under 5 MB', async () => {
				const res = await sendPicture(filled(PNG, 5 * MB - 1), 'image/png');

				assert.strictEqual(res.status, 200);
				assert.strictEqual(res.body.profilePic, PICTURE_URL);
			});

			for (const { what, content, type, message } of REFUSED) {
				test(`refuses ${what}, says why and changes nothing`, async () => {
					const res = await sendPicture(content, type, { name: 'Johnny' });

					assert.strictEqual(res.status, 400);
					assert.deepStrictEqual(res.body, { message });
					assert.strictEqual(uploads.length, 0);
					assert.deepStrictEqual(await profileOf(john.token), JOHN);
				});
			}

			test('refuses more than one picture', async () => {
				const res = await request(getTestApp())
					.put('/users/update-profile')
					.set('authorization', `Bearer ${john.token}`)
					.attach('profilePic', JPG, 'a.jpg')
					.attach('profilePic', JPG, 'b.jpg');

				assert.strictEqual(res.status, 400);
				assert.deepStrictEqual(res.body, { message: "The picture couldn't be read" });
				assert.strictEqual(uploads.length, 0);
			});

			test('refuses an upload that was cut off', async () => {
				const res = await request(getTestApp())
					.put('/users/update-profile')
					.set('authorization', `Bearer ${john.token}`)
					.set('content-type', 'multipart/form-data; boundary=x')
					.send('--x\r\nContent-Disposition: form-data; name="profilePic"; filename="a.jpg"\r\n\r\nabc');

				assert.strictEqual(res.status, 400);
				assert.deepStrictEqual(res.body, { message: "The picture couldn't be read" });
			});

			test('changes nothing when the upload fails', async () => {
				uploadError = new Error('Cloudinary is down');

				const res = await sendPicture(JPG, 'image/jpeg', { name: 'Johnny' });

				assert.strictEqual(res.status, 500);
				assert.deepStrictEqual(res.body, { message: 'Server error' });
				assert.deepStrictEqual(await profileOf(john.token), JOHN);
			});
		});
	});

	describe('updating the password', () => {
		let john: Awaited<ReturnType<typeof createUser>>;

		beforeEach(async () => {
			john = await createUser({ email: 'john@test.com' });
			await createUser({ email: 'jane@test.com' });
		});

		test('only one of two changes at the same moment goes through, and its token works', async () => {
			const passwords = ['First1234!', 'Second1234!'];
			const answers = await Promise.all(
				passwords.map((newPassword) => updatePassword(john.token, { currentPassword: PASSWORD, newPassword }))
			);

			assert.deepStrictEqual(answers.map(({ status }) => status).sort(), [200, 401]);
			const winner = answers.findIndex(({ status }) => status === 200);
			assert.strictEqual(answers[1 - winner].body.message, 'Invalid current password');
			assert.strictEqual((await get('/users/logged-in-user', answers[winner].body.token)).status, 200);
			assert.strictEqual((await login('john@test.com', passwords[winner])).status, 200);
		});

		test('makes the new password work and the old one stop working, only for that user', async () => {
			const { status } = await updatePassword(john.token, {
				currentPassword: PASSWORD,
				newPassword: NEW_PASSWORD,
			});

			assert.strictEqual(status, 200);
			assert.strictEqual((await login('john@test.com', NEW_PASSWORD)).status, 200);
			assert.strictEqual((await login('john@test.com', PASSWORD)).status, 401);
			assert.strictEqual((await login('jane@test.com', PASSWORD)).status, 200);
		});

		for (const { why, body, status, message } of [
			{
				why: 'without the current password',
				body: { newPassword: NEW_PASSWORD },
				status: 400,
				message: 'Current password and new password are required',
			},
			{
				why: 'without a new password',
				body: { currentPassword: PASSWORD },
				status: 400,
				message: 'Current password and new password are required',
			},
			{
				why: 'with the wrong current password',
				body: { currentPassword: 'Wrong1!a', newPassword: NEW_PASSWORD },
				status: 401,
				message: 'Invalid current password',
			},
			{
				why: 'when the new password is the current one',
				body: { currentPassword: PASSWORD, newPassword: PASSWORD },
				status: 400,
				message: 'New password must be different from current password',
			},
			...WEAK_PASSWORDS.map(({ password, problem, message }) => ({
				why: `when the new password ${problem}`,
				body: { currentPassword: PASSWORD, newPassword: password },
				status: 400,
				message,
			})),
		]) {
			test(`is refused ${why}, and the old password still works`, async () => {
				const res = await updatePassword(john.token, body);

				assert.strictEqual(res.status, status);
				assert.strictEqual(res.body.message, message);
				assert.strictEqual((await login('john@test.com', PASSWORD)).status, 200);
			});
		}

		test('is refused when a password is not text', async () => {
			for (const body of [
				{ currentPassword: 123, newPassword: NEW_PASSWORD },
				{ currentPassword: PASSWORD, newPassword: [NEW_PASSWORD] },
			]) {
				const res = await updatePassword(john.token, body);
				assert.strictEqual(res.status, 400);
				assert.strictEqual(res.body.message, 'Passwords must be text');
			}
		});

		const isLoggedIn = async (token: string) => (await get('/users/logged-in-user', token)).status === 200;
		const changePassword = (token: string, currentPassword: string, newPassword: string) =>
			updatePassword(token, { currentPassword, newPassword });

		test('logs out every other device, and the one that changed it goes on with its new token', async () => {
			const phone = (await login('john@test.com', PASSWORD)).body.token;
			const laptop = (await login('john@test.com', PASSWORD)).body.token;
			const jane = (await login('jane@test.com', PASSWORD)).body.token;

			const { body } = await changePassword(laptop, PASSWORD, NEW_PASSWORD);

			assert.strictEqual(await isLoggedIn(body.token), true);
			const onPhone = await get('/users/logged-in-user', phone);
			assert.strictEqual(onPhone.status, 401);
			assert.strictEqual(onPhone.body.message, 'Invalid token');
			assert.strictEqual(await isLoggedIn(laptop), false, 'the old token of the same device');
			assert.strictEqual(await isLoggedIn(jane), true, 'someone else');
			assert.strictEqual(await isLoggedIn((await login('john@test.com', NEW_PASSWORD)).body.token), true);
		});

		test('logs out the others again on the next change', async () => {
			const first = (await changePassword(john.token, PASSWORD, NEW_PASSWORD)).body.token;
			const second = (await changePassword(first, NEW_PASSWORD, PASSWORD)).body.token;

			assert.strictEqual(await isLoggedIn(john.token), false);
			assert.strictEqual(await isLoggedIn(first), false);
			assert.strictEqual(await isLoggedIn(second), true);
		});

		test('a login from before this existed keeps working until the password changes', async () => {
			// createUser and tokenFor don't save a tokenVersion, like older accounts and logins
			assert.strictEqual(await isLoggedIn(john.token), true);
			await updateProfile(john.token, { name: 'Johnny' });
			assert.strictEqual(await isLoggedIn(john.token), true);
		});

		test('a refused change logs nobody out', async () => {
			const phone = (await login('john@test.com', PASSWORD)).body.token;
			await changePassword(john.token, 'Wrong1!a', NEW_PASSWORD);
			assert.strictEqual(await isLoggedIn(phone), true);
		});
	});
});
