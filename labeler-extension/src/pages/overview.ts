// Overview tab: project checks, progress metrics, the class list and the
// sample table.

import { Ctx, Sample, SegStatus, emit, labelUsage, listAllSamples, statusOf } from '../api/studio';
import { errorMessage } from '../api/sharedState';
import { alertBox, busy, card, clear, formatCount, h, headerCard, icon, spinner } from '../ui/dom';
import { reportHeight } from '../ui/frame';

const PAGE_SIZE = 50;

const STATUS_BADGE: Record<SegStatus, [string, string]> = {
    todo: ['badge-secondary', 'to label'],
    labeled: ['badge-success', 'labeled'],
    review: ['badge-warning', 'needs review'],
};

export function statusBadge(s: SegStatus): HTMLElement {
    const [cls, text] = STATUS_BADGE[s];
    return h('span', { class: `badge ${cls}` }, text);
}

export class OverviewPage {
    private samples: Sample[] | null = null;
    private stale = true;
    private filter: SegStatus | 'all' = 'all';
    private page = 0;
    private body = h('div');

    constructor(private ctx: Ctx, root: HTMLElement) {
        root.append(
            headerCard('Segmentation Labeler',
                `Label segmentation masks for "${ctx.projectName}" with your own classes, and import masks from CVAT, COCO or PNG. ` +
                'Masks are saved as run-boxes that the segmentation learning block decodes.'),
            this.body);
        ctx.events.addEventListener('samples-changed', () => { this.stale = true; });
        ctx.events.addEventListener('config-changed', () => { this.stale = true; if (this.samples) this.render(); });
    }

    show() {
        if (this.stale) void this.load();
    }

    private async load() {
        this.stale = false;
        clear(this.body).append(card({ title: 'Dataset', body: spinner('Loading samples…') }));
        reportHeight();
        try {
            this.samples = await listAllSamples(this.ctx);
            this.render();
        } catch (ex) {
            clear(this.body).append(card({ title: 'Dataset', body: alertBox('danger', errorMessage(ex)) }));
            this.stale = true;
        }
        reportHeight();
    }

    private render() {
        const samples = this.samples || [];
        clear(this.body).append(...this.notices(), this.metrics(samples), this.classes(samples), this.table(samples));
        reportHeight();
    }

    private notices(): HTMLElement[] {
        const out: HTMLElement[] = [];
        const ctx = this.ctx;
        if (ctx.labelingMethod !== 'object_detection') {
            const btn = h('button', { class: 'btn btn-warning btn-sm ml-3' }, 'Switch to bounding boxes') as HTMLButtonElement;
            const box = alertBox('warning',
                h('strong', {}, 'This project is not labeled with bounding boxes. '),
                'Masks are stored as bounding boxes so the learning block can read them. Switch the project\'s ' +
                'labeling method to "Bounding boxes (object detection)" before labeling.', btn);
            btn.addEventListener('click', () => busy(btn, async () => {
                try {
                    await ctx.api.projects.updateProject(ctx.projectId, { labelingMethod: 'object_detection' });
                    ctx.labelingMethod = 'object_detection';
                    box.replaceWith(alertBox('success', 'Labeling method set to bounding boxes.'));
                } catch (ex) {
                    box.append(h('div', { class: 'mt-2' }, errorMessage(ex)));
                }
                reportHeight();
            }));
            out.push(box);
        }
        if (!ctx.shared.available) {
            out.push(alertBox('info',
                h('strong', {}, 'Shared state is not available. '),
                ctx.embedded
                    ? `Studio refused it: ${ctx.shared.reason}. `
                    : 'It only works when the extension is opened from inside Studio. ',
                'Labels and classes are still saved, but the exact full-resolution masks are not; ' +
                'reopening a sample restores it from the boxes at grid resolution.'));
        }
        if (ctx.cfg.pending) {
            const open = h('button', { class: 'btn btn-warning btn-sm ml-3' }, 'Open Classes') as HTMLButtonElement;
            open.addEventListener('click', () => emit(ctx, 'open-classes'));
            out.push(alertBox('warning',
                h('strong', {}, 'A class change is still being applied to existing labels. '),
                'Labeling works meanwhile; continue the update from the Classes tab.', open));
        }
        if (ctx.cfgError) {
            out.push(alertBox('warning', h('strong', {}, 'Saved class settings could not be read; using the defaults. '), ctx.cfgError));
        }
        if (!out.length) return [];
        return [h('div', { class: 'mt-4' }, ...out)];
    }

    private metrics(samples: Sample[]): HTMLElement {
        const counts = { todo: 0, labeled: 0, review: 0 };
        let training = 0;
        for (const s of samples) {
            counts[statusOf(s)]++;
            if (s.category === 'training') training++;
        }
        const pct = samples.length ? Math.round(100 * counts.labeled / samples.length) : 0;
        const metric = (color: string, ic: string, label: string, value: string) =>
            h('div', { class: 'ei-metric' },
                h('span', { class: 'ei-metric-badge', style: `background:${color}` }, icon(ic)),
                h('span', {}, h('span', { class: 'ei-label' }, label), h('span', { class: 'ei-metric-value' }, value)));
        return card({
            title: 'Progress',
            body: h('div', { class: 'ei-metric-grid' },
                metric('#5e72e4', 'images', 'Images', formatCount(samples.length)),
                metric('#2dce89', 'check', 'Labeled', `${formatCount(counts.labeled)} (${pct}%)`),
                metric('#8898aa', 'paint-brush', 'To label', formatCount(counts.todo)),
                metric('#fb6340', 'eye', 'Needs review', formatCount(counts.review)),
                metric('#11cdef', 'random', 'Train / test', `${formatCount(training)} / ${formatCount(samples.length - training)}`)),
        });
    }

