// Segmentation configuration shared by everyone using the extension in a
// project. Stored under CONFIG_KEY in the project metadata (and in shared
// state when available, see saveConfig); the defaults below apply until
// someone saves a change.

export const CONFIG_KEY = 'seg_config';

/** Mask value for "not labeled yet". Never written to training labels. */
export const UNLABELED = 255;

export interface SegClass {
    /** Becomes the bounding-box label in Studio, so keep it label-safe. */
    name: string;
    /** #rrggbb, used for the overlay and for palette PNG import. */
    color: string;
    /** What to paint with this class; shown to labelers. */
    description?: string;
}

/**
 * A class change that rewrites existing labels (rename, merge, new default
 * class or grid), still being applied to the samples. Samples not yet saved
 * with the current config (see configFingerprint) decode with `from` and are
 * remapped through `map`.
 */
export interface PendingMigration {
    from: SegConfig;
    /** Class id in `from` -> class id in the current config. */
    map: number[];
}

export interface SegConfig {
    v: 1;
    /** Index in this array = class id in masks and in the learning block. */
    classes: SegClass[];
    /** Class that is NOT encoded as boxes: every cell without a box is this class. */
    defaultClass: number;
    /** Class the learning block leaves out of training (--ignore-label). Labeling treats it like any other. */
    ignoreClass?: number;
    /** Label grid. 160 x 120 on a 640 x 480 image = 4 px cells. */
    gridCols: number;
    gridRows: number;
    /** Size uploaded photos are cropped and resized to (4:3, like the USB camera). */
    imageWidth: number;
    imageHeight: number;
    pending?: PendingMigration;
}

export const DEFAULT_CONFIG: SegConfig = {
    v: 1,
    classes: [
        { name: 'floor', color: '#2dce89', description: 'Where the robot can drive' },
        { name: 'obstacle', color: '#f5365c', description: 'Anything the robot must avoid' },
        { name: 'ignore', color: '#8898aa', description: 'Pixels that should not count in training (blur, glare, the robot itself)' },
    ],
    defaultClass: 0,
    ignoreClass: 2,
    gridCols: 160,
    gridRows: 120,
    imageWidth: 640,
    imageHeight: 480,
};

export const MAX_CLASSES = 32;
export const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/;
const DESCRIPTION_MAX = 200;
const COLOR_RE = /^#[0-9a-f]{6}$/;

function isInt(v: unknown, min: number, max: number): v is number {
    return typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;
}

/**
 * Validates a config read from shared state (written by another user or
 * another version of the extension, so untrusted). Throws with a message fit
 * for the UI.
 */
export function parseConfig(raw: unknown): SegConfig {
    return parse(raw, true);
}

function parse(raw: unknown, allowPending: boolean): SegConfig {
    if (!raw || typeof raw !== 'object') throw new Error('Config is not an object');
    const c = raw as Record<string, unknown>;
    if (c.v !== 1) throw new Error(`Unsupported config version ${String(c.v)}`);
    if (!Array.isArray(c.classes) || c.classes.length < 2 || c.classes.length > MAX_CLASSES) {
        throw new Error(`Config needs between 2 and ${MAX_CLASSES} classes`);
    }
    const classes: SegClass[] = c.classes.map((k: unknown, i: number) => {
        const o = (k || {}) as Record<string, unknown>;
        if (typeof o.name !== 'string' || !NAME_RE.test(o.name)) {
            throw new Error(`Class ${i}: name must be letters, digits, "_" or "-" (max 32)`);
        }
        if (typeof o.color !== 'string' || !COLOR_RE.test(o.color.toLowerCase())) {
            throw new Error(`Class ${i}: color must be #rrggbb`);
        }
        const out: SegClass = { name: o.name, color: o.color.toLowerCase() };
        if (o.description !== undefined) {
            if (typeof o.description !== 'string') throw new Error(`Class ${i}: description must be text`);
            // eslint-disable-next-line no-control-regex
            const d = o.description.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, DESCRIPTION_MAX);
            if (d) out.description = d;
        }
        return out;
    });
    const names = new Set(classes.map(k => k.name));
    if (names.size !== classes.length) throw new Error('Class names must be unique');

    if (!isInt(c.defaultClass, 0, classes.length - 1)) throw new Error('defaultClass is out of range');
    if (c.ignoreClass !== undefined && c.ignoreClass !== null) {
        if (!isInt(c.ignoreClass, 0, classes.length - 1)) throw new Error('ignoreClass is out of range');
        if (c.ignoreClass === c.defaultClass) throw new Error('The default class cannot also be the ignore class');
    }
    if (!isInt(c.gridCols, 8, 1024) || !isInt(c.gridRows, 8, 1024)) throw new Error('Grid must be 8..1024 cells a side');
    if (!isInt(c.imageWidth, 32, 4096) || !isInt(c.imageHeight, 32, 4096)) throw new Error('Image size must be 32..4096 px');

    const cfg: SegConfig = {
        v: 1,
        classes,
        defaultClass: c.defaultClass,
        gridCols: c.gridCols,
        gridRows: c.gridRows,
        imageWidth: c.imageWidth,
        imageHeight: c.imageHeight,
    };
    if (typeof c.ignoreClass === 'number') cfg.ignoreClass = c.ignoreClass;
    if (c.pending !== undefined && c.pending !== null) {
        if (!allowPending) throw new Error('Nested pending migration');
        const p = c.pending as Record<string, unknown>;
        const from = parse(p.from, false);
        if (!Array.isArray(p.map) || p.map.length !== from.classes.length ||
            !p.map.every(v => isInt(v, 0, classes.length - 1))) {
            throw new Error('Pending migration has an invalid class map');
        }
        cfg.pending = { from, map: p.map as number[] };
    }
    return cfg;
}

