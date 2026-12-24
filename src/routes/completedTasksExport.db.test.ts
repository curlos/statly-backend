import { describe, test } from 'node:test';
import assert from 'node:assert';
import type { Types } from 'mongoose';
import { createUser, insertProjects, insertTasks, makeProject, makeTask } from '../test-utils/factories';
import { get, useTestApp } from '../test-utils/testApp';

useTestApp();

type Task = ReturnType<typeof makeTask>;
interface ExportedDay {
	dateStr: string;
	taskCount: number;
	parentTasks: { id: string; name: string; completedSubtasks: { id: string }[] }[];
}
interface Group {
	groupName: string;
	totalCompletedTasks: number;
	days: ExportedDay[];
}
interface Node {
	directCompletedSubtasks?: { id: string }[];
	parentDirectChildrenCompletedTasks?: Record<string, Node>;
}

const [MAR_10, MAR_11] = ['March 10, 2026', 'March 11, 2026'];

// Nothing above these was completed: 'launch' > 'design' > 'logo', 'colors' and 'fonts'. 'dishes' has no parent or project.
const makeTasks = (userId: Types.ObjectId, name = ''): Task[] => {
	const inDesign = { projectId: 'work', parentId: 'design' };
	return [
		makeTask(userId, null, { id: 'launch', title: `Launch${name}`, projectId: 'work' }),
		makeTask(userId, null, {
			id: 'design',
			title: `Design${name}`,
			projectId: 'work',
			parentId: 'launch',
			ancestorIds: ['design', 'launch'],
		}),
		makeTask(userId, '2026-03-10T10:00:00Z', {
			...inDesign,
			id: 'logo',
			ancestorIds: ['logo', 'design', 'launch'],
		}),
		makeTask(userId, '2026-03-10T11:00:00Z', { id: 'dishes', title: `Dishes${name}`, projectId: undefined }),
		makeTask(userId, '2026-03-11T10:00:00Z', {
			...inDesign,
			id: 'colors',
			ancestorIds: ['colors', 'design', 'launch'],
		}),
		makeTask(userId, '2026-03-11T11:00:00Z', {
			...inDesign,
			id: 'fonts',
			ancestorIds: ['fonts', 'design', 'launch'],
		}),
	];
};

const seed = async (tasksFor: (userId: Types.ObjectId, name?: string) => Task[] = makeTasks) => {
	const [user, other] = [await createUser(), await createUser()];
	for (const [{ _id }, name] of [
		[other, ' (not yours)'],
		[user, ''],
	] as const) {
		await insertProjects([makeProject(_id, 'work', { name: `Work${name}` })]);
		await insertTasks(tasksFor(_id, name));
	}

	return async (query: Record<string, unknown> = {}) => {
		const { status, body } = await get('/tasks/days-with-completed-tasks/export', user.token, query);
		assert.strictEqual(status, 200, JSON.stringify(body));
		assert.ok(!JSON.stringify(body).includes('not yours'));
		return body;
	};
};

const withSubtasks = { 'task-id-include-completed-tasks-from-subtasks': 'true' };
const noParentOnly = { 'only-export-tasks-with-no-parent': 'true' };

