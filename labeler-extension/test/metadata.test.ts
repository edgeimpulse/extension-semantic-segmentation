import { describe, expect, it } from 'vitest';
import { metadataTimestamp, toMetadata } from '../src/api/studio';

// Studio answered "Value for metadata key "seg_saved_at" is not of type string"
// to an ISO timestamp, and the bindings hand ISO strings back as Dates.
describe('metadata', () => {
    const iso = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/;

    it('writes timestamps that do not look like ISO dates', () => {
        const t = metadataTimestamp(new Date(Date.UTC(2026, 10, 2, 15, 17, 32, 123)));
        expect(t).toBe('2026-11-02 15:17:32.123Z');
        expect(iso.test(t)).toBe(false);
        expect(Number.isNaN(Date.parse(t.replace(' ', 'T')))).toBe(false);
    });

    it('turns every value into a non-ISO string', () => {
        const out = toMetadata({
            seg_status: 'labeled',
            seg_saved_at: new Date(Date.UTC(2026, 10, 2, 15, 17, 32)),
            other_tool: '2026-11-02T15:17:32Z',
            count: 3,
            flag: false,
            obj: { a: 1 },
            gone: undefined,
            nul: null,
        });
        expect(out).toEqual({
            seg_status: 'labeled',
            seg_saved_at: '2026-11-02 15:17:32.000Z',
            other_tool: '2026-11-02 15:17:32Z',
            count: '3',
            flag: 'false',
            obj: '{"a":1}',
        });
        for (const v of Object.values(out)) expect(iso.test(v)).toBe(false);
    });
});
