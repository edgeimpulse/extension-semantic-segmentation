// Canvas mask editor: three stacked canvases at the image's natural size,
// scaled together by CSS.
//
//   img   the photo
//   mask  class colours (opacity via CSS), redrawn from the Mask on change
//   ui    brush cursor and the polygon being drawn; receives pointer events

import { SegConfig, UNLABELED, hexToRgb } from '../masks/config';
import { Mask, fillPolygons, floodFill, paintDisc, paintLine, replaceValue } from '../masks/mask';
import { h } from '../ui/dom';

export type Tool = 'brush' | 'eraser' | 'polygon' | 'fill';

const HISTORY = 40;
/** Click within this many screen pixels of the first vertex to close a polygon. */
const CLOSE_PX = 10;

export class MaskEditor {
    readonly el: HTMLElement;
    tool: Tool = 'brush';
    classId = 0;
    brushRadius = 12;
    showUnlabeled = false;
    /** Called after every edit (and undo/redo) with the current mask. */
    onChange: (m: Mask) => void = () => { };

    private imgCanvas = h('canvas', { class: 'ei-editor-layer' }) as HTMLCanvasElement;
    private maskCanvas = h('canvas', { class: 'ei-editor-layer ei-editor-overlay' }) as HTMLCanvasElement;
    private uiCanvas = h('canvas', { class: 'ei-editor-layer ei-editor-ui' }) as HTMLCanvasElement;
    private mask: Mask | null = null;
    private imageData: ImageData | null = null;
    private lut = new Uint8Array(256 * 4);
    private undoStack: Uint8Array[] = [];
    private redoStack: Uint8Array[] = [];
    private drawing = false;
    private last: [number, number] | null = null;
    private hover: [number, number] | null = null;
    private poly: number[] = [];
    private frame = 0;

    constructor(private cfg: SegConfig) {
        this.el = h('div', { class: 'ei-editor-stage' }, this.imgCanvas, this.maskCanvas, this.uiCanvas);
        this.setConfig(cfg);
        this.setOpacity(0.5);

        const ui = this.uiCanvas;
        ui.addEventListener('pointerdown', ev => this.down(ev));
        ui.addEventListener('pointermove', ev => this.move(ev));
        ui.addEventListener('pointerup', ev => this.up(ev));
        ui.addEventListener('pointercancel', ev => this.up(ev));
        ui.addEventListener('pointerleave', () => { this.hover = null; this.schedule(); });
        ui.addEventListener('dblclick', ev => { ev.preventDefault(); if (this.tool === 'polygon') this.closePolygon(); });
        ui.addEventListener('contextmenu', ev => ev.preventDefault());
    }

    setConfig(cfg: SegConfig) {
        this.cfg = cfg;
        this.lut.fill(0);
        cfg.classes.forEach((c, i) => {
            const [r, g, b] = hexToRgb(c.color);
            this.lut.set([r, g, b, 255], i * 4);
        });
        this.updateUnlabeledColour();
        this.schedule(true);
    }

    load(image: CanvasImageSource & { width: number; height: number }, mask: Mask) {
        for (const c of [this.imgCanvas, this.maskCanvas, this.uiCanvas]) {
            c.width = mask.width;
            c.height = mask.height;
        }
        this.imgCanvas.getContext('2d')!.drawImage(image, 0, 0, mask.width, mask.height);
        this.mask = mask;
        this.imageData = new ImageData(mask.width, mask.height);
        this.undoStack = [];
        this.redoStack = [];
        this.poly = [];
        this.schedule(true);
    }

    getMask(): Mask | null {
        return this.mask;
    }

    setOpacity(v: number) {
        this.maskCanvas.style.opacity = String(v);
    }

    setTool(t: Tool) {
        this.tool = t;
        this.poly = [];
        this.uiCanvas.style.cursor = t === 'fill' ? 'cell' : t === 'polygon' ? 'crosshair' : 'none';
        this.schedule();
    }

    toggleUnlabeled() {
        this.showUnlabeled = !this.showUnlabeled;
        this.updateUnlabeledColour();
        this.schedule(true);
    }

    get canUndo() { return this.undoStack.length > 0; }
    get canRedo() { return this.redoStack.length > 0; }

    undo() {
        if (!this.mask || !this.undoStack.length) return;
        this.redoStack.push(this.mask.data.slice());
        this.mask.data.set(this.undoStack.pop()!);
        this.changed();
    }

    redo() {
        if (!this.mask || !this.redoStack.length) return;
        this.undoStack.push(this.mask.data.slice());
        this.mask.data.set(this.redoStack.pop()!);
        this.changed();
    }

    /** Every pixel not labeled yet becomes `classId`. Returns how many changed. */
    fillUnlabeled(classId: number): number {
        if (!this.mask) return 0;
        this.snapshot();
        const n = replaceValue(this.mask, UNLABELED, classId);
        if (!n) this.undoStack.pop();
        this.changed();
        return n;
    }

    /** Replaces the whole mask (e.g. after "keep theirs"), as one undoable step. */
    replaceMask(m: Mask) {
        if (!this.mask || m.width !== this.mask.width || m.height !== this.mask.height) return;
        this.snapshot();
        this.mask.data.set(m.data);
        this.changed();
    }

    /** Polygon tool: drop the last vertex; Escape: drop the polygon. */
    popVertex() { this.poly.splice(-2, 2); this.schedule(); }
    cancelPolygon() { this.poly = []; this.schedule(); }
    get drawingPolygon() { return this.poly.length > 0; }

    // ---- pointer handling -------------------------------------------------

