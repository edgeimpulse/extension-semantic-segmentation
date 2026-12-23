// Saving and loading a sample's mask. Used by the editor and the importer.
//
// Save order matters: the run-boxes are the training labels, so they are
// written first; the exact mask (shared state) and the status (metadata)
// follow. If the boxes fail, nothing else is touched.

import { Ctx, Sample, SegStatus, STATUS_KEY, mergeMetadata, metadataTimestamp, setBoxes, statusOf } from './api/studio';
import { SharedStateConflictError, errorMessage } from './api/sharedState';
import { SegConfig, UNLABELED, configFingerprint, remapTable } from './masks/config';
import { decodeBoxes, encodeMask, gridToMask } from './masks/encode';
import { Mask, countValue, createMask } from './masks/mask';
import { maskKey, parseStoredMask, serializeMask } from './masks/rle';

/** Metadata key: configFingerprint of the config a sample was last saved with. */
export const CONFIG_FP_KEY = 'seg_cfg';

export interface SaveResult {
    boxes: number;
    exactMaskSaved: boolean;
    warning?: string;
}

export async function saveSampleMask(
    ctx: Ctx, sample: Sample, mask: Mask, status: SegStatus, opts: { overwriteMask?: boolean } = {},
): Promise<SaveResult> {
    const unlabeled = countValue(mask, UNLABELED);
    if (unlabeled) throw new Error(`${unlabeled.toLocaleString('en-US')} pixels are still unlabeled`);

    const { boxes } = encodeMask(mask, ctx.cfg);
    await setBoxes(ctx, sample.id, boxes);
    sample.boundingBoxes = boxes;

    let exactMaskSaved = false;
    let warning: string | undefined;
    if (ctx.shared.available) {
        const key = maskKey(sample.id);
        if (opts.overwriteMask) await ctx.shared.refresh();
        try {
            await ctx.shared.write(key, serializeMask(sample.id, mask, ctx.cfg), `${key}.json`);
            exactMaskSaved = true;
        } catch (ex) {
            // The boxes are already saved; let the caller decide about the exact copy.
            if (ex instanceof SharedStateConflictError) throw ex;
            warning = `Labels saved, but the exact mask was not: ${errorMessage(ex)}`;
        }
    }

    await mergeMetadata(ctx, sample, {
        [STATUS_KEY]: status,
        seg_grid: `${ctx.cfg.gridCols}x${ctx.cfg.gridRows}`,
        [CONFIG_FP_KEY]: configFingerprint(ctx.cfg),
        seg_saved_at: metadataTimestamp(),
    });
    return { boxes: boxes.length, exactMaskSaved, warning };
}

export interface LoadedMask {
    mask: Mask;
    source: 'exact' | 'boxes' | 'empty';
    notes: string[];
}

/**
 * True while a class change is being applied and this sample still holds
 * labels written with the previous config.
 */
export function isOutdated(cfg: SegConfig, sample: Sample): boolean {
    return !!cfg.pending && sample.metadata?.[CONFIG_FP_KEY] !== configFingerprint(cfg);
}

/**
 * Best available mask for a sample: the exact copy from shared state, else
 * decoded from its run-boxes (grid resolution), else all unlabeled. Samples
 * not yet converted by a pending class change are read with the previous
 * config and remapped onto the current classes.
 */
export async function loadSampleMask(ctx: Ctx, sample: Sample, width: number, height: number): Promise<LoadedMask> {
    const outdated = isOutdated(ctx.cfg, sample);
    const loaded = await loadWith(ctx, outdated ? ctx.cfg.pending!.from : ctx.cfg, sample, width, height);
    if (outdated && loaded.source !== 'empty') {
        const t = remapTable(ctx.cfg.pending!.map);
        const d = loaded.mask.data;
        for (let i = 0; i < d.length; i++) d[i] = t[d[i]];
        loaded.notes.push('Labeled with the previous class settings and converted to the current classes. Save to store it that way.');
    }
    return loaded;
}

async function loadWith(ctx: Ctx, cfg: SegConfig, sample: Sample, width: number, height: number): Promise<LoadedMask> {
    const notes: string[] = [];
    if (ctx.shared.available && ctx.shared.has(maskKey(sample.id))) {
        try {
            const stored = await ctx.shared.read(maskKey(sample.id));
            if (stored) {
                const mask = parseStoredMask(stored.text, cfg);
                if (mask.width === width && mask.height === height) {
                    const lost = countValue(mask, UNLABELED);
                    if (lost) notes.push(`${lost.toLocaleString('en-US')} pixels belonged to classes that no longer exist.`);
                    return { mask, source: 'exact', notes };
                }
                notes.push(`Stored mask is ${mask.width}x${mask.height} but the image is ${width}x${height}; using the boxes.`);
            }
        } catch (ex) {
            notes.push(`Stored mask could not be read (${errorMessage(ex)}); using the boxes.`);
        }
    }

    const boxes = sample.boundingBoxes || [];
    if (statusOf(sample) !== 'todo' || boxes.length) {
        const { grid, unknownLabels } = decodeBoxes(boxes, cfg, width, height);
        if (unknownLabels.length) {
            notes.push(`Boxes with labels that are not classes were ignored: ${unknownLabels.join(', ')}.`);
        }
        if (statusOf(sample) === 'todo') {
            notes.push('This sample has boxes but was not labeled with this extension. Check them before saving.');
        }
        return { mask: gridToMask(grid, width, height), source: 'boxes', notes };
    }
    return { mask: createMask(width, height), source: 'empty', notes };
}
