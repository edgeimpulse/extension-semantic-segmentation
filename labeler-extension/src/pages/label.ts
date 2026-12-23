// Label tab: a queue of samples and the mask editor.

import { Ctx, Sample, SegStatus, emit, getSample, getSampleImage, listAllSamples, statusOf } from '../api/studio';
import { SharedStateConflictError, errorMessage } from '../api/sharedState';
import { MaskEditor, Tool } from '../editor/editor';
import { UNLABELED } from '../masks/config';
import { encodeMask } from '../masks/encode';
import { Mask, countValue } from '../masks/mask';
import { loadSampleMask, saveSampleMask } from '../labels';
import { resizeSample } from '../resize';
import { alertBox, busy, card, clear, formatCount, h, headerCard, icon, spinner } from '../ui/dom';
import { reportHeight } from '../ui/frame';
import { statusBadge } from './overview';

/** Above this many boxes per sample, warn: Studio and the block may get slow. */
const MANY_BOXES = 2000;

type Filter = SegStatus | 'all';

const TOOLS: { tool: Tool; key: string; icon: string; title: string }[] = [
    { tool: 'brush', key: 'b', icon: 'paint-brush', title: 'Brush (B)' },
    { tool: 'eraser', key: 'e', icon: 'eraser', title: 'Eraser: back to unlabeled (E)' },
    { tool: 'polygon', key: 'p', icon: 'draw-polygon', title: 'Polygon (P): click points, click the first point or double-click to close' },
    { tool: 'fill', key: 'f', icon: 'fill-drip', title: 'Fill a connected region (F)' },
];

export class LabelPage {
    private active = false;
    private stale = true;
    private filter: Filter = 'todo';
    private samples: Sample[] = [];
    /** Sample ids in the queue, fixed when the queue is loaded so "next" doesn't jump. */
    private queue: number[] = [];
    private pendingOpen: number | null = null;

    private sample: Sample | null = null;
    private dirty = false;
    private editor: MaskEditor;
    private status: HTMLSelectElement;

    private queueBody = h('div');
    private editorHead = h('div', { class: 'mb-3' });
    private editorAlerts = h('div');
    private toolbar = h('div', { class: 'ei-editor-toolbar mb-3' });
    private stats = h('div', { class: 'text-sm text-muted mt-2' });
    private stageWrap = h('div', { class: 'ei-editor-wrap' });
    private saveBtn: HTMLButtonElement;
    private nextBtn: HTMLButtonElement;
    private statsTimer = 0;

    constructor(private ctx: Ctx, root: HTMLElement) {
        this.editor = new MaskEditor(ctx.cfg);
        this.editor.onChange = () => { this.dirty = true; this.updateStats(); };

        this.status = h('select', { class: 'form-control form-control-sm d-inline-block w-auto mr-2' },
            h('option', { value: 'labeled' }, 'Labeled'),
            h('option', { value: 'review' }, 'Needs review')) as HTMLSelectElement;
        this.saveBtn = h('button', { class: 'btn btn-outline-primary btn-sm', disabled: true }, icon('save', 'mr-1'), 'Save') as HTMLButtonElement;
        this.nextBtn = h('button', { class: 'btn btn-primary btn-sm', disabled: true, title: 'Enter' }, icon('check', 'mr-1'), 'Save & next') as HTMLButtonElement;
        this.saveBtn.addEventListener('click', () => busy(this.saveBtn, () => this.save(false)));
        this.nextBtn.addEventListener('click', () => busy(this.nextBtn, () => this.save(true)));

        const skip = h('button', { class: 'btn btn-link btn-sm mr-2' }, 'Skip') as HTMLButtonElement;
        skip.addEventListener('click', () => this.go(1));

        root.append(
            headerCard('Label',
                'Paint every pixel with one of the classes (pick one with its number key; the Classes tab defines them). ' +
                'Unlabeled pixels block saving: "Rest" gives them all the selected class.'),
            card({ title: 'Queue', body: this.queueBody }),
            card({
                title: 'Mask',
                body: [this.editorHead, this.editorAlerts, this.toolbar, this.stageWrap, this.stats],
                footer: h('div', {}, skip, this.status, this.saveBtn, ' ', this.nextBtn),
            }));
        this.stageWrap.append(h('div', { class: 'text-center text-muted py-5' }, 'Pick a sample from the queue.'));

        ctx.events.addEventListener('samples-changed', () => { this.stale = true; });
        ctx.events.addEventListener('config-changed', () => {
            this.editor.setConfig(ctx.cfg);
            this.renderToolbar();
            if (this.sample && !this.dirty) void this.open(this.sample.id);
        });
        document.addEventListener('keydown', ev => this.key(ev));
        window.addEventListener('beforeunload', ev => { if (this.dirty) ev.preventDefault(); });
        this.renderToolbar();
    }

