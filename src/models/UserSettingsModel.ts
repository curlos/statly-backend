import mongoose, { Schema, Document, Types } from 'mongoose';
import { applyUserIdEnforcement } from '../utils/schema.utils';

export interface IUserSettings extends Document {
	userId: Types.ObjectId;
	source?: string;
	theme?: {
		color?: string;
		fontFamily?: string;
		colorMode?: string;
		customColor?: string;
		useCustomColor?: boolean;
		favoriteCustomColors?: string[];
		uiTheme?: string;
	};
	tickTickCookie?: string;
	tickTickInboxProjectId?: string;
	autoSyncEnabled?: boolean;
	pages?: {
		focusRecords?: {
			showFocusNotes?: boolean;
			limitTextWidth?: boolean;
			lowerCardOpacity?: boolean;
			showTotalFocusDuration?: boolean;
			showCompletedTasks?: boolean;
			showTaskAncestors?: boolean;
			showTaskProjectName?: boolean;
			taskIdIncludeFocusRecordsFromSubtasks?: boolean;
			maxFocusRecordsPerPage?: number;
			onlyExportTasksWithNoParent?: boolean;
			showMedals?: boolean;
			selectedMedalImage?: string;
			medalImageSizePx?: number;
			showMedalGlow?: boolean;
			showFocusRecordEmotions?: boolean;
			showEmotionCount?: boolean;
			showNoteStats?: boolean;
			showTotalNumberOfFocusRecords?: boolean;
			analyzeNoteEmotionsWhileSyncingFocusRecords?: boolean;
			customDisplay?: {
				useBackgroundImage?: boolean;
				backgroundImage?: string;
				backgroundImageOpacity?: number;
				useBackgroundColor?: boolean;
				backgroundColor?: string;
				useTextColor?: boolean;
				textColor?: string;
			};
		};
		completedTasks?: {
			taskIdIncludeCompletedTasksFromSubtasks?: boolean;
			groupedTasksCollapsedByDefault?: boolean;
			showIndentedTasks?: boolean;
			onlyExportTasksWithNoParent?: boolean;
			maxDaysPerPage?: number;
		};
		focusHoursGoal?: {
			rings?: Array<{
				id: string;
				name: string;
				color: string | null;
				useThemeColor?: boolean;
				isActive: boolean;
				projects?: Record<string, boolean>;
				goalSeconds?: number;
				showStreakCount?: boolean;
				goalDays?: number;
				showGoalDays?: boolean;
				selectedDaysOfWeek?: {
					monday?: boolean;
					tuesday?: boolean;
					wednesday?: boolean;
					thursday?: boolean;
					friday?: boolean;
					saturday?: boolean;
					sunday?: boolean;
				};
				restDays?: Record<string, boolean>;
				customDailyFocusGoal?: Record<string, number>;
				inactivePeriods?: Array<{
					startDate: string;
					endDate: string | null;
				}>;
				createdAt: string;
				updatedAt: string;
			}>;
			showMultiRingViewForOneActiveRing?: boolean;
			combinedRingsSettings?: {
				showStreakCount: boolean;
				showGoalDays: boolean;
				goalDays: number;
			};
		};
		challenges?: {
			selectedChallengeCardImage?: {
				focus?: string;
				tasks?: string;
			};
		};
		medals?: {
			selectedMedalCardImage?: {
				focus?: string;
				tasks?: string;
			};
		};
		forest?: {
			landStyle?: string;
			hemisphere?: string;
			projectTrees?: Record<string, string>;
		};
	};
}

