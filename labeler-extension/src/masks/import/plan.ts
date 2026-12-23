// Works out what's in an import zip from its file list alone: which format,
// and which image goes with which mask. Pure, so it's unit-tested.

import { isCvatClassMask } from './cvat';

export type ImportFormat = 'cvat' | 'coco' | 'png';

export interface ImportPair {
    stem: string;
    imagePath: string;
    /** PNG / CVAT: the mask file. COCO: unset (masks come from the JSON). */
    maskPath?: string;
}

export interface ImportPlan {
    format: ImportFormat;
    pairs: ImportPair[];
    /** labelmap.txt (CVAT), classes.txt (PNG), or the COCO JSON. */
    metaPath?: string;
    problems: string[];
}

const IMAGE_RE = /\.(jpe?g|png|webp|bmp)$/i;
const MASK_DIR_RE = /(^|\/)(masks?|labels|SegmentationClass)\//i;

function isJunk(path: string): boolean {
    return path.endsWith('/') || /(^|\/)(__MACOSX|\.[^/]*)(\/|$)/.test(path);
}

export function basename(path: string): string {
    return path.slice(path.lastIndexOf('/') + 1);
}

/** File name without directory or extension; the key images and masks are paired on. */
export function stemOf(path: string): string {
    const b = basename(path);
    const dot = b.lastIndexOf('.');
    return (dot > 0 ? b.slice(0, dot) : b);
}

export function planImport(allPaths: string[]): ImportPlan {
    const paths = allPaths.filter(p => !isJunk(p));
    const problems: string[] = [];
    const labelmap = paths.find(p => basename(p).toLowerCase() === 'labelmap.txt');
    const jsons = paths.filter(p => /\.json$/i.test(p));

    let format: ImportFormat;
    let metaPath: string | undefined;
    let maskPaths: string[];
    let imagePaths: string[];

    if (labelmap) {
        format = 'cvat';
        metaPath = labelmap;
        maskPaths = paths.filter(isCvatClassMask);
        imagePaths = paths.filter(p => IMAGE_RE.test(p) && !/(^|\/)Segmentation(Class|Object)\//i.test(p));
    } else if (jsons.length) {
        format = 'coco';
        // CVAT puts it at annotations/instances_default.json; take the first otherwise.
        metaPath = jsons.find(p => /instances/i.test(basename(p))) || jsons[0];
        if (jsons.length > 1) problems.push(`Several JSON files found, using ${metaPath}`);
        maskPaths = [];
        imagePaths = paths.filter(p => IMAGE_RE.test(p));
    } else {
        format = 'png';
        metaPath = paths.find(p => basename(p).toLowerCase() === 'classes.txt');
        maskPaths = paths.filter(p => /\.png$/i.test(p) && MASK_DIR_RE.test(p));
        imagePaths = paths.filter(p => IMAGE_RE.test(p) && !MASK_DIR_RE.test(p));
        if (!maskPaths.length) problems.push('No masks found: put them in a folder called masks/');
    }

    const images = new Map<string, string>();
    for (const p of imagePaths) {
        const s = stemOf(p);
        if (images.has(s)) problems.push(`Two images named ${s}: ${images.get(s)} and ${p}`);
        else images.set(s, p);
    }

    const pairs: ImportPair[] = [];
    if (format === 'coco') {
        // Paired with the JSON's file_name later, once it has been read.
        for (const [stem, imagePath] of images) pairs.push({ stem, imagePath });
    } else {
        const seen = new Set<string>();
        for (const m of maskPaths) {
            const s = stemOf(m);
            if (seen.has(s)) { problems.push(`Two masks named ${s}`); continue; }
            seen.add(s);
            const img = images.get(s);
            if (!img) { problems.push(`Mask ${m} has no matching image`); continue; }
            pairs.push({ stem: s, imagePath: img, maskPath: m });
        }
        for (const [s, p] of images) if (!seen.has(s)) problems.push(`Image ${p} has no mask (skipped)`);
    }
    pairs.sort((a, b) => a.stem.localeCompare(b.stem));
    return { format, pairs, metaPath, problems };
}

/** classes.txt for PNG index masks: line N names grey value N. */
export function parseClassesTxt(text: string): string[] {
    const lines = text.split(/\r?\n/).map(s => s.trim());
    while (lines.length && !lines[lines.length - 1]) lines.pop();
    return lines;
}