    show() {
        this.active = true;
        if (this.stale) void this.loadQueue();
        else if (this.pendingOpen !== null) this.consumePending();
    }

    hide() {
        this.active = false;
    }

    /** From the overview's Label button. */
    openSample(id: number) {
        this.pendingOpen = id;
        if (this.active && !this.stale) this.consumePending();
    }

    private consumePending() {
        const id = this.pendingOpen;
        this.pendingOpen = null;
        if (id !== null) this.request(id);
    }

    // ---- queue ------------------------------------------------------------

    private async loadQueue() {
        this.stale = false;
        clear(this.queueBody).append(spinner('Loading samples…'));
        reportHeight();
        try {
            this.samples = await listAllSamples(this.ctx);
        } catch (ex) {
            clear(this.queueBody).append(alertBox('danger', errorMessage(ex)));
            this.stale = true;
            return;
        }
        this.rebuildQueue();
        if (this.pendingOpen !== null) this.consumePending();
        else if (!this.sample && this.queue.length) this.request(this.queue[0]);
        reportHeight();
    }

    private rebuildQueue() {
        // Oldest first: the order photos were taken in.
        this.queue = this.samples
            .filter(s => this.filter === 'all' || statusOf(s) === this.filter)
            .map(s => s.id)
            .sort((a, b) => a - b);
        this.renderQueue();
    }

    private renderQueue() {
        const counts: Record<Filter, number> = { all: this.samples.length, todo: 0, labeled: 0, review: 0 };
        for (const s of this.samples) counts[statusOf(s)]++;

        const filter = h('select', { class: 'form-control form-control-sm d-inline-block w-auto' },
            ...(['todo', 'review', 'labeled', 'all'] as Filter[]).map(f => h('option', { value: f, selected: f === this.filter },
                `${{ todo: 'To label', review: 'Needs review', labeled: 'Labeled', all: 'All' }[f]} (${formatCount(counts[f])})`))) as HTMLSelectElement;
        filter.addEventListener('change', () => { this.filter = filter.value as Filter; this.rebuildQueue(); reportHeight(); });

        const reload = h('button', { class: 'btn btn-link btn-sm', title: 'Reload samples' }, icon('sync')) as HTMLButtonElement;
        reload.addEventListener('click', () => void this.loadQueue());

        const byId = new Map(this.samples.map(s => [s.id, s]));
        const list = h('div', { class: 'list-group ei-queue' }, ...this.queue.map(id => {
            const s = byId.get(id)!;
            const item = h('button', {
                type: 'button',
                class: `list-group-item list-group-item-action py-2 text-sm d-flex justify-content-between align-items-center${this.sample?.id === id ? ' active' : ''}`,
                'data-id': id,
            }, h('span', { class: 'text-truncate mr-2' }, s.filename || `Sample ${id}`), statusBadge(statusOf(s)));
            item.addEventListener('click', () => this.request(id));
            return item;
        }));

        clear(this.queueBody).append(
            h('div', { class: 'd-flex align-items-center mb-3' },
                h('label', { class: 'form-control-label mb-0 mr-2' }, 'Show'), filter,
                h('span', { class: 'ml-auto' }, reload)),
            this.queue.length ? list : h('p', { class: 'text-sm text-muted mb-0' }, 'Nothing here. Upload photos or pick another filter.'));
        list.querySelector('.active')?.scrollIntoView({ block: 'nearest' });
    }

