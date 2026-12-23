// Run-box encoding: how a mask travels to the learning block.
//
// Learning blocks only receive the sample's bounding boxes (no metadata, no
// network), so a mask is written as boxes:
//
//   1. the full-resolution mask is reduced to a gridCols x gridRows grid by
//      majority vote per cell;
//   2. each grid row is split into runs of equal class;
//   3. every run whose class is NOT the default class becomes one box,
//      exactly one cell high, in image pixel coordinates.
//
// Cells covered by no box are the default class. The learning block reverses
// this with the same cell maths (see decodeBoxes / README "Mask encoding").

import { SegConfig, UNLABELED } from './config';
import { Mask, createMask } from './mask';

export interface Box {
    label: string;
    x: number;
    y: number;
    width: number;
    height: number;
}

export interface Grid {
    cols: number;
    rows: number;
    /** One class id per cell, row-major. */
    data: Uint8Array;
}

/** Pixel span [start, end) of cell i when `size` pixels are split into `cells`. */
export function cellSpan(i: number, cells: number, size: number): [number, number] {
    return [Math.floor(i * size / cells), Math.floor((i + 1) * size / cells)];
}

/**
 * Majority vote per cell. Ties go to the non-default class with the lowest id
 * (so with the default classes an obstacle beats floor), keeping the encoded
 * labels on the safe side for a robot. Throws if any pixel is UNLABELED.
 */
export function maskToGrid(mask: Mask, cfg: SegConfig): Grid {
    const { gridCols: cols, gridRows: rows } = cfg;
    const n = cfg.classes.length;
    const grid: Grid = { cols, rows, data: new Uint8Array(cols * rows) };
    const counts = new Uint32Array(256);

    for (let r = 0; r < rows; r++) {
        const [y0, y1] = cellSpan(r, rows, mask.height);
        for (let c = 0; c < cols; c++) {
            const [x0, x1] = cellSpan(c, cols, mask.width);
            counts.fill(0, 0, n);
            let any = false;
            for (let y = y0; y < y1; y++) {
                const row = y * mask.width;
                for (let x = x0; x < x1; x++) {
                    const v = mask.data[row + x];
                    if (v === UNLABELED) throw new Error('Mask still has unlabeled pixels');
                    if (v >= n) throw new Error(`Mask has class id ${v}, config has ${n} classes`);
                    counts[v]++;
                    any = true;
                }
            }
            // A cell can be empty when the image is smaller than the grid.
            let best = cfg.defaultClass;
            if (any) {
                let bestCount = -1;
                for (let k = 0; k < n; k++) {
                    const better = counts[k] > bestCount ||
                        (counts[k] === bestCount && best === cfg.defaultClass && k !== cfg.defaultClass);
                    if (better) { best = k; bestCount = counts[k]; }
                }
            }
            grid.data[r * cols + c] = best;
        }
    }
    return grid;
}

/** Grid rows -> one-cell-high boxes for every run that isn't the default class. */
export function gridToBoxes(grid: Grid, cfg: SegConfig, imageWidth: number, imageHeight: number): Box[] {
    const boxes: Box[] = [];
    for (let r = 0; r < grid.rows; r++) {
        const [y0, y1] = cellSpan(r, grid.rows, imageHeight);
        let c = 0;
        while (c < grid.cols) {
            const v = grid.data[r * grid.cols + c];
            const start = c;
            while (c < grid.cols && grid.data[r * grid.cols + c] === v) c++;
            if (v === cfg.defaultClass) continue;
            const x0 = cellSpan(start, grid.cols, imageWidth)[0];
            const x1 = cellSpan(c - 1, grid.cols, imageWidth)[1];
            boxes.push({ label: cfg.classes[v].name, x: x0, y: y0, width: x1 - x0, height: y1 - y0 });
        }
    }
    return boxes;
}

export function encodeMask(mask: Mask, cfg: SegConfig): { grid: Grid; boxes: Box[] } {
    const grid = maskToGrid(mask, cfg);
    return { grid, boxes: gridToBoxes(grid, cfg, mask.width, mask.height) };
}

export interface DecodeResult {
    grid: Grid;
    /** Labels found on the sample that aren't in the config (left as default). */
    unknownLabels: string[];
}

/**
 * Boxes -> grid. A cell takes a box's class when the cell centre lies inside
 * the box, so this also tolerates boxes that were moved or resized in Studio.
 * Later boxes win where boxes overlap.
 */
export function decodeBoxes(
    boxes: Box[], cfg: SegConfig, imageWidth: number, imageHeight: number,
): DecodeResult {
    const { gridCols: cols, gridRows: rows } = cfg;
    const grid: Grid = { cols, rows, data: new Uint8Array(cols * rows).fill(cfg.defaultClass) };
    const unknown = new Set<string>();
    const cellW = imageWidth / cols, cellH = imageHeight / rows;

    for (const b of boxes) {
        const k = cfg.classes.findIndex(c => c.name === b.label);
        if (k < 0) { unknown.add(b.label); continue; }
        // Cells whose centre (i + 0.5) * cell lies in [x, x + width).
        const c0 = Math.max(0, Math.ceil(b.x / cellW - 0.5));
        const c1 = Math.min(cols - 1, Math.ceil((b.x + b.width) / cellW - 0.5) - 1);
        const r0 = Math.max(0, Math.ceil(b.y / cellH - 0.5));
        const r1 = Math.min(rows - 1, Math.ceil((b.y + b.height) / cellH - 0.5) - 1);
        for (let r = r0; r <= r1; r++) {
            if (c1 >= c0) grid.data.fill(k, r * cols + c0, r * cols + c1 + 1);
        }
    }
    return { grid, unknownLabels: [...unknown] };
}

/** Grid -> full-resolution mask (nearest), for editing a sample that has no exact mask stored. */
export function gridToMask(grid: Grid, width: number, height: number): Mask {
    const m = createMask(width, height);
    for (let r = 0; r < grid.rows; r++) {
        const [y0, y1] = cellSpan(r, grid.rows, height);
        for (let c = 0; c < grid.cols; c++) {
            const [x0, x1] = cellSpan(c, grid.cols, width);
            const v = grid.data[r * grid.cols + c];
            for (let y = y0; y < y1; y++) m.data.fill(v, y * width + x0, y * width + x1);
        }
    }
    return m;
}