describe('a flat export of completed tasks', () => {
	// Each day with its completed tasks under their direct parent's full name
	const summarizeDays = (days: ExportedDay[]) =>
		days.map(({ dateStr, taskCount, parentTasks }) => [
			dateStr,
			taskCount,
			Object.fromEntries(
				parentTasks.map(({ name, completedSubtasks }) => [name, completedSubtasks.map(({ id }) => id)])
			),
		]);
	// Each group's name, total and number of tasks on each day
	const summarizeGroups = (grouped: Record<string, Group>) =>
		Object.fromEntries(
			Object.entries(grouped).map(([id, { groupName, totalCompletedTasks, days }]) => [
				id,
				[groupName, totalCompletedTasks, days.map(({ dateStr, taskCount }) => [dateStr, taskCount])],
			])
		);

	test('lists each day’s tasks under their parent, with its parents, project and number of tasks', async () => {
		const exportTasks = await seed();
		const { days, totalTasks } = await exportTasks();
		assert.deepStrictEqual(summarizeDays(days), [
			[MAR_11, 2, { '**Design** > Launch - (Work) (2)': ['colors', 'fonts'] }],
			[MAR_10, 2, { '**Design** > Launch - (Work) (1)': ['logo'], '**Dishes** (1)': ['dishes'] }],
		]);
		assert.strictEqual(totalTasks, 4);
	});

	test('follows the page’s filters, sort and time zone, without pages', async () => {
		const exportTasks = await seed();
		const { days } = await exportTasks({
			'projects-ticktick': 'work',
			'sort-by': 'Oldest',
			// 14 hours ahead, so 10:00 UTC is already the next day
			timezone: 'Pacific/Kiritimati',
			'max-days-per-page': 1,
		});
		assert.deepStrictEqual(
			days.map(({ dateStr, taskCount }: ExportedDay) => [dateStr, taskCount]),
			[
				['March 11, 2026', 1],
				['March 12, 2026', 2],
			]
		);
	});

	test(
		'keeps a task whose parent was deleted',
		{
			todo: 'Known bug: it is left out of the export, though it still counts in the total',
		},
		async () => {
			const exportTasks = await seed((userId) => [
				makeTask(userId, '2026-03-10T10:00:00Z', { id: 'orphan', parentId: 'deleted', projectId: 'work' }),
			]);
			const { days } = await exportTasks();
			assert.strictEqual(days[0].taskCount, 1);
		}
	);

	test('by project', async () => {
		const exportTasks = await seed();
		const { grouped, totalTasks } = await exportTasks({ 'group-by': 'project' });
		assert.deepStrictEqual(summarizeGroups(grouped), {
			work: [
				'Work',
				3,
				[
					[MAR_11, 2],
					[MAR_10, 1],
				],
			],
			'no-project-id': ['No Project ID', 1, [[MAR_10, 1]]],
		});
		assert.strictEqual(totalTasks, 4);
	});

	const design = [
		'Design',
		3,
		[
			[MAR_11, 2],
			[MAR_10, 1],
		],
	];
	const launch = [
		'Launch',
		3,
		[
			[MAR_11, 2],
			[MAR_10, 1],
		],
	];
	const dishes = ['Dishes', 1, [[MAR_10, 1]]];
	const taskCases: [string, object, Record<string, unknown[]>][] = [
		['by task, under direct parents', {}, { design, dishes }],
		['by task, under every parent', withSubtasks, { design, launch, dishes }],
		['by task, only under top parents', { ...withSubtasks, ...noParentOnly }, { launch, dishes }],
	];
	for (const [name, query, expected] of taskCases) {
		test(name, async () => {
			const exportTasks = await seed();
			const { grouped } = await exportTasks({ 'group-by': 'task', ...query });
			assert.deepStrictEqual(summarizeGroups(grouped), expected);
		});
	}

	test('by task, a habit that is a new task each day is one group', async () => {
		const exportTasks = await seed((userId) => [
			makeTask(userId, '2026-03-10T10:00:00Z', { id: 'stretch-1', title: 'Stretch' }),
			makeTask(userId, '2026-03-11T10:00:00Z', { id: 'stretch-2', title: 'Stretch' }),
			makeTask(userId, '2026-03-11T10:00:00Z', { id: 'read', title: 'Read' }),
		]);
		const { grouped } = await exportTasks({ 'group-by': 'task', ...noParentOnly });
		const groups = Object.values(summarizeGroups(grouped)).sort();
		assert.deepStrictEqual(groups, [
			['Read', 1, [[MAR_11, 1]]],
			[
				'Stretch',
				2,
				[
					[MAR_11, 1],
					[MAR_10, 1],
				],
			],
		]);
	});

	test(
		'by task, a subtask’s parent isn’t a top parent even with one task on each day',
		{
			todo: 'Known bug: it is taken for a daily habit, which skips the check for a parent',
		},
		async () => {
			const exportTasks = await seed((userId) => makeTasks(userId).filter(({ id }) => id !== 'fonts'));
			const { grouped } = await exportTasks({ 'group-by': 'task', ...withSubtasks, ...noParentOnly });
			const names = Object.values<Group>(grouped).map(({ groupName }) => groupName);
			assert.deepStrictEqual(names.sort(), ['Dishes', 'Launch']);
		}
	);

	const sorts: [string, string[]][] = [
		['Newest', [MAR_11, MAR_10]],
		['Oldest', [MAR_10, MAR_11]],
		['Completed Tasks: Most-Least', [MAR_11, MAR_10]],
		['Completed Tasks: Least-Most', [MAR_10, MAR_11]],
	];
	for (const [sortBy, expected] of sorts) {
		test(`the days of a group are sorted by ${sortBy}`, async () => {
			const exportTasks = await seed();
			const { grouped } = await exportTasks({ 'group-by': 'project', 'sort-by': sortBy });
			assert.deepStrictEqual(
				grouped.work.days.map(({ dateStr }: ExportedDay) => dateStr),
				expected
			);
		});
	}
});