    private markActive() {
        for (const el of this.queueBody.querySelectorAll<HTMLElement>('[data-id]')) {
            el.classList.toggle('active', Number(el.dataset.id) === this.sample?.id);
        }
        this.queueBody.querySelector('.active')?.scrollIntoView({ block: 'nearest' });
    }

    /** Go `step` places along the queue from the current sample. */
    private go(step: number) {
        if (!this.queue.length) return;
        const at = this.sample ? this.queue.indexOf(this.sample.id) : -1;
        const next = at < 0 ? 0 : at + step;
        if (next < 0 || next >= this.queue.length) {
            this.showAlert(alertBox('success', step > 0 ? 'End of the queue.' : 'Start of the queue.'));
            return;
        }
        this.request(this.queue[next]);
    }

    /** Opens a sample, asking first if there are unsaved edits. */
    private request(id: number) {
        if (this.sample?.id === id) return;
        if (!this.dirty) { void this.open(id); return; }
        const discard = h('button', { class: 'btn btn-sm btn-warning ml-3' }, 'Discard changes') as HTMLButtonElement;
        const stay = h('button', { class: 'btn btn-sm btn-link' }, 'Keep editing') as HTMLButtonElement;
        const box = alertBox('warning', h('strong', {}, 'This mask has unsaved changes. '), discard, stay);
        discard.addEventListener('click', () => { this.dirty = false; box.remove(); void this.open(id); });
        stay.addEventListener('click', () => box.remove());
        this.showAlert(box);
    }

    // ---- editor -----------------------------------------------------------

    private showAlert(el: HTMLElement) {
        clear(this.editorAlerts).append(el);
        reportHeight();
    }

    private async open(id: number) {
        const ctx = this.ctx;
        this.dirty = false;
        this.saveBtn.disabled = this.nextBtn.disabled = true;
        clear(this.editorAlerts);
        clear(this.editorHead).append(h('span', { class: 'text-sm text-muted' }, icon('spinner', 'spin-animation mr-1'), ' Loading sample…'));
        try {
            const [sample, blob] = await Promise.all([getSample(ctx, id), getSampleImage(ctx, id)]);
            const bitmap = await createImageBitmap(blob);
            const { width, height } = bitmap;
            const loaded = await loadSampleMask(ctx, sample, width, height);
            this.sample = sample;
            this.editor.load(bitmap, loaded.mask);
            bitmap.close();
            if (!this.stageWrap.contains(this.editor.el)) clear(this.stageWrap).append(this.editor.el);

            this.status.value = statusOf(sample) === 'review' ? 'review' : 'labeled';
            const source = { exact: 'exact mask', boxes: 'decoded from the labels (grid resolution)', empty: 'new' }[loaded.source];
            clear(this.editorHead).append(
                h('div', { class: 'd-flex flex-wrap align-items-center' },
                    h('strong', { class: 'mr-2' }, sample.filename || `Sample ${id}`),
                    statusBadge(statusOf(sample)),
                    h('span', { class: 'text-sm text-muted ml-2' },
                        `${sample.category} · ${width}×${height} · ${source}`),
                    h('span', { class: 'text-sm text-muted ml-auto' }, this.position())));
            const notes: HTMLElement[] = loaded.notes.map(n => h('div', {}, n));
            if (width !== ctx.cfg.imageWidth || height !== ctx.cfg.imageHeight) notes.push(this.sizeNote(id, width, height));
            if (notes.length) this.showAlert(alertBox('info', ...notes));
            this.saveBtn.disabled = this.nextBtn.disabled = false;
            this.markActive();
            this.updateStats();
        } catch (ex) {
            clear(this.editorHead);
            this.showAlert(alertBox('danger', `Could not open sample ${id}: ${errorMessage(ex)}`));
        }
        reportHeight();
    }

