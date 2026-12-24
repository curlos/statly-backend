import app from '../src/app';
import connectDB from '../src/db/database';
import { reportError } from '../src/utils/errorReporting';

// Ensure database is connected before handling requests
export default async function handler(req: any, res: any) {
	try {
		await connectDB();
	} catch (error) {
		reportError(error);
		return res.status(503).json({ message: "The database can't be reached" });
	}
	return app(req, res);
}
