// Classes tab: the classes labelers paint with, the default and ignore class
// and the label grid. Changes that affect saved labels (rename, merge, new
// default class or grid) are applied to every labeled sample; see migrate.ts.

import { ConfigConflictError, Ctx, Sample, emit, labelUsage, listAllSamples, loadConfig, saveConfig, statusOf } from '../api/studio';
import { errorMessage } from '../api/sharedState';
import { MAX_CLASSES, NAME_RE, PRESETS, SegConfig, needsMigration, parseConfig, withoutPending } from '../masks/config';
import { maskKey } from '../masks/rle';
import { MigrationFailure, runMigration, samplesToMigrate } from '../migrate';
import { alertBox, busy, card, clear, formatCount, h, headerCard, icon, progressBar, spinner } from '../ui/dom';
import { reportHeight } from '../ui/frame';

const NEW_COLOURS = ['#11cdef', '#fb6340', '#ffd600', '#5e72e4', '#f3a4b5', '#2bffc6', '#8965e0', '#2dce89', '#f5365c', '#172b4d'];

interface Row {
    /** Index in the saved config, or -1 for a class added in this draft. */
    origin: number;
    name: string;
    color: string;
    description: string;
}

interface Draft {
    rows: Row[];
    defaultRow: Row;
    ignoreRow: Row | null;
    /** Removed classes of the saved config -> the row their pixels go to. */
    mergeInto: Map<number, Row>;
    gridCols: number;
    gridRows: number;
    imageWidth: number;
    imageHeight: number;
}

interface Built {
    cfg: SegConfig;
    /** Saved class id -> draft class id. */
    map: number[];
}

export class ClassesPage {
    private samples: Sample[] = [];
    private stale = true;
    private running = false;
    private draft!: Draft;
    private body = h('div');
    private migrationMsg = h('div');

    constructor(private ctx: Ctx, root: HTMLElement) {
        root.append(
            headerCard('Classes',
                'The classes labelers paint with. The learning block takes them from the project\'s labels, so there is ' +
                'no list to copy. Changes are shared with everyone using the extension in this project.'),
            this.body);
        ctx.events.addEventListener('samples-changed', () => { this.stale = true; });
        ctx.events.addEventListener('config-changed', () => {
            if (this.running) return;
            this.resetDraft();
            this.render();
        });
        this.resetDraft();
    }

    show() {
        if (this.stale) void this.load();
    }

    private async load() {
        this.stale = false;
        clear(this.body).append(card({ title: 'Classes', body: spinner('Loading samples…') }));
        reportHeight();
        try {
            this.samples = await listAllSamples(this.ctx);
            this.render();
        } catch (ex) {
            clear(this.body).append(card({ title: 'Classes', body: alertBox('danger', errorMessage(ex)) }));
            this.stale = true;
        }
        reportHeight();
    }

    private get saved(): SegConfig {
        return withoutPending(this.ctx.cfg);
    }

    private resetDraft() {
        const cfg = this.saved;
        const rows = cfg.classes.map((c, i) => ({ origin: i, name: c.name, color: c.color, description: c.description || '' }));
        this.draft = {
            rows,
            defaultRow: rows[cfg.defaultClass],
            ignoreRow: cfg.ignoreClass === undefined ? null : rows[cfg.ignoreClass],
            mergeInto: new Map(),
            gridCols: cfg.gridCols,
            gridRows: cfg.gridRows,
            imageWidth: cfg.imageWidth,
            imageHeight: cfg.imageHeight,
        };
    }

    // ---- usage --------------------------------------------------------------

    /** Samples with at least one box of each label. */
    private usage(): Map<string, number> {
        return labelUsage(this.samples);
    }

    /** Samples whose stored labels a migrating change would rewrite. */
    private labeledCount(): number {
        return this.samples.filter(s =>
            statusOf(s) !== 'todo' || (s.boundingBoxes || []).length > 0 || this.ctx.shared.has(maskKey(s.id))).length;
    }

    // ---- render -------------------------------------------------------------

    private render() {
        clear(this.body).append(...this.pendingCard(), this.editorCard(), this.blockCard());
        reportHeight();
    }

