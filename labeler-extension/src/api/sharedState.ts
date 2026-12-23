// Extension shared state: one blob + version per key, shared by everyone
// using the extension in the project. Only works with the key Studio hands
// the extension; with a Dashboard key every call fails, so `available`
// goes false and callers fall back (config defaults, masks from boxes).

import type { EdgeImpulseApi } from '../../site/public/assets/studio-api/edge-impulse-api';

export class SharedStateConflictError extends Error {
    constructor(public key: string, public conflictError: string) {
        super(`Someone else saved "${key}" first`);
    }
}

type Index = Record<string, number>;

export class SharedState {
    available = false;
    /** Why it isn't available, for the notice in the UI. */
    reason = '';
    index: Index = {};
    private queues: Record<string, Promise<unknown>> = {};

    constructor(
        private api: EdgeImpulseApi,
        private projectId: number,
        private studioHost: string,
        private apiKey: string,
    ) { }

    /** Loads the index; marks the store unavailable instead of throwing. */
    async init() {
        // Always ask the server: the sharedState URL parameter alone doesn't
        // prove this key may use the store.
        try {
            this.index = await this.loadIndex();
            this.available = true;
        } catch (ex) {
            this.available = false;
            this.reason = errorMessage(ex);
        }
    }

    async loadIndex(): Promise<Index> {
        const { sharedState } = await this.api.projects.getExtensionSharedStateList(this.projectId);
        return Object.fromEntries(sharedState.map(s => [s.key, s.version]));
    }

    has(key: string): boolean {
        return (this.index[key] ?? 0) > 0;
    }

    /** Raw fetch rather than the binding, to get exact bytes and x-version. */
    async read(key: string): Promise<{ version: number; text: string } | null> {
        if (!this.available || !this.has(key)) return null;
        const url = `${this.studioHost}/v1/api/${this.projectId}/extensions/shared-state?key=${encodeURIComponent(key)}`;
        const res = await fetch(url, { headers: { 'x-api-key': this.apiKey } });
        if (!res.ok) throw new Error(`Shared state ${res.status}: ${(await res.text()).slice(0, 200)}`);
        const header = res.headers.get('x-version');
        const version = header !== null ? Number(header) : (this.index[key] ?? 0);
        if (!version) return null;
        this.index[key] = version;
        return { version, text: await res.text() };
    }

    private async writeNow(key: string, text: string, filename: string): Promise<number> {
        const res = await this.api.projects.setExtensionSharedState(this.projectId, {
            currentVersion: this.index[key] ?? 0,
            state: {
                value: new TextEncoder().encode(text).buffer as ArrayBuffer,
                // text/plain, not JSON: the bindings would parse JSON on read.
                options: { filename, contentType: 'text/plain' },
            },
        }, { key });
        // Typed as `object` in the bindings.
        const status = res.status as { type: 'success'; newVersion: number } | { type: 'conflict'; conflictError: string };
        if (status.type === 'conflict') throw new SharedStateConflictError(key, status.conflictError);
        this.index[key] = status.newVersion;
        return status.newVersion;
    }

    /** Writes are queued per key so two saves from this page never conflict with each other. */
    write(key: string, text: string, filename = `${key}.json`): Promise<number> {
        if (!this.available) return Promise.reject(new Error(`Shared state is not available: ${this.reason}`));
        const next = (this.queues[key] ?? Promise.resolve())
            .catch(() => undefined)
            .then(() => this.writeNow(key, text, filename));
        this.queues[key] = next;
        return next;
    }

    /** After a conflict: learn the latest version so an overwrite can go through. */
    async refresh() {
        this.index = await this.loadIndex();
    }
}

export function errorMessage(ex: unknown): string {
    // The bindings reject some errors with a plain string.
    if (typeof ex === 'string') return ex;
    if (ex && typeof ex === 'object' && 'message' in ex) return String((ex as Error).message);
    return String(ex);
}
