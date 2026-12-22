import { ConnectionString } from 'mongodb-connection-string-url';

const LOCAL_HOSTS = ['localhost', '127.0.0.1', '::1', '[::1]'];

export const isLocalHost = (host?: string) => LOCAL_HOSTS.includes((host || '').toLowerCase());

export const assertLocalMongoHosts = (hosts: (string | undefined)[]) => {
	const remote = hosts.find((host) => !isLocalHost(host));
	if (remote || hosts.length === 0) {
		throw new Error(`Tests only run on a MongoDB on this computer, not on ${remote ?? 'an unknown address'}`);
	}
};

// Throws unless every server in the address is on this computer, so an Atlas address is always refused.
export const assertLocalMongoUri = (uri: string) =>
	assertLocalMongoHosts(new ConnectionString(uri).hosts.map((host) => host.replace(/:\d+$/, '')));