describe('a nested export of completed tasks', () => {
	const nested = { 'export-mode': 'nested' };

	// Every completed task as the path of tasks it's listed under, like "launch/design/logo"
	const pathsIn = (nodes: Record<string, Node>, above = ''): string[] =>
		Object.entries(nodes).flatMap(([id, node]) => [
			...(node.directCompletedSubtasks ?? []).map((task) => `${above}${id}/${task.id}`),
			...pathsIn(node.parentDirectChildrenCompletedTasks ?? {}, `${above}${id}/`),
		]);
	const summarize = (days: Record<string, Record<string, Node> & { taskCount: number }>) =>
		Object.fromEntries(
			Object.entries(days).map(([day, { taskCount, ...nodes }]) => [
				day,
				[taskCount, pathsIn(nodes as unknown as Record<string, Node>).sort()],
			])
		);

	// A completed task without a parent is listed under itself
	const mar10 = [2, ['dishes/dishes/dishes', 'launch/design/logo']];
	const mar11 = [2, ['launch/design/colors', 'launch/design/fonts']];

	test('lists each day’s tasks from the top parent down', async () => {
		const exportTasks = await seed();
		const { ancestorTasksById, totalTasks, ...days } = await exportTasks(nested);
		assert.deepStrictEqual(Object.keys(days), [MAR_11, MAR_10]);
		assert.deepStrictEqual(summarize(days), { [MAR_10]: mar10, [MAR_11]: mar11 });
		assert.strictEqual(totalTasks, 4);
		assert.strictEqual(ancestorTasksById.launch.title, 'Launch');
		assert.strictEqual(ancestorTasksById.design.title, 'Design');
	});

	test('lists every task once when parents were completed the same day', async () => {
		const at = '2026-03-10T10:00:00Z';
		const exportTasks = await seed((userId) => [
			makeTask(userId, at, { id: 'top' }),
			makeTask(userId, at, { id: 'middle', parentId: 'top', ancestorIds: ['middle', 'top'] }),
			makeTask(userId, at, { id: 'bottom', parentId: 'middle', ancestorIds: ['bottom', 'middle', 'top'] }),
			makeTask(userId, at, { id: 'parent' }),
			makeTask(userId, at, { id: 'child', parentId: 'parent', ancestorIds: ['child', 'parent'] }),
		]);
		const { [MAR_10]: day } = await exportTasks(nested);
		const { taskCount, ...nodes } = day;
		const paths = pathsIn(nodes);
		assert.strictEqual(taskCount, 5);
		assert.deepStrictEqual(paths.map((path) => path.split('/').pop()).sort(), [
			'bottom',
			'child',
			'middle',
			'parent',
			'top',
		]);
		assert.ok(paths.includes('top/middle/bottom'));
		assert.ok(paths.includes('top/middle'));
		assert.ok(paths.includes('parent/child'));
	});

	test(
		'keeps a task whose parent was deleted',
		{
			todo: 'Known bug: it is left out of the export, though it still counts in the total',
		},
		async () => {
			const exportTasks = await seed((userId) => [
				makeTask(userId, '2026-03-10T10:00:00Z', { id: 'orphan', parentId: 'deleted', projectId: 'work' }),
			]);
			const { [MAR_10]: day } = await exportTasks(nested);
			const { taskCount: _taskCount, ...nodes } = day;
			assert.strictEqual(pathsIn(nodes).length, 1);
		}
	);

	test('by project', async () => {
		const exportTasks = await seed();
		const { ancestorTasksById: _, totalTasks, ...groups } = await exportTasks({ ...nested, 'group-by': 'project' });
		assert.deepStrictEqual(Object.keys(groups).sort(), ['no-project-id', 'work']);
		assert.deepStrictEqual(summarize(groups.work), { [MAR_10]: [1, ['launch/design/logo']], [MAR_11]: mar11 });
		assert.deepStrictEqual(summarize(groups['no-project-id']), { [MAR_10]: [1, ['dishes/dishes/dishes']] });
		assert.strictEqual(totalTasks, 4);
	});

	const everyTask = ['colors', 'design', 'dishes', 'fonts', 'logo'];
	const taskCases: [string, object, string[]][] = [
		['by task, under itself and its direct parent', {}, everyTask],
		['by task, under every parent', withSubtasks, [...everyTask, 'launch'].sort()],
		['by task, only under top parents', { ...withSubtasks, ...noParentOnly }, ['dishes', 'launch']],
	];
	for (const [name, query, expected] of taskCases) {
		test(name, async () => {
			const exportTasks = await seed();
			const body = await exportTasks({ ...nested, 'group-by': 'task', ...query });
			const { ancestorTasksById: _ancestors, totalTasks: _total, ...groups } = body;
			assert.deepStrictEqual(Object.keys(groups).sort(), expected);
			const top = groups.launch ?? groups.design;
			assert.deepStrictEqual(summarize(top), { [MAR_10]: [1, ['launch/design/logo']], [MAR_11]: mar11 });
		});
	}
});
