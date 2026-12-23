import dotenv from 'dotenv';
// src/index.ts
import express, { NextFunction, Request, Response } from 'express';
import cors from 'cors';
import compression from 'compression';
import mongoose from 'mongoose';
import connectDB from './db/database'; // Import the connectDB function

// Routes
import usersRouter from './routes/usersRouter';
import settingsRouter from './routes/userSettingsRouter';
import deleteRouter from './routes/deleteRouter';
import streaksRouter from './routes/streaksRouter';
import focusRecordsRouter from './routes/focusRecordsRouter';
import tasksRouter from './routes/tasksRouter';
import syncRouter from './routes/syncRouter';
import projectsRouter from './routes/projectsRouter';
import statsRouter from './routes/statsRouter';
import importRouter from './routes/importRouter';
import customImagesRouter from './routes/customImagesRouter';
import customImageFoldersRouter from './routes/customImageFoldersRouter';
import { reportError, startErrorReporting } from './utils/errorReporting';

dotenv.config();
startErrorReporting();

const HEALTH_TIMEOUT_MS = 5000;

const app = express();

const allowedOrigins = [
	'http://localhost:5173', // local frontend site
	process.env.MOBILE_ORIGIN, // mobile testing (iPhone/iPad) - set in .env
	'https://statly-pi.vercel.app', // deployed frontend site
].filter(Boolean); // Remove undefined/empty values

// ✅ Dynamically allow based on origin
app.use(
	cors({
		origin: (origin, callback) => {
			if (!origin || allowedOrigins.includes(origin)) {
				callback(null, true);
			} else {
				callback(new Error('Not allowed by CORS'));
			}
		},
		credentials: true, // Optional if using cookies/auth headers
	})
);

// ✅ Handle preflight
app.options('*', cors());

// ✅ Connect to database once on startup (only for local development)
if (!process.env.VERCEL) {
	connectDB()
		.then(() => {
			console.log('✅ Database connected for local development');
		})
		.catch((err) => console.error('❌ Failed to connect to DB:', err));
}

// Enable GZIP compression for all responses
app.use(compression());

app.use(express.json()); // Middleware to parse JSON bodies

// Answers 503 when the database can't be reached, so the uptime check notices (no login needed)
app.get('/health', async (req, res) => {
	let timer: NodeJS.Timeout | undefined;
	try {
		if (!mongoose.connection.db) throw new Error('Not connected to the database');
		const timeout = new Promise((_, reject) => {
			timer = setTimeout(() => reject(new Error('The database took too long to answer')), HEALTH_TIMEOUT_MS);
		});
		await Promise.race([mongoose.connection.db.admin().ping(), timeout]);
		res.status(200).json({ status: 'ok', timestamp: new Date().toISOString() });
	} catch (error) {
		reportError(error);
		res.status(503).json({ status: 'error', message: "The database can't be reached" });
	} finally {
		clearTimeout(timer);
	}
});

app.use('/focus-records', focusRecordsRouter);
app.use('/tasks', tasksRouter);
app.use('/projects', projectsRouter);
app.use('/sync', syncRouter);
app.use('/stats', statsRouter);
app.use('/import', importRouter);
app.use('/users', usersRouter);
app.use('/user-settings', settingsRouter);
app.use('/delete', deleteRouter);
app.use('/streaks', streaksRouter);
app.use('/custom-images', customImagesRouter);
app.use('/custom-image-folders', customImageFoldersRouter);

app.get('/', (req, res) => {
	res.send('Hello World!');
});

// Reports errors that no route caught. Express still answers them itself.
app.use((error: Error & { status?: number }, req: Request, res: Response, next: NextFunction) => {
	if (!error.status || error.status >= 500) reportError(error);
	next(error);
});

// Only listen on a port if the script is run locally
if (!process.env.VERCEL) {
	// Vercel sets process.env.VERCEL = 1 during runtime
	const port = process.env.PORT || 8888;
	app.listen(port, () => {
		console.log(`Listening on port ${port}`);
	});
}

export default app;
