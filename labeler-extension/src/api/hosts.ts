// The API key is sent to whatever host we're given, so hosts are checked
// against an allowlist before anything is sent.

export const DEFAULT_STUDIO_HOST = 'https://studio.edgeimpulse.com';
export const DEFAULT_INGESTION_HOST = 'https://ingestion.edgeimpulse.com';

// Extra origins you deliberately trust, e.g. an internal Studio.
// Full origins only, no wildcards. Ships empty on purpose.
export const TRUSTED_ORIGINS: string[] = [];

export function isLoopback(hostname: string): boolean {
    return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]';
}

/**
 * Throws with a message fit for the UI unless `url` is https on
 * edgeimpulse.com (or a subdomain), loopback while we're on loopback
 * ourselves, or listed in TRUSTED_ORIGINS.
 */
export function assertTrustedHost(url: string, what: string, selfHostname = location.hostname) {
    let u: URL;
    try { u = new URL(url); } catch { throw new Error(`${what} is not a valid URL`); }

    const isEdgeImpulse = u.protocol === 'https:' &&
        (u.hostname === 'edgeimpulse.com' || /\.edgeimpulse\.com$/.test(u.hostname));
    const isLocalDev = isLoopback(u.hostname) && isLoopback(selfHostname);

    if (!isEdgeImpulse && !isLocalDev && !TRUSTED_ORIGINS.includes(u.origin)) {
        throw new Error(`Refusing to send the API key to ${u.origin} (${what})`);
    }
}

/** Origin only: drops any path, query or trailing slash someone typed. */
export function normalizeHost(url: string): string {
    return new URL(url).origin;
}
