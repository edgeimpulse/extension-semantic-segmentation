// Ingestion API: a separate service with no client binding.
// https://docs.edgeimpulse.com/reference/ingestion-api

export type UploadCategory = 'training' | 'testing' | 'split';

export interface UploadOptions {
    category: UploadCategory;
    /** Flat string map, attached to the sample (x-metadata). */
    metadata: Record<string, string>;
    disallowDuplicates: boolean;
}

export interface IngestionTarget {
    ingestionHost: string;
    apiKey: string;
}

/**
 * Uploads one image without a label and returns its sample id. One file per
 * request so every file gets its own result and its own error message.
 */
export async function uploadImage(
    target: IngestionTarget, file: Blob, fileName: string, opts: UploadOptions,
): Promise<number> {
    const form = new FormData();
    form.append('data', file, fileName);

    const headers: Record<string, string> = {
        'x-api-key': target.apiKey,
        'x-no-label': '1',
        'x-add-date-id': '1',
        'x-metadata': JSON.stringify(opts.metadata),
    };
    if (opts.disallowDuplicates) headers['x-disallow-duplicates'] = '1';

    const res = await fetch(`${target.ingestionHost}/api/${opts.category}/files`, {
        method: 'POST', headers, body: form,
    });
    const text = await res.text();
    let body: { success?: boolean; error?: string; files?: { success: boolean; sampleId?: number; error?: string }[] };
    try {
        body = JSON.parse(text);
    } catch {
        throw new Error(`Ingestion ${res.status}: ${text.slice(0, 200)}`);
    }
    if (!res.ok || body.success === false) throw new Error(body.error || `Ingestion ${res.status}`);
    const f = body.files?.[0];
    if (!f) throw new Error('Ingestion returned no file result');
    if (!f.success) throw new Error(f.error || 'Upload failed');
    if (typeof f.sampleId !== 'number') throw new Error('Ingestion did not return a sample id');
    return f.sampleId;
}

/** A just-ingested sample can take a moment to become editable; saving is idempotent, so retry. */
export async function withRetry<T>(fn: () => Promise<T>, attempts = 3): Promise<T> {
    for (let i = 1; ; i++) {
        try {
            return await fn();
        } catch (ex) {
            if (i >= attempts) throw ex;
            await new Promise(r => setTimeout(r, 1000 * i));
        }
    }
}