    private pendingCard(): HTMLElement[] {
        const ctx = this.ctx;
        if (!ctx.cfg.pending && !this.running) return [];
        const left = samplesToMigrate(ctx, this.samples).length;
        const run = h('button', { class: 'btn btn-primary btn-sm', disabled: this.running },
            icon('sync', 'mr-1'), 'Continue updating labels') as HTMLButtonElement;
        run.addEventListener('click', () => void this.migrate());
        return [card({
            title: 'Updating existing labels',
            body: [
                h('p', { class: 'text-sm' },
                    'The classes changed in a way that affects samples labeled before. Each of them is read with the previous ' +
                    `classes and saved again with the current ones. ${formatCount(left)} samples left (as of the last reload).`,
                    h('br'),
                    'Labeling keeps working meanwhile: samples not converted yet are converted when opened. If this stops ' +
                    '(tab closed, network error), anyone can continue it from here.'),
                this.migrationMsg,
            ],
            footer: run,
        })];
    }

    private async migrate() {
        const ctx = this.ctx;
        this.running = true;
        this.render();
        const progress = progressBar();
        clear(this.migrationMsg).append(progress.el);
        reportHeight();
        let failures: MigrationFailure[] = [];
        let error = '';
        try {
            failures = await runMigration(ctx, (done, total) =>
                progress.set(done, total, `Updating labels: ${formatCount(done)} / ${formatCount(total)} samples`));
        } catch (ex) {
            error = errorMessage(ex);
        }
        this.running = false;
        emit(ctx, 'samples-changed');
        await this.load();
        if (error || failures.length) {
            clear(this.migrationMsg).append(alertBox('danger',
                h('strong', {}, error ? `Update stopped: ${error}` : `${formatCount(failures.length)} samples could not be updated. `),
                ...failures.slice(0, 20).map(f => h('div', {}, `${f.sample.filename || `Sample ${f.sample.id}`}: ${f.error}`)),
                failures.length > 20 ? h('div', {}, `…and ${formatCount(failures.length - 20)} more.`) : null,
                h('div', { class: 'mt-2' }, 'Fix the cause and press "Continue updating labels".')));
        } else {
            emit(ctx, 'config-changed');
            const done = alertBox('success', 'All labels now use the new classes.');
            done.classList.add('mt-4', 'mb-0');
            this.body.prepend(done);
        }
        reportHeight();
    }

