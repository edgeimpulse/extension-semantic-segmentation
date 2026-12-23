// CVAT "Segmentation mask 1.1" export (Pascal VOC layout):
//
//   labelmap.txt                      # label:color_rgb:parts:actions
//                                     background:0,0,0::
//                                     obstacle:250,50,83::
//   SegmentationClass/<name>.png      colour mask per image
//   SegmentationObject/<name>.png     instance mask (ignored)
//   ImageSets/Segmentation/default.txt
//   JPEGImages/<name>.jpg             only when exported with "Save images"

export interface LabelmapEntry {
    name: string;
    rgb: [number, number, number];
}

export function parseLabelmap(text: string): LabelmapEntry[] {
    const out: LabelmapEntry[] = [];
    for (const raw of text.split(/\r?\n/)) {
        const line = raw.trim();
        if (!line || line.startsWith('#')) continue;
        const [name, colour] = line.split(':');
        if (!name || !colour) throw new Error(`labelmap.txt: cannot read line "${line}"`);
        const parts = colour.split(',').map(s => Number(s.trim()));
        if (parts.length !== 3 || parts.some(v => !Number.isInteger(v) || v < 0 || v > 255)) {
            throw new Error(`labelmap.txt: bad colour for "${name}"`);
        }
        out.push({ name: name.trim(), rgb: parts as [number, number, number] });
    }
    if (!out.length) throw new Error('labelmap.txt has no labels');
    return out;
}

/** CVAT mask paths that hold class masks (not instance masks). */
export function isCvatClassMask(path: string): boolean {
    return /(^|\/)SegmentationClass\/.+\.png$/i.test(path);
}