    /** The wrong-size note, with a button to replace the sample by a resized copy. */
    private sizeNote(id: number, width: number, height: number): HTMLElement {
        const { imageWidth: w, imageHeight: hh } = this.ctx.cfg;
        const resize = h('button', { class: 'btn btn-sm btn-outline-primary ml-2' }, `Resize to ${w}×${hh}…`) as HTMLButtonElement;
        const note = h('div', {},
            `This image is ${width}×${height}, not ${w}×${hh}. It still works (the grid scales), but every image should have the same size.`,
            resize);
        resize.addEventListener('click', () => {
            if (this.dirty) {
                this.showAlert(alertBox('warning', 'Save or discard your changes first.'));
                return;
            }
            const go = h('button', { class: 'btn btn-sm btn-primary ml-3' }, 'Resize') as HTMLButtonElement;
            const cancel = h('button', { class: 'btn btn-sm btn-link' }, 'Cancel') as HTMLButtonElement;
            const box = alertBox('warning',
                h('div', { class: 'mb-2' },
                    `Studio can't replace an image, so this uploads a copy cropped and resized to ${w}×${hh} ` +
                    '(like the Upload tab does), moves its labels and metadata over, and then deletes this sample.'),
                go, cancel);
            cancel.addEventListener('click', () => this.showAlert(alertBox('info', note)));
            go.addEventListener('click', () => busy(go, async () => {
                cancel.disabled = true;
                try {
                    const res = await resizeSample(this.ctx, id);
                    emit(this.ctx, 'samples-changed');
                    this.sample = null;
                    this.pendingOpen = res.newId;
                    await this.loadQueue();
                    this.showAlert(alertBox(res.warning ? 'warning' : 'success',
                        res.warning || `Resized to ${w}×${hh}. This is the new sample ${res.newId}.`));
                } catch (ex) {
                    this.showAlert(alertBox('danger', `Not resized: ${errorMessage(ex)}`));
                }
            }));
            this.showAlert(box);
        });
        return note;
    }

    private position(): string {
        if (!this.sample) return '';
        const at = this.queue.indexOf(this.sample.id);
        return at < 0 ? 'not in this queue' : `${formatCount(at + 1)} / ${formatCount(this.queue.length)}`;
    }

    private async save(andNext: boolean, overwriteMask = false) {
        const ctx = this.ctx, sample = this.sample, mask = this.editor.getMask();
        if (!sample || !mask) return;
        const unlabeled = countValue(mask, UNLABELED);
        if (unlabeled) {
            this.editor.showUnlabeled || this.editor.toggleUnlabeled();
            this.showAlert(alertBox('warning',
                `${formatCount(unlabeled)} pixels are still unlabeled (highlighted in yellow). Paint them, or use "Rest → ${this.ctx.cfg.classes[this.editor.classId].name}".`));
            return;
        }
        try {
            const res = await saveSampleMask(ctx, sample, mask, this.status.value as SegStatus, { overwriteMask });
            this.dirty = false;
            const local = this.samples.find(s => s.id === sample.id);
            if (local) { local.metadata = sample.metadata; local.boundingBoxes = sample.boundingBoxes; }
            emit(ctx, 'samples-changed');
            this.stale = false; // our own change: the local list is already up to date
            this.renderQueue();

            const notes: (HTMLElement | string)[] = [];
            if (res.warning) notes.push(h('div', {}, res.warning));
            if (res.boxes > MANY_BOXES) notes.push(h('div', {}, `${formatCount(res.boxes)} boxes: very fragmented. Studio may be slow showing this sample; consider smoothing the edges.`));
            if (notes.length) {
                this.showAlert(alertBox('warning', ...notes));
                return; // don't jump past a warning
            }
            if (andNext) this.go(1);
            else this.showAlert(alertBox('success', `Saved: ${formatCount(res.boxes)} boxes${res.exactMaskSaved ? ' and the exact mask' : ''}.`));
        } catch (ex) {
            if (ex instanceof SharedStateConflictError) this.conflict(mask, andNext);
            else this.showAlert(alertBox('danger', `Not saved: ${errorMessage(ex)}`));
        }
    }

