import { Types } from 'mongoose';
import { FocusRecordTickTick } from '../../models/FocusRecord';
import { TaskTickTick } from '../../models/TaskModel';
import { fetchTickTickFocusRecords } from '../focus.utils';
import { crossesMidnightInTimezone } from '../timezone.utils';
import { getOrCreateSyncMetadata, getTickTickCookie } from '../helpers.utils';
import { analyzeNoteEmotionsCore } from '../../controllers/sentimentBatchController';
import UserSettings from '../../models/UserSettingsModel';
import { TickTickFocusRecordRaw } from '../../types/externalApis';
import { fetchAllTickTickProjects } from '../ticktick.utils';
import { executeBatchedBulkWrite } from '../bulkWrite.utils';

// Helper types for sync operations
type TickTickTask = NonNullable<TickTickFocusRecordRaw['tasks']>[number];

interface TaskData {
	projectId?: string;
	ancestorIds: string[];
}

interface ExistingRecordData {
	note: string;
	emotions: unknown;
}

export async function syncTickTickFocusRecords(userId: Types.ObjectId, timezone: string = 'UTC') {
	// Get or create sync metadata for focus records
	const syncMetadata = await getOrCreateSyncMetadata(userId, 'tickTickFocusRecords');

	// Get user's TickTick cookie
	const cookie = await getTickTickCookie(userId);

	// Get user settings for emotion analysis feature
	const userSettings = await UserSettings.findOne({ userId });

	// Get inboxId - fetch from TickTick if not in user settings
	let inboxId = userSettings?.tickTickInboxProjectId || '';

	if (!inboxId) {
		const { inboxId: fetchedInboxId } = await fetchAllTickTickProjects(cookie);
		inboxId = fetchedInboxId || '';
	}

	const lastSyncTime = syncMetadata.lastSyncTime;
	const focusRecords = await fetchTickTickFocusRecords(cookie, userId);

	// Calculate the cutoff date (3 days before last sync)
	const threeDaysBeforeLastSync = new Date(lastSyncTime);
	threeDaysBeforeLastSync.setDate(threeDaysBeforeLastSync.getDate() - 3);

	// Check if we should analyze emotions (do this early to avoid unnecessary work)
	const shouldAnalyzeEmotions =
		userSettings?.pages?.focusRecords?.analyzeNoteEmotionsWhileSyncingFocusRecords || false;

	// Only fetch existing records if we need to analyze emotions
	let existingRecordsMap = new Map<string, ExistingRecordData>();
	if (shouldAnalyzeEmotions) {
		const recordIds = focusRecords.filter((r) => new Date(r.endTime) >= threeDaysBeforeLastSync).map((r) => r.id);

		const existingRecords = await FocusRecordTickTick.find({
			userId,
			id: { $in: recordIds },
		})
			.select('id note emotions')
			.lean();

		existingRecordsMap = new Map(
			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			(existingRecords as any[]).map((r: any) => [r.id, { note: r.note || '', emotions: r.emotions }])
		);
	}

	// Collect all unique task IDs from focus records
	const allTaskIds = new Set<string>();
	for (const record of focusRecords) {
		const recordEndTime = new Date(record.endTime);
		if (recordEndTime >= threeDaysBeforeLastSync && record.tasks) {
			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			record.tasks.forEach((task: any) => {
				if (task.taskId) {
					allTaskIds.add(task.taskId);
				}
			});
		}
	}

	// Fetch full task documents to get projectId and ancestorIds
	const tasksById: Record<string, TaskData> = {};
	if (allTaskIds.size > 0) {
		const fullTasks = await TaskTickTick.find({
			userId,
			id: { $in: Array.from(allTaskIds) },
		})
			.select('id projectId ancestorIds')
			.lean();

		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		(fullTasks as any[]).forEach((task: any) => {
			tasksById[task.id] = {
				projectId: task.projectId,
				ancestorIds: task.ancestorIds || [],
			};
		});
	}

	const bulkOps = [];
	const recordsNeedingEmotionAnalysis: string[] = [];

	for (const record of focusRecords) {
		const recordEndTime = new Date(record.endTime);

		// Only sync if endTime is within 3 days of last sync or after.
		if (recordEndTime >= threeDaysBeforeLastSync) {
			// Calculate duration and denormalize projectId/ancestorIds for each task
			const tasksWithDuration = (record.tasks || []).map((task: TickTickTask) => {
				const startTime = new Date(task.startTime);
				const endTime = new Date(task.endTime);
				const duration = (endTime.getTime() - startTime.getTime()) / 1000; // Duration in seconds

				const taskData = tasksById[task.taskId];
				return {
					...task,
					duration,
					// If the task has no projectId, it must be an empty task or an older task like the "Full Stack Open" focus tasks from 2020.
					projectId: taskData?.projectId || inboxId,
					ancestorIds: taskData?.ancestorIds || [],
				};
			});

			// Calculate the focus record's total duration (subtract pauseDuration, in seconds)
			const startTime = new Date(record.startTime);
			const endTime = new Date(record.endTime);
			const totalDurationSeconds = (endTime.getTime() - startTime.getTime()) / 1000; // Convert to seconds
			const pauseDuration = record.pauseDuration || 0; // pauseDuration is already in seconds
			const realFocusDuration = totalDurationSeconds - pauseDuration; // Subtract pause duration

			// Check if record crosses midnight in user's timezone
			const crossesMidnight = crossesMidnightInTimezone(startTime, endTime, timezone);

			// Normalize the focus record to match our schema
			// Remove _id to prevent duplicate key errors on upsert
			const { _id, ...recordWithoutMongoDbId } = record;
			const normalizedRecord = {
				...recordWithoutMongoDbId,
				userId,
				duration: realFocusDuration,
				tasks: tasksWithDuration,
				crossesMidnight,
			};

			// Determine if this record needs emotion analysis (only if setting is enabled)
			if (shouldAnalyzeEmotions && normalizedRecord.note && normalizedRecord.note.trim() !== '') {
				const existingRecord = existingRecordsMap.get(record.id);

				if (!existingRecord) {
					// New record with a note - needs analysis
					recordsNeedingEmotionAnalysis.push(record.id);
				} else {
					// Existing record - check if note changed or if it has no emotions
					// eslint-disable-next-line @typescript-eslint/no-explicit-any
					const hasEmotions = existingRecord.emotions && (existingRecord.emotions as any).length > 0;
					const noteChanged = existingRecord.note !== normalizedRecord.note;

					if (!hasEmotions || noteChanged) {
						// Either no emotions OR note changed - needs (re)analysis
						recordsNeedingEmotionAnalysis.push(record.id);
					}
				}
			}

			// Add upsert operation to bulk array
			bulkOps.push({
				updateOne: {
					filter: { id: record.id, userId },
					update: { $set: normalizedRecord },
					upsert: true,
				},
			});
		}
	}

	const result = await executeBatchedBulkWrite(bulkOps, FocusRecordTickTick);

	// Update sync metadata with current time
	syncMetadata.lastSyncTime = new Date();
	await syncMetadata.save();

	// Analyze emotions for records that need it
	let emotionAnalysisResult = null;
	if (shouldAnalyzeEmotions && recordsNeedingEmotionAnalysis.length > 0) {
		try {
			console.log(`🧠 Analyzing emotions for ${recordsNeedingEmotionAnalysis.length} records...`);

			// Fetch the MongoDB _id values for these records (using their TickTick IDs)
			const recordsToAnalyze = await FocusRecordTickTick.find({
				userId,
				id: { $in: recordsNeedingEmotionAnalysis },
			})
				.select('_id')
				.lean();

			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			const mongoIds = (recordsToAnalyze as any[]).map((r: any) => r._id.toString());

			if (mongoIds.length > 0) {
				emotionAnalysisResult = await analyzeNoteEmotionsCore(mongoIds, userId);
				console.log(
					`✅ Emotion analysis complete: ${emotionAnalysisResult.analyzed} analyzed, ${emotionAnalysisResult.failed} failed`
				);
			} else {
				console.log('⚠️ No records found to analyze');
				emotionAnalysisResult = { analyzed: 0, failed: 0 };
			}
		} catch (error) {
			console.error('Error analyzing emotions during sync:', error);
			// Don't fail the sync if emotion analysis fails
			emotionAnalysisResult = {
				error: 'Failed to analyze emotions',
				analyzed: 0,
				failed: recordsNeedingEmotionAnalysis.length,
			};
		}
	}

	return {
		message: 'TickTick focus records synced successfully',
		upsertedCount: result.upsertedCount,
		modifiedCount: result.modifiedCount,
		matchedCount: result.matchedCount,
		totalOperations: bulkOps.length,
		lastSyncTime: syncMetadata.lastSyncTime,
		emotionAnalysis: emotionAnalysisResult,
	};
}
