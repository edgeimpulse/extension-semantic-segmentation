// Applying a class change to samples that are already labeled.
//
// The new config is saved first with a `pending` record (the previous config
// and the class map), so everyone decodes not-yet-converted samples correctly
// while this runs, and an interrupted run can be resumed from any browser.
// Each sample is read with the previous config, remapped, and saved again
// with the current one (which stamps its fingerprint). When none are left the
// pending record is dropped.

import { Ctx, Sample, getSample, getSampleImage, listAllSamples, saveConfig, statusOf } from './api/studio';
import { SharedStateConflictError, errorMessage } from './api/sharedState';
import { UNLABELED, withoutPending } from './masks/config';
import { replaceValue } from './masks/mask';
import { maskKey } from './masks/rle';
import { isOutdated, loadSampleMask, saveSampleMask } from './labels';

const WORKERS = 3;

export interface MigrationFailure {
    sample: Sample;
    error: string;
}

/** Samples still holding labels from before the pending class change. */
export function samplesToMigrate(ctx: Ctx, samples: Sample[]): Sample[] {
    if (!ctx.cfg.pending) return [];
    return samples.filter(s => isOutdated(ctx.cfg, s) &&
        (statusOf(s) !== 'todo' || (s.boundingBoxes || []).length > 0 || ctx.shared.has(maskKey(s.id))));
}

async function imageSize(ctx: Ctx, s: Sample): Promise<[number, number]> {
    const d = s.imageDimensions;
    if (d?.width && d?.height) return [d.width, d.height];
    const bitmap = await createImageBitmap(await getSampleImage(ctx, s.id));
    const size: [number, number] = [bitmap.width, bitmap.height];
    bitmap.close();
    return size;
}

async function migrateOne(ctx: Ctx, listed: Sample) {
    // Fresh copy: someone else may have converted or relabeled it since the list was loaded.
    const s = await getSample(ctx, listed.id);
    if (!samplesToMigrate(ctx, [s]).length) return;
    const [width, height] = await imageSize(ctx, s);
    const { mask } = await loadSampleMask(ctx, s, width, height);
    // Pixels of classes that were already gone before this change: give them
    // the default class and flag the sample for a look.
    let status = statusOf(s);
    if (replaceValue(mask, UNLABELED, ctx.cfg.defaultClass) && status === 'labeled') status = 'review';
    await saveSampleMask(ctx, s, mask, status);
}

/**
 * Converts every outdated sample. Calls `onProgress` after each one. When all
 * succeed, saves the config without its pending record. Returns the failures.
 */
export async function runMigration(
    ctx: Ctx, onProgress: (done: number, total: number) => void,
): Promise<MigrationFailure[]> {
    // Current versions of the stored masks, so a conflict means someone saved during the run.
    if (ctx.shared.available) await ctx.shared.refresh();
    const todo = samplesToMigrate(ctx, await listAllSamples(ctx));
    const failures: MigrationFailure[] = [];
    let next = 0, done = 0;
    onProgress(0, todo.length);
    const worker = async () => {
        while (next < todo.length) {
            const s = todo[next++];
            try {
                await migrateOne(ctx, s);
            } catch (ex) {
                failures.push({
                    sample: s,
                    error: ex instanceof SharedStateConflictError
                        ? 'Someone else saved this mask during the update. Run it again.'
                        : errorMessage(ex),
                });
            }
            onProgress(++done, todo.length);
        }
    };
    await Promise.all(Array.from({ length: Math.min(WORKERS, todo.length) }, worker));
    if (!failures.length && ctx.cfg.pending) await saveConfig(ctx, withoutPending(ctx.cfg));
    return failures;
}