    private editorCard(): HTMLElement {
        const ctx = this.ctx, d = this.draft, saved = this.saved;
        const used = this.usage();
        const editable = !ctx.cfg.pending && !this.running;
        const tbody = h('tbody');
        const removed = h('div');
        const found = h('div');
        const summary = h('div', { class: 'mt-3' });
        const msg = h('div');
        const saveBtn = h('button', { class: 'btn btn-primary btn-sm', disabled: true }, 'Save classes') as HTMLButtonElement;
        const resetBtn = h('button', { class: 'btn btn-link btn-sm mr-2', disabled: !editable }, 'Discard changes') as HTMLButtonElement;
        const addBtn = h('button', { class: 'btn btn-secondary btn-sm', disabled: !editable }, icon('plus', 'mr-1'), 'Add class') as HTMLButtonElement;
        const countOf = (r: Row) => used.get(r.origin >= 0 ? saved.classes[r.origin].name : r.name) || 0;

        const update = () => {
            this.renderRemoved(removed, used, editable, update);
            this.renderFound(found, used, editable, names => {
                for (const name of names) {
                    if (d.rows.length >= MAX_CLASSES) break;
                    d.rows.push({ origin: -1, name, color: NEW_COLOURS[d.rows.length % NEW_COLOURS.length], description: '' });
                }
                renderRows();
            });
            const result = this.summarise(summary, used);
            saveBtn.disabled = !editable || !result;
            addBtn.disabled = !editable || d.rows.length >= MAX_CLASSES;
            reportHeight();
        };

        const renderRows = () => {
            clear(tbody);
            d.rows.forEach((r, i) => {
                const isDefault = d.defaultRow === r;
                const n = countOf(r);

                const name = h('input', { class: 'form-control form-control-sm', value: r.name, disabled: !editable, maxlength: 32, spellcheck: 'false' }) as HTMLInputElement;
                const was = h('div', { class: 'text-xs text-muted mt-1' });
                const check = () => {
                    const bad = !NAME_RE.test(r.name) || d.rows.some(o => o !== r && o.name === r.name);
                    name.classList.toggle('is-invalid', bad);
                    was.textContent = r.origin >= 0 && saved.classes[r.origin].name !== r.name ? `was "${saved.classes[r.origin].name}"` : '';
                };
                name.addEventListener('input', () => {
                    r.name = name.value.trim().replace(/\s+/g, '_');
                    check();
                    // Duplicates show on both rows.
                    for (const el of tbody.querySelectorAll<HTMLInputElement>('input[data-name]')) el.dispatchEvent(new Event('recheck'));
                    update();
                });
                name.setAttribute('data-name', '');
                name.addEventListener('recheck', check);
                check();

                const color = h('input', { type: 'color', class: 'ei-color', value: r.color, disabled: !editable }) as HTMLInputElement;
                color.addEventListener('input', () => { r.color = color.value; update(); });
                const desc = h('input', {
                    class: 'form-control form-control-sm', value: r.description, disabled: !editable, maxlength: 200,
                    placeholder: 'What to paint with it',
                }) as HTMLInputElement;
                desc.addEventListener('input', () => { r.description = desc.value; update(); });

                const def = h('input', { type: 'radio', name: 'default-class', checked: isDefault, disabled: !editable, title: 'Default class' }) as HTMLInputElement;
                def.addEventListener('change', () => {
                    d.defaultRow = r;
                    if (d.ignoreRow === r) d.ignoreRow = null;
                    renderRows();
                });
                const ign = h('input', { type: 'checkbox', checked: d.ignoreRow === r, disabled: !editable || isDefault, title: 'Ignore class' }) as HTMLInputElement;
                ign.addEventListener('change', () => { d.ignoreRow = ign.checked ? r : null; renderRows(); });

                const move = (delta: number) => {
                    d.rows.splice(i, 1);
                    d.rows.splice(i + delta, 0, r);
                    renderRows();
                };
                const up = h('button', { class: 'btn btn-link btn-sm p-0 mr-2', title: 'Move up', disabled: !editable || i === 0 }, icon('arrow-up')) as HTMLButtonElement;
                up.addEventListener('click', () => move(-1));
                const down = h('button', { class: 'btn btn-link btn-sm p-0', title: 'Move down', disabled: !editable || i === d.rows.length - 1 }, icon('arrow-down')) as HTMLButtonElement;
                down.addEventListener('click', () => move(1));

                const del = h('button', {
                    class: 'btn btn-link btn-sm text-danger p-0',
                    title: isDefault ? 'Pick another default class first' : 'Delete class',
                    disabled: !editable || isDefault || d.rows.length <= 2,
                }, icon('trash')) as HTMLButtonElement;
                del.addEventListener('click', () => {
                    d.rows.splice(i, 1);
                    if (d.ignoreRow === r) d.ignoreRow = null;
                    if (r.origin >= 0) d.mergeInto.set(r.origin, d.defaultRow);
                    for (const [k, target] of d.mergeInto) if (target === r) d.mergeInto.set(k, d.defaultRow);
                    renderRows();
                });

                tbody.append(h('tr', {},
                    h('td', { class: 'text-muted text-nowrap' }, String(i), i < 10 ? h('span', { class: 'ei-kbd ml-2', title: 'Shortcut on the Label tab' }, String((i + 1) % 10)) : null),
                    h('td', { class: 'text-nowrap' }, up, down),
                    h('td', {}, color),
                    h('td', { style: 'min-width:150px' }, name, was),
                    h('td', { style: 'min-width:220px' }, desc),
                    h('td', { class: 'text-center' }, def),
                    h('td', { class: 'text-center' }, ign),
                    h('td', { class: 'text-right' }, isDefault ? h('span', { class: 'text-muted', title: 'The default class has no boxes' }, '–') : formatCount(n)),
                    h('td', { class: 'text-right' }, del)));
            });
            update();
        };
        renderRows();

        addBtn.addEventListener('click', () => {
            let k = d.rows.length, name = `class${k}`;
            while (d.rows.some(r => r.name === name)) name = `class${++k}`;
            d.rows.push({ origin: -1, name, color: NEW_COLOURS[d.rows.length % NEW_COLOURS.length], description: '' });
            renderRows();
        });
        resetBtn.addEventListener('click', () => { this.resetDraft(); this.render(); });

        const preset = h('select', { class: 'form-control form-control-sm d-inline-block w-auto mr-2', disabled: !editable },
            h('option', { value: '' }, 'Start from a template…'),
            ...PRESETS.map((p, i) => h('option', { value: String(i) }, p.label))) as HTMLSelectElement;
        preset.addEventListener('change', () => {
            const p = PRESETS[Number(preset.value)];
            if (!p) return;
            this.applyPreset(p);
            renderRows();
            preset.value = '';
        });

        const num = (label: string, key: 'gridCols' | 'gridRows' | 'imageWidth' | 'imageHeight', min: number, max: number) => {
            const el = h('input', { type: 'number', class: 'form-control form-control-sm', min, max, step: 1, value: d[key], disabled: !editable, style: 'width:100px' }) as HTMLInputElement;
            el.addEventListener('input', () => { d[key] = Number(el.value); update(); });
            return h('div', { class: 'mr-4 mb-2' }, h('label', { class: 'form-control-label text-sm mb-1 d-block' }, label), el);
        };

        saveBtn.addEventListener('click', () => busy(saveBtn, () => this.save(msg)));

        return card({
            title: 'Class list',
            actions: preset,
            body: [
                ctx.cfg.pending ? alertBox('warning', 'Finish updating the existing labels (above) before changing the classes again.') : null,
                h('p', { class: 'text-sm' },
                    'The ', h('strong', {}, 'default'), ' class is not written as boxes: every cell without a box is the default ' +
                    'class, so pick the one that covers most of a typical image. The ', h('strong', {}, 'ignore'), ' class (optional) ' +
                    'is for pixels the model should not learn from; the learning block leaves it out of training. Names become the ' +
                    'box labels in Studio, and must match them exactly: letters, digits, "_" and "-".'),
                h('div', { class: 'table-responsive' },
                    h('table', { class: 'table table-sm align-items-center' },
                        h('thead', { class: 'thead-light' }, h('tr', {},
                            h('th', {}, 'Id / key'), h('th', {}, 'Order'), h('th', {}, 'Colour'), h('th', {}, 'Name'),
                            h('th', {}, 'Description'), h('th', { class: 'text-center' }, 'Default'), h('th', { class: 'text-center' }, 'Ignore'),
                            h('th', { class: 'text-right' }, 'Samples'), h('th', {}))),
                        tbody)),
                h('div', { class: 'mb-3' }, addBtn),
                found,
                removed,
                h('h4', { class: 'mt-4 mb-1' }, 'Label grid'),
                h('p', { class: 'text-sm text-muted mb-2' },
                    'Masks are stored as cells of this grid; finer grids keep more detail but write more boxes. Uploaded photos ' +
                    'are cropped and resized to the image size (changing it does not touch existing samples).'),
                h('div', { class: 'd-flex flex-wrap' },
                    num('Grid columns', 'gridCols', 8, 1024), num('Grid rows', 'gridRows', 8, 1024),
                    num('Image width', 'imageWidth', 32, 4096), num('Image height', 'imageHeight', 32, 4096)),
                summary,
                msg,
            ],
            footer: h('div', {}, resetBtn, saveBtn),
        });
    }

