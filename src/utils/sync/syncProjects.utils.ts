import { Types } from 'mongoose';
import ProjectGroupTickTick from '../../models/ProjectGroupModel';
import { ProjectTickTick } from '../../models/ProjectModel';
import { getOrCreateSyncMetadata, getTickTickCookie } from '../helpers.utils';
import { fetchAllTickTickProjects, fetchAllTickTickProjectGroups } from '../ticktick.utils';
import UserSettings from '../../models/UserSettingsModel';
import { executeBatchedBulkWrite } from '../bulkWrite.utils';

export async function syncTickTickProjects(userId: Types.ObjectId) {
	// Get or create sync metadata for projects
	const syncMetadata = await getOrCreateSyncMetadata(userId, 'tickTickProjects');

	// Get user's TickTick cookie
	const cookie = await getTickTickCookie(userId);

	const lastSyncTime = syncMetadata.lastSyncTime;
	const { projects: tickTickProjects, inboxId } = await fetchAllTickTickProjects(cookie);

	const bulkOps = [];

	for (const project of tickTickProjects) {
		// Check if project needs updating based on modifiedTime
		const projectModifiedTime = project.modifiedTime ? new Date(project.modifiedTime) : null;
		const shouldUpdateProject = !projectModifiedTime || projectModifiedTime >= lastSyncTime;

		if (shouldUpdateProject) {
			// Remove _id to prevent duplicate key errors on upsert
			const { _id, ...projectWithoutMongoDbId } = project;
			// Add project upsert operation to bulk array
			bulkOps.push({
				updateOne: {
					filter: { id: project.id, userId },
					update: { $set: { ...projectWithoutMongoDbId, userId } },
					upsert: true,
				},
			});
		}
	}

	const result = await executeBatchedBulkWrite(bulkOps, ProjectTickTick);

	// Update inboxId in user settings if it has changed
	if (inboxId) {
		await UserSettings.findOneAndUpdate({ userId }, { tickTickInboxProjectId: inboxId }, { new: true });
	}

	// Update sync metadata with current time
	syncMetadata.lastSyncTime = new Date();
	await syncMetadata.save();

	return {
		message: 'Projects synced successfully',
		upsertedCount: result.upsertedCount,
		modifiedCount: result.modifiedCount,
		matchedCount: result.matchedCount,
		totalOperations: bulkOps.length,
		lastSyncTime: syncMetadata.lastSyncTime,
	};
}

export async function syncTickTickProjectGroups(userId: Types.ObjectId) {
	// Get or create sync metadata for project groups
	const syncMetadata = await getOrCreateSyncMetadata(userId, 'tickTickProjectGroups');

	// Get user's TickTick cookie
	const cookie = await getTickTickCookie(userId);

	const tickTickProjectGroups = await fetchAllTickTickProjectGroups(cookie);

	const bulkOps = [];

	// Always update all project groups since there's no modifiedTime
	for (const projectGroup of tickTickProjectGroups) {
		// Remove _id to prevent duplicate key errors on upsert
		const { _id, ...projectGroupWithoutMongoDbId } = projectGroup;
		bulkOps.push({
			updateOne: {
				filter: { id: projectGroup.id, userId },
				update: { $set: { ...projectGroupWithoutMongoDbId, userId, source: 'ProjectGroupTickTick' } },
				upsert: true,
			},
		});
	}

	const result = await executeBatchedBulkWrite(bulkOps, ProjectGroupTickTick);

	// Update sync metadata with current time
	syncMetadata.lastSyncTime = new Date();
	await syncMetadata.save();

	return {
		message: 'Project groups synced successfully',
		upsertedCount: result.upsertedCount,
		modifiedCount: result.modifiedCount,
		matchedCount: result.matchedCount,
		totalOperations: bulkOps.length,
		lastSyncTime: syncMetadata.lastSyncTime,
	};
}