/** The config without its pending migration. */
export function withoutPending(cfg: SegConfig): SegConfig {
    const { pending: _, ...rest } = cfg;
    return rest;
}

/**
 * Identifies how labels are encoded: class names (any order: boxes and stored
 * masks refer to classes by name), the default class and the grid. Written to
 * each sample's metadata on save.
 */
export function configFingerprint(cfg: SegConfig): string {
    const key = [...cfg.classes.map(c => c.name)].sort().join(',') +
        `|${cfg.classes[cfg.defaultClass].name}|${cfg.gridCols}x${cfg.gridRows}`;
    let h = 0x811c9dc5; // FNV-1a
    for (let i = 0; i < key.length; i++) {
        h ^= key.charCodeAt(i);
        h = Math.imul(h, 0x01000193);
    }
    return (h >>> 0).toString(16).padStart(8, '0');
}

/**
 * True when moving from `from` to `to` (class ids mapped through `map`)
 * changes what is stored for already labeled samples. Reordering, recolouring
 * and adding classes don't; renaming, merging, a new default class or a new
 * grid do. `inUse(i)` limits the check to classes of `from` that appear in
 * labels (the default class always counts).
 */
export function needsMigration(
    from: SegConfig, to: SegConfig, map: number[], inUse: (i: number) => boolean = () => true,
): boolean {
    if (from.gridCols !== to.gridCols || from.gridRows !== to.gridRows) return true;
    if (from.classes[from.defaultClass].name !== to.classes[to.defaultClass].name) return true;
    return from.classes.some((c, i) => i !== from.defaultClass && inUse(i) && to.classes[map[i]]?.name !== c.name);
}

/** Lookup table for remapping mask values; UNLABELED stays UNLABELED. */
export function remapTable(map: number[]): Uint8Array {
    const t = new Uint8Array(256).fill(UNLABELED);
    map.forEach((to, from) => { t[from] = to; });
    return t;
}

export interface Preset {
    label: string;
    classes: SegClass[];
    defaultClass: number;
    ignoreClass?: number;
}

export const PRESETS: Preset[] = [
    { label: 'Robot: floor / obstacle', classes: DEFAULT_CONFIG.classes, defaultClass: 0, ignoreClass: 2 },
    {
        label: 'Street scene',
        classes: [
            { name: 'background', color: '#525f7f', description: 'Buildings, sky, vegetation and anything not listed' },
            { name: 'road', color: '#8898aa', description: 'Drivable road surface' },
            { name: 'sidewalk', color: '#f3a4b5', description: 'Pavement and pedestrian areas' },
            { name: 'car', color: '#5e72e4', description: 'Cars, vans, trucks and buses' },
            { name: 'motorbike', color: '#fb6340', description: 'Motorbikes and scooters, with their rider' },
            { name: 'bicycle', color: '#ffd600', description: 'Bicycles, with their rider' },
            { name: 'pedestrian', color: '#f5365c', description: 'People on foot' },
            { name: 'obstacle', color: '#2dce89', description: 'Cones, barriers, poles and other things in the way' },
            { name: 'ignore', color: '#adb5bd', description: 'Pixels that should not count in training' },
        ],
        defaultClass: 0,
        ignoreClass: 8,
    },
    {
        label: 'Basketball',
        classes: [
            { name: 'background', color: '#525f7f', description: 'Stands, walls and anything not listed' },
            { name: 'court', color: '#fb6340', description: 'The playing surface' },
            { name: 'player', color: '#5e72e4', description: 'Players of either team' },
            { name: 'referee', color: '#ffd600', description: 'Referees' },
            { name: 'ball', color: '#f5365c', description: 'The ball' },
            { name: 'basket', color: '#2dce89', description: 'Hoop, net and backboard' },
            { name: 'ignore', color: '#adb5bd', description: 'Pixels that should not count in training' },
        ],
        defaultClass: 0,
        ignoreClass: 6,
    },
    {
        label: 'Blank: background / object',
        classes: [
            { name: 'background', color: '#525f7f' },
            { name: 'object', color: '#11cdef' },
        ],
        defaultClass: 0,
    },
];

export function classIndex(cfg: SegConfig, name: string): number {
    return cfg.classes.findIndex(k => k.name === name);
}

export function hexToRgb(hex: string): [number, number, number] {
    const n = parseInt(hex.slice(1), 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
