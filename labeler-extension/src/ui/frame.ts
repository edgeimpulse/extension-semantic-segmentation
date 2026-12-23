// Talking to the Studio parent frame: the API key handshake and the iframe
// height. Messages go only to, and are only accepted from, the validated
// Studio origin.

export const embedded = window.parent !== window;
let studioOrigin: string | null = null;

export function setStudioOrigin(origin: string) {
    studioOrigin = origin;
}

export function requestApiKeyFromStudio(studioHost: string, timeoutMs = 10000): Promise<string> {
    const origin = new URL(studioHost).origin;
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
            window.removeEventListener('message', onMessage);
            reject(new Error('Studio did not send an API key. Reload the page in Studio.'));
        }, timeoutMs);

        function onMessage(ev: MessageEvent) {
            if (ev.source !== window.parent || ev.origin !== origin) return;
            const data = ev.data;
            if (!data || data.type !== 'set_api_key' || typeof data.apiKey !== 'string') return;
            clearTimeout(timer);
            window.removeEventListener('message', onMessage);
            resolve(data.apiKey);
        }

        window.addEventListener('message', onMessage);
        window.parent.postMessage({ type: 'REQUEST_API_KEY' }, origin);
    });
}

let pending = false;
export function reportHeight() {
    if (!embedded || !studioOrigin || pending) return;
    pending = true;
    requestAnimationFrame(() => {
        pending = false;
        window.parent.postMessage({ type: 'IFRAME_HEIGHT', height: document.body.scrollHeight }, studioOrigin!);
    });
}
