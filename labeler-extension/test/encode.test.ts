import { describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG, SegConfig, UNLABELED } from '../src/masks/config';
import { cellSpan, decodeBoxes, encodeMask, gridToMask, maskToGrid } from '../src/masks/encode';
import { createMask, paintDisc } from '../src/masks/mask';

const cfg = DEFAULT_CONFIG; // floor=0 (default), obstacle=1, ignore=2; 160x120 grid

function rect(m: ReturnType<typeof createMask>, x0: number, y0: number, x1: number, y1: number, v: number) {
    for (let y = y0; y < y1; y++) m.data.fill(v, y * m.width + x0, y * m.width + x1);
}

describe('cellSpan', () => {
    it('splits evenly', () => {
        expect(cellSpan(0, 160, 640)).toEqual([0, 4]);
        expect(cellSpan(159, 160, 640)).toEqual([636, 640]);
    });
    it('covers every pixel when the size does not divide', () => {
        let covered = 0;
        for (let i = 0; i < 7; i++) { const [a, b] = cellSpan(i, 7, 100); covered += b - a; }
        expect(covered).toBe(100);
    });
});

describe('encodeMask', () => {
    it('writes no boxes for an all-floor mask', () => {
        const { boxes } = encodeMask(createMask(640, 480, 0), cfg);
        expect(boxes).toEqual([]);
    });

    it('writes one box per row for an obstacle rectangle on the grid', () => {
        const m = createMask(640, 480, 0);
        rect(m, 100, 40, 200, 60, 1); // cols 25..49, rows 10..14
        const { boxes } = encodeMask(m, cfg);
        expect(boxes).toHaveLength(5);
        expect(boxes[0]).toEqual({ label: 'obstacle', x: 100, y: 40, width: 100, height: 4 });
        expect(boxes.every(b => b.height === 4)).toBe(true);
    });

    it('splits a row into runs per class', () => {
        const m = createMask(640, 480, 0);
        rect(m, 0, 0, 40, 4, 1);
        rect(m, 40, 0, 80, 4, 2);
        rect(m, 120, 0, 160, 4, 1);
        const { boxes } = encodeMask(m, cfg);
        expect(boxes.map(b => [b.label, b.x, b.width])).toEqual([
            ['obstacle', 0, 40], ['ignore', 40, 40], ['obstacle', 120, 40],
        ]);
    });

    it('refuses masks with unlabeled pixels', () => {
        const m = createMask(640, 480, 0);
        m.data[12345] = UNLABELED;
        expect(() => encodeMask(m, cfg)).toThrow(/unlabeled/);
    });

    it('breaks majority ties toward the non-default class', () => {
        const m = createMask(640, 480, 0);
        rect(m, 0, 0, 2, 4, 1); // half of cell (0,0) is obstacle
        expect(maskToGrid(m, cfg).data[0]).toBe(1);
    });

    it('uses the majority within a cell', () => {
        const m = createMask(640, 480, 0);
        rect(m, 0, 0, 1, 4, 1); // a quarter of cell (0,0)
        expect(maskToGrid(m, cfg).data[0]).toBe(0);
    });
});

describe('decodeBoxes', () => {
    it('round-trips any grid exactly', () => {
        const m = createMask(640, 480, 0);
        paintDisc(m, 320, 300, 90, 1);
        rect(m, 0, 0, 640, 100, 2);
        paintDisc(m, 500, 100, 40, 1);
        const { grid, boxes } = encodeMask(m, cfg);
        const back = decodeBoxes(boxes, cfg, 640, 480);
        expect(back.unknownLabels).toEqual([]);
        expect(Array.from(back.grid.data)).toEqual(Array.from(grid.data));
    });

    it('round-trips when the image size does not divide by the grid', () => {
        const odd: SegConfig = { ...cfg, gridCols: 7, gridRows: 5 };
        const m = createMask(100, 77, 0);
        paintDisc(m, 50, 40, 30, 1);
        const { grid, boxes } = encodeMask(m, odd);
        expect(Array.from(decodeBoxes(boxes, odd, 100, 77).grid.data)).toEqual(Array.from(grid.data));
    });

    it('reports labels that are not in the config', () => {
        const r = decodeBoxes([{ label: 'person', x: 0, y: 0, width: 50, height: 50 }], cfg, 640, 480);
        expect(r.unknownLabels).toEqual(['person']);
        expect(r.grid.data.every(v => v === 0)).toBe(true);
    });

    it('rasterises ordinary boxes by cell centre', () => {
        const r = decodeBoxes([{ label: 'obstacle', x: 3, y: 0, width: 6, height: 4 }], cfg, 640, 480);
        // Centres at 2, 6, 10: only cell 1 (centre 6) is inside [3, 9).
        expect(Array.from(r.grid.data.slice(0, 3))).toEqual([0, 1, 0]);
    });
});

describe('gridToMask', () => {
    it('expands each cell to its pixel block', () => {
        const m = createMask(640, 480, 0);
        rect(m, 8, 8, 12, 12, 1);
        const up = gridToMask(maskToGrid(m, cfg), 640, 480);
        expect(Array.from(up.data)).toEqual(Array.from(m.data));
    });
});
