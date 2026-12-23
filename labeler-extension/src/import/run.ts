// Mask import from a zip, in two passes:
//
//   analyse  read every mask, learn its source labels (for the mapping
//            table), and keep it already cropped to the target image size;
//   run      per pair: normalise and upload the image, apply the mapping,
//            save the labels exactly like the editor does.

import JSZip from 'jszip';
import { Ctx, SegStatus, Sample } from '../api/studio';
import { UploadCategory, uploadImage, withRetry } from '../api/ingestion';
import { errorMessage } from '../api/sharedState';
import { centerCrop, decodeMaskPixels, normalizeImage } from '../images/normalize';
import { cropResizeNearest } from '../masks/mask';
import { saveSampleMask } from '../labels';
import { CocoImage, cocoRasterizer, parseCoco } from '../masks/import/coco';
import { parseLabelmap } from '../masks/import/cvat';
import { ImportPlan, basename, parseClassesTxt, planImport, stemOf } from '../masks/import/plan';
import { SourceMask, SourceRegistry, applyMapping, rgbaToSourceMask } from '../masks/import/sources';

export interface AnalysedItem {
    stem: string;
    imagePath: string;
    /** Size of the mask before cropping: the image must match it. */
    sourceWidth: number;
    sourceHeight: number;
    /** Cropped + resized to the target image size. */
    mask: SourceMask;
}

export interface Analysis {
    zip: JSZip;
    plan: ImportPlan;
    reg: SourceRegistry;
    items: AnalysedItem[];
    problems: string[];
}

const MIME: Record<string, string> = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', bmp: 'image/bmp' };

async function fileBlob(zip: JSZip, path: string): Promise<Blob> {
    const ext = path.split('.').pop()!.toLowerCase();
    return new Blob([await zip.file(path)!.async('arraybuffer')], { type: MIME[ext] || 'application/octet-stream' });
}

export async function analyseZip(
    ctx: Ctx, file: Blob, onProgress: (done: number, total: number) => void,
): Promise<Analysis> {
    const zip = await JSZip.loadAsync(file);
    const plan = planImport(Object.keys(zip.files).filter(p => !zip.files[p].dir));
    const reg = new SourceRegistry();
    const problems = [...plan.problems];
    const items: AnalysedItem[] = [];
    const { imageWidth: outW, imageHeight: outH } = ctx.cfg;

    const keep = (pair: { stem: string; imagePath: string }, src: SourceMask) => {
        const crop = centerCrop(src.width, src.height, outW, outH);
        items.push({
            stem: pair.stem, imagePath: pair.imagePath, sourceWidth: src.width, sourceHeight: src.height,
            mask: cropResizeNearest(src, crop, outW, outH),
        });
    };

    if (plan.format === 'coco') {
        const ds = parseCoco(JSON.parse(await zip.file(plan.metaPath!)!.async('string')));
        const raster = cocoRasterizer(ds, reg);
        const byStem = new Map<string, CocoImage>();
        for (const im of ds.images) byStem.set(stemOf(im.file_name), im);
        let done = 0;
        for (const pair of plan.pairs) {
            const im = byStem.get(pair.stem);
            if (!im) problems.push(`Image ${pair.imagePath} is not in the COCO file (skipped)`);
            else keep(pair, raster(im));
            onProgress(++done, plan.pairs.length);
        }
        const inZip = new Set(plan.pairs.map(p => p.stem));
        for (const im of ds.images) {
            if (!inZip.has(stemOf(im.file_name))) problems.push(`COCO image ${basename(im.file_name)} is not in the zip (skipped)`);
        }
    } else {
        let opts: Parameters<typeof rgbaToSourceMask>[4] = {};
        if (plan.format === 'cvat') opts = { palette: parseLabelmap(await zip.file(plan.metaPath!)!.async('string')) };
        else if (plan.metaPath) opts = { names: parseClassesTxt(await zip.file(plan.metaPath)!.async('string')) };
        let done = 0;
        for (const pair of plan.pairs) {
            try {
                const px = await decodeMaskPixels(await fileBlob(zip, pair.maskPath!));
                const src = rgbaToSourceMask(px.rgba, px.width, px.height, reg, opts);
                reg.count(src);
                keep(pair, src);
            } catch (ex) {
                problems.push(`${pair.maskPath}: ${errorMessage(ex)}`);
            }
            onProgress(++done, plan.pairs.length);
        }
    }
    return { zip, plan, reg, items, problems };
}

export interface RunOptions {
    category: UploadCategory;
    status: SegStatus;
    session: string;
    disallowDuplicates: boolean;
}

export interface ItemResult {
    stem: string;
    ok: boolean;
    message: string;
}

export async function runImport(
    ctx: Ctx, a: Analysis, mapping: number[], opts: RunOptions,
    onItem: (r: ItemResult, done: number, total: number) => void,
): Promise<void> {
    const { imageWidth: outW, imageHeight: outH } = ctx.cfg;
    let done = 0;
    for (const item of a.items) {
        let r: ItemResult;
        try {
            const img = await normalizeImage(await fileBlob(a.zip, item.imagePath), outW, outH);
            if (img.sourceWidth !== item.sourceWidth || img.sourceHeight !== item.sourceHeight) {
                const swapped = img.sourceWidth === item.sourceHeight && img.sourceHeight === item.sourceWidth;
                throw new Error(swapped
                    ? `Mask is ${item.sourceWidth}x${item.sourceHeight} but the image is ${img.sourceWidth}x${img.sourceHeight} after EXIF rotation. Re-export the images without rotation, or label rotated copies.`
                    : `Mask is ${item.sourceWidth}x${item.sourceHeight} but the image is ${img.sourceWidth}x${img.sourceHeight}`);
            }
            const mask = applyMapping(item.mask, mapping);
            const name = basename(item.imagePath).replace(/\.[^.]+$/, '') + '.jpg';
            const sampleId = await uploadImage(ctx, img.blob, name, {
                category: opts.category,
                disallowDuplicates: opts.disallowDuplicates,
                metadata: { source: 'import', session: opts.session, import_format: a.plan.format, original_name: basename(item.imagePath) },
            });
            // A minimal sample record: saveSampleMask merges into its metadata.
            const sample = {
                id: sampleId, boundingBoxes: [],
                metadata: { source: 'import', session: opts.session, import_format: a.plan.format, original_name: basename(item.imagePath) },
            } as unknown as Sample;
            const res = await withRetry(() => saveSampleMask(ctx, sample, mask, opts.status));
            r = { stem: item.stem, ok: true, message: `Sample ${sampleId}, ${res.boxes} boxes${res.warning ? ` (${res.warning})` : ''}` };
        } catch (ex) {
            r = { stem: item.stem, ok: false, message: errorMessage(ex) };
        }
        onItem(r, ++done, a.items.length);
    }
}
