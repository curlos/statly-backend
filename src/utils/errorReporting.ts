import * as Sentry from '@sentry/node';

// Things that go wrong for an ordinary reason, so nobody has to look at them
const EXPECTED_ERRORS = [
	'Not allowed by CORS',
	'TickTick cookie not set',
	'Only image files are allowed!',
	'File too large',
];
const INTEGRATIONS = [
	...['EventFilters', 'LinkedErrors', 'Dedupe', 'Http', 'RequestData', 'Context', 'ContextLines'],
	...['OnUncaughtException', 'OnUnhandledRejection'],
];

// Removes what could be private from an error's message. MongoDB and JSON errors quote the text they failed on, like a task's title.
export const hidePrivateText = (text: string) =>
	text
		.replace(/"[\s\S]*"/g, '[hidden]')
		.replace(/`[^`]*`/g, '[hidden]')
		.replace(/[^\s@]+@[^\s@]+/g, '[hidden]')
		.replace(/\?\S+/g, '?[hidden]')
		.replace(/[\w.%+/=-]{40,}/g, '[hidden]');

// Only what's listed here ever reaches Sentry. Anything else (bodies, headers, cookies, users, logs) is left out, including what Sentry may add later.
const cleanEvent = (event: Sentry.ErrorEvent): Sentry.ErrorEvent => ({
	type: undefined,
	event_id: event.event_id,
	timestamp: event.timestamp,
	platform: event.platform,
	level: event.level,
	environment: event.environment,
	release: event.release,
	sdk: event.sdk,
	contexts: { runtime: event.contexts?.runtime, os: event.contexts?.os },
	request: event.request && { method: event.request.method, url: event.request.url?.split(/[?#]/)[0] },
	message: event.message && hidePrivateText(event.message),
	exception: {
		values: event.exception?.values?.map(({ type, value, mechanism, stacktrace }) => ({
			type,
			value: value && hidePrivateText(value),
			mechanism: mechanism && { type: mechanism.type, handled: mechanism.handled },
			stacktrace: { frames: stacktrace?.frames?.map((frame) => ({ ...frame, vars: undefined })) },
		})),
	},
});

// A TickTick login that expired is normal. Checked here so it also covers errors that no code caught.
const isExpiredLogin = (error: unknown) =>
	[401, 403].includes((error as { statusCode?: number } | undefined)?.statusCode as number);

// Does nothing without a SENTRY_DSN, which only the live site has
export const startErrorReporting = () => {
	if (!process.env.SENTRY_DSN) return;
	Sentry.init({
		dsn: process.env.SENTRY_DSN,
		environment: process.env.VERCEL_ENV || 'development',
		integrations: (defaults) => defaults.filter(({ name }) => INTEGRATIONS.includes(name)),
		dataCollection: { userInfo: false, httpBodies: [], stackFrameVariables: false },
		maxBreadcrumbs: 0,
		// Keeps Sentry's own headers out of requests to TickTick and other services
		tracePropagationTargets: [],
		ignoreErrors: EXPECTED_ERRORS,
		beforeSend: (event, { originalException }) => (isExpiredLogin(originalException) ? null : cleanEvent(event)),
	});
};

// Tells Sentry about an unexpected error.
export const reportError = (error: unknown) => {
	Sentry.captureException(error);

	// Vercel pauses the server as soon as it has answered, so this asks it to wait until the error is sent
	const vercel = (globalThis as Record<symbol, unknown>)[Symbol.for('@vercel/request-context')] as
		| { get?: () => { waitUntil?: (task: Promise<unknown>) => void } | undefined }
		| undefined;
	vercel?.get?.()?.waitUntil?.(Sentry.flush(2000));
};
