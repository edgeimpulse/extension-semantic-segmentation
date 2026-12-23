import { describe, expect, it } from 'vitest';
import {
    DEFAULT_CONFIG, PRESETS, SegConfig, UNLABELED, configFingerprint, needsMigration, parseConfig, remapTable, withoutPending,
} from '../src/masks/config';
import { decodeBoxes, encodeMask, gridToMask } from '../src/masks/encode';
import { createMask } from '../src/masks/mask';
import { parseStoredMask, serializeMask } from '../src/masks/rle';

function cfgWith(patch: Partial<SegConfig>): SegConfig {
    return parseConfig({ ...DEFAULT_CONFIG, ...patch });
}

describe('parseConfig', () => {
    it('accepts the defaults and every preset', () => {
        expect(parseConfig(DEFAULT_CONFIG)).toEqual(DEFAULT_CONFIG);
        for (const p of PRESETS) {
            expect(() => parseConfig({ ...DEFAULT_CONFIG, classes: p.classes, defaultClass: p.defaultClass, ignoreClass: p.ignoreClass })).not.toThrow();
        }
    });

    it('keeps configs saved before descriptions and the ignore class existed', () => {
        const old = { ...DEFAULT_CONFIG, classes: DEFAULT_CONFIG.classes.map(c => ({ name: c.name, color: c.color })) };
        delete (old as Partial<SegConfig>).ignoreClass;
        const cfg = parseConfig(old);
        expect(cfg.ignoreClass).toBeUndefined();
        expect(cfg.classes[0].description).toBeUndefined();
    });

    it('cleans descriptions and rejects bad ones', () => {
        const cfg = cfgWith({ classes: [{ name: 'a', color: '#000000', description: '  line\none  ' }, { name: 'b', color: '#ffffff', description: '' }], ignoreClass: undefined });
        expect(cfg.classes[0].description).toBe('line one');
        expect(cfg.classes[1].description).toBeUndefined();
        expect(() => cfgWith({ classes: [{ name: 'a', color: '#000000', description: 3 as unknown as string }, { name: 'b', color: '#ffffff' }], ignoreClass: undefined })).toThrow(/description/);
    });

    it('validates the ignore class', () => {
        expect(() => cfgWith({ ignoreClass: 3 })).toThrow(/ignoreClass/);
        expect(() => cfgWith({ ignoreClass: 0 })).toThrow(/default class/);
    });

    it('parses a pending migration and refuses a nested one', () => {
        const from = DEFAULT_CONFIG;
        const cfg = cfgWith({ classes: [{ name: 'free', color: '#00ff00' }, { name: 'blocked', color: '#ff0000' }], ignoreClass: undefined, pending: { from, map: [0, 1, 1] } });
        expect(cfg.pending!.map).toEqual([0, 1, 1]);
        expect(withoutPending(cfg).pending).toBeUndefined();
        expect(() => cfgWith({ pending: { from: cfg, map: [0, 1] } })).toThrow(/Nested/);
        expect(() => cfgWith({ pending: { from, map: [0, 1] } })).toThrow(/class map/);
        expect(() => cfgWith({ pending: { from, map: [0, 1, 5] } })).toThrow(/class map/);
    });
});

describe('configFingerprint', () => {
    it('ignores order, colours and descriptions', () => {
        const reordered = cfgWith({
            classes: [DEFAULT_CONFIG.classes[2], DEFAULT_CONFIG.classes[0], { ...DEFAULT_CONFIG.classes[1], color: '#123456' }],
            defaultClass: 1, ignoreClass: 0,
        });
        expect(configFingerprint(reordered)).toBe(configFingerprint(DEFAULT_CONFIG));
    });

    it('changes with names, the default class and the grid', () => {
        const fp = configFingerprint(DEFAULT_CONFIG);
        expect(configFingerprint(cfgWith({ defaultClass: 1 }))).not.toBe(fp);
        expect(configFingerprint(cfgWith({ gridCols: 80 }))).not.toBe(fp);
        expect(configFingerprint(cfgWith({ classes: [...DEFAULT_CONFIG.classes.slice(0, 2), { name: 'skip', color: '#000000' }] }))).not.toBe(fp);
    });
});

