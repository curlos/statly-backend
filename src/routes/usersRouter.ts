import express from 'express';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';
import User from '../models/UserModel';
import UserSettings from '../models/UserSettingsModel';
import cloudinary from '../config/cloudinary';
import { uploadPicture } from '../middleware/multer';
import { createToken, verifyToken } from '../middleware/verifyToken';
import { CustomRequest } from '../interfaces/CustomRequest';
import { shiftDemoDataIfStale } from '../utils/demoData.utils';
import { startLoginAttempt } from '../utils/loginAttempts.utils';
import FocusRecord from '../models/FocusRecord';
import Task from '../models/TaskModel';
import Project from '../models/ProjectModel';
import ProjectGroupTickTick from '../models/ProjectGroupModel';
import SyncMetadata from '../models/SyncMetadataModel';
import CustomImage from '../models/CustomImageModel';
import CustomImageFolder from '../models/CustomImageFolderModel';
import ApiCallStatus from '../models/ApiCallStatusModel';
import { reportError } from '../utils/errorReporting';

// Email validation regex
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const validateEmail = (email: string): boolean => {
	return EMAIL_REGEX.test(email);
};

const validatePassword = (password: string): { valid: boolean; message?: string } => {
	if (password.length < 8) {
		return { valid: false, message: 'Password must be at least 8 characters long' };
	}
	if (!/[a-z]/.test(password)) {
		return { valid: false, message: 'Password must contain at least one lowercase letter' };
	}
	if (!/[A-Z]/.test(password)) {
		return { valid: false, message: 'Password must contain at least one uppercase letter' };
	}
	if (!/\d/.test(password)) {
		return { valid: false, message: 'Password must contain at least one number' };
	}
	if (!/[@$!%*?&]/.test(password)) {
		return { valid: false, message: 'Password must contain at least one special character (@$!%*?&)' };
	}
	return { valid: true };
};

// Checks that every value that was sent is text.
const areText = (...values: unknown[]) => values.every((value) => !value || typeof value === 'string');

// The only parts of a user that are ever sent to the browser.
const toProfile = ({ _id, email, name, profilePic, createdAt }: InstanceType<typeof User>) => ({
	_id,
	email,
	name,
	profilePic,
	createdAt,
});

const router = express.Router();

router.get('/logged-in-user', verifyToken, async (req: CustomRequest, res) => {
	try {
		const user = await User.findById(req.user!.userId);
		if (!user) {
			return res.status(404).json({ message: 'User not found' });
		}

		if (req.user!.isGuest) {
			await shiftDemoDataIfStale(user);
		}

		res.json({ ...toProfile(user), isGuest: !!req.user!.isGuest });
	} catch (error) {
		reportError(error);
		return res.status(500).json({ message: 'Failed to retrieve user details' });
	}
});

router.post('/register', async (req, res) => {
	try {
		const { name, email, password, colorMode } = req.body;

		// Validate all fields are present
		if (!name || !email || !password) {
			return res.status(400).json({ message: 'Name, email, and password are required.' });
		}
		if (!areText(name, email, password)) {
			return res.status(400).json({ message: 'Name, email, and password must be text.' });
		}

		// Trim and validate name
		const trimmedName = name.trim();
		if (trimmedName.length === 0) {
			return res.status(400).json({ message: 'Name cannot be empty or only whitespace.' });
		}

		// Trim and validate email format
		const trimmedEmail = email.trim().toLowerCase();
		const displayEmail = email.trim(); // Preserve original casing
		if (!validateEmail(trimmedEmail)) {
			return res.status(400).json({ message: 'Please provide a valid email address.' });
		}

		// Validate password strength
		const passwordValidation = validatePassword(password);
		if (!passwordValidation.valid) {
			return res.status(400).json({ message: passwordValidation.message });
		}

		// Check for existing user by email (using lowercase for comparison)
		const existingUser = await User.findOne({ email: trimmedEmail });
		if (existingUser) {
			return res.status(400).json({ message: 'User with this email already exists' });
		}

		// Create a new user with trimmed/sanitized values
		const user = new User({
			name: trimmedName,
			email: trimmedEmail,
			displayEmail: displayEmail,
			password, // Will be hashed by pre-save hook
		});
		await user.save();

		// Create default settings for the new user with 3 rings
		const now = new Date().toISOString();
		// Base defaults shared by all rings
		const baseRingDefaults = {
			useThemeColor: false,
			projects: {},
			goalSeconds: 3600,
			showStreakCount: true,
			goalDays: 7,
			showGoalDays: true,
			selectedDaysOfWeek: {
				monday: true,
				tuesday: true,
				wednesday: true,
				thursday: true,
				friday: true,
				saturday: true,
				sunday: true,
			},
			restDays: {},
			customDailyFocusGoal: {},
			inactivePeriods: [],
			createdAt: now,
			updatedAt: now,
		};

		const ringColors =
			colorMode === 'light' ? ['#dc2626', '#16a34a', '#0891b2'] : ['#fa114f', '#a6ff00', '#00fff6'];

		const userSettings = new UserSettings({
			userId: user._id,
			theme: { colorMode: colorMode || 'dark', color: 'yellow-500' },
			habit: {
				showInTimedSmartLists: true,
			},
			pages: {
				focusHoursGoal: {
					rings: [
						{
							...baseRingDefaults,
							id: `ring-1-${user._id}`,
							name: 'Ring 1',
							color: ringColors[0],
							isActive: true,
						},
						{
							...baseRingDefaults,
							id: `ring-2-${user._id}`,
							name: 'Ring 2',
							color: ringColors[1],
							isActive: false,
						},
						{
							...baseRingDefaults,
							id: `ring-3-${user._id}`,
							name: 'Ring 3',
							color: ringColors[2],
							isActive: false,
						},
					],
				},
			},
		});
		await userSettings.save();

		// Create a JWT token for the newly registered user
		const token = createToken(user, { expiresIn: '30d' });

		res.status(201).json({ token, user: toProfile(user) });
	} catch (error) {
		reportError(error);
		res.status(500).json({ message: 'Server error' });
	}
});

