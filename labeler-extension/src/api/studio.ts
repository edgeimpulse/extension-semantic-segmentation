// Everything the pages need from Studio, on top of the API bindings.

import type * as ei from '../../site/public/assets/studio-api/edge-impulse-api';
import { SegConfig, CONFIG_KEY, DEFAULT_CONFIG, parseConfig } from '../masks/config';
import { Box } from '../masks/encode';
import { SharedState, SharedStateConflictError, errorMessage } from './sharedState';

export type Sample = ei.Sample;

export type SegStatus = 'todo' | 'labeled' | 'review';
export const STATUS_KEY = 'seg_status';

export function statusOf(s: Sample): SegStatus {
    const v = s.metadata?.[STATUS_KEY];
    return v === 'labeled' || v === 'review' ? v : 'todo';
}

export interface Ctx {
    api: ei.EdgeImpulseApi;
    projectId: number;
    projectName: string;
    labelingMethod: string;
    studioHost: string;
    ingestionHost: string;
    /** Held in memory only: never stored, logged or put in a URL. */
    apiKey: string;
    embedded: boolean;
    shared: SharedState;
    cfg: SegConfig;
    /** Save counter of `cfg` (see saveConfig); 0 for the defaults. */
    cfgRev: number;
    /** Set when the stored config was unreadable and defaults are in use. */
    cfgError?: string;
    /** 'samples-changed', 'config-changed', 'open-sample' (detail: sample id), 'open-classes'. */
    events: EventTarget;
}

export function emit(ctx: Ctx, type: 'samples-changed' | 'config-changed' | 'open-sample' | 'open-classes', detail?: unknown) {
    ctx.events.dispatchEvent(new CustomEvent(type, { detail }));
}

/** All image samples in training + testing, newest first, paged 500 at a time. */
export async function listAllSamples(ctx: Ctx): Promise<Sample[]> {
    const out: Sample[] = [];
    const limit = 500;
    for (let offset = 0; ; offset += limit) {
        const res = await ctx.api.rawData.listSamples(ctx.projectId, {
            category: 'all', limit, offset, excludeSensors: true, dataType: 'image',
        });
        out.push(...res.samples.filter(s => s.category === 'training' || s.category === 'testing'));
        if (res.samples.length < limit || offset + limit >= res.totalCount) break;
    }
    return out;
}

/** Box label -> number of samples using it. */
export function labelUsage(samples: Sample[]): Map<string, number> {
    const used = new Map<string, number>();
    for (const s of samples) {
        for (const name of new Set((s.boundingBoxes || []).map(b => b.label))) used.set(name, (used.get(name) || 0) + 1);
    }
    return used;
}

export async function getSample(ctx: Ctx, sampleId: number): Promise<Sample> {
    return (await ctx.api.rawData.getSample(ctx.projectId, sampleId, {})).sample;
}

export async function getSampleImage(ctx: Ctx, sampleId: number): Promise<Blob> {
    const buf = await ctx.api.rawData.getSampleAsImage(ctx.projectId, sampleId, {});
    return new Blob([buf]);
}

export async function setBoxes(ctx: Ctx, sampleId: number, boxes: Box[]) {
    await ctx.api.rawData.setSampleBoundingBoxes(ctx.projectId, sampleId, { boundingBoxes: boxes });
}

/**
 * A timestamp for metadata. Not ISO 8601 on purpose: the bindings turn any
 * ISO-looking string in a response into a Date, and Studio rejects metadata
 * values that look like dates ("is not of type string").
 */
export function metadataTimestamp(d = new Date()): string {
    return d.toISOString().replace('T', ' ');
}

/**
 * Metadata as Studio accepts it: every value a plain string. Values read back
 * through the bindings can be Dates (see metadataTimestamp) or other non-strings.
 */
export function toMetadata(map: Record<string, unknown>): Record<string, string> {
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(map)) {
        if (v === null || v === undefined) continue;
        if (v instanceof Date) out[k] = isNaN(v.getTime()) ? '' : metadataTimestamp(v);
        else if (typeof v === 'string') out[k] = ISO_DATE.test(v) ? v.replace('T', ' ') : v;
        else out[k] = typeof v === 'object' ? JSON.stringify(v) : String(v);
    }
    return out;
}

