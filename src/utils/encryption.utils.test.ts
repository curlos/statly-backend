import { afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert';
import { decrypt, encrypt } from './encryption.utils';

const KEY = 'ab'.repeat(32);
const OTHER_KEY = 'cd'.repeat(32);

// Changes one hex character, counting from the end when the position is negative
const tamperAt = (encrypted: string, position: number) => {
	const index = position < 0 ? encrypted.length + position : position;
	return encrypted.slice(0, index) + (encrypted[index] === '0' ? '1' : '0') + encrypted.slice(index + 1);
};

describe('encrypting text', () => {
	let originalKey: string | undefined;

	beforeEach(() => {
		originalKey = process.env.ENCRYPTION_KEY;
		process.env.ENCRYPTION_KEY = KEY;
	});

	afterEach(() => {
		process.env.ENCRYPTION_KEY = originalKey;
	});

	for (const [name, text] of [
		['plain text', 'my secret cookie'],
		['one character', 'a'],
		['unicode', 'naïve café 日本語 🎉'],
		['long text', 'cookie; '.repeat(5000)],
	]) {
		test(`${name} comes back the same after decrypting`, () => {
			const encrypted = encrypt(text);
			assert.notStrictEqual(encrypted, text);
			assert.strictEqual(decrypt(encrypted), text);
		});
	}

	test('the same text is encrypted differently each time', () => {
		const first = encrypt('my secret cookie');
		const second = encrypt('my secret cookie');
		assert.notStrictEqual(first, second);
		assert.strictEqual(decrypt(first), decrypt(second));
	});

	test('the encrypted text does not contain the original', () => {
		const encrypted = encrypt('my secret cookie');
		assert.ok(!encrypted.includes('my secret cookie'));
		assert.ok(!Buffer.from(encrypted, 'hex').toString('utf8').includes('my secret cookie'));
	});

	test('refuses encrypted text that was changed or cut short', () => {
		const encrypted = encrypt('my secret cookie');
		// The last 16 bytes are the text, since it has 16 characters, and the 16 before them are the tag
		assert.throws(() => decrypt(tamperAt(encrypted, -1)));
		assert.throws(() => decrypt(tamperAt(encrypted, -40)));
		assert.throws(() => decrypt(encrypted.slice(0, -2)));
		assert.throws(() => decrypt('not encrypted at all'));
	});

	test('refuses to decrypt with a different key', () => {
		const encrypted = encrypt('my secret cookie');
		process.env.ENCRYPTION_KEY = OTHER_KEY;
		assert.throws(() => decrypt(encrypted));
	});

	for (const [name, key, message] of [
		['missing', '', /ENCRYPTION_KEY environment variable is not set/],
		['too short', 'abcd', /must be 64 hex characters/],
	] as const) {
		test(`refuses to encrypt or decrypt when the key is ${name}`, () => {
			const encrypted = encrypt('my secret cookie');
			process.env.ENCRYPTION_KEY = key;
			assert.throws(() => encrypt('my secret cookie'), message);
			assert.throws(() => decrypt(encrypted), message);
		});
	}

	test('empty text stays empty', () => {
		assert.strictEqual(encrypt(''), '');
		assert.strictEqual(decrypt(''), '');
	});
});
