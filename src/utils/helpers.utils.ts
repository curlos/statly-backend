import { Types } from 'mongoose';
import SyncMetadata from '../models/SyncMetadataModel';
import UserSettings from '../models/UserSettingsModel';
import { decrypt } from './encryption.utils';

export const sortArrayByProperty = <T extends Record<string, unknown>>(
	array: T[],
	property: string,
	type = 'descending'
) => {
	// Create a deep copy of the array to avoid modifying the original
	const arrayCopy = array.map((item) => ({ ...item }));

	if (type === 'descending') {
		return arrayCopy.sort(
			(a: Record<string, unknown>, b: Record<string, unknown>) =>
				new Date(b[property] as string).getTime() - new Date(a[property] as string).getTime()
		);
	}

	return arrayCopy.sort(
		(a: Record<string, unknown>, b: Record<string, unknown>) =>
			new Date(a[property] as string).getTime() - new Date(b[property] as string).getTime()
	);
};

// Function to format date as YYYY-MM-DD
export const formatDate = (date: Date) => {
	const year = date.getFullYear();
	const month = (date.getMonth() + 1).toString().padStart(2, '0'); // Add 1 because months are zero-indexed
	const day = date.getDate().toString().padStart(2, '0');
	return `${year}-${month}-${day}`;
};

// Function to get today and the next day
export const getDayAfterToday = () => {
	const today = new Date(); // Today's date
	const dayAfterToday = new Date(today); // Copy today's date
	dayAfterToday.setDate(today.getDate() + 1); // Increment the day by one

	return formatDate(dayAfterToday);
};

/**
 * @description Chunks the passed in array into N arrays. This is very useful for splitting up the large local data I have stored into smaller arrays. This is necessary because TypeScript can't infer types on large data sets with thousands lines of code (the tasks array has 125,000 lines of code by itself).
 */
const _chunkIntoN = <T>(arr: T[], n: number) => {
	const size = Math.ceil(arr.length / n);
	return Array.from({ length: n }, (v, i) => arr.slice(i * size, i * size + size));
};

// const chunkedArrays = chunkIntoN(allTasks, 20);

// Helper function to get start and end of the day in ms
export const getTodayTimeBounds = () => {
	const now = new Date();
	const startOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate());
	const endOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, -1);
	return { startMs: startOfDay.getTime(), endMs: endOfDay.getTime() };
};

/**
 * Transforms an array of objects into an object with keys based on a specified property.
 * @param {Object[]} array - The array of objects to transform.
 * @param {string} keyProperty - The property of the objects to use as keys in the resulting object.
 * @returns {Object} An object with keys derived from each object's specified property and values as the objects themselves.
 */
export function arrayToObjectByKey<T extends Record<string, unknown>>(
	array: T[],
	keyProperty: string
): Record<string, T> {
	return array.reduce(
		(acc, obj) => {
			// Use the value of the specified property as the key
			const key = (keyProperty ? obj[keyProperty] : obj) as string;
			// Assign the entire object as the value for this key
			acc[key] = obj;
			return acc;
		},
		{} as Record<string, T>
	);
}

// Helper function to get or create sync metadata
export async function getOrCreateSyncMetadata(userId: Types.ObjectId, syncType: string) {
	// Use findOne first to avoid creating unnecessary documents
	let syncMetadata = await SyncMetadata.findOne({ userId, syncType });

	if (!syncMetadata) {
		// Create in-memory document but don't save yet
		// This prevents saving epoch date when sync fails
		syncMetadata = new SyncMetadata({
			userId,
			syncType,
			lastSyncTime: new Date(0), // Set to epoch so all data is synced initially
		});
	}

	return syncMetadata;
}

// Helper function to get user's TickTick cookie with validation
export async function getTickTickCookie(userId: Types.ObjectId): Promise<string> {
	const userSettings = await UserSettings.findOne({ userId });
	const encryptedCookie = userSettings?.tickTickCookie;

	if (!encryptedCookie) {
		throw new Error('TickTick cookie not set. Please add your TickTick cookie in settings.');
	}

	// Decrypt the cookie before returning it
	const decryptedCookie = decrypt(encryptedCookie);

	return decryptedCookie;
}

/**
 * Wraps axios calls to TickTick API and extracts meaningful error messages
 * from TickTick's error response structure
 */
export async function handleTickTickApiCall<T>(apiCall: () => Promise<T>): Promise<T> {
	try {
		return await apiCall();
	} catch (error) {
		// Check if this is an axios error with a response from TickTick
		if (error && typeof error === 'object' && 'response' in error) {
			const err = error as { response?: { status?: number; data?: { errorMessage?: string } } };
			if (err.response?.data?.errorMessage) {
				// Create error with TickTick's message and preserve status code
				const tickTickError = new Error(err.response.data.errorMessage) as Error & { statusCode?: number };
				tickTickError.statusCode = err.response.status;
				throw tickTickError;
			}
		}
		// Fallback to original error
		throw error;
	}
}
