// Small DOM helpers. Everything that came from the project (file names,
// labels, metadata, shared state) goes in through textContent, never innerHTML.

type Attrs = Record<string, string | number | boolean | undefined | null | ((ev: Event) => void)>;
type Child = Node | string | number | null | undefined | false;

export function h<K extends keyof HTMLElementTagNameMap>(
    tag: K, attrs: Attrs = {}, ...children: Child[]
): HTMLElementTagNameMap[K] {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
        if (v === undefined || v === null || v === false) continue;
        if (typeof v === 'function') el.addEventListener(k.replace(/^on/, '').toLowerCase(), v);
        else if (k === 'class') el.className = String(v);
        else if (k === 'style') el.setAttribute('style', String(v));
        else if (v === true) el.setAttribute(k, '');
        else el.setAttribute(k, String(v));
    }
    append(el, ...children);
    return el;
}

export function append(el: Element, ...children: Child[]) {
    for (const c of children) {
        if (c === null || c === undefined || c === false) continue;
        el.append(c instanceof Node ? c : document.createTextNode(String(c)));
    }
}

export function icon(name: string, extra = ''): HTMLElement {
    return h('i', { class: `fas fa-${name} ${extra}`.trim() });
}

export function clear(el: Element): Element {
    while (el.firstChild) el.removeChild(el.firstChild);
    return el;
}

export function alertBox(kind: 'danger' | 'warning' | 'info' | 'success', ...children: Child[]): HTMLElement {
    return h('div', { class: `alert alert-${kind} text-sm`, role: 'alert' }, ...children);
}

export function spinner(text = 'Loading…'): HTMLElement {
    return h('div', { class: 'text-center text-muted py-5' }, icon('spinner', 'spin-animation mr-1'), ' ', text);
}

/** Header + description card that starts every tab pane. */
export function headerCard(title: string, description: string): HTMLElement {
    return h('div', { class: 'card shadow' },
        h('div', { class: 'card-body' },
            h('h3', { class: 'mb-0 ei-title' }, title, h('span', { class: 'badge badge-primary ml-2' }, 'EDGE IMPULSE')),
            h('p', { class: 'text-sm mb-0 mt-2' }, description)));
}

export function card(opts: { title: Child; actions?: Child; body: Child | Child[]; footer?: Child; id?: string; extraClass?: string }): HTMLElement {
    const body = Array.isArray(opts.body) ? opts.body : [opts.body];
    return h('div', { class: `card shadow mt-4 ${opts.extraClass || ''}`.trim(), id: opts.id },
        h('div', { class: 'card-header' },
            h('div', { class: 'row align-items-center' },
                h('div', { class: 'col' }, h('h3', { class: 'mb-0' }, opts.title)),
                opts.actions ? h('div', { class: 'col-auto' }, opts.actions) : null)),
        h('div', { class: 'card-body' }, ...body),
        opts.footer ? h('div', { class: 'card-footer py-4 text-right' }, opts.footer) : null);
}

export function formatCount(n: number): string {
    return n.toLocaleString('en-US');
}

/** A labelled progress bar, hidden until the first set(). */
export function progressBar(): { el: HTMLElement; set(done: number, total: number, label?: string): void } {
    const bar = h('div', { class: 'progress-bar bg-primary', role: 'progressbar', style: 'width:0%' });
    const text = h('div', { class: 'text-sm text-muted mb-1' });
    const el = h('div', { class: 'mt-3', style: 'display:none' }, text, h('div', { class: 'progress mb-0', style: 'height:6px' }, bar));
    return {
        el,
        set(done, total, label) {
            el.style.display = '';
            bar.style.width = `${total ? Math.round(100 * done / total) : 0}%`;
            text.textContent = label ?? `${formatCount(done)} / ${formatCount(total)}`;
        },
    };
}

/** Runs `fn` with the button disabled and a spinner, re-enabling it afterwards. */
export async function busy<T>(btn: HTMLButtonElement, fn: () => Promise<T>): Promise<T> {
    const saved = Array.from(btn.childNodes);
    const text = (btn.textContent || '').trim();
    btn.disabled = true;
    btn.replaceChildren(icon('spinner', 'spin-animation mr-1'), ' ', text);
    try {
        return await fn();
    } finally {
        btn.disabled = false;
        btn.replaceChildren(...saved);
    }
}
