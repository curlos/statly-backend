import bcrypt from 'bcryptjs';
import { Types } from 'mongoose';
import FocusRecord from '../models/FocusRecord';
import Project from '../models/ProjectModel';
import Task from '../models/TaskModel';
import User from '../models/UserModel';
import UserSettings from '../models/UserSettingsModel';
import { tokenFor } from './testApp';

export const PASSWORD = 'Aa1!aaaa';
// Low cost so making a user is fast. The app's own hashing is tested through /users/register.
const PASSWORD_HASH = bcrypt.hashSync(PASSWORD, 4);

export const HOUR = 60 * 60;
export const MINUTE = 60;

let counter = 0;
const nextId = (prefix: string) => `${prefix}-${++counter}`;

// Saves a user and returns it with a login token.
export const createUser = async (fields: Record<string, unknown> = {}) => {
	const email = (fields.email as string) || `${nextId('user')}@test.com`;
	const user = {
		_id: new Types.ObjectId(),
		name: 'Test User',
		email,
		displayEmail: email,
		password: PASSWORD_HASH,
		createdAt: new Date(),
		updatedAt: new Date(),
		...fields,
	};
	await User.collection.insertOne(user);
	return { ...user, token: tokenFor(user._id) };
};

export const createSettings = (userId: Types.ObjectId, fields: Record<string, unknown> = {}) =>
	UserSettings.create({ userId, ...fields });

interface TaskInRecord {
	taskId?: string;
	title?: string;
	projectId?: string;
	projectName?: string;
	ancestorIds?: string[];
	start?: string | Date;
	end?: string | Date;
}

// Builds a focus record from its start and end. By default it holds one task that lasts the whole time.
// `crossesMidnight` isn't worked out here: the app saves it when it syncs, so set it for sessions that do.
export const makeFocusRecord = (
	userId: Types.ObjectId,
	start: string | Date,
	end: string | Date,
	{ tasks, ...fields }: { tasks?: TaskInRecord[] } & Record<string, unknown> = {}
) => {
	const makeTask = (task: TaskInRecord) => {
		const { start: taskStart = start, end: taskEnd = end, ...rest } = task;
		const startTime = new Date(taskStart);
		const endTime = new Date(taskEnd);
		return {
			taskId: 'task-1',
			title: 'Task 1',
			projectId: 'project-1',
			projectName: 'Project 1',
			ancestorIds: [rest.taskId ?? 'task-1'],
			startTime,
			endTime,
			duration: (endTime.getTime() - startTime.getTime()) / 1000,
			...rest,
		};
	};
	const recordTasks = (tasks ?? [{}]).map(makeTask);
	return {
		_id: new Types.ObjectId(),
		id: nextId('record'),
		userId,
		source: 'FocusRecordTickTick',
		startTime: new Date(start),
		endTime: new Date(end),
		duration: (new Date(end).getTime() - new Date(start).getTime()) / 1000,
		pauseDuration: 0,
		note: '',
		trackingMode: 'pomodoro',
		crossesMidnight: false,
		emotions: [] as { emotion: string; score: number }[],
		tasks: recordTasks,
		...fields,
	};
};

// Builds a completed task. Its ancestors include itself, like the app saves them.
export const makeTask = (
	userId: Types.ObjectId,
	completedTime: string | Date | null,
	fields: Record<string, unknown> = {}
) => {
	const id = (fields.id as string) || nextId('task');
	const ancestorIds = (fields.ancestorIds as string[]) || [id];
	return {
		_id: new Types.ObjectId(),
		id,
		userId,
		source: 'TaskTickTick',
		taskType: 'full',
		title: `Title of ${id}`,
		description: '',
		content: '',
		desc: '',
		projectId: 'project-1',
		status: 2,
		sortOrder: 0,
		...(completedTime ? { completedTime: new Date(completedTime) } : {}),
		...fields,
		ancestorIds,
		ancestorSet: Object.fromEntries(ancestorIds.map((ancestorId) => [ancestorId, true])),
	};
};

export const makeProject = (userId: Types.ObjectId, id: string, fields: Record<string, unknown> = {}) => ({
	_id: new Types.ObjectId(),
	id,
	userId,
	source: 'ProjectTickTick',
	name: `Name of ${id}`,
	color: '#ff0000',
	closed: false,
	...fields,
});

// Saved straight to the database so a test controls every field.
export const insertFocusRecords = (records: ReturnType<typeof makeFocusRecord>[]) =>
	FocusRecord.collection.insertMany(records);
export const insertTasks = (tasks: ReturnType<typeof makeTask>[]) => Task.collection.insertMany(tasks);
export const insertProjects = (projects: ReturnType<typeof makeProject>[]) => Project.collection.insertMany(projects);
