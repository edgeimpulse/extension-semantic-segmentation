import { describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG, UNLABELED, parseConfig } from '../src/masks/config';
import { countValue, createMask, cropResizeNearest, fillPolygons, floodFill, paintDisc } from '../src/masks/mask';
import { decodeRle, encodeRle, parseStoredMask, serializeMask } from '../src/masks/rle';
import { centerCrop } from '../src/images/normalize';
import { assertTrustedHost } from '../src/api/hosts';

describe('mask tools', () => {
    it('paints a disc of about pi r^2 pixels', () => {
        const m = createMask(100, 100, 0);
        paintDisc(m, 50, 50, 10, 1);
        expect(Math.abs(countValue(m, 1) - Math.PI * 100)).toBeLessThan(20);
    });

    it('fills a rectangle polygon exactly', () => {
        const m = createMask(20, 20, 0);
        fillPolygons(m, [[2, 3, 12, 3, 12, 8, 2, 8]], 1);
        expect(countValue(m, 1)).toBe(10 * 5);
        expect(m.data[3 * 20 + 2]).toBe(1);
        expect(m.data[8 * 20 + 2]).toBe(0);
    });

    it('fills a polygon with a hole (even-odd)', () => {
        const m = createMask(20, 20, 0);
        fillPolygons(m, [[0, 0, 10, 0, 10, 10, 0, 10], [3, 3, 7, 3, 7, 7, 3, 7]], 1);
        expect(countValue(m, 1)).toBe(100 - 16);
    });

    it('flood-fills only the connected region', () => {
        const m = createMask(10, 10, UNLABELED);
        for (let y = 0; y < 10; y++) m.data[y * 10 + 5] = 0; // wall
        expect(floodFill(m, 1, 1, 1)).toBe(50);
        expect(m.data[9]).toBe(UNLABELED);
    });

    it('crops and resizes nearest-neighbour', () => {
        const m = createMask(4, 2, 0);
        m.data.set([0, 1, 2, 3, 4, 5, 6, 7]);
        const out = cropResizeNearest(m, { sx: 1, sy: 0, sw: 2, sh: 2 }, 4, 4);
        expect(Array.from(out.data)).toEqual([1, 1, 2, 2, 1, 1, 2, 2, 5, 5, 6, 6, 5, 5, 6, 6]);
    });
});

describe('stored mask (RLE)', () => {
    it('round-trips', () => {
        const data = new Uint8Array([0, 0, 0, 1, 1, 2, 0, 255]);
        expect(Array.from(decodeRle(encodeRle(data), data.length))).toEqual(Array.from(data));
    });

    it('rejects a corrupt RLE', () => {
        expect(() => decodeRle([0, 5], 4)).toThrow();
        expect(() => decodeRle([0, 2], 4)).toThrow();
        expect(() => decodeRle([300, 4], 4)).toThrow();
    });

    it('remaps classes by name when the config order changed', () => {
        const m = createMask(4, 1, 0);
        m.data.set([0, 1, 2, 1]);
        const text = serializeMask(7, m, DEFAULT_CONFIG);
        const reordered = { ...DEFAULT_CONFIG, classes: [DEFAULT_CONFIG.classes[1], DEFAULT_CONFIG.classes[0]] };
        // obstacle -> 0, floor -> 1, ignore no longer exists -> UNLABELED
        expect(Array.from(parseStoredMask(text, reordered).data)).toEqual([1, 0, UNLABELED, 0]);
    });
});

describe('config', () => {
    it('accepts the defaults', () => {
        expect(parseConfig(JSON.parse(JSON.stringify(DEFAULT_CONFIG)))).toEqual(DEFAULT_CONFIG);
    });
    it('rejects bad names, duplicate names and a bad default', () => {
        const bad = (patch: object) => () => parseConfig({ ...DEFAULT_CONFIG, ...patch });
        expect(bad({ classes: [{ name: 'Floor!', color: '#000000' }, { name: 'b', color: '#000000' }] })).toThrow();
        expect(bad({ classes: [{ name: 'a', color: '#000000' }, { name: 'a', color: '#000000' }] })).toThrow();
        expect(bad({ defaultClass: 9 })).toThrow();
        expect(bad({ v: 2 })).toThrow();
    });
});

describe('centerCrop', () => {
    it('crops a 4032x3024 landscape photo to nothing', () => {
        expect(centerCrop(4032, 3024, 640, 480)).toEqual({ sx: 0, sy: 0, sw: 4032, sh: 3024 });
    });
    it('crops a portrait photo to a centred 4:3 band', () => {
        expect(centerCrop(3024, 4032, 640, 480)).toEqual({ sx: 0, sy: 882, sw: 3024, sh: 2268 });
    });
    it('crops a 16:9 photo at the sides', () => {
        expect(centerCrop(1920, 1080, 640, 480)).toEqual({ sx: 240, sy: 0, sw: 1440, sh: 1080 });
    });
});

describe('assertTrustedHost', () => {
    it('allows Edge Impulse over https only', () => {
        expect(() => assertTrustedHost('https://studio.edgeimpulse.com', 'x', 'example.com')).not.toThrow();
        expect(() => assertTrustedHost('http://studio.edgeimpulse.com', 'x', 'example.com')).toThrow();
        expect(() => assertTrustedHost('https://edgeimpulse.com.evil.io', 'x', 'example.com')).toThrow();
        expect(() => assertTrustedHost('https://evil.io', 'x', 'example.com')).toThrow();
    });
    it('allows loopback only from loopback', () => {
        expect(() => assertTrustedHost('http://localhost:4800', 'x', 'localhost')).not.toThrow();
        expect(() => assertTrustedHost('http://localhost:4800', 'x', 'labeler.example.com')).toThrow();
    });
});