    private classes(samples: Sample[]): HTMLElement {
        const ctx = this.ctx, cfg = ctx.cfg;
        const used = labelUsage(samples);
        const unknown = [...used].filter(([name]) => !cfg.classes.some(c => c.name === name));
        const edit = h('button', { class: 'btn btn-secondary btn-sm' }, icon('pen', 'mr-1'), 'Edit classes') as HTMLButtonElement;
        edit.addEventListener('click', () => emit(ctx, 'open-classes'));
        const tbody = h('tbody', {}, ...cfg.classes.map((c, i) => h('tr', {},
            h('td', { class: 'text-muted' }, String(i)),
            h('td', { class: 'text-nowrap' }, h('span', { class: 'ei-swatch mr-2', style: `background:${c.color}` }), h('strong', {}, c.name),
                i === cfg.defaultClass ? h('span', { class: 'badge badge-secondary ml-2' }, 'default') : null,
                i === cfg.ignoreClass ? h('span', { class: 'badge badge-secondary ml-2' }, 'ignore') : null),
            h('td', { class: 'text-sm text-muted' }, c.description || ''),
            h('td', { class: 'text-right' }, i === cfg.defaultClass ? '–' : formatCount(used.get(c.name) || 0)))));
        return card({
            title: 'Classes',
            actions: edit,
            body: [
                h('p', { class: 'text-sm' },
                    `Label grid: ${cfg.gridCols} x ${cfg.gridRows} cells. Uploaded photos are resized to ` +
                    `${cfg.imageWidth} x ${cfg.imageHeight}.`),
                h('div', { class: 'table-responsive' },
                    h('table', { class: 'table table-sm align-items-center' },
                        h('thead', { class: 'thead-light' }, h('tr', {},
                            h('th', {}, 'Id'), h('th', {}, 'Class'), h('th', {}, 'Description'), h('th', { class: 'text-right' }, 'Samples'))),
                        tbody)),
                unknown.length ? alertBox('warning',
                    h('strong', {}, 'Some boxes use labels that are not classes, so the extension ignores them: '),
                    unknown.map(([name, n]) => `${name} (${formatCount(n)} samples)`).join(', '),
                    '. Add them on the Classes tab.') : null,
            ],
        });
    }

    private table(samples: Sample[]): HTMLElement {
        const filtered = this.filter === 'all' ? samples : samples.filter(s => statusOf(s) === this.filter);
        const pages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
        this.page = Math.min(this.page, pages - 1);
        const rows = filtered.slice(this.page * PAGE_SIZE, (this.page + 1) * PAGE_SIZE);

        const select = h('select', { class: 'form-control form-control-sm' },
            ...(['all', 'todo', 'review', 'labeled'] as const).map(v =>
                h('option', { value: v, selected: v === this.filter }, v === 'all' ? 'All samples' : STATUS_BADGE[v][1]))) as HTMLSelectElement;
        select.addEventListener('change', () => { this.filter = select.value as SegStatus | 'all'; this.page = 0; this.render(); });

        const refresh = h('button', { class: 'btn btn-secondary btn-sm ml-2', title: 'Reload' }, icon('sync')) as HTMLButtonElement;
        refresh.addEventListener('click', () => void this.load());

        const tbody = h('tbody');
        for (const s of rows) {
            const open = h('button', { class: 'btn btn-primary btn-sm' }, 'Label');
            open.addEventListener('click', () => emit(this.ctx, 'open-sample', s.id));
            tbody.append(h('tr', {},
                h('td', { class: 'text-muted' }, String(s.id)),
                h('td', { class: 'text-truncate', style: 'max-width:280px' }, s.filename),
                h('td', {}, s.category),
                h('td', {}, s.metadata?.session || ''),
                h('td', {}, statusBadge(statusOf(s))),
                h('td', { class: 'text-right' }, formatCount((s.boundingBoxes || []).length)),
                h('td', { class: 'text-right' }, open)));
        }

        const pager = pages > 1 ? h('div', { class: 'd-flex align-items-center justify-content-end' },
            h('span', { class: 'text-sm text-muted mr-3' }, `Page ${this.page + 1} of ${pages}`),
            this.pageBtn('chevron-left', this.page > 0, -1),
            this.pageBtn('chevron-right', this.page < pages - 1, 1)) : null;

        return card({
            title: `Samples (${formatCount(filtered.length)})`,
            actions: h('div', { class: 'd-flex' }, select, refresh),
            body: filtered.length
                ? [h('div', { class: 'table-responsive' },
                    h('table', { class: 'table table-sm align-items-center table-flush' },
                        h('thead', { class: 'thead-light' }, h('tr', {},
                            h('th', {}, 'Id'), h('th', {}, 'File'), h('th', {}, 'Category'), h('th', {}, 'Session'),
                            h('th', {}, 'Status'), h('th', { class: 'text-right' }, 'Boxes'), h('th', {}))),
                        tbody)), pager]
                : h('div', { class: 'text-center text-muted py-5' },
                    samples.length ? 'No samples with this status.' : 'No images yet. Add some under Upload & import.'),
        });
    }

    private pageBtn(ic: string, enabled: boolean, delta: number): HTMLElement {
        const b = h('button', { class: 'btn btn-secondary btn-sm', disabled: !enabled }, icon(ic));
        b.addEventListener('click', () => { this.page += delta; this.render(); });
        return b;
    }
}
