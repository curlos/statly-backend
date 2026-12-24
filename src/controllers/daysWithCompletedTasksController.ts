import { Response } from 'express';
import { CustomRequest } from '../interfaces/CustomRequest';
import { getDaysWithCompletedTasks, exportDaysWithCompletedTasks } from '../services/daysWithCompletedTasksService';
import {
	parseDaysWithCompletedTasksQueryParams,
	parseExportDaysWithCompletedTasksQueryParams,
} from '../utils/queryParams.utils';
import { reportError } from '../utils/errorReporting';

/**
 * GET /days-with-completed-tasks - Returns completed tasks grouped by date with pagination
 */
export async function getDaysWithCompletedTasksHandler(req: CustomRequest, res: Response) {
	try {
		// Parse query parameters
		const queryParams = parseDaysWithCompletedTasksQueryParams(req);

		// Extract userId from JWT
		const userId = req.user!.userId;

		// Call service to get days with completed tasks
		const result = await getDaysWithCompletedTasks(queryParams, userId);

		// Return success response
		res.status(200).json(result);
	} catch (error) {
		reportError(error);
		res.status(500).json({
			message: error instanceof Error ? error.message : 'An error occurred fetching days with completed tasks.',
		});
	}
}

/**
 * GET /days-with-completed-tasks/export - Returns completed tasks for export (all data, no pagination)
 */
export async function exportDaysWithCompletedTasksHandler(req: CustomRequest, res: Response) {
	try {
		// Parse query parameters
		const queryParams = parseExportDaysWithCompletedTasksQueryParams(req);

		// Extract userId from JWT
		const userId = req.user!.userId;

		// Call service to export days with completed tasks
		const result = await exportDaysWithCompletedTasks(queryParams, userId);

		// Return success response
		res.status(200).json(result);
	} catch (error) {
		reportError(error);
		res.status(500).json({
			message: error instanceof Error ? error.message : 'An error occurred exporting days with completed tasks.',
		});
	}
}
