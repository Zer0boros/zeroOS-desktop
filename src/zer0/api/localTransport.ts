/** Local transport describes endpoints only; it conveys no process custody. */
export const localBackendTransport = Object.freeze({ kind: 'local' as const, origin: 'http://127.0.0.1:8787', service: 'zeroos-supervisor-api' });