    /** Someone else saved this sample's exact mask since we opened it. */
    private conflict(mine: Mask, andNext: boolean) {
        const keep = h('button', { class: 'btn btn-sm btn-primary mr-2' }, 'Keep theirs (reload)') as HTMLButtonElement;
        const over = h('button', { class: 'btn btn-sm btn-outline-danger' }, 'Overwrite with mine') as HTMLButtonElement;
        const box = alertBox('warning',
            h('strong', {}, 'Someone else saved this mask while you were editing. '),
            'Your labels were written, but not your exact mask. Keep theirs to load their mask (then save again so the labels match), ' +
            'or overwrite theirs with yours.',
            h('div', { class: 'mt-3' }, keep, over));
        const sample = this.sample!;
        keep.addEventListener('click', () => busy(keep, async () => {
            await this.ctx.shared.refresh();
            const loaded = await loadSampleMask(this.ctx, sample, mine.width, mine.height);
            this.editor.replaceMask(loaded.mask);
            this.showAlert(alertBox('info', 'Loaded their mask. Review it and save.'));
        }));
        over.addEventListener('click', () => busy(over, () => this.save(andNext, true)));
        this.showAlert(box);
    }

    private updateStats() {
        if (this.statsTimer) return;
        this.statsTimer = window.setTimeout(() => {
            this.statsTimer = 0;
            const mask = this.editor.getMask();
            if (!mask) return;
            const total = mask.width * mask.height;
            const unlabeled = countValue(mask, UNLABELED);
            const parts = this.ctx.cfg.classes.map((c, i) => `${c.name} ${(100 * countValue(mask, i) / total).toFixed(1)}%`);
            if (unlabeled) parts.push(`unlabeled ${(100 * unlabeled / total).toFixed(1)}%`);
            else parts.push(`${formatCount(encodeMask(mask, this.ctx.cfg).boxes.length)} boxes`);
            this.stats.textContent = parts.join(' · ');
        }, 150);
    }

    private renderToolbar() {
        const ed = this.editor, cfg = this.ctx.cfg;
        if (ed.classId >= cfg.classes.length) ed.classId = 0;

        const group = (...els: HTMLElement[]) => h('div', { class: 'btn-group btn-group-sm mr-3 mb-2', role: 'group' }, ...els);
        const toolBtns = TOOLS.map(t => {
            const b = h('button', { type: 'button', class: `btn btn-sm ${ed.tool === t.tool ? 'btn-primary' : 'btn-outline-primary'}`, title: t.title }, icon(t.icon)) as HTMLButtonElement;
            b.addEventListener('click', () => { ed.setTool(t.tool); this.renderToolbar(); });
            return b;
        });
        const sam = h('button', { type: 'button', class: 'btn btn-sm btn-outline-secondary', disabled: true, title: 'Click-to-segment with SAM: coming next' },
            icon('magic', 'mr-1'), 'SAM');

        const classBtns = cfg.classes.map((c, i) => {
            const b = h('button', {
                type: 'button', title: `${c.name}${c.description ? `: ${c.description}` : ''}${i < 10 ? ` (${(i + 1) % 10})` : ''}`,
                class: `btn btn-sm ${ed.classId === i ? 'btn-dark' : 'btn-outline-secondary'}`,
            }, h('span', { class: 'ei-swatch mr-1', style: `background:${c.color}` }), c.name,
                i < 10 ? h('span', { class: 'ei-kbd ml-1' }, String((i + 1) % 10)) : null) as HTMLButtonElement;
            b.addEventListener('click', () => { ed.classId = i; this.renderToolbar(); });
            return b;
        });

        const size = h('input', { type: 'range', min: 1, max: 80, value: ed.brushRadius, class: 'ei-range', title: 'Brush size ([ and ])' }) as HTMLInputElement;
        size.addEventListener('input', () => { ed.brushRadius = Number(size.value); });
        const opacity = h('input', { type: 'range', min: 0, max: 100, value: 50, class: 'ei-range', title: 'Mask opacity' }) as HTMLInputElement;
        opacity.addEventListener('input', () => ed.setOpacity(Number(opacity.value) / 100));

        const undo = h('button', { type: 'button', class: 'btn btn-sm btn-outline-secondary', title: 'Undo (Ctrl/Cmd+Z)' }, icon('undo'));
        undo.addEventListener('click', () => ed.undo());
        const redo = h('button', { type: 'button', class: 'btn btn-sm btn-outline-secondary', title: 'Redo (Shift+Ctrl/Cmd+Z)' }, icon('redo'));
        redo.addEventListener('click', () => ed.redo());
        const highlight = h('button', {
            type: 'button', title: 'Highlight unlabeled pixels (U)',
            class: `btn btn-sm ${ed.showUnlabeled ? 'btn-warning' : 'btn-outline-secondary'}`,
        }, icon('eye', 'mr-1'), 'Unlabeled');
        highlight.addEventListener('click', () => { ed.toggleUnlabeled(); this.renderToolbar(); });
        const current = cfg.classes[ed.classId];
        const rest = h('button', { type: 'button', class: 'btn btn-sm btn-outline-secondary', title: `Every unlabeled pixel becomes ${current.name} (R)` }, `Rest → ${current.name}`);
        rest.addEventListener('click', () => this.fillRest());

        clear(this.toolbar).append(
            h('div', { class: 'd-flex flex-wrap align-items-center' },
                group(...toolBtns, sam),
                group(...classBtns),
                group(undo, redo, highlight, rest)),
            h('div', { class: 'd-flex flex-wrap align-items-center text-sm' },
                h('label', { class: 'mb-0 mr-2' }, 'Brush'), size,
                h('label', { class: 'mb-0 ml-4 mr-2' }, 'Opacity'), opacity,
                h('span', { class: 'ml-4 text-muted' },
                    h('span', { class: 'ei-swatch mr-1', style: `background:${current.color}` }),
                    h('strong', {}, current.name), current.description ? `: ${current.description}` : '')));
    }

