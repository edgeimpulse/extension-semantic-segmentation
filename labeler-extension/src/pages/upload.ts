// Upload & import tab: phone photos (unlabeled) and mask datasets (zip).

import { Ctx, Sample, SegStatus, emit, listAllSamples } from '../api/studio';
import { UploadCategory, uploadImage } from '../api/ingestion';
import { errorMessage } from '../api/sharedState';
import { normalizeImage } from '../images/normalize';
import { Analysis, ItemResult, analyseZip, runImport } from '../import/run';
import { suggestMapping, rgbHex } from '../masks/import/sources';
import { alertBox, busy, card, clear, formatCount, h, headerCard, icon, progressBar } from '../ui/dom';
import { reportHeight } from '../ui/frame';
import { isWrongSize, resizeSample } from '../resize';

let fieldSeq = 0;

function field(label: string, control: HTMLElement, help?: string): HTMLElement {
    const id = `f${++fieldSeq}`;
    control.id = id;
    return h('div', { class: 'form-group mb-3' },
        h('label', { class: 'form-control-label', for: id }, label),
        control,
        help ? h('small', { class: 'form-text text-muted' }, help) : null);
}

function select<T extends string>(options: [T, string][], value: T): HTMLSelectElement {
    return h('select', { class: 'form-control form-control-sm' },
        ...options.map(([v, t]) => h('option', { value: v, selected: v === value }, t))) as HTMLSelectElement;
}

function checkbox(label: string, checked: boolean): { wrap: HTMLElement; input: HTMLInputElement } {
    const id = `f${++fieldSeq}`;
    const input = h('input', { type: 'checkbox', class: 'custom-control-input', id, checked }) as HTMLInputElement;
    return {
        input,
        wrap: h('div', { class: 'custom-control custom-checkbox mb-3' },
            input, h('label', { class: 'custom-control-label text-sm', for: id }, label)),
    };
}

function today(): string {
    return new Date().toISOString().slice(0, 10);
}

/** Runs `fn` over `items` with at most `n` in flight. */
async function pool<T>(items: T[], n: number, fn: (item: T) => Promise<void>) {
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
        while (next < items.length) await fn(items[next++]);
    }));
}

const CATEGORIES: [UploadCategory, string][] = [
    ['training', 'Training'], ['testing', 'Test'], ['split', 'Split automatically (80/20)'],
];

export class UploadPage {
    constructor(private ctx: Ctx, root: HTMLElement) {
        root.append(
            headerCard('Upload & import',
                'Add phone or robot-camera photos to label here, or import masks you made in CVAT, a COCO tool or as PNGs.'),
            this.photosCard(),
            this.importCard(),
            this.resizeCard);
        ctx.events.addEventListener('samples-changed', () => { this.resizeStale = true; });
    }

    private resizeCard = h('div');
    private resizeStale = true;
    private resizing = false;

    show() {
        if (this.resizeStale && !this.resizing) void this.loadResize();
    }

    // ---- Photos ---------------------------------------------------------

