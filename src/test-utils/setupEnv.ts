import fs from 'fs';
import net from 'net';
import path from 'path';
import dotenv from 'dotenv';
import { MongoClient } from 'mongodb';
import { assertLocalMongoHosts, isLocalHost } from './localOnly';

// Loaded before every test file, so nothing a test imports can reach the real database or a real service. testDb.ts and testApp.ts import it too, for a file that's run without `npm test`.

// Blanks every value in the .env files. dotenv never replaces a value that is already set, so the app can't load the real ones later.
for (const file of ['.env', '.env.local']) {
	const envPath = path.join(__dirname, '../..', file);
	if (fs.existsSync(envPath)) {
		Object.keys(dotenv.parse(fs.readFileSync(envPath))).forEach((key) => (process.env[key] = ''));
	}
}

Object.assign(process.env, {
	ATLAS_URI: 'mongodb://127.0.0.1:1/never-connect',
	JWT_SECRET: 'test-secret',
	ENCRYPTION_KEY: 'ab'.repeat(32),
	HUGGINGFACE_SPACE_URL: 'http://huggingface.test',
	CLOUDINARY_CLOUD_NAME: 'test',
	CLOUDINARY_API_KEY: 'test',
	CLOUDINARY_API_SECRET: 'test',
	// Stops the app from connecting to a database and listening on its port when it's imported
	VERCEL: '1',
});

// Refuses to connect to any MongoDB that isn't on this computer.
const connectToMongo = MongoClient.prototype.connect;
MongoClient.prototype.connect = async function (this: MongoClient) {
	assertLocalMongoHosts(this.options.srvHost ? [this.options.srvHost] : this.options.hosts.map(({ host }) => host));
	return connectToMongo.call(this);
};

// Refuses every other connection that leaves this computer.
const connectSocket = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (this: net.Socket, ...args: unknown[]) {
	const first = (Array.isArray(args[0]) ? args[0][0] : args[0]) as { host?: string } | number | string;
	const host = typeof first === 'object' ? first?.host : typeof args[1] === 'string' ? args[1] : undefined;
	if (host && !isLocalHost(host)) {
		// A moment later, like a real connection failing, so the caller is already listening for the error
		process.nextTick(() => this.destroy(new Error(`Tests can't connect to ${host}`)));
		return this;
	}
	return connectSocket.apply(this, args as never);
} as typeof connectSocket;
