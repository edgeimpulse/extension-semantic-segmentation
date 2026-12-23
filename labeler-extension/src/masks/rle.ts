// Exact full-resolution copy of a mask, kept in shared state so reopening a
// sample restores every pixel (the run-boxes are only grid resolution).
// Stored as JSON (text/plain) under maskKey(sampleId).

import { SegConfig, UNLABELED } from './config';
import { Mask } from './mask';

export function maskKey(sampleId: number): string {
    return `mask_${sampleId}`;
}

/** Row-major run-length encoding: [value, count, value, count, ...]. */
export function encodeRle(data: Uint8Array): number[] {
    const out: number[] = [];
    let i = 0;
    while (i < data.length) {
        const v = data[i];
        let j = i + 1;
        while (j < data.length && data[j] === v) j++;
        out.push(v, j - i);
        i = j;
    }
    return out;
}

export function decodeRle(rle: number[], length: number): Uint8Array {
    if (rle.length % 2) throw new Error('RLE has an odd number of entries');
    const out = new Uint8Array(length);
    let p = 0;
    for (let i = 0; i < rle.length; i += 2) {
        const v = rle[i], n = rle[i + 1];
        if (!Number.isInteger(v) || v < 0 || v > 255 || !Number.isInteger(n) || n < 1 || p + n > length) {
            throw new Error('RLE is corrupt');
        }
        out.fill(v, p, p + n);
        p += n;
    }
    if (p !== length) throw new Error('RLE length does not match the mask size');
    return out;
}

export interface StoredMask {
    v: 1;
    sampleId: number;
    width: number;
    height: number;
    /** Class names in id order when saved, so a reordered config still decodes. */
    classes: string[];
    rle: number[];
    savedAt: string;
}

export function serializeMask(sampleId: number, mask: Mask, cfg: SegConfig): string {
    const doc: StoredMask = {
        v: 1,
        sampleId,
        width: mask.width,
        height: mask.height,
        classes: cfg.classes.map(c => c.name),
        rle: encodeRle(mask.data),
        savedAt: new Date().toISOString(),
    };
    return JSON.stringify(doc);
}

/**
 * Parses a stored mask (untrusted: anyone using the extension wrote it) and
 * remaps class ids onto the current config. Classes that no longer exist
 * become UNLABELED so the labeler has to look at them again.
 */
export function parseStoredMask(text: string, cfg: SegConfig): Mask {
    const doc = JSON.parse(text) as Partial<StoredMask>;
    if (!doc || doc.v !== 1) throw new Error('Unsupported stored mask version');
    const { width, height } = doc;
    if (!Number.isInteger(width) || !Number.isInteger(height) || width! < 1 || height! < 1 || width! * height! > 4096 * 4096) {
        throw new Error('Stored mask has an invalid size');
    }
    if (!Array.isArray(doc.rle) || !Array.isArray(doc.classes)) throw new Error('Stored mask is incomplete');
    const data = decodeRle(doc.rle, width! * height!);

    const remap = new Uint8Array(256).fill(UNLABELED);
    doc.classes.forEach((name, i) => {
        const k = cfg.classes.findIndex(c => c.name === name);
        if (k >= 0 && i < 255) remap[i] = k;
    });
    for (let i = 0; i < data.length; i++) data[i] = remap[data[i]];
    return { width: width!, height: height!, data };
}