    private fillRest() {
        const cfg = this.ctx.cfg, id = this.editor.classId;
        const n = this.editor.fillUnlabeled(id);
        this.showAlert(alertBox('info', n
            ? `${formatCount(n)} unlabeled pixels set to ${cfg.classes[id].name}.`
            : 'No unlabeled pixels left.'));
    }

    private key(ev: KeyboardEvent) {
        if (!this.active || !this.sample) return;
        const t = ev.target as HTMLElement;
        if (t && (t.tagName === 'INPUT' || t.tagName === 'SELECT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
        const ed = this.editor, mod = ev.metaKey || ev.ctrlKey, k = ev.key.toLowerCase();

        if (mod && k === 'z') { ev.preventDefault(); ev.shiftKey ? ed.redo() : ed.undo(); return; }
        if (mod && k === 'y') { ev.preventDefault(); ed.redo(); return; }
        if (mod || ev.altKey) return;

        if (ed.tool === 'polygon' && ed.drawingPolygon) {
            if (k === 'escape') { ev.preventDefault(); ed.cancelPolygon(); return; }
            if (k === 'backspace') { ev.preventDefault(); ed.popVertex(); return; }
            if (k === 'enter') { ev.preventDefault(); ed.closePolygon(); return; }
        }
        const tool = TOOLS.find(x => x.key === k);
        if (tool) { ed.setTool(tool.tool); this.renderToolbar(); return; }
        if (/^[0-9]$/.test(k)) {
            const id = (Number(k) + 9) % 10; // 1..9 -> 0..8, 0 -> 9
            if (id < this.ctx.cfg.classes.length) { ed.classId = id; this.renderToolbar(); }
            return;
        }
        if (k === '[' || k === ']') { ed.brushRadius = Math.max(1, Math.min(80, ed.brushRadius + (k === ']' ? 2 : -2))); this.renderToolbar(); return; }
        if (k === 'u') { ed.toggleUnlabeled(); this.renderToolbar(); return; }
        if (k === 'r') { this.fillRest(); return; }
        if (k === 'enter' && !this.nextBtn.disabled) { ev.preventDefault(); this.nextBtn.click(); return; }
        if (k === 'arrowright') { this.go(1); return; }
        if (k === 'arrowleft') { this.go(-1); return; }
    }
}
