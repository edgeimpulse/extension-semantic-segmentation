// Imported masks are first decoded into "source labels" (whatever the other
// tool called them: a CVAT label, a COCO category, a grey value, a colour),
// then mapped onto the project's classes by the user.

import { SegConfig, hexToRgb } from '../config';

export interface SourceLabel {
    key: string;
    name: string;
    /** Colour from the source, if it had one. */
    rgb?: [number, number, number];
    /** Grey value of an index mask, if it was one. */
    value?: number;
    /** Pixels seen across the whole import, for the mapping table. */
    pixels: number;
}

/** Same layout as Mask, but values are SourceRegistry indices. */
export interface SourceMask {
    width: number;
    height: number;
    data: Uint8Array;
}

const BACKGROUND_NAMES = new Set(['background', '_background_', '(background)', 'bg', 'unlabeled', 'void']);

export class SourceRegistry {
    labels: SourceLabel[] = [];
    private byKey = new Map<string, number>();

    get(key: string, init: () => Omit<SourceLabel, 'key' | 'pixels'>): number {
        let i = this.byKey.get(key);
        if (i === undefined) {
            if (this.labels.length >= 254) throw new Error('More than 254 distinct labels or colours in the import');
            i = this.labels.length;
            this.labels.push({ key, pixels: 0, ...init() });
            this.byKey.set(key, i);
        }
        return i;
    }

    count(mask: SourceMask) {
        for (let i = 0; i < mask.data.length; i++) this.labels[mask.data[i]].pixels++;
    }
}

/**
 * Best guess of the project class for each source label: same name, then same
 * colour, then a background name -> default class, then grey value N -> class
 * N. Everything else falls back to the default class; the user reviews the
 * table before importing.
 */
export function suggestMapping(labels: SourceLabel[], cfg: SegConfig): number[] {
    const colours = cfg.classes.map(c => hexToRgb(c.color));
    return labels.map(l => {
        const lower = l.name.trim().toLowerCase();
        const exact = cfg.classes.findIndex(c => c.name === l.name.trim());
        const byName = exact >= 0 ? exact : cfg.classes.findIndex(c => c.name.toLowerCase() === lower);
        if (byName >= 0) return byName;
        if (l.rgb) {
            const byColour = colours.findIndex(c => c[0] === l.rgb![0] && c[1] === l.rgb![1] && c[2] === l.rgb![2]);
            if (byColour >= 0) return byColour;
        }
        if (BACKGROUND_NAMES.has(lower)) return cfg.defaultClass;
        if (l.value !== undefined && l.value < cfg.classes.length) return l.value;
        return cfg.defaultClass;
    });
}

export function rgbHex(rgb: [number, number, number]): string {
    return '#' + rgb.map(v => v.toString(16).padStart(2, '0')).join('');
}

/**
 * Decodes an RGBA mask image. Greyscale images (R = G = B everywhere) are
 * index masks: the grey value is the label, named from `names[value]` if
 * given. Anything else is a colour mask: each colour is a label, named from
 * `palette` (e.g. CVAT's labelmap.txt) when it's listed there.
 */
export function rgbaToSourceMask(
    rgba: Uint8ClampedArray | Uint8Array, width: number, height: number, reg: SourceRegistry,
    opts: { names?: string[]; palette?: { name: string; rgb: [number, number, number] }[] } = {},
): SourceMask {
    const n = width * height;
    if (rgba.length < n * 4) throw new Error('Mask pixel buffer is too short');
    let grey = !opts.palette;
    if (grey) {
        for (let i = 0; i < n; i++) {
            const p = i * 4;
            if (rgba[p] !== rgba[p + 1] || rgba[p] !== rgba[p + 2]) { grey = false; break; }
        }
    }

    const mask: SourceMask = { width, height, data: new Uint8Array(n) };
    // Cache per packed colour: masks have few distinct values.
    const cache = new Map<number, number>();
    for (let i = 0; i < n; i++) {
        const p = i * 4;
        const r = rgba[p], g = rgba[p + 1], b = rgba[p + 2];
        const packed = (r << 16) | (g << 8) | b;
        let idx = cache.get(packed);
        if (idx === undefined) {
            if (grey) {
                const name = opts.names?.[r]?.trim();
                idx = reg.get(`v:${r}`, () => ({ name: name || `value ${r}`, value: r }));
            } else {
                const rgb: [number, number, number] = [r, g, b];
                const hit = opts.palette?.find(e => e.rgb[0] === r && e.rgb[1] === g && e.rgb[2] === b);
                idx = reg.get(`c:${packed}`, () => ({ name: hit ? hit.name : rgbHex(rgb), rgb }));
            }
            cache.set(packed, idx);
        }
        mask.data[i] = idx;
    }
    return mask;
}

/** Applies the user's mapping: source label index -> project class id. */
export function applyMapping(src: SourceMask, mapping: number[]): { width: number; height: number; data: Uint8Array } {
    const lut = new Uint8Array(256);
    mapping.forEach((k, i) => { lut[i] = k; });
    const data = new Uint8Array(src.data.length);
    for (let i = 0; i < data.length; i++) data[i] = lut[src.data[i]];
    return { width: src.width, height: src.height, data };
}