    private toImage(ev: PointerEvent | MouseEvent): [number, number] {
        const r = this.uiCanvas.getBoundingClientRect();
        return [
            (ev.clientX - r.left) * this.uiCanvas.width / r.width,
            (ev.clientY - r.top) * this.uiCanvas.height / r.height,
        ];
    }

    private screenScale(): number {
        const r = this.uiCanvas.getBoundingClientRect();
        return r.width ? this.uiCanvas.width / r.width : 1;
    }

    private paintValue(): number {
        return this.tool === 'eraser' ? UNLABELED : this.classId;
    }

    private down(ev: PointerEvent) {
        if (!this.mask || ev.button !== 0) return;
        const p = this.toImage(ev);
        if (this.tool === 'brush' || this.tool === 'eraser') {
            this.uiCanvas.setPointerCapture(ev.pointerId);
            this.snapshot();
            this.drawing = true;
            this.last = p;
            paintDisc(this.mask, p[0], p[1], this.brushRadius, this.paintValue());
            this.schedule(true);
        } else if (this.tool === 'fill') {
            this.snapshot();
            if (!floodFill(this.mask, p[0], p[1], this.classId)) this.undoStack.pop();
            this.changed();
        } else if (this.tool === 'polygon') {
            if (this.poly.length >= 6) {
                const d = Math.hypot(p[0] - this.poly[0], p[1] - this.poly[1]) / this.screenScale();
                if (d <= CLOSE_PX) { this.closePolygon(); return; }
            }
            this.poly.push(p[0], p[1]);
            this.schedule();
        }
    }

    private move(ev: PointerEvent) {
        const p = this.toImage(ev);
        this.hover = p;
        if (this.drawing && this.mask && this.last) {
            paintLine(this.mask, this.last[0], this.last[1], p[0], p[1], this.brushRadius, this.paintValue());
            this.last = p;
            this.schedule(true);
        } else {
            this.schedule();
        }
    }

    private up(ev: PointerEvent) {
        if (!this.drawing) return;
        this.drawing = false;
        this.last = null;
        if (this.uiCanvas.hasPointerCapture(ev.pointerId)) this.uiCanvas.releasePointerCapture(ev.pointerId);
        this.changed();
    }

    closePolygon() {
        if (!this.mask || this.poly.length < 6) { this.poly = []; this.schedule(); return; }
        this.snapshot();
        fillPolygons(this.mask, [this.poly], this.classId);
        this.poly = [];
        this.changed();
    }

    // ---- state + rendering -----------------------------------------------

    private snapshot() {
        if (!this.mask) return;
        this.undoStack.push(this.mask.data.slice());
        if (this.undoStack.length > HISTORY) this.undoStack.shift();
        this.redoStack = [];
    }

    private changed() {
        this.schedule(true);
        if (this.mask) this.onChange(this.mask);
    }

    private updateUnlabeledColour() {
        // Unlabeled pixels: transparent, or bright yellow while highlighted.
        this.lut.set(this.showUnlabeled ? [255, 214, 0, 255] : [0, 0, 0, 0], UNLABELED * 4);
    }

    private maskDirty = false;
    private schedule(maskDirty = false) {
        this.maskDirty ||= maskDirty;
        if (this.frame) return;
        this.frame = requestAnimationFrame(() => {
            this.frame = 0;
            if (this.maskDirty) { this.renderMask(); this.maskDirty = false; }
            this.renderUi();
        });
    }

    private renderMask() {
        if (!this.mask || !this.imageData) return;
        const src = this.mask.data, dst = this.imageData.data, lut = this.lut;
        for (let i = 0, p = 0; i < src.length; i++, p += 4) {
            const o = src[i] * 4;
            dst[p] = lut[o]; dst[p + 1] = lut[o + 1]; dst[p + 2] = lut[o + 2]; dst[p + 3] = lut[o + 3];
        }
        this.maskCanvas.getContext('2d')!.putImageData(this.imageData, 0, 0);
    }

    private renderUi() {
        const ctx = this.uiCanvas.getContext('2d')!;
        ctx.clearRect(0, 0, this.uiCanvas.width, this.uiCanvas.height);
        const s = this.screenScale();
        const colour = this.tool === 'eraser' ? '#ffffff' : (this.cfg.classes[this.classId]?.color || '#ffffff');

        if ((this.tool === 'brush' || this.tool === 'eraser') && this.hover) {
            ctx.lineWidth = 1.5 * s;
            ctx.strokeStyle = '#000';
            ctx.beginPath(); ctx.arc(this.hover[0], this.hover[1], this.brushRadius + s, 0, Math.PI * 2); ctx.stroke();
            ctx.strokeStyle = colour;
            ctx.beginPath(); ctx.arc(this.hover[0], this.hover[1], this.brushRadius, 0, Math.PI * 2); ctx.stroke();
        }

        if (this.tool === 'polygon' && this.poly.length) {
            ctx.lineWidth = 2 * s;
            ctx.strokeStyle = colour;
            ctx.fillStyle = colour + '55';
            ctx.beginPath();
            ctx.moveTo(this.poly[0], this.poly[1]);
            for (let i = 2; i < this.poly.length; i += 2) ctx.lineTo(this.poly[i], this.poly[i + 1]);
            if (this.hover) ctx.lineTo(this.hover[0], this.hover[1]);
            ctx.closePath();
            ctx.fill();
            ctx.stroke();
            for (let i = 0; i < this.poly.length; i += 2) {
                ctx.beginPath();
                ctx.arc(this.poly[i], this.poly[i + 1], (i === 0 ? 5 : 3) * s, 0, Math.PI * 2);
                ctx.fillStyle = i === 0 ? '#ffffff' : colour;
                ctx.fill();
                ctx.stroke();
            }
        }
    }
}
