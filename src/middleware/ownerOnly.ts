import { Response, NextFunction } from 'express';
import { CustomRequest } from '../interfaces/CustomRequest';

// The old-app imports (Todoist, Session, Be Focused, Forest, Tide) read the owner's own exported data
// from the shared JsonData collection, so only the owner's account (OWNER_USER_ID) may run them.
export const ownerOnly = (req: CustomRequest, res: Response, next: NextFunction) => {
	const ownerUserId = process.env.OWNER_USER_ID;

	if (!ownerUserId || req.user?.userId.toString() !== ownerUserId) {
		return res.status(403).json({ message: 'Not available for this account' });
	}

	next();
};
