// TickTick API response types
export interface TickTickTaskRaw {
	id: string;
	title: string;
	content?: string;
	projectId?: string;
	parentId?: string;
	completedTime?: string;
	modifiedTime?: string;
	createdTime?: string;
	sortOrder?: number;
	timeZone?: string;
	[key: string]: unknown; // Allow additional fields
}

export interface TickTickFocusRecordRaw {
	id: string;
	startTime: string;
	endTime: string;
	pauseDuration?: number;
	note?: string;
	trackingMode?: 'pomodoro' | 'stopwatch';
	tasks?: Array<{
		taskId: string;
		title: string;
		startTime: string;
		endTime: string;
		duration: number;
		projectId?: string;
		projectName?: string;
		ancestorIds?: string[];
	}>;
	[key: string]: unknown;
}
