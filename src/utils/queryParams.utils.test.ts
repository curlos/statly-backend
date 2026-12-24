import { describe, test } from 'node:test';
import assert from 'node:assert';
import type { Request } from 'express';
import {
	buildSearchPatterns,
	parseBaseQueryParams,
	parseDaysWithCompletedTasksQueryParams,
	parseExportDaysWithCompletedTasksQueryParams,
	parseFocusRecordsQueryParams,
	parseMedalsQueryParams,
} from './queryParams.utils';

const request = (query: Record<string, string> = {}) => ({ query }) as unknown as Request;

// Whether a text is found. The patterns are for MongoDB, which reads a leading (?i) as "ignore case".
const finds = (search: string, options: string[], text: string) => {
	const query = Object.fromEntries(options.map((option) => [`search-${option}`, 'true']));
	const patterns = buildSearchPatterns(request({ search, ...query }));
	assert.ok(patterns);
	return patterns.every((pattern) =>
		pattern.startsWith('(?i)') ? new RegExp(pattern.slice(4), 'i').test(text) : new RegExp(pattern).test(text)
	);
};

describe('buildSearchPatterns', () => {
	const cases: { name: string; search: string; options?: string[]; found: string[]; notFound: string[] }[] = [
		{ name: 'one word, in any case', search: 'React', found: ['learn react', 'REACTIVE'], notFound: ['angular'] },
		{
			name: 'commas mean any of the terms',
			search: ' react , vue,,',
			found: ['react app', 'a vue app'],
			notFound: ['angular app'],
		},
		{
			name: 'match all needs every term, in any order',
			search: 'react, tests',
			options: ['match-all'],
			found: ['tests for react'],
			notFound: ['react app', 'more tests'],
		},
		{
			name: 'whole word skips words that only contain it',
			search: 'AI, art',
			options: ['whole-word'],
			found: ['ai tools', 'make art.'],
			notFound: ['gain', 'start'],
		},
		{
			name: 'case sensitive',
			search: 'React',
			options: ['case-sensitive'],
			found: ['React app'],
			notFound: ['react app'],
		},
		{
			name: 'all options together',
			search: 'AI, Art',
			options: ['match-all', 'whole-word', 'case-sensitive'],
			found: ['Art made by AI'],
			notFound: ['Art made by ai', 'Start of AI', 'Art'],
		},
		{
			name: 'special characters are plain text',
			search: '1+1 (a.b) [x] $5 a|b',
			found: ['is 1+1 (a.b) [x] $5 a|b ok'],
			notFound: ['11 aXb x 5 a', 'b'],
		},
		{
			name: 'regex',
			search: '^day \\d{1,2}$',
			options: ['regex'],
			found: ['Day 7', 'day 12'],
			notFound: ['day 123', 'my day 7'],
		},
		{
			name: 'a comma in a regex doesn’t split it',
			search: 'a{2,3}b',
			options: ['regex', 'match-all'],
			found: ['aab'],
			notFound: ['ab', '3}b a{2'],
		},
		{
			name: 'an invalid regex is searched as plain text',
			search: 'call (mom, dad',
			options: ['regex'],
			found: ['Call (mom, dad) today'],
			notFound: ['call mom', 'dad'],
		},
	];
	for (const { name, search, options = [], found, notFound } of cases) {
		test(name, () => {
			for (const text of found) assert.ok(finds(search, options, text), `should find "${text}"`);
			for (const text of notFound) assert.ok(!finds(search, options, text), `should not find "${text}"`);
		});
	}

	test('nothing to search for means no search', () => {
		for (const search of ['', '   ', ' , ,']) {
			assert.strictEqual(buildSearchPatterns(request({ search })), undefined);
		}
		assert.strictEqual(buildSearchPatterns(request()), undefined);
	});
});

describe('the filters read from a request', () => {
	test('no filters', () => {
		const params = parseBaseQueryParams(request());
		assert.deepStrictEqual(params.projectIds, []);
		assert.deepStrictEqual(params.focusAppSources, []);
		assert.deepStrictEqual(params.toDoListAppSources, []);
		assert.deepStrictEqual(params.emotions, []);
		assert.deepStrictEqual(params.general, []);
		assert.strictEqual(params.taskId, undefined);
		assert.strictEqual(params.timezone, 'UTC');
		assert.strictEqual(params.yearAgnostic, false);
		assert.strictEqual(params.taskIdIncludeFocusRecordsFromSubtasks, false);
	});

	test('projects and categories are one list', () => {
		const { projectIds } = parseBaseQueryParams(
			request({ 'projects-ticktick': 'a,b', 'projects-todoist': ' ', categories: 'c' })
		);
		assert.deepStrictEqual(projectIds, ['a', 'b', 'c']);
	});

	test('app names that don’t exist are ignored', () => {
		const params = parseBaseQueryParams(
			request({ 'focus-apps': 'TickTick,nope,forest-app', 'to-do-list-apps': 'nope,Todoist' })
		);
		assert.deepStrictEqual(params.focusAppSources, ['FocusRecordTickTick', 'FocusRecordForest']);
		assert.deepStrictEqual(params.toDoListAppSources, ['TaskTodoist']);
	});

	test('a page or page size that isn’t a number falls back to the default', () => {
		const queries: Record<string, string>[] = [{}, { page: 'abc', limit: 'abc', 'max-days-per-page': 'abc' }];
		for (const query of queries) {
			const focus = parseFocusRecordsQueryParams(request(query));
			assert.deepStrictEqual([focus.page, focus.limit, focus.sortBy], [0, 25, 'Newest']);
			const days = parseDaysWithCompletedTasksQueryParams(request(query));
			assert.deepStrictEqual([days.page, days.maxDaysPerPage, days.sortBy], [0, 7, 'Newest']);
		}
	});

	test('a completed tasks export is a flat list with no groups unless asked', () => {
		const params = parseExportDaysWithCompletedTasksQueryParams(request());
		assert.deepStrictEqual(
			[params.groupBy, params.exportMode, params.onlyExportTasksWithNoParent, params.taskIdIncludeSubtasks],
			['none', 'flat', false, false]
		);
	});

	test('medals are daily by default and refuse an interval that doesn’t exist', () => {
		const daily = parseMedalsQueryParams(request(), 'focus');
		assert.ok('interval' in daily && daily.interval === 'daily' && daily.type === 'focus');
		assert.ok('error' in parseMedalsQueryParams(request({ interval: 'hourly' }), 'tasks'));
	});
});
