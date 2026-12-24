const EDITABLE_FIELDS = [
	'tickTickCookie',
	'tickTickInboxProjectId',
	'autoSyncEnabled',
	'defaultDateRangeInterval',
	'defaultCustomStartDate',
];
// All of a section, or something inside it like "pages.focusRecords.showMedals"
const EDITABLE_SECTIONS = /^(theme|pages)(\.(?!__)[\w-]+)*$/;

// Keeps only the settings people can change, so nothing else in a request or a backup reaches the database.
export const pickEditableSettings = (settings: Record<string, unknown>): Record<string, unknown> =>
	Object.fromEntries(
		Object.entries(settings).filter(([key]) => EDITABLE_FIELDS.includes(key) || EDITABLE_SECTIONS.test(key))
	);