    private photosCard(): HTMLElement {
        const ctx = this.ctx;
        const files = h('input', { type: 'file', class: 'form-control form-control-sm', accept: 'image/*', multiple: true }) as HTMLInputElement;
        const session = h('input', { class: 'form-control form-control-sm', value: `phone-${today()}` }) as HTMLInputElement;
        const source = select([['phone', 'Phone'], ['usbcam', 'USB camera (robot)'], ['other', 'Other']], 'phone');
        const category = select(CATEGORIES, 'training');
        const dedupe = checkbox('Skip images that are already in the project', true);
        const btn = h('button', { class: 'btn btn-primary btn-sm', disabled: true }, icon('upload', 'mr-1'), 'Upload') as HTMLButtonElement;
        const progress = progressBar();
        const log = h('div', { class: 'mt-3' });

        files.addEventListener('change', () => {
            const n = files.files?.length || 0;
            btn.disabled = !n;
            btn.lastChild!.textContent = n ? `Upload ${n} photo${n === 1 ? '' : 's'}` : 'Upload';
        });

        btn.addEventListener('click', () => busy(btn, async () => {
            const list = Array.from(files.files || []);
            const sessionName = session.value.trim() || `phone-${today()}`;
            clear(log);
            let done = 0, ok = 0;
            const errors: HTMLElement[] = [];
            progress.set(0, list.length);
            reportHeight();
            await pool(list, 3, async (f) => {
                try {
                    const img = await normalizeImage(f, ctx.cfg.imageWidth, ctx.cfg.imageHeight);
                    const name = f.name.replace(/\.[^.]+$/, '') + '.jpg';
                    await uploadImage(ctx, img.blob, name, {
                        category: category.value as UploadCategory,
                        disallowDuplicates: dedupe.input.checked,
                        metadata: {
                            source: source.value, session: sessionName, seg_status: 'todo',
                            original_name: f.name, original_size: `${img.sourceWidth}x${img.sourceHeight}`,
                        },
                    });
                    ok++;
                } catch (ex) {
                    errors.push(h('li', {}, h('strong', {}, f.name), ': ', errorMessage(ex)));
                }
                progress.set(++done, list.length);
            });
            log.append(alertBox(errors.length ? 'warning' : 'success',
                `Uploaded ${formatCount(ok)} of ${formatCount(list.length)} photos to session "${sessionName}".`,
                errors.length ? h('ul', { class: 'mb-0 mt-2' }, ...errors) : null));
            if (ok) emit(ctx, 'samples-changed');
            files.value = '';
            files.dispatchEvent(new Event('change'));
            reportHeight();
        }));

        return card({
            title: 'Upload photos',
            body: [
                h('p', { class: 'text-sm' },
                    `Photos are turned upright (EXIF), centre-cropped to ${ctx.cfg.imageWidth}:${ctx.cfg.imageHeight} and resized to ` +
                    `${ctx.cfg.imageWidth} x ${ctx.cfg.imageHeight} JPEG, like the robot camera. Hold the phone landscape at robot ` +
                    'height (10–30 cm), camera tilted slightly down. Keep each session (room, day) in one dataset: put whole ' +
                    'sessions in Test rather than splitting them, or the test score will be optimistic.'),
                h('div', { class: 'row' },
                    h('div', { class: 'col-12 col-lg-6' }, field('Photos', files)),
                    h('div', { class: 'col-12 col-lg-6' }, field('Session', session, 'Stored as metadata; use one per room or capture run.'))),
                h('div', { class: 'row' },
                    h('div', { class: 'col-12 col-lg-6' }, field('Source', source)),
                    h('div', { class: 'col-12 col-lg-6' }, field('Dataset', category))),
                dedupe.wrap,
                progress.el,
                log,
            ],
            footer: btn,
        });
    }

    // ---- Resize -------------------------------------------------------

    private async loadResize() {
        this.resizeStale = false;
        let wrong: Sample[];
        try {
            wrong = (await listAllSamples(this.ctx)).filter(s => isWrongSize(this.ctx, s));
        } catch (ex) {
            this.resizeStale = true;
            this.renderResize(alertBox('danger', errorMessage(ex)));
            return;
        }
        if (!wrong.length) { clear(this.resizeCard); reportHeight(); return; }
        this.renderResize(this.resizeBody(wrong));
    }

    private renderResize(body: HTMLElement) {
        clear(this.resizeCard).append(card({ title: 'Resize existing images', body }));
        reportHeight();
    }

    private resizeBody(wrong: Sample[]): HTMLElement {
        const ctx = this.ctx;
        const { imageWidth: w, imageHeight: hh } = ctx.cfg;
        const sizes = new Map<string, number>();
        for (const s of wrong) {
            const k = `${s.imageDimensions!.width}×${s.imageDimensions!.height}`;
            sizes.set(k, (sizes.get(k) || 0) + 1);
        }
        const btn = h('button', { class: 'btn btn-primary btn-sm' }, icon('compress', 'mr-1'),
            `Resize ${formatCount(wrong.length)} image${wrong.length === 1 ? '' : 's'}…`) as HTMLButtonElement;
        const confirm = h('div');
        const progress = progressBar();
        const log = h('div', { class: 'mt-3' });

        btn.addEventListener('click', () => {
            const go = h('button', { class: 'btn btn-sm btn-primary ml-3' }, 'Resize') as HTMLButtonElement;
            const cancel = h('button', { class: 'btn btn-sm btn-link' }, 'Cancel') as HTMLButtonElement;
            cancel.addEventListener('click', () => { clear(confirm); btn.disabled = false; reportHeight(); });
            go.addEventListener('click', () => {
                clear(confirm);
                void this.runResize(wrong, btn, progress, log);
            });
            btn.disabled = true;
            clear(confirm).append(alertBox('warning',
                h('div', { class: 'mb-2' },
                    `Each one is replaced: a copy cropped and resized to ${w}×${hh} is uploaded with the same labels, ` +
                    'dataset and metadata, then the original is deleted. Samples with labels that are not classes are skipped.'),
                go, cancel));
            reportHeight();
        });

        return h('div', {},
            h('p', { class: 'text-sm' },
                `${formatCount(wrong.length)} sample${wrong.length === 1 ? ' is' : 's are'} not ${w}×${hh} (`,
                [...sizes].map(([k, n]) => `${formatCount(n)} × ${k}`).join(', '),
                `), probably added in Studio. Studio can't replace an image, so each is re-uploaded with the same centre crop ` +
                'and resize as photo uploads, its mask cropped the same way, and the original deleted.'),
            confirm,
            h('div', { class: 'text-right' }, btn),
            progress.el,
            log);
    }

