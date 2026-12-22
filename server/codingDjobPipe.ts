/** Private live D-JOB pipe. Exact length framing, bounded queue, no reconnect. */
import { EventEmitter } from 'node:events';
import type { Readable, Writable } from 'node:stream';
export const DJOB_FRAME_BYTES = 4096;
export class DjobFrames extends EventEmitter {
    private buffer = Buffer.alloc(0);
    private queue: unknown[] = [];
    private fault: Error | null = null;
    ended = false;
    constructor(input: Readable) {
        super();
        input.on('data', (bytes: Buffer) => {
            try {
                if (this.buffer.length + bytes.length > 16384)
                    throw new Error('Frame buffer overflow');
                this.buffer = Buffer.concat([this.buffer, bytes]);
                while (this.buffer.length >= 4) {
                    const n = this.buffer.readUInt32BE(0);
                    if (!n || n > DJOB_FRAME_BYTES)
                        throw new Error('Frame size');
                    if (this.buffer.length < 4 + n)
                        break;
                    const body = this.buffer.subarray(4, 4 + n);
                    this.buffer = this.buffer.subarray(4 + n);
                    const value = JSON.parse(body.toString('utf8'));
                    if (!value || typeof value !== 'object' || Array.isArray(value) || Buffer.from(body.toString('utf8')).compare(body) !== 0)
                        throw new Error('Frame encoding');
                    if (this.queue.length >= 16)
                        throw new Error('Frame queue overflow');
                    this.queue.push(value);
                    this.emit('frame', value);
                    this.emit('available');
                }
            }
            catch (e) {
                this.fail(e);
            }
        });
        input.on('end', () => {
            this.ended = true;
            if (this.buffer.length)
                this.fail(new Error('Partial frame'));
            this.emit('eof');
            this.emit('available');
        });
        input.on('error', e => this.fail(e));
    }
    private fail(e: unknown) {
        this.fault = e instanceof Error ? e : new Error(String(e));
        this.emit('invalid', this.fault);
        this.emit('available');
    }
    take() {
        if (this.fault)
            throw this.fault;
        return this.queue.shift();
    }
    async next(timeout = 10000): Promise<Record<string, unknown>> {
        const current = this.take();
        if (current)
            return current as Record<string, unknown>;
        if (this.ended)
            throw new Error('Pipe EOF');
        return new Promise((resolve, reject) => {
            const done = () => {
                try {
                    const v = this.take();
                    if (v) {
                        clean();
                        resolve(v as Record<string, unknown>);
                    }
                    else if (this.ended) {
                        clean();
                        reject(new Error('Pipe EOF'));
                    }
                }
                catch (e) {
                    clean();
                    reject(e);
                }
            };
            const timer = setTimeout(() => {
                clean();
                reject(new Error('Pipe timeout'));
            }, timeout);
            const clean = () => {
                clearTimeout(timer);
                this.off('available', done);
            };
            this.on('available', done);
        });
    }
}
export function djobFrame(value: unknown) {
    const b = Buffer.from(JSON.stringify(value));
    if (!b.length || b.length > DJOB_FRAME_BYTES)
        throw new Error('Frame size');
    const h = Buffer.alloc(4);
    h.writeUInt32BE(b.length);
    return Buffer.concat([h, b]);
}
export function sendDjobFrame(out: Writable, value: unknown) {
    return new Promise<void>((resolve, reject) => {
        out.write(djobFrame(value), e => e ? reject(e) : resolve());
    });
}