    /** Classes of the saved config that the draft removes and labels still use. */
    private renderRemoved(el: HTMLElement, used: Map<string, number>, editable: boolean, onChange: () => void) {
        const d = this.draft, saved = this.saved;
        clear(el);
        const gone = saved.classes
            .map((c, i) => ({ c, i, n: used.get(c.name) || 0 }))
            .filter(x => x.n > 0 && !d.rows.some(r => r.origin === x.i));
        if (!gone.length) return;
        el.append(h('h4', { class: 'mt-3 mb-1' }, 'Removed classes'),
            h('p', { class: 'text-sm text-muted mb-2' }, 'Their pixels in existing labels are relabeled as:'));
        for (const { c, i, n } of gone) {
            const target = d.mergeInto.get(i) || d.defaultRow;
            const sel = h('select', { class: 'form-control form-control-sm d-inline-block w-auto ml-2', disabled: !editable },
                ...d.rows.map((r, k) => h('option', { value: String(k), selected: r === target }, r.name || '(unnamed)'))) as HTMLSelectElement;
            sel.addEventListener('change', () => { d.mergeInto.set(i, d.rows[Number(sel.value)]); onChange(); });
            el.append(h('div', { class: 'text-sm mb-2' },
                h('span', { class: 'ei-swatch mr-1', style: `background:${c.color}` }),
                h('strong', {}, c.name), ` (${formatCount(n)} samples) →`, sel));
        }
    }

