import { Response } from 'express';
import { CustomRequest } from '../interfaces/CustomRequest';
import FocusRecord from '../models/FocusRecord';
import axios, { AxiosError } from 'axios';
import mongoose, { Types } from 'mongoose';
import { executeBatchedBulkWrite } from '../utils/bulkWrite.utils';
import { reportError } from '../utils/errorReporting';

interface EmotionResult {
	emotion: string;
	score: number;
}

interface RecordToAnalyze {
	id: string;
	note: string;
}

interface AnalysisResult {
	id: string;
	emotions: EmotionResult[];
	skipped: boolean;
}

interface HuggingFaceResponse {
	results: AnalysisResult[];
}

interface FocusRecordLean {
	_id: Types.ObjectId;
	note?: string;
}

const HUGGINGFACE_SPACE_URL = process.env.HUGGINGFACE_SPACE_URL;

/**
 * Core function to analyze emotions for a batch of record IDs
 * Can be called from API handlers or other services
 * @param recordIds - Array of record IDs to analyze
 * @param userId - User ID to filter records
 * @returns Object with analyzed and failed counts
 */
export async function analyzeNoteEmotionsCore(
	recordIds: string[],
	userId: Types.ObjectId
): Promise<{ analyzed: number; failed: number }> {
	if (!recordIds || !Array.isArray(recordIds) || recordIds.length === 0) {
		throw new Error('recordIds array is required and must not be empty');
	}

	if (!HUGGINGFACE_SPACE_URL) {
		throw new Error('HUGGINGFACE_SPACE_URL environment variable is not set');
	}

	console.log(`Analyzing ${recordIds.length} records...`);

	// Fetch the specific records by ID
	const records = await FocusRecord.find({
		userId,
		_id: { $in: recordIds },
	})
		.select('_id note')
		.lean();

	if (records.length === 0) {
		throw new Error('No records found with provided IDs');
	}

	// Prepare records for analysis
	const recordsData: RecordToAnalyze[] = (records as FocusRecordLean[]).map((record) => ({
		id: record._id.toString(),
		note: record.note || '',
	}));

	// Call HuggingFace API
	const payload = {
		records: recordsData.map((r) => ({
			id: r.id,
			note: r.note,
			emotion: null, // Always analyze, never skip
		})),
	};

	const endpoint = `${HUGGINGFACE_SPACE_URL}/analyze`;
	console.log(`🔗 Calling HuggingFace endpoint: ${endpoint}`);
	console.log(`📦 Payload: ${recordsData.length} records`);

	const response = await axios.post(endpoint, payload, {
		headers: { 'Content-Type': 'application/json' },
		timeout: 240000, // 4 minutes timeout
	});

	const result: HuggingFaceResponse = response.data;
	const analysisResults = result.results;

	// Update database with results using bulk operation
	const bulkOperations = [];
	let failedCount = 0;
	const sentIds = new Set(recordsData.map(({ id }) => id));

	for (const analysisResult of analysisResults) {
		// Only saved on the records that were sent
		if (analysisResult.skipped || !sentIds.has(analysisResult.id)) {
			continue;
		}

		// Check if this is an error result
		const isError = analysisResult.emotions.some((e) => e.emotion === 'error');

		if (isError) {
			failedCount++;
			continue;
		}

		bulkOperations.push({
			updateOne: {
				filter: { _id: new mongoose.Types.ObjectId(analysisResult.id), userId },
				update: {
					$set: {
						emotions: analysisResult.emotions,
					},
				},
			},
		});
	}

	let analyzedCount = 0;

	if (bulkOperations.length > 0) {
		try {
			const bulkResult = await executeBatchedBulkWrite(bulkOperations, FocusRecord);
			analyzedCount = bulkResult.modifiedCount;
		} catch (error) {
			console.error('Failed to bulk update records:', error);
			failedCount += bulkOperations.length;
		}
	}

	console.log(`✅ Completed: ${analyzedCount} analyzed, ${failedCount} failed`);

	return {
		analyzed: analyzedCount,
		failed: failedCount,
	};
}

/**
 * GET /api/focus-records/analyze-sentiment/ids
 * Returns array of record IDs that need sentiment analysis
 */
export async function getFocusRecordsNeedingSentiment(req: CustomRequest, res: Response) {
	try {
		const userId = req.user!.userId;
		// Find all records that need sentiment analysis
		// Records need analysis if:
		// 1. They don't have an "emotions" field OR
		// 2. "emotions" is empty/null
		// 3. AND they have a non-empty "note" field
		const records = await FocusRecord.find({
			userId,
			$and: [
				{
					$or: [{ emotions: { $exists: false } }, { emotions: { $size: 0 } }, { emotions: null }],
				},
				{ note: { $exists: true } },
				{ note: { $ne: '' } },
			],
		})
			.select('_id')
			.lean();

		const recordIds = records.map((record) => record._id.toString());

		res.status(200).json({
			recordIds,
		});
	} catch (error) {
		console.error('Error fetching records needing sentiment:', error);
		reportError(error);
		res.status(500).json({
			message: error instanceof Error ? error.message : 'An error occurred while fetching records',
		});
	}
}

/**
 * POST /api/focus-records/analyze-note-emotions
 * Analyzes sentiment for a specific batch of record IDs
 * Body: { recordIds: string[] }
 */
export async function analyzeNoteEmotionsHandler(req: CustomRequest, res: Response) {
	try {
		const userId = req.user!.userId;
		const { recordIds } = req.body;

		if (!recordIds || !Array.isArray(recordIds) || recordIds.length === 0) {
			return res.status(400).json({
				message: 'recordIds array is required and must not be empty',
			});
		}

		// Call the core function
		const result = await analyzeNoteEmotionsCore(recordIds, userId);

		res.status(200).json(result);
	} catch (error) {
		console.error('Error analyzing note emotions:', error);
		reportError(error);

		// Handle axios errors specifically
		if (axios.isAxiosError(error)) {
			const axiosError = error as AxiosError;
			if (axiosError.response) {
				return res.status(500).json({
					message: `HuggingFace API error: ${axiosError.response.status}`,
					analyzed: 0,
					failed: req.body.recordIds?.length || 0,
				});
			} else if (axiosError.request) {
				return res.status(500).json({
					message: 'HuggingFace API: No response received (timeout or connection error)',
					analyzed: 0,
					failed: req.body.recordIds?.length || 0,
				});
			}
		}

		// Handle general errors
		res.status(500).json({
			message: error instanceof Error ? error.message : 'An error occurred during sentiment analysis',
			analyzed: 0,
			failed: req.body.recordIds?.length || 0,
		});
	}
}
