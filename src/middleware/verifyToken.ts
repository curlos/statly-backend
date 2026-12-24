import jwt, { JwtPayload } from 'jsonwebtoken';
import { Response, NextFunction } from 'express';
import { CustomRequest } from '../interfaces/CustomRequest';
import mongoose from 'mongoose';
import dotenv from 'dotenv';
import User from '../models/UserModel';
import { reportError } from '../utils/errorReporting';

dotenv.config();

// Makes a login token. It stops working when the user's tokenVersion changes.
export const createToken = (
	user: { _id: unknown; tokenVersion?: number },
	{ isGuest, expiresIn }: { isGuest?: true; expiresIn: '30d' | '24h' }
) =>
	jwt.sign(
		{ userId: user._id, tokenVersion: user.tokenVersion ?? 0, ...(isGuest && { isGuest }) },
		process.env.JWT_SECRET as string,
		{ expiresIn }
	);

export const verifyToken = async (req: CustomRequest, res: Response, next: NextFunction) => {
	const token = req.headers['authorization']?.split(' ')[1]; // Assuming token is sent as "Bearer {token}"

	if (!token) {
		return res.status(401).json({ message: 'No token provided' });
	}

	let decoded: JwtPayload;
	let userId: mongoose.Types.ObjectId;
	try {
		decoded = jwt.verify(token, process.env.JWT_SECRET as string) as JwtPayload;
		// Convert userId string to ObjectId for MongoDB queries
		userId = mongoose.Types.ObjectId.createFromHexString(decoded.userId);
	} catch (error) {
		return res.status(401).json({ message: 'Invalid token' });
	}

	try {
		// Tokens and users from before tokenVersion existed don't have one, which counts as 0
		const user = await User.findById(userId).select('tokenVersion').lean();
		if (!user || (user.tokenVersion ?? 0) !== (decoded.tokenVersion ?? 0)) {
			return res.status(401).json({ message: 'Invalid token' });
		}
	} catch (error) {
		// Not a 401, since that would log people out
		reportError(error);
		return res.status(500).json({ message: 'Server error' });
	}

	// Guests share one demo account so they can only ever read from it
	if (decoded.isGuest && req.method !== 'GET') {
		return res.status(403).json({ message: 'Not available in guest mode' });
	}

	req.user = { ...decoded, userId };
	next();
};