const UserSettingsSchema = new Schema(
	{
		userId: { type: Schema.Types.ObjectId, ref: 'User', required: true, unique: true },
		source: { type: String, default: 'UserSettings', required: true, immutable: true },
		theme: {
			color: { type: String, default: 'blue-500' },
			fontFamily: { type: String, default: 'Default' },
			colorMode: { type: String, default: 'dark' },
			customColor: { type: String, default: '#3b82f6' },
			useCustomColor: { type: Boolean, default: false },
			favoriteCustomColors: { type: [String], default: [] },
			uiTheme: { type: String, default: 'steel-amber' },
		},
		tickTickCookie: { type: String, default: '' },
		tickTickInboxProjectId: { type: String, default: '' },
		autoSyncEnabled: { type: Boolean, default: false },
		defaultDateRangeInterval: { type: String, default: 'All' },
		defaultCustomStartDate: { type: String, default: '' },
		pages: {
			focusRecords: {
				showFocusNotes: { type: Boolean, default: true },
				limitTextWidth: { type: Boolean, default: true },
				lowerCardOpacity: { type: Boolean, default: true },
				showTotalFocusDuration: { type: Boolean, default: true },
				showCompletedTasks: { type: Boolean, default: true },
				showTaskAncestors: { type: Boolean, default: true },
				showTaskProjectName: { type: Boolean, default: true },
				taskIdIncludeFocusRecordsFromSubtasks: { type: Boolean, default: true },
				maxFocusRecordsPerPage: { type: Number, default: 25 },
				onlyExportTasksWithNoParent: { type: Boolean, default: true },
				showMedals: { type: Boolean, default: false },
				selectedMedalImage: {
					type: String,
					default:
						'https://res.cloudinary.com/dvsuz3v37/image/upload/v1762007663/Statly/battlefield-1-medals/weapons/28_5HFD732.webp',
				},
				medalImageSizePx: { type: Number, default: 100 },
				showMedalGlow: { type: Boolean, default: false },
				showFocusRecordEmotions: { type: Boolean, default: false },
				showEmotionCount: { type: Boolean, default: false },
				showNoteStats: { type: Boolean, default: false },
				showTotalNumberOfFocusRecords: { type: Boolean, default: true },
				analyzeNoteEmotionsWhileSyncingFocusRecords: { type: Boolean, default: false },
				customDisplay: {
					useBackgroundImage: { type: Boolean, default: false },
					backgroundImage: {
						type: String,
						default:
							'https://res.cloudinary.com/dvsuz3v37/image/upload/v1766609482/Statly/mw2019-weapon-camos/TIGER/Blue_Tiger_Camo_Icon_MW2019.webp',
					},
					backgroundImageOpacity: { type: Number, default: 1 },
					useBackgroundColor: { type: Boolean, default: false },
					backgroundColor: { type: String, default: '#3b82f6' },
					useTextColor: { type: Boolean, default: false },
					textColor: { type: String, default: '#ffffff' },
				},
			},
			completedTasks: {
				taskIdIncludeCompletedTasksFromSubtasks: { type: Boolean, default: true },
				groupedTasksCollapsedByDefault: { type: Boolean, default: true },
				showIndentedTasks: { type: Boolean, default: true },
				onlyExportTasksWithNoParent: { type: Boolean, default: true },
				maxDaysPerPage: { type: Number, default: 7 },
			},
			focusHoursGoal: {
				rings: {
					type: [
						{
							id: { type: String, required: true },
							name: { type: String, required: true },
							color: { type: String, default: null },
							useThemeColor: { type: Boolean, default: false },
							isActive: { type: Boolean, required: true },
							projects: { type: Object, default: {} },
							goalSeconds: { type: Number, default: 3600 },
							showStreakCount: { type: Boolean, default: true },
							goalDays: { type: Number, default: 7 },
							showGoalDays: { type: Boolean, default: true },
							selectedDaysOfWeek: {
								monday: { type: Boolean, default: true },
								tuesday: { type: Boolean, default: true },
								wednesday: { type: Boolean, default: true },
								thursday: { type: Boolean, default: true },
								friday: { type: Boolean, default: true },
								saturday: { type: Boolean, default: true },
								sunday: { type: Boolean, default: true },
							},
							restDays: { type: Object, default: {} },
							customDailyFocusGoal: { type: Object, default: {} },
							inactivePeriods: {
								type: [
									{
										startDate: { type: String, required: true },
										endDate: { type: String, default: null },
									},
								],
								default: [],
							},
							createdAt: { type: String, required: true },
							updatedAt: { type: String, required: true },
						},
					],
					default: [],
				},
				showMultiRingViewForOneActiveRing: { type: Boolean, default: false },
				combinedRingsSettings: {
					showStreakCount: { type: Boolean, default: true },
					showGoalDays: { type: Boolean, default: true },
					goalDays: { type: Number, default: 7, min: 1, max: 36524 },
				},
			},
			challenges: {
				selectedChallengeCardImage: {
					focus: {
						type: String,
						default:
							'https://res.cloudinary.com/dvsuz3v37/image/upload/v1762007839/Statly/black-ops-2-calling-cards/general/432_6xLKg5k.webp',
					},
					tasks: {
						type: String,
						default:
							'https://res.cloudinary.com/dvsuz3v37/image/upload/v1762007840/Statly/black-ops-2-calling-cards/general/436_x084PtQ.webp',
					},
				},
			},
			medals: {
				selectedMedalCardImage: {
					focus: {
						type: String,
						default:
							'https://res.cloudinary.com/dvsuz3v37/image/upload/v1762007663/Statly/battlefield-1-medals/weapons/28_5HFD732.webp',
					},
					tasks: {
						type: String,
						default:
							'https://res.cloudinary.com/dvsuz3v37/image/upload/v1762007766/Statly/battlefield-1-medals/combat/56_91AMzBS.webp',
					},
				},
			},
			// The page is gone, but its saved settings are kept
			forest: {
				landStyle: { type: String, default: 'auto' },
				hemisphere: { type: String, default: 'auto' },
				projectTrees: { type: Map, of: String, default: {} },
			},
		},
	},
	{
		timestamps: true,
	}
);

// Apply userId enforcement middleware
applyUserIdEnforcement(UserSettingsSchema);

const UserSettings = mongoose.model<IUserSettings>('UserSettings', UserSettingsSchema, 'user-settings');

export default UserSettings;
