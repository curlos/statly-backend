import { describe, test } from 'node:test';
import assert from 'node:assert';
import {
	calculateEffectiveDateBoundaries,
	crossesMidnightInTimezone,
	getNextDayStartInTimezone,
	parseDateInTimezone,
} from './timezone.utils';

const NEW_YORK = 'America/New_York';

describe('parseDateInTimezone gives midnight of a day in a time zone', () => {
	const cases: [string, string, string][] = [
		['October 10, 2025', NEW_YORK, '2025-10-10T04:00:00.000Z'],
		['January 15, 2025', NEW_YORK, '2025-01-15T05:00:00.000Z'],
		['Nov 24, 2025', 'UTC', '2025-11-24T00:00:00.000Z'],
		['2025-10-10', NEW_YORK, '2025-10-10T04:00:00.000Z'],
		// Ahead of UTC, so midnight is still the day before in UTC
		['October 10, 2025', 'Asia/Tokyo', '2025-10-09T15:00:00.000Z'],
		['October 10, 2025', 'Asia/Kolkata', '2025-10-09T18:30:00.000Z'],
	];
	for (const [date, timezone, expected] of cases) {
		test(`${date} in ${timezone}`, () => {
			assert.strictEqual(parseDateInTimezone(date, timezone).toISOString(), expected);
		});
	}

	test('uses UTC when no time zone is given', () => {
		assert.strictEqual(parseDateInTimezone('October 10, 2025').toISOString(), '2025-10-10T00:00:00.000Z');
	});
});

describe('getNextDayStartInTimezone gives the midnight that ends a day', () => {
	const cases: [string, string, string, string][] = [
		['a normal day', 'October 10, 2025', NEW_YORK, '2025-10-11T04:00:00.000Z'],
		['the 23-hour day when clocks go forward', 'March 9, 2025', NEW_YORK, '2025-03-10T04:00:00.000Z'],
		['the 25-hour day when clocks go back', 'November 2, 2025', NEW_YORK, '2025-11-03T05:00:00.000Z'],
		['the last day of a year', 'December 31, 2024', NEW_YORK, '2025-01-01T05:00:00.000Z'],
		['February 28 in a leap year', 'February 28, 2024', 'UTC', '2024-02-29T00:00:00.000Z'],
		['February 28 in a normal year', 'February 28, 2025', 'UTC', '2025-03-01T00:00:00.000Z'],
		['a day ahead of UTC', 'October 10, 2025', 'Asia/Tokyo', '2025-10-10T15:00:00.000Z'],
	];
	for (const [name, date, timezone, expected] of cases) {
		test(name, () => {
			assert.strictEqual(getNextDayStartInTimezone(date, timezone).toISOString(), expected);
		});
	}
});

describe('crossesMidnightInTimezone', () => {
	const cases: [string, string, string, string, boolean][] = [
		['10 PM to 1 AM in New York', '2025-01-11T03:00:00Z', '2025-01-11T06:00:00Z', NEW_YORK, true],
		['the same session in UTC, 3 AM to 6 AM', '2025-01-11T03:00:00Z', '2025-01-11T06:00:00Z', 'UTC', false],
		['11:30 PM to 12:30 AM in UTC', '2025-01-10T23:30:00Z', '2025-01-11T00:30:00Z', 'UTC', true],
		['the same session in New York, 6:30 PM', '2025-01-10T23:30:00Z', '2025-01-11T00:30:00Z', NEW_YORK, false],
		['the same date a year later', '2024-01-10T12:00:00Z', '2025-01-10T12:00:00Z', 'UTC', true],
	];
	for (const [name, start, end, timezone, expected] of cases) {
		test(`${name}: ${expected}`, () => {
			assert.strictEqual(crossesMidnightInTimezone(new Date(start), new Date(end), timezone), expected);
		});
	}

	test('still answers when the time zone is invalid', (t) => {
		t.mock.method(console, 'warn', () => {});
		const start = new Date('2025-01-10T12:00:00Z');
		// Two days apart, so it crosses midnight in every time zone
		assert.strictEqual(crossesMidnightInTimezone(start, new Date('2025-01-12T12:00:00Z'), 'Not/AZone'), true);
		assert.strictEqual(crossesMidnightInTimezone(start, start, 'Not/AZone'), false);
	});
});

describe('calculateEffectiveDateBoundaries', () => {
	const boundaries = (params: Parameters<typeof calculateEffectiveDateBoundaries>[0]) => {
		const { startDateBoundary, endDateBoundary } = calculateEffectiveDateBoundaries(params);
		return [startDateBoundary?.toISOString() ?? null, endDateBoundary?.toISOString() ?? null];
	};

	test('covers all of the last day', () => {
		assert.deepStrictEqual(
			boundaries({ startDate: 'October 10, 2025', endDate: 'October 12, 2025', timezone: NEW_YORK }),
			['2025-10-10T04:00:00.000Z', '2025-10-13T04:00:00.000Z']
		);
	});

	test('uses the interval’s dates over the sidebar’s', () => {
		assert.deepStrictEqual(
			boundaries({
				startDate: 'October 1, 2025',
				endDate: 'October 31, 2025',
				intervalStartDate: 'October 10, 2025',
				intervalEndDate: 'October 10, 2025',
			}),
			['2025-10-10T00:00:00.000Z', '2025-10-11T00:00:00.000Z']
		);
	});

	test('leaves a side open when it has no date', () => {
		assert.deepStrictEqual(boundaries({ startDate: 'October 10, 2025' }), ['2025-10-10T00:00:00.000Z', null]);
		assert.deepStrictEqual(boundaries({ endDate: 'October 10, 2025', timezone: null }), [
			null,
			'2025-10-11T00:00:00.000Z',
		]);
		assert.deepStrictEqual(boundaries({ startDate: '', endDate: null }), [null, null]);
	});
});