    /** Box labels in the dataset that no class in the draft matches (labeled in Studio or by another tool). */
    private renderFound(el: HTMLElement, used: Map<string, number>, editable: boolean, add: (names: string[]) => void) {
        const d = this.draft;
        clear(el);
        const stray = [...used].filter(([name]) => !d.rows.some(r => r.name === name) &&
            !this.saved.classes.some(c => c.name === name)).sort((a, b) => b[1] - a[1]);
        if (!stray.length) return;
        const valid = stray.filter(([name]) => NAME_RE.test(name));
        const invalid = stray.filter(([name]) => !NAME_RE.test(name));
        const room = MAX_CLASSES - d.rows.length;
        const addAll = h('button', { class: 'btn btn-secondary btn-sm', disabled: !editable || !room }, icon('plus', 'mr-1'),
            valid.length > 1 ? `Add all ${valid.length}` : 'Add as class') as HTMLButtonElement;
        addAll.addEventListener('click', () => add(valid.map(([name]) => name)));
        const one = ([name, n]: [string, number]) => {
            const btn = h('button', { class: 'btn btn-link btn-sm p-0 ml-1', disabled: !editable || !room, title: `Add "${name}" as a class` }, icon('plus')) as HTMLButtonElement;
            btn.addEventListener('click', () => add([name]));
            return h('span', { class: 'badge badge-secondary text-sm mr-2 mb-2' }, `${name} · ${formatCount(n)}`, btn);
        };
        el.append(alertBox('warning',
            h('strong', {}, 'Labels in your dataset that are not classes. '),
            'Boxes with these labels (for example drawn in Studio\'s labeling queue) are ignored until you add them. ' +
            'Adding a class doesn\'t rewrite any labels.',
            valid.length ? h('div', { class: 'mt-2' }, ...valid.map(one), valid.length > 1 ? addAll : null) : null,
            invalid.length ? h('div', { class: 'mt-2' },
                `Can't be used as class names (letters, digits, "_" and "-" only; rename them in Studio first): ` +
                invalid.map(([name, n]) => `"${name}" (${formatCount(n)} samples)`).join(', ')) : null));
    }

    private applyPreset(p: (typeof PRESETS)[number]) {
        const d = this.draft;
        const old = d.rows;
        const rows = p.classes.map(c => {
            const same = old.find(r => r.name === c.name);
            return { origin: same ? same.origin : -1, name: c.name, color: c.color, description: c.description || '' };
        });
        d.rows = rows;
        d.defaultRow = rows[p.defaultClass];
        d.ignoreRow = p.ignoreClass === undefined ? null : rows[p.ignoreClass];
        d.mergeInto = new Map();
        for (const r of old) if (r.origin >= 0 && !rows.some(n => n.origin === r.origin)) d.mergeInto.set(r.origin, d.defaultRow);
    }

    private build(): Built {
        const d = this.draft, saved = this.saved;
        const raw: Record<string, unknown> = {
            v: 1,
            classes: d.rows.map(r => ({ name: r.name, color: r.color, ...(r.description.trim() ? { description: r.description.trim() } : {}) })),
            defaultClass: d.rows.indexOf(d.defaultRow),
            gridCols: d.gridCols,
            gridRows: d.gridRows,
            imageWidth: d.imageWidth,
            imageHeight: d.imageHeight,
        };
        if (d.ignoreRow && d.rows.includes(d.ignoreRow)) raw.ignoreClass = d.rows.indexOf(d.ignoreRow);
        const cfg = parseConfig(raw);
        const map = saved.classes.map((_, i) => {
            const kept = d.rows.findIndex(r => r.origin === i);
            if (kept >= 0) return kept;
            const target = d.rows.indexOf(d.mergeInto.get(i)!);
            return target >= 0 ? target : cfg.defaultClass;
        });
        return { cfg, map };
    }