router.post('/login', async (req, res) => {
	try {
		const { email, password } = req.body;

		// Validate input presence
		if (!email || !password) {
			return res.status(400).json({ message: 'Email and password are required' });
		}
		if (!areText(email, password)) {
			return res.status(400).json({ message: 'Email and password must be text' });
		}

		// Trim and validate email format
		const trimmedEmail = email.trim().toLowerCase();
		if (!validateEmail(trimmedEmail)) {
			return res.status(400).json({ message: 'Please provide a valid email address.' });
		}

		const attempt = await startLoginAttempt(req, trimmedEmail);
		if (!attempt.isAllowed) {
			return res.status(429).json({ message: 'Too many tries. Please wait 15 minutes and try again.' });
		}

		// Check if the user exists (using lowercase for comparison)
		const user = await User.findOne({ email: trimmedEmail });
		if (!user) {
			return res.status(401).json({ message: 'Invalid email or password' });
		}

		// Compare the provided password with the hashed password in the database
		const isMatch = await bcrypt.compare(password, user.password);
		if (!isMatch) {
			return res.status(401).json({ message: 'Invalid email or password' });
		}

		await attempt.succeed();

		// User is valid, create a JWT token
		const token = createToken(user, { expiresIn: '30d' });

		res.json({ token, user: toProfile(user) });
	} catch (error) {
		reportError(error);
		res.status(500).json({ message: 'Server error' });
	}
});

router.post('/guest', async (req, res) => {
	try {
		const user = await User.findOne({ isDemo: true });
		if (!user) {
			return res.status(404).json({ message: 'Guest mode is not available right now' });
		}

		// Nobody gets in while the dates are half moved, and the next try will work
		const isUpToDate = await shiftDemoDataIfStale(user);
		if (!isUpToDate) {
			return res.status(503).json({ message: 'The demo is updating right now. Please try again in a moment.' });
		}

		const token = createToken(user, { isGuest: true, expiresIn: '24h' });

		res.json({ token, user: toProfile(user) });
	} catch (error) {
		reportError(error);
		res.status(500).json({ message: 'Server error' });
	}
});

router.put('/update-profile', verifyToken, uploadPicture('profilePic'), async (req: CustomRequest, res) => {
	try {
		const userId = req.user?.userId;
		const { name, email, currentPassword } = req.body;
		const file = req.file;

		if (!userId) {
			return res.status(401).json({ message: 'Unauthorized' });
		}
		if (!areText(name, email, currentPassword)) {
			return res.status(400).json({ message: 'Name, email and password must be text' });
		}

		const user = await User.findById(userId);
		if (!user) {
			return res.status(404).json({ message: 'User not found' });
		}

		let hasChanges = false;

		// If email is being changed, require password confirmation
		if (email && email.toLowerCase() !== user.email) {
			if (!currentPassword) {
				return res.status(400).json({ message: 'Current password required to change email' });
			}

			const isPasswordValid = await bcrypt.compare(currentPassword, user.password);
			if (!isPasswordValid) {
				return res.status(401).json({ message: 'Invalid current password' });
			}

			// Validate email format
			const trimmedEmail = email.trim().toLowerCase();
			if (!validateEmail(trimmedEmail)) {
				return res.status(400).json({ message: 'Please provide a valid email address' });
			}

			// Check email uniqueness
			const existingUser = await User.findOne({ email: trimmedEmail });
			if (existingUser && !existingUser._id.equals(userId)) {
				return res.status(400).json({ message: 'Email already in use' });
			}

			user.email = trimmedEmail;
			user.displayEmail = email.trim();
			hasChanges = true;
		}

		// Update name if provided and different
		if (name) {
			const trimmedName = name.trim();
			if (trimmedName.length === 0) {
				return res.status(400).json({ message: 'Name cannot be empty' });
			}
			if (trimmedName !== user.name) {
				user.name = trimmedName;
				hasChanges = true;
			}
		}

		// Upload profile picture to Cloudinary if provided
		if (file) {
			const uploadResult: unknown = await new Promise((resolve, reject) => {
				const stream = cloudinary.uploader.upload_stream(
					{
						resource_type: 'image',
						folder: `Statly/users/${userId}/profilePic`,
						public_id: `${Date.now()}-${file.originalname?.split('.')[0] || 'profile'}`,
						quality: 'auto:good', // Good quality with compression
						fetch_format: 'auto', // Automatic format selection (WebP, AVIF, etc.)
						width: 500, // Resize to reasonable profile pic size
						height: 500,
						crop: 'fill', // Fill the dimensions, cropping if needed
						gravity: 'face', // Focus on faces when cropping
					},
					(error, result) => {
						if (error) reject(error);
						else resolve(result);
					}
				);
				stream.end(file.buffer);
			});

			user.profilePic = (uploadResult as { secure_url: string }).secure_url;
			hasChanges = true;
		}

		// Only save if there are actual changes
		if (hasChanges) {
			await user.save();
		}

		res.json(toProfile(user));
	} catch (error) {
		reportError(error);
		res.status(500).json({ message: 'Server error' });
	}
});

