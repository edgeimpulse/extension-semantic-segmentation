// Bringing samples that were added outside this extension to the configured
// image size. Studio can't replace a sample's image, so each one is replaced
// by a new sample: the image is cropped and resized exactly like an upload,
// the mask follows it through the same crop, metadata is copied, and only
// once the copy is fully saved is the original deleted.

import { Ctx, Sample, getSample, getSampleImage, statusOf, toMetadata } from './api/studio';
import { uploadImage, withRetry } from './api/ingestion';
import { errorMessage } from './api/sharedState';
import { NAME_RE, UNLABELED } from './masks/config';
import { decodeBoxes } from './masks/encode';
import { cropResizeNearest, replaceValue } from './masks/mask';
import { maskKey } from './masks/rle';
import { normalizeImage } from './images/normalize';
import { loadSampleMask, saveSampleMask } from './labels';

/** True when Studio reports a size and it isn't the configured one. */
export function isWrongSize(ctx: Ctx, s: Sample): boolean {
    const d = s.imageDimensions;
    return !!d?.width && !!d?.height && (d.width !== ctx.cfg.imageWidth || d.height !== ctx.cfg.imageHeight);
}

function hasLabels(ctx: Ctx, s: Sample): boolean {
    return statusOf(s) !== 'todo' || (s.boundingBoxes || []).length > 0 || ctx.shared.has(maskKey(s.id));
}

export interface ResizeResult {
    newId: number;
    /** Set when the copy was made but the original could not be deleted. */
    warning?: string;
}

/** Replaces sample `id` with a copy at the configured size. Returns the new sample id. */
export async function resizeSample(ctx: Ctx, id: number): Promise<ResizeResult> {
    const { imageWidth: outW, imageHeight: outH, defaultClass } = ctx.cfg;
    const s = await getSample(ctx, id);
    if (ctx.cfg.pending && hasLabels(ctx, s)) throw new Error('Finish updating the labels on the Classes tab first');
    // Boxes whose label isn't a class would be lost in the copy.
    const { unknownLabels } = decodeBoxes(s.boundingBoxes || [], ctx.cfg, 1, 1);
    if (unknownLabels.length) {
        const fix = unknownLabels.every(l => NAME_RE.test(l)) ? 'Add them on the Classes tab first' : 'Rename them in Studio or add them on the Classes tab first';
        throw new Error(`Its boxes use labels that are not classes (${unknownLabels.join(', ')}). ${fix}`);
    }

    const img = await normalizeImage(await getSampleImage(ctx, id), outW, outH);
    let mask = null;
    let status = statusOf(s);
    if (hasLabels(ctx, s)) {
        const loaded = await loadSampleMask(ctx, s, img.sourceWidth, img.sourceHeight);
        mask = cropResizeNearest(loaded.mask, img.crop, outW, outH);
        // Pixels nobody labeled (or of deleted classes): the default class, flagged for a look.
        if (replaceValue(mask, UNLABELED, defaultClass) && status === 'labeled') status = 'review';
    }

    const metadata = toMetadata({
        ...(s.metadata || {}),
        resized_from: String(s.id),
        original_size: `${img.sourceWidth}x${img.sourceHeight}`,
    });
    const name = (s.filename || `sample-${s.id}`).split('.')[0] + '.jpg';
    const newId = await uploadImage(ctx, img.blob, name, { category: s.category === 'testing' ? 'testing' : 'training', metadata, disallowDuplicates: false });
    const copy = { id: newId, boundingBoxes: [], metadata: { ...metadata } } as unknown as Sample;
    if (mask) await withRetry(() => saveSampleMask(ctx, copy, mask!, status));
    if (s.isDisabled) await withRetry(() => ctx.api.rawData.disableSample(ctx.projectId, newId));

    try {
        await ctx.api.rawData.deleteSample(ctx.projectId, id);
    } catch (ex) {
        return { newId, warning: `Copy saved as sample ${newId}, but the original could not be deleted: ${errorMessage(ex)}` };
    }
    if (ctx.shared.available && ctx.shared.has(maskKey(id))) {
        // Best effort: an orphaned mask key is harmless.
        try { await ctx.api.projects.deleteExtensionSharedState(ctx.projectId, { key: maskKey(id) }); delete ctx.shared.index[maskKey(id)]; } catch { /* ignore */ }
    }
    return { newId };
}
