// COCO 1.0 instance annotations (CVAT "COCO 1.0", Label Studio, Roboflow …):
// polygons and RLE (both the uncompressed `counts: number[]` form and the
// compressed string form) are rasterised into a SourceMask per image.

import { fillPolygons } from '../mask';
import { SourceMask, SourceRegistry } from './sources';

export interface CocoImage { id: number; file_name: string; width: number; height: number }
export interface CocoCategory { id: number; name: string }
export interface CocoAnnotation {
    image_id: number;
    category_id: number;
    segmentation: number[][] | { counts: number[] | string; size: [number, number] };
    area?: number;
    bbox?: [number, number, number, number];
}
export interface CocoDataset {
    images: CocoImage[];
    categories: CocoCategory[];
    annotations: CocoAnnotation[];
}

export function isCocoJson(raw: unknown): boolean {
    const o = raw as Record<string, unknown> | null;
    return !!o && Array.isArray(o.images) && Array.isArray(o.annotations) && Array.isArray(o.categories);
}

/** Validates the parts we use; throws with a message fit for the UI. */
export function parseCoco(raw: unknown): CocoDataset {
    if (!isCocoJson(raw)) throw new Error('Not a COCO file: needs images, annotations and categories');
    const o = raw as Record<string, unknown[]>;
    const images = o.images.map((im, i) => {
        const x = im as Record<string, unknown>;
        if (!Number.isFinite(x.id) || typeof x.file_name !== 'string' ||
            !Number.isInteger(x.width) || !Number.isInteger(x.height)) {
            throw new Error(`COCO images[${i}] needs id, file_name, width and height`);
        }
        return { id: x.id as number, file_name: x.file_name, width: x.width as number, height: x.height as number };
    });
    const categories = o.categories.map((c, i) => {
        const x = c as Record<string, unknown>;
        if (!Number.isFinite(x.id) || typeof x.name !== 'string') throw new Error(`COCO categories[${i}] needs id and name`);
        return { id: x.id as number, name: x.name };
    });
    const annotations = (o.annotations as CocoAnnotation[]).filter(a => a && a.segmentation);
    return { images, categories, annotations };
}

/** pycocotools rleFrString: COCO's compressed RLE string -> run lengths. */
export function decodeCocoRleString(s: string): number[] {
    const counts: number[] = [];
    let p = 0;
    while (p < s.length) {
        let x = 0, k = 0, more = 1;
        while (more) {
            if (p >= s.length) throw new Error('COCO RLE string is truncated');
            const c = s.charCodeAt(p) - 48;
            x |= (c & 0x1f) << (5 * k);
            more = c & 0x20;
            p++; k++;
            if (!more && (c & 0x10)) x |= -1 << (5 * k);
        }
        if (counts.length > 2) x += counts[counts.length - 2];
        counts.push(x);
    }
    return counts;
}

/** Paints a COCO RLE (column-major, starting with a run of zeros) into `out`. */
export function paintCocoRle(
    out: SourceMask, counts: number[] | string, size: [number, number], value: number,
) {
    const [h, w] = size;
    if (h !== out.height || w !== out.width) throw new Error(`RLE size ${w}x${h} does not match image ${out.width}x${out.height}`);
    const runs = typeof counts === 'string' ? decodeCocoRleString(counts) : counts;
    let p = 0;
    for (let i = 0; i < runs.length; i++) {
        const n = runs[i];
        if (!Number.isInteger(n) || n < 0) throw new Error('COCO RLE has a bad count');
        if (i % 2 === 1) {
            for (let q = p; q < p + n && q < w * h; q++) {
                const x = Math.floor(q / h), y = q % h;
                out.data[y * w + x] = value;
            }
        }
        p += n;
    }
}

function annotationArea(a: CocoAnnotation): number {
    if (typeof a.area === 'number') return a.area;
    if (a.bbox) return a.bbox[2] * a.bbox[3];
    return 0;
}

/**
 * One SourceMask per COCO image. Pixels outside every annotation get the
 * "(background)" label. Larger annotations are painted first so small objects
 * on top of big regions stay visible.
 */
export function rasterizeCoco(ds: CocoDataset, reg: SourceRegistry): Map<number, SourceMask> {
    const raster = cocoRasterizer(ds, reg);
    return new Map(ds.images.map(im => [im.id, raster(im)]));
}

/** Rasterises one image at a time, so a big dataset never sits in memory at full resolution. */
export function cocoRasterizer(ds: CocoDataset, reg: SourceRegistry): (im: CocoImage) => SourceMask {
    const bg = reg.get('coco:bg', () => ({ name: '(background)' }));
    const catIdx = new Map<number, number>();
    for (const c of ds.categories) catIdx.set(c.id, reg.get(`coco:${c.id}`, () => ({ name: c.name })));

    const byImage = new Map<number, CocoAnnotation[]>();
    for (const a of ds.annotations) {
        if (!byImage.has(a.image_id)) byImage.set(a.image_id, []);
        byImage.get(a.image_id)!.push(a);
    }

    return (im: CocoImage) => {
        const mask: SourceMask = { width: im.width, height: im.height, data: new Uint8Array(im.width * im.height).fill(bg) };
        const anns = (byImage.get(im.id) || []).slice().sort((a, b) => annotationArea(b) - annotationArea(a));
        for (const a of anns) {
            const v = catIdx.get(a.category_id);
            if (v === undefined) throw new Error(`Annotation refers to unknown category ${a.category_id}`);
            if (Array.isArray(a.segmentation)) {
                fillPolygons(mask, a.segmentation, v);
            } else {
                paintCocoRle(mask, a.segmentation.counts, a.segmentation.size, v);
            }
        }
        reg.count(mask);
        return mask;
    };
}