    private migrationNeeded(b: Built, used: Map<string, number>): boolean {
        const saved = this.saved;
        return this.labeledCount() > 0 && needsMigration(saved, b.cfg, b.map, i => (used.get(saved.classes[i].name) || 0) > 0);
    }

    /** Describes the draft against the saved config. Returns null when there is nothing (valid) to save. */
    private summarise(el: HTMLElement, used: Map<string, number>): Built | null {
        clear(el);
        let b: Built;
        try {
            b = this.build();
        } catch (ex) {
            el.append(alertBox('danger', errorMessage(ex)));
            return null;
        }
        const saved = this.saved, cfg = b.cfg, d = this.draft;
        const changes: string[] = [];
        saved.classes.forEach((c, i) => {
            const at = d.rows.findIndex(r => r.origin === i);
            if (at >= 0 && cfg.classes[at].name !== c.name) changes.push(`rename "${c.name}" to "${cfg.classes[at].name}"`);
            if (at < 0) {
                changes.push((used.get(c.name) || 0) > 0
                    ? `merge "${c.name}" into "${cfg.classes[b.map[i]].name}"`
                    : `remove "${c.name}"`);
            }
        });
        const added = d.rows.filter(r => r.origin < 0).map(r => `"${r.name}"`);
        if (added.length) changes.push(`add ${added.join(', ')}`);
        const savedDefault = saved.classes[saved.defaultClass].name, newDefault = cfg.classes[cfg.defaultClass].name;
        if (d.defaultRow.origin !== saved.defaultClass) changes.push(`default class "${savedDefault}" → "${newDefault}"`);
        const ignoreName = (c: SegConfig) => c.ignoreClass === undefined ? 'none' : `"${c.classes[c.ignoreClass].name}"`;
        if (ignoreName(saved) !== ignoreName(cfg)) changes.push(`ignore class ${ignoreName(saved)} → ${ignoreName(cfg)}`);
        if (d.rows.some((r, k) => r.origin >= 0 && r.origin !== k)) changes.push('class ids change');
        if (cfg.gridCols !== saved.gridCols || cfg.gridRows !== saved.gridRows) {
            changes.push(`grid ${saved.gridCols}×${saved.gridRows} → ${cfg.gridCols}×${cfg.gridRows}`);
        }
        if (cfg.imageWidth !== saved.imageWidth || cfg.imageHeight !== saved.imageHeight) {
            changes.push(`upload size ${saved.imageWidth}×${saved.imageHeight} → ${cfg.imageWidth}×${cfg.imageHeight}`);
        }
        const cosmetic = JSON.stringify(cfg.classes) !== JSON.stringify(saved.classes);
        if (!changes.length && !cosmetic) {
            el.append(h('p', { class: 'text-sm text-muted mb-0' }, 'No changes.'));
            return null;
        }

        const migrate = this.migrationNeeded(b, used);
        const structural = changes.length > 0 && changes.some(c => !c.startsWith('upload size'));
        el.append(alertBox(migrate ? 'warning' : 'info',
            changes.length ? h('div', {}, h('strong', {}, 'Changes: '), changes.join('; '), '.') : h('div', {}, 'Colours or descriptions changed.'),
            migrate
                ? h('div', { class: 'mt-1' },
                    `Saving rewrites the labels of ${formatCount(this.labeledCount())} labeled samples (a few requests each). ` +
                    'Keep this tab open until it finishes; if it stops, anyone can continue it from this tab.')
                : h('div', { class: 'mt-1' }, 'Existing labels stay as they are.'),
            structural ? h('div', { class: 'mt-1' }, 'Check the learning block settings (below) and retrain the model.') : null));
        return b;
    }