    private async runResize(wrong: Sample[], btn: HTMLButtonElement, progress: ReturnType<typeof progressBar>, log: HTMLElement) {
        this.resizing = true;
        clear(log);
        const errors: HTMLElement[] = [], warnings: HTMLElement[] = [];
        let done = 0, ok = 0;
        progress.set(0, wrong.length, `Resizing 0 / ${formatCount(wrong.length)}`);
        reportHeight();
        await pool(wrong, 3, async (s) => {
            const name = s.filename || `Sample ${s.id}`;
            try {
                const res = await resizeSample(this.ctx, s.id);
                ok++;
                if (res.warning) warnings.push(h('li', {}, h('strong', {}, name), ': ', res.warning));
            } catch (ex) {
                errors.push(h('li', {}, h('strong', {}, name), ': ', errorMessage(ex)));
            }
            progress.set(++done, wrong.length, `Resizing ${formatCount(done)} / ${formatCount(wrong.length)}`);
        });
        this.resizing = false;
        this.resizeStale = true;
        const problems = [...errors, ...warnings];
        log.append(alertBox(problems.length ? 'warning' : 'success',
            `Resized ${formatCount(ok)} of ${formatCount(wrong.length)} samples.`,
            problems.length ? h('ul', { class: 'mb-0 mt-2' }, ...problems) : null,
            errors.length ? h('div', { class: 'mt-2' }, 'The others were left as they were. Open this tab again to retry them.') : null));
        btn.disabled = true;
        if (ok) emit(this.ctx, 'samples-changed');
        reportHeight();
    }

    // ---- Import ---------------------------------------------------------

    private importCard(): HTMLElement {
        const ctx = this.ctx;
        const file = h('input', { type: 'file', class: 'form-control form-control-sm', accept: '.zip,application/zip' }) as HTMLInputElement;
        const analyseBtn = h('button', { class: 'btn btn-primary btn-sm', disabled: true }, icon('search', 'mr-1'), 'Read zip') as HTMLButtonElement;
        const progress = progressBar();
        const result = h('div');

        file.addEventListener('change', () => { analyseBtn.disabled = !file.files?.length; clear(result); reportHeight(); });

        analyseBtn.addEventListener('click', () => busy(analyseBtn, async () => {
            clear(result);
            try {
                const a = await analyseZip(ctx, file.files![0], (d, t) => progress.set(d, t, `Reading masks ${d} / ${t}`));
                result.append(this.mappingForm(a));
            } catch (ex) {
                result.append(alertBox('danger', errorMessage(ex)));
            }
            reportHeight();
        }));

        return card({
            title: 'Import masks',
            body: [
                h('p', { class: 'text-sm mb-2' }, 'Upload one zip containing the images and their masks. Supported layouts:'),
                h('ul', { class: 'text-sm' },
                    h('li', {}, h('strong', {}, 'CVAT "Segmentation mask 1.1"'), ' exported with images: ',
                        h('code', {}, 'labelmap.txt'), ', ', h('code', {}, 'SegmentationClass/*.png'), ', ', h('code', {}, 'JPEGImages/*')),
                    h('li', {}, h('strong', {}, 'COCO 1.0'), ' (polygons or RLE): one ', h('code', {}, '.json'), ' plus the images'),
                    h('li', {}, h('strong', {}, 'PNG masks'), ': images anywhere, masks with the same name in ', h('code', {}, 'masks/'),
                        '. Grey value N = class N (optional ', h('code', {}, 'classes.txt'), ', one name per line), or colours matching the class colours.')),
                h('p', { class: 'text-sm' }, 'Images and masks get the same crop and resize. You choose how each imported label maps to a class before anything is uploaded.'),
                field('Zip file', file),
                progress.el,
                result,
            ],
            footer: analyseBtn,
        });
    }

