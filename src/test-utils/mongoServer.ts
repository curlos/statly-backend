import { MongoMemoryReplSet } from 'mongodb-memory-server';

// Starts a real but temporary MongoDB. It's a one-node replica set since some code uses transactions.
export const startMongoServer = () =>
	MongoMemoryReplSet.create({ replSet: { count: 1 }, binary: { version: '8.2.6' } });
