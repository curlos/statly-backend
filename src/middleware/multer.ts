import { NextFunction, Request, Response } from 'express';
import multer from 'multer';

// Use memory storage to get buffer for Cloudinary upload
const upload = multer({
	storage: multer.memoryStorage(),
	limits: {
		fileSize: 5 * 1024 * 1024, // 5MB limit
	},
});

// Recognizes JPG, PNG and WebP by the first bytes of the file, since the type the browser sends can be made up.
const isPicture = (file: Buffer) => {
	const start = file.toString('latin1', 0, 12);
	return (
		start.startsWith('\xff\xd8\xff') ||
		start.startsWith('\x89PNG\r\n\x1a\n') ||
		(start.startsWith('RIFF') && start.endsWith('WEBP'))
	);
};

// Reads one uploaded picture, and answers why when it can't be used.
export const uploadPicture = (field: string) => (req: Request, res: Response, next: NextFunction) =>
	upload.single(field)(req, res, (error: unknown) => {
		if (error) {
			const isTooLarge = error instanceof multer.MulterError && error.code === 'LIMIT_FILE_SIZE';
			return res
				.status(400)
				.json({ message: isTooLarge ? 'Image size must be less than 5MB' : "The picture couldn't be read" });
		}
		if (req.file && !isPicture(req.file.buffer)) {
			return res.status(400).json({ message: 'Please choose a JPG, PNG or WebP picture' });
		}
		next();
	});