    private mappingForm(a: Analysis): HTMLElement {
        const ctx = this.ctx;
        const mapping = suggestMapping(a.reg.labels, ctx.cfg);
        const total = a.reg.labels.reduce((s, l) => s + l.pixels, 0) || 1;

        const rows = a.reg.labels.map((l, i) => {
            const sel = h('select', { class: 'form-control form-control-sm' },
                ...ctx.cfg.classes.map((c, k) => h('option', { value: String(k), selected: k === mapping[i] }, c.name))) as HTMLSelectElement;
            sel.addEventListener('change', () => { mapping[i] = Number(sel.value); });
            return h('tr', {},
                h('td', {}, l.rgb ? h('span', { class: 'ei-swatch mr-2', style: `background:${rgbHex(l.rgb)}` }) : null, l.name),
                h('td', { class: 'text-right' }, `${(100 * l.pixels / total).toFixed(1)}%`),
                h('td', { style: 'min-width:180px' }, sel));
        });

        const category = select(CATEGORIES, 'training');
        const status = select<SegStatus>([['labeled', 'Labeled'], ['review', 'Needs review']], 'labeled');
        const session = h('input', { class: 'form-control form-control-sm', value: `import-${a.plan.format}-${today()}` }) as HTMLInputElement;
        const dedupe = checkbox('Skip images that are already in the project', true);
        const btn = h('button', { class: 'btn btn-primary btn-sm', disabled: !a.items.length },
            icon('file-import', 'mr-1'), `Import ${a.items.length} image${a.items.length === 1 ? '' : 's'}`) as HTMLButtonElement;
        const progress = progressBar();
        const log = h('div', { class: 'mt-3' });

        btn.addEventListener('click', () => busy(btn, async () => {
            clear(log);
            const failed: ItemResult[] = [];
            let ok = 0;
            await runImport(ctx, a, mapping, {
                category: category.value as UploadCategory,
                status: status.value as SegStatus,
                session: session.value.trim() || `import-${today()}`,
                disallowDuplicates: dedupe.input.checked,
            }, (r, d, t) => {
                if (r.ok) ok++; else failed.push(r);
                progress.set(d, t, `Importing ${d} / ${t}`);
            });
            log.append(alertBox(failed.length ? 'warning' : 'success',
                `Imported ${formatCount(ok)} of ${formatCount(a.items.length)} images.`,
                failed.length ? h('ul', { class: 'mb-0 mt-2' }, ...failed.map(f => h('li', {}, h('strong', {}, f.stem), ': ', f.message))) : null));
            if (ok) emit(ctx, 'samples-changed');
            btn.disabled = true; // analysis is single-use: masks were consumed
            reportHeight();
        }));

        return h('div', { class: 'mt-4' },
            alertBox(a.items.length ? 'info' : 'warning',
                h('strong', {}, `${a.plan.format.toUpperCase()} layout: `),
                `${formatCount(a.items.length)} image/mask pairs ready.`,
                a.problems.length ? h('details', { class: 'mt-2' },
                    h('summary', {}, `${a.problems.length} issue${a.problems.length === 1 ? '' : 's'}`),
                    h('ul', { class: 'mb-0' }, ...a.problems.slice(0, 200).map(p => h('li', {}, p)))) : null),
            a.reg.labels.length ? h('div', { class: 'table-responsive' },
                h('table', { class: 'table table-sm align-items-center' },
                    h('thead', { class: 'thead-light' }, h('tr', {},
                        h('th', {}, 'Imported label'), h('th', { class: 'text-right' }, 'Pixels'), h('th', {}, 'Class'))),
                    h('tbody', {}, ...rows))) : null,
            h('div', { class: 'row mt-3' },
                h('div', { class: 'col-12 col-lg-4' }, field('Dataset', category)),
                h('div', { class: 'col-12 col-lg-4' }, field('Status', status, 'Needs review puts them in the Label queue to check.')),
                h('div', { class: 'col-12 col-lg-4' }, field('Session', session))),
            dedupe.wrap,
            h('div', { class: 'text-right' }, btn),
            progress.el,
            log);
    }
}
