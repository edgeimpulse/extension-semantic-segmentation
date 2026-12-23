import { UNLABELED } from './config';

/** One class id per pixel, row-major. UNLABELED (255) = not labeled yet. */
export interface Mask {
    width: number;
    height: number;
    data: Uint8Array;
}

export function createMask(width: number, height: number, fill = UNLABELED): Mask {
    return { width, height, data: new Uint8Array(width * height).fill(fill) };
}

export function cloneMask(m: Mask): Mask {
    return { width: m.width, height: m.height, data: m.data.slice() };
}

export function countValue(m: Mask, value: number): number {
    let n = 0;
    for (let i = 0; i < m.data.length; i++) if (m.data[i] === value) n++;
    return n;
}

export function replaceValue(m: Mask, from: number, to: number): number {
    let n = 0;
    for (let i = 0; i < m.data.length; i++) {
        if (m.data[i] === from) { m.data[i] = to; n++; }
    }
    return n;
}

/** Pixel count per value, 0..255. */
export function histogram(m: Mask): Uint32Array {
    const h = new Uint32Array(256);
    for (let i = 0; i < m.data.length; i++) h[m.data[i]]++;
    return h;
}

/** Filled disc, clipped to the mask. */
export function paintDisc(m: Mask, cx: number, cy: number, r: number, value: number) {
    const r2 = r * r;
    const y0 = Math.max(0, Math.floor(cy - r)), y1 = Math.min(m.height - 1, Math.ceil(cy + r));
    for (let y = y0; y <= y1; y++) {
        const dy = y + 0.5 - cy;
        const span = r2 - dy * dy;
        if (span < 0) continue;
        const dx = Math.sqrt(span);
        const x0 = Math.max(0, Math.ceil(cx - dx - 0.5)), x1 = Math.min(m.width - 1, Math.floor(cx + dx - 0.5));
        if (x1 >= x0) m.data.fill(value, y * m.width + x0, y * m.width + x1 + 1);
    }
}

/** A brush stroke segment: discs every half radius from (x0,y0) to (x1,y1). */
export function paintLine(m: Mask, x0: number, y0: number, x1: number, y1: number, r: number, value: number) {
    const dist = Math.hypot(x1 - x0, y1 - y0);
    const steps = Math.max(1, Math.ceil(dist / Math.max(1, r / 2)));
    for (let i = 0; i <= steps; i++) {
        const t = i / steps;
        paintDisc(m, x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, r, value);
    }
}

/**
 * Even-odd scanline fill of one or more closed rings, sampled at pixel
 * centres. Points are [x0, y0, x1, y1, ...] in pixel coordinates (the COCO
 * polygon layout).
 */
export function fillPolygons(m: Mask, rings: number[][], value: number) {
    const edges: [number, number, number, number][] = [];
    let minY = Infinity, maxY = -Infinity;
    for (const ring of rings) {
        const n = Math.floor(ring.length / 2);
        if (n < 3) continue;
        for (let i = 0; i < n; i++) {
            const ax = ring[2 * i], ay = ring[2 * i + 1];
            const j = (i + 1) % n;
            const bx = ring[2 * j], by = ring[2 * j + 1];
            if (ay === by) continue;
            edges.push([ax, ay, bx, by]);
            minY = Math.min(minY, ay, by);
            maxY = Math.max(maxY, ay, by);
        }
    }
    if (!edges.length) return;
    const yStart = Math.max(0, Math.floor(minY)), yEnd = Math.min(m.height - 1, Math.ceil(maxY));
    const xs: number[] = [];
    for (let y = yStart; y <= yEnd; y++) {
        const sy = y + 0.5;
        xs.length = 0;
        for (const [ax, ay, bx, by] of edges) {
            if ((ay <= sy && by > sy) || (by <= sy && ay > sy)) {
                xs.push(ax + (sy - ay) * (bx - ax) / (by - ay));
            }
        }
        xs.sort((a, b) => a - b);
        for (let k = 0; k + 1 < xs.length; k += 2) {
            // Pixel x is inside when its centre x + 0.5 lies in [xs[k], xs[k+1]).
            const x0 = Math.max(0, Math.ceil(xs[k] - 0.5));
            const x1 = Math.min(m.width - 1, Math.ceil(xs[k + 1] - 0.5) - 1);
            if (x1 >= x0) m.data.fill(value, y * m.width + x0, y * m.width + x1 + 1);
        }
    }
}

/** 4-connected flood fill of the region containing (x, y). Returns pixels changed. */
export function floodFill(m: Mask, x: number, y: number, value: number): number {
    x = Math.floor(x); y = Math.floor(y);
    if (x < 0 || y < 0 || x >= m.width || y >= m.height) return 0;
    const target = m.data[y * m.width + x];
    if (target === value) return 0;
    const stack = [y * m.width + x];
    let n = 0;
    while (stack.length) {
        const i = stack.pop()!;
        if (m.data[i] !== target) continue;
        // Scan left and right along the row, then queue the rows above and below.
        const row = Math.floor(i / m.width) * m.width;
        let l = i, r = i;
        while (l > row && m.data[l - 1] === target) l--;
        while (r < row + m.width - 1 && m.data[r + 1] === target) r++;
        m.data.fill(value, l, r + 1);
        n += r - l + 1;
        for (let k = l; k <= r; k++) {
            if (k - m.width >= 0 && m.data[k - m.width] === target) stack.push(k - m.width);
            if (k + m.width < m.data.length && m.data[k + m.width] === target) stack.push(k + m.width);
        }
    }
    return n;
}

/** Nearest-neighbour crop + resize, e.g. to follow an image through normalizeImage. */
export function cropResizeNearest(
    m: Mask, crop: { sx: number; sy: number; sw: number; sh: number }, outW: number, outH: number,
): Mask {
    const out = createMask(outW, outH);
    for (let y = 0; y < outH; y++) {
        const syy = Math.min(m.height - 1, Math.floor(crop.sy + (y + 0.5) * crop.sh / outH));
        for (let x = 0; x < outW; x++) {
            const sxx = Math.min(m.width - 1, Math.floor(crop.sx + (x + 0.5) * crop.sw / outW));
            out.data[y * outW + x] = m.data[syy * m.width + sxx];
        }
    }
    return out;
}
