import express from 'express';
import UserSettings from '../models/UserSettingsModel';
import { verifyToken } from '../middleware/verifyToken';
import { CustomRequest } from '../interfaces/CustomRequest';
import FocusRecord from '../models/FocusRecord';
import Task from '../models/TaskModel';
import Project from '../models/ProjectModel';
import ProjectGroupTickTick from '../models/ProjectGroupModel';
import { encrypt } from '../utils/encryption.utils';
import { reportError } from '../utils/errorReporting';
import { pickEditableSettings } from '../utils/userSettings.utils';

const router = express.Router();

// Get user settings for logged in user
router.get('/', verifyToken, async (req: CustomRequest, res) => {
	const userId = req.user!.userId;

	try {
		const userSettings = await UserSettings.findOne({ userId });

		if (!userSettings) {
			return res.status(404).json({ message: 'User Settings not found' });
		}

		// Convert to plain object and remove sensitive cookie value
		// flattenMaps keeps Map fields like forest.projectTrees as plain objects, since a Map would be sent as {}
		const userSettingsObj = userSettings.toObject({ flattenMaps: true }) as unknown as Record<string, unknown>;

		// Replace cookie with status indicator
		const hasCookie = !!userSettingsObj.tickTickCookie;
		delete userSettingsObj.tickTickCookie;
		userSettingsObj.tickTickCookieSet = hasCookie;

		res.json(userSettingsObj);
	} catch (error) {
		reportError(error);
		res.status(500).json({ message: error instanceof Error ? error.message : error });
	}
});

router.put('/edit', verifyToken, async (req: CustomRequest, res) => {
	const userId = req.user!.userId;

	const { userId: bodyUserId, tickTickCookie } = req.body;
	const settings = pickEditableSettings(req.body);

	try {
		// If userId in body exists and does not match the one in the params, throw an error
		if (bodyUserId && bodyUserId !== userId.toString()) {
			return res.status(400).json({ message: 'Changing userId is not allowed' });
		}

		if (tickTickCookie !== undefined && typeof tickTickCookie !== 'string') {
			return res.status(400).json({ message: 'The TickTick cookie must be text' });
		}

		// If tickTickCookie is being updated, encrypt it
		if (tickTickCookie) {
			settings.tickTickCookie = encrypt(tickTickCookie);
		}

		const updatedUserSettings = await UserSettings.findOneAndUpdate({ userId }, { $set: settings }, { new: true });

		if (!updatedUserSettings) {
			return res.status(404).json({ message: 'User Settings not found' });
		}

		// Convert to plain object and remove sensitive cookie value
		const userSettingsObj = updatedUserSettings.toObject({ flattenMaps: true }) as unknown as Record<
			string,
			unknown
		>;

		// Replace cookie with status indicator
		const hasCookie = !!userSettingsObj.tickTickCookie;
		delete userSettingsObj.tickTickCookie;
		userSettingsObj.tickTickCookieSet = hasCookie;

		res.json(userSettingsObj);
	} catch (error) {
		res.status(400).json({ message: error instanceof Error ? error.message : error });
	}
});

// Get document counts for logged in user
router.get('/document-counts', verifyToken, async (req: CustomRequest, res) => {
	const userId = req.user!.userId;

	try {
		const [focusRecordsCount, tasksCount, projectsCount, projectGroupsCount] = await Promise.all([
			FocusRecord.countDocuments({ userId }),
			Task.countDocuments({ userId }),
			Project.countDocuments({ userId }),
			ProjectGroupTickTick.countDocuments({ userId }),
		]);

		res.json({
			focusRecords: focusRecordsCount,
			tasks: tasksCount,
			projects: projectsCount,
			projectGroups: projectGroupsCount,
		});
	} catch (error) {
		reportError(error);
		res.status(500).json({ message: error instanceof Error ? error.message : error });
	}
});

export default router;
