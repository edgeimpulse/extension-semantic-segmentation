// Entry point: get an API key (from Studio via postMessage, or the configure
// screen when opened standalone), resolve the project, then build the tabs.

import { DEFAULT_INGESTION_HOST, DEFAULT_STUDIO_HOST, assertTrustedHost, normalizeHost } from './api/hosts';
import { SharedState, errorMessage } from './api/sharedState';
import { Ctx, loadConfig } from './api/studio';
import { ClassesPage } from './pages/classes';
import { OverviewPage } from './pages/overview';
import { UploadPage } from './pages/upload';
import { LabelPage } from './pages/label';
import { alertBox, clear } from './ui/dom';
import { embedded, reportHeight, requestApiKeyFromStudio, setStudioOrigin } from './ui/frame';

declare const $: any;

const POSTMESSAGE = '__POSTMESSAGE__';

interface Hosts { studioHost: string; ingestionHost: string }

function byId<T extends HTMLElement = HTMLElement>(id: string): T {
    return document.getElementById(id) as T;
}

function fail(ex: unknown) {
    byId('app').style.display = '';
    byId('boot-card').style.display = '';
    clear(byId('boot')).append(alertBox('danger', errorMessage(ex)));
    reportHeight();
}

async function start(apiKey: string, hosts: Hosts, params: URLSearchParams) {
    // Both validated before the key goes anywhere.
    assertTrustedHost(hosts.studioHost, 'Studio host');
    assertTrustedHost(hosts.ingestionHost, 'ingestion host');
    setStudioOrigin(new URL(hosts.studioHost).origin);

    const api = new EdgeImpulseApi({ endpoint: hosts.studioHost });
    await api.authenticate({ method: 'apiKey', apiKey });

    // The key is project-scoped: resolve the project, never prompt for it.
    const projectId = Number(params.get('projectId')) || (await api.projects.getCurrentApiKeyInfo()).projectId!;
    const info = await api.projects.getProjectInfo(projectId, {});

    const shared = new SharedState(api, projectId, hosts.studioHost, apiKey);
    await shared.init();
    const { cfg, rev, error } = await loadConfig(api, projectId, shared);

    const ctx: Ctx = {
        api, projectId,
        projectName: info.project.name,
        labelingMethod: String(info.project.labelingMethod || ''),
        studioHost: hosts.studioHost,
        ingestionHost: hosts.ingestionHost,
        apiKey,
        embedded,
        shared,
        cfg,
        cfgRev: rev,
        cfgError: error,
        events: new EventTarget(),
    };

    const overview = new OverviewPage(ctx, byId('tab-overview'));
    const classes = new ClassesPage(ctx, byId('tab-classes'));
    const upload = new UploadPage(ctx, byId('tab-upload'));
    const label = new LabelPage(ctx, byId('tab-label'));
    const pages: Record<string, { show(): void; hide?(): void }> = {
        '#tab-overview': overview, '#tab-classes': classes, '#tab-upload': upload, '#tab-label': label,
    };

    byId('boot-card').style.display = 'none';
    byId('tabs').style.display = '';
    byId('panes').style.display = '';

    $('#tabs a[data-toggle="tab"]').on('shown.bs.tab', (ev: any) => {
        pages[ev.target.getAttribute('href')]?.show();
        const prev = ev.relatedTarget?.getAttribute('href');
        if (prev) pages[prev]?.hide?.();
        reportHeight();
    });
    ctx.events.addEventListener('open-sample', (ev) => {
        label.openSample((ev as CustomEvent<number>).detail);
        $('#tab-label-link').tab('show');
    });
    ctx.events.addEventListener('open-classes', () => $('#tab-classes-link').tab('show'));

    overview.show();
}

function readHost(id: string, fromParams: string | null, fallback: string, what: string): string | null {
    if (fromParams) return normalizeHost(fromParams);
    const el = byId<HTMLInputElement>(id);
    const value = el.value.trim();
    if (!value) return fallback;
    try {
        assertTrustedHost(value, what);
    } catch (ex) {
        byId('advanced').classList.add('show');
        const msg = document.querySelector(`[data-binding-for="${id}"]`);
        if (msg) msg.textContent = errorMessage(ex);
        el.classList.add('is-invalid');
        return null;
    }
    el.classList.remove('is-invalid');
    return normalizeHost(value);
}

function main() {
    const params = new URLSearchParams(location.search);
    const hostParams = { studioHost: params.get('studioHost'), ingestionHost: params.get('ingestionHost') };

    if (params.get('apiKey') === POSTMESSAGE && embedded) {
        // Inside Studio: ask the parent frame for the key. Validate the host
        // first: it's the only origin we'll accept a key from.
        byId('app').style.display = '';
        Promise.resolve()
            .then(() => {
                const hosts = {
                    studioHost: normalizeHost(hostParams.studioHost || DEFAULT_STUDIO_HOST),
                    ingestionHost: normalizeHost(hostParams.ingestionHost || DEFAULT_INGESTION_HOST),
                };
                assertTrustedHost(hosts.studioHost, 'Studio host');
                return requestApiKeyFromStudio(hosts.studioHost).then(key => start(key, hosts, params));
            })
            .catch(fail);
    } else {
        // Opened outside Studio: collect the key first. Held in memory only.
        byId('configure').style.display = '';
        if (hostParams.studioHost) byId('studioHost-field').remove();
        if (hostParams.ingestionHost) byId('ingestionHost-field').remove();
        if (hostParams.studioHost && hostParams.ingestionHost) {
            byId('advanced-toggle').remove();
            byId('advanced').remove();
        }

        const connect = () => {
            const el = byId<HTMLInputElement>('apiKey');
            if (!/^ei_/.test(el.value.trim())) { el.classList.add('is-invalid'); return; }
            el.classList.remove('is-invalid');

            let studioHost: string | null, ingestionHost: string | null;
            try {
                studioHost = readHost('studioHost', hostParams.studioHost, DEFAULT_STUDIO_HOST, 'Studio host');
                ingestionHost = readHost('ingestionHost', hostParams.ingestionHost, DEFAULT_INGESTION_HOST, 'ingestion host');
            } catch (ex) {
                fail(ex);
                return;
            }
            if (!studioHost || !ingestionHost) { reportHeight(); return; }

            const key = el.value.trim();
            el.value = '';
            byId('configure').style.display = 'none';
            byId('app').style.display = '';
            start(key, { studioHost, ingestionHost }, params).catch(fail);
        };
        byId('connect').addEventListener('click', connect);
        byId('apiKey').addEventListener('keydown', ev => { if (ev.key === 'Enter') connect(); });
        reportHeight();
    }

    window.addEventListener('load', reportHeight);
    new ResizeObserver(reportHeight).observe(document.body);
    $(() => { $('[data-toggle="tooltip"]').tooltip(); });
}

main();