describe('needsMigration', () => {
    const from = DEFAULT_CONFIG;
    it('is false for reordering, recolouring and adding', () => {
        const to = cfgWith({
            classes: [DEFAULT_CONFIG.classes[1], DEFAULT_CONFIG.classes[0], DEFAULT_CONFIG.classes[2], { name: 'person', color: '#000000' }],
            defaultClass: 1,
        });
        expect(needsMigration(from, to, [1, 0, 2])).toBe(false);
    });

    it('is true for a rename, a merge, a new default class or grid', () => {
        const renamed = cfgWith({ classes: [DEFAULT_CONFIG.classes[0], { name: 'wall', color: '#f5365c' }, DEFAULT_CONFIG.classes[2]] });
        expect(needsMigration(from, renamed, [0, 1, 2])).toBe(true);
        const merged = cfgWith({ classes: DEFAULT_CONFIG.classes.slice(0, 2), ignoreClass: undefined });
        expect(needsMigration(from, merged, [0, 1, 1])).toBe(true);
        expect(needsMigration(from, cfgWith({ defaultClass: 1, ignoreClass: 2 }), [0, 1, 2])).toBe(true);
        expect(needsMigration(from, cfgWith({ gridRows: 60 }), [0, 1, 2])).toBe(true);
    });

    it('skips classes that no label uses', () => {
        const merged = cfgWith({ classes: DEFAULT_CONFIG.classes.slice(0, 2), ignoreClass: undefined });
        expect(needsMigration(from, merged, [0, 1, 0], i => i !== 2)).toBe(false);
    });
});

describe('migrating a sample', () => {
    // floor/obstacle/ignore -> road (default) / car, with ignore merged into road.
    const from = DEFAULT_CONFIG;
    const to = cfgWith({ classes: [{ name: 'road', color: '#888888' }, { name: 'car', color: '#0000ff' }], ignoreClass: undefined });
    const map = [0, 1, 0];

    const mask = createMask(64, 48, 0);
    for (let y = 8; y < 24; y++) mask.data.fill(1, y * 64 + 8, y * 64 + 32);
    for (let y = 30; y < 40; y++) mask.data.fill(2, y * 64 + 40, y * 64 + 60);
    const small = { ...from, gridCols: 16, gridRows: 12 };

    it('remaps an exact mask stored with the previous names', () => {
        const stored = parseStoredMask(serializeMask(1, mask, small), small);
        const t = remapTable(map);
        const out = stored.data.map(v => t[v]);
        expect(out[10 * 64 + 10]).toBe(1);   // obstacle -> car
        expect(out[35 * 64 + 50]).toBe(0);   // ignore -> road
        expect(out[0]).toBe(0);              // floor -> road
        expect(remapTable(map)[UNLABELED]).toBe(UNLABELED);
    });

    it('re-encodes boxes decoded with the previous config', () => {
        const { boxes } = encodeMask(mask, small);
        expect(new Set(boxes.map(b => b.label))).toEqual(new Set(['obstacle', 'ignore']));
        const { grid } = decodeBoxes(boxes, small, 64, 48);
        const m = gridToMask(grid, 64, 48);
        const t = remapTable(map);
        for (let i = 0; i < m.data.length; i++) m.data[i] = t[m.data[i]];
        const again = encodeMask(m, { ...to, gridCols: 16, gridRows: 12 }).boxes;
        expect(new Set(again.map(b => b.label))).toEqual(new Set(['car']));
        expect(again).toEqual(boxes.filter(b => b.label === 'obstacle').map(b => ({ ...b, label: 'car' })));
    });
});

describe('class names', () => {
    it('accepts uppercase (Studio labels keep their case) but not spaces', () => {
        expect(() => cfgWith({ classes: [{ name: 'background', color: '#000000' }, { name: 'Car', color: '#ffffff' }], ignoreClass: undefined })).not.toThrow();
        expect(() => cfgWith({ classes: [{ name: 'background', color: '#000000' }, { name: 'traffic light', color: '#ffffff' }], ignoreClass: undefined })).toThrow(/name/);
    });
});
