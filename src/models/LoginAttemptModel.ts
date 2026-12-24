import mongoose, { Schema } from 'mongoose';

interface ILoginAttempt {
	_id: string;
	count: number;
	expiresAt: Date;
}

// Counts login tries. `_id` is a hash, so no emails or addresses are saved here.
const loginAttemptSchema = new Schema<ILoginAttempt>(
	{
		_id: { type: String, required: true },
		count: { type: Number, required: true },
		expiresAt: { type: Date, required: true },
	},
	{
		collection: 'loginAttempts',
		versionKey: false,
	}
);

// MongoDB deletes each count by itself once it has expired
loginAttemptSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

const LoginAttempt = mongoose.model<ILoginAttempt>('LoginAttempt', loginAttemptSchema);

export default LoginAttempt;