/** The pattern the bindings convert to Date (convertISODateStringsOnObj). */
const ISO_DATE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/;

/** setSampleMetadata replaces the whole map, so merge into what's there. */
export async function mergeMetadata(ctx: Ctx, sample: Sample, patch: Record<string, string>) {
    const metadata = toMetadata({ ...(sample.metadata || {}), ...patch });
    await ctx.api.rawData.setSampleMetadata(ctx.projectId, sample.id, { metadata });
    sample.metadata = metadata;
}

// The class settings are kept in two places. Project metadata works with any
// key (including a Dashboard key in standalone mode) and is the main copy;
// shared state gets a second copy when it's available. Each save bumps `rev`
// inside the stored JSON, so readers take the newest copy and a save that
// started from an older one is refused.

export class ConfigConflictError extends Error {
    constructor() { super('Someone else changed the classes since this page loaded'); }
}

interface StoredConfig { cfg: SegConfig; rev: number }

function parseStored(raw: unknown): StoredConfig {
    const doc = typeof raw === 'string' ? JSON.parse(raw) : raw;
    const rev = doc && typeof doc === 'object' ? (doc as { rev?: unknown }).rev : undefined;
    return { cfg: parseConfig(doc), rev: typeof rev === 'number' && Number.isInteger(rev) && rev >= 0 ? rev : 0 };
}

async function projectMetadata(api: ei.EdgeImpulseApi, projectId: number): Promise<Record<string, unknown>> {
    const info = await api.projects.getProjectInfo(projectId, {});
    const m = info.project.metadata;
    return m && typeof m === 'object' && !Array.isArray(m) ? { ...(m as Record<string, unknown>) } : {};
}

/**
 * The newest saved config, or the defaults (with the reason when a saved copy
 * exists but can't be read).
 */
export async function loadConfig(
    api: ei.EdgeImpulseApi, projectId: number, shared: SharedState,
): Promise<{ cfg: SegConfig; rev: number; error?: string }> {
    const found: StoredConfig[] = [];
    const errors: string[] = [];
    try {
        const raw = (await projectMetadata(api, projectId))[CONFIG_KEY];
        if (raw !== undefined && raw !== null && raw !== '') found.push(parseStored(raw));
    } catch (ex) {
        errors.push(`project metadata: ${errorMessage(ex)}`);
    }
    if (shared.available && shared.has(CONFIG_KEY)) {
        try {
            const stored = await shared.read(CONFIG_KEY);
            if (stored) found.push(parseStored(stored.text));
        } catch (ex) {
            errors.push(`shared state: ${errorMessage(ex)}`);
        }
    }
    // Project metadata first, so it wins a tie.
    const best = found.reduce<StoredConfig | null>((a, b) => !a || b.rev > a.rev ? b : a, null);
    if (best) return { ...best, error: undefined };
    return { cfg: DEFAULT_CONFIG, rev: 0, error: errors.length ? errors.join('; ') : undefined };
}

export async function saveConfig(ctx: Ctx, cfg: SegConfig) {
    const latest = await loadConfig(ctx.api, ctx.projectId, ctx.shared);
    if (latest.rev !== ctx.cfgRev) throw new ConfigConflictError();
    const rev = ctx.cfgRev + 1;
    const text = JSON.stringify({ ...parseConfig(cfg), rev });

    const errors: string[] = [];
    let saved = false;
    if (ctx.shared.available) {
        try {
            await ctx.shared.write(CONFIG_KEY, text, 'seg_config.json');
            saved = true;
        } catch (ex) {
            if (ex instanceof SharedStateConflictError) throw new ConfigConflictError();
            errors.push(`shared state: ${errorMessage(ex)}`);
        }
    }
    try {
        // updateProject replaces the whole metadata object: keep everyone else's keys.
        const metadata = await projectMetadata(ctx.api, ctx.projectId);
        metadata[CONFIG_KEY] = text;
        await ctx.api.projects.updateProject(ctx.projectId, { metadata });
        saved = true;
    } catch (ex) {
        errors.push(`project metadata: ${errorMessage(ex)}`);
    }
    if (!saved) throw new Error(errors.join('; '));
    ctx.cfg = cfg;
    ctx.cfgRev = rev;
}