    private async save(msg: HTMLElement) {
        const ctx = this.ctx;
        clear(msg);
        let b: Built;
        try {
            b = this.build();
        } catch (ex) {
            msg.append(alertBox('danger', errorMessage(ex)));
            return;
        }
        const migrate = this.migrationNeeded(b, this.usage());
        const cfg = migrate ? { ...b.cfg, pending: { from: this.saved, map: b.map } } : b.cfg;
        try {
            await saveConfig(ctx, cfg);
        } catch (ex) {
            if (!(ex instanceof ConfigConflictError)) {
                msg.append(alertBox('danger', `Not saved: ${errorMessage(ex)}`));
                reportHeight();
                return;
            }
            const reload = h('button', { class: 'btn btn-sm btn-warning ml-3' }, 'Load their classes') as HTMLButtonElement;
            reload.addEventListener('click', () => busy(reload, async () => {
                if (ctx.shared.available) await ctx.shared.refresh();
                const loaded = await loadConfig(ctx.api, ctx.projectId, ctx.shared);
                ctx.cfg = loaded.cfg;
                ctx.cfgRev = loaded.rev;
                ctx.cfgError = loaded.error;
                emit(ctx, 'config-changed');
            }));
            msg.append(alertBox('warning',
                h('strong', {}, 'Someone else changed the classes since this page loaded. '),
                'Load theirs, then make your change again.', reload));
            reportHeight();
            return;
        }
        ctx.cfgError = undefined;
        if (migrate) {
            emit(ctx, 'config-changed'); // other tabs pick up the new classes while the labels update
            await this.migrate();
        } else {
            emit(ctx, 'config-changed');
            this.body.prepend(alertBox('success', 'Classes saved.'));
            reportHeight();
        }
    }

    /** What the learning block needs to match, for the saved config. */
    private blockCard(): HTMLElement {
        const cfg = this.saved, used = this.usage();
        const names = cfg.classes.map(c => c.name);
        const background = names[cfg.defaultClass];
        const ignore = cfg.ignoreClass === undefined ? null : names[cfg.ignoreClass];
        const field = (label: string, value: string, placeholder = '') => {
            const input = h('input', { class: 'form-control form-control-sm', readonly: true, value, placeholder }) as HTMLInputElement;
            input.addEventListener('focus', () => input.select());
            return h('div', { class: 'col-12 col-md-6 mb-3' }, h('label', { class: 'form-control-label text-sm mb-1' }, label), input);
        };
        const flags = [`--background-name ${background}`, `--ignore-label ${ignore ?? '""'}`,
            `--grid-cols ${cfg.gridCols}`, `--grid-rows ${cfg.gridRows}`];

        // Studio passes the block every label that has a box, sorted; channel 0 is the background.
        const labels = [...used.entries()].filter(([, n]) => n > 0).map(([l]) => l).sort();
        const notes: HTMLElement[] = [];
        const strays = labels.filter(l => !names.includes(l));
        if (strays.length) {
            notes.push(h('div', {}, `Labels that are not classes: ${strays.join(', ')}. The block trains them as classes too; ` +
                'add them as classes or remove those boxes in Studio.'));
        }
        if (labels.includes(background)) {
            notes.push(h('div', {}, `Some samples have "${background}" boxes, the default class. The block refuses to train: ` +
                'delete those boxes in Studio.'));
        }
        const unused = cfg.classes.filter((c, i) => i !== cfg.defaultClass && c.name !== ignore && !used.get(c.name)).map(c => c.name);
        if (unused.length) {
            notes.push(h('div', {}, `Not used in any label yet: ${unused.join(', ')}. The model only gets an output for ` +
                'classes with at least one labeled box.'));
        }

        return card({
            title: 'Learning block settings',
            body: [
                h('p', { class: 'text-sm' },
                    'The Semantic segmentation learning block takes the classes from the project\'s labels, so adding or renaming ' +
                    'classes needs no change there, just a retrain. It can\'t read the rest: set these in its parameters ' +
                    '(Impulse design → the block → advanced settings).'),
                h('div', { class: 'row' },
                    field('Background class name', background),
                    field('Ignore label', ignore ?? '', 'leave blank'),
                    field('Label grid columns', String(cfg.gridCols)),
                    field('Label grid rows', String(cfg.gridRows))),
                h('p', { class: 'text-sm text-muted mb-1' }, 'Command line:'),
                h('pre', { class: 'text-sm bg-secondary p-2 rounded mb-3', style: 'white-space:pre-wrap' }, flags.join(' ')),
                h('p', { class: 'text-sm text-muted mb-0' },
                    'Model outputs, in order: ', h('strong', {}, [background, ...labels].join(', ')),
                    labels.length ? '' : ' (no labeled boxes yet)',
                    '. The block\'s class threshold and foreground weight apply to every class except the background.'),
                notes.length ? alertBox('warning', ...notes) : null,
            ],
        });
    }
}