router.put('/update-password', verifyToken, async (req: CustomRequest, res) => {
	try {
		const userId = req.user?.userId;
		const { currentPassword, newPassword } = req.body;

		if (!userId) {
			return res.status(401).json({ message: 'Unauthorized' });
		}

		if (!currentPassword || !newPassword) {
			return res.status(400).json({ message: 'Current password and new password are required' });
		}
		if (!areText(currentPassword, newPassword)) {
			return res.status(400).json({ message: 'Passwords must be text' });
		}

		const user = await User.findById(userId);
		if (!user) {
			return res.status(404).json({ message: 'User not found' });
		}

		// Verify current password
		const isPasswordValid = await bcrypt.compare(currentPassword, user.password);
		if (!isPasswordValid) {
			return res.status(401).json({ message: 'Invalid current password' });
		}

		// Check if new password is the same as current password
		const isSamePassword = await bcrypt.compare(newPassword, user.password);
		if (isSamePassword) {
			return res.status(400).json({ message: 'New password must be different from current password' });
		}

		// Validate new password strength
		const passwordValidation = validatePassword(newPassword);
		if (!passwordValidation.valid) {
			return res.status(400).json({ message: passwordValidation.message });
		}

		// Saves only if the password is still the one checked above, so two changes at once can't both go through
		user.$where = { password: user.password };
		// Update password (will be hashed by pre-save hook)
		user.password = newPassword;
		// Logs out every other device. This one gets a new token.
		user.$inc('tokenVersion', 1);
		await user.save();

		res.json({ message: 'Password updated successfully', token: createToken(user, { expiresIn: '30d' }) });
	} catch (error) {
		if (error instanceof mongoose.Error.DocumentNotFoundError) {
			return res.status(401).json({ message: 'Invalid current password' });
		}
		reportError(error);
		res.status(500).json({ message: 'Server error' });
	}
});

// Permanently deletes the user's account, all of their data and their Cloudinary images after checking their password
router.delete('/delete-account', verifyToken, async (req: CustomRequest, res) => {
	try {
		const userId = req.user?.userId;
		const { password } = req.body || {};

		if (!userId) {
			return res.status(401).json({ message: 'Unauthorized' });
		}

		if (!password) {
			return res.status(400).json({ message: 'Password is required' });
		}
		if (!areText(password)) {
			return res.status(400).json({ message: 'Password must be text' });
		}

		const user = await User.findById(userId);
		if (!user) {
			return res.status(404).json({ message: 'User not found' });
		}

		const isPasswordValid = await bcrypt.compare(password, user.password);
		if (!isPasswordValid) {
			return res.status(401).json({ message: 'Incorrect password' });
		}

		await Promise.all([
			FocusRecord.deleteMany({ userId }),
			Task.deleteMany({ userId }),
			Project.deleteMany({ userId }),
			ProjectGroupTickTick.deleteMany({ userId }),
			SyncMetadata.deleteMany({ userId }),
			UserSettings.deleteMany({ userId }),
			CustomImage.deleteMany({ userId }),
			CustomImageFolder.deleteMany({ userId }),
			ApiCallStatus.deleteMany({ userId }),
		]);

		// A Cloudinary failure shouldn't stop the account from being deleted
		try {
			await cloudinary.api.delete_resources_by_prefix(`Statly/users/${userId}/`);
		} catch (error) {
			console.error('Failed to delete user images from Cloudinary:', error);
		}

		await User.deleteOne({ _id: userId });

		res.json({ message: 'Account deleted successfully' });
	} catch (error) {
		reportError(error);
		res.status(500).json({ message: 'Server error' });
	}
});

export default router;
