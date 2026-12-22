/** Actual creation facts for the private stopped Portable workers. */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import {isDeepStrictEqual} from 'node:util';

type Entry = {kind:'directory';id:string} | FileEntry;
type FileEntry = {kind:'file';id:string;mode:string;uid:string;links:string;size:string;mtimeNs:string;ctimeNs:string};

const MAX_RECEIPT = 64 * 1024 * 1024;
const fail = (): never => { throw new Error('Portable private staging or its creation receipt changed.'); };
const uid = () => BigInt(process.getuid!());
export const objectID = (item: fs.BigIntStats) => item.dev.toString() + ':' + item.ino.toString();
const named = (file: string) => fs.lstatSync(file, {bigint:true,throwIfNoEntry:false});

export function creationFacts(item: fs.BigIntStats): Entry {
    if (item.uid !== uid()) return fail();
    const id = objectID(item);
    if (item.isDirectory()) return {kind:'directory',id};
    if (!item.isFile() || item.nlink !== 1n) return fail();
    const {mode,uid:owner,nlink,size,mtimeNs,ctimeNs} = item;
    return {kind:'file',id,mode:String(mode),uid:String(owner),links:String(nlink),size:String(size),
        mtimeNs:String(mtimeNs),ctimeNs:String(ctimeNs)};
}

export function verifyPreviousCreation(file: string, expected: unknown) {
    const current = named(file);
    if (!isDeepStrictEqual(expected,current===undefined?null:creationFacts(current))) fail();
}

export function receiptDescriptor(input: unknown, other: readonly number[]) {
    if (typeof input !== 'number' || !Number.isSafeInteger(input) || input < 3) return fail();
    const item = fs.fstatSync(input,{bigint:true});
    if (!item.isFile() || item.uid !== uid() || (item.mode & 0o7777n) !== 0o600n ||
        item.nlink !== 0n || item.size !== 0n ||
        other.some(fd=>objectID(fs.fstatSync(fd,{bigint:true}))===objectID(item))) return fail();
    return input;
}

/** Check the same held creator descriptor through the sanctioned rename. */
export function verifyFileRename(before: Entry, after: Entry) {
    if (before.kind !== 'file' || after.kind !== 'file' ||
        !isDeepStrictEqual(after,{...before,ctimeNs:after.ctimeNs})) return fail();
}

export class PortableCreation {
    private readonly entries = new Map<string,Entry>();
    private readonly root: string;
    private readonly rootId: string;

    constructor(root: string, rootId: string) {
        this.root = root;
        this.rootId = rootId;
        this.checkRoot();
    }

    private relative(file: string) {
        const relative = path.relative(this.root,file);
        if (!relative || path.isAbsolute(relative) || relative.split('/').some(part=>part==='..')) return fail();
        return relative;
    }

    checkRoot() {
        const root = named(this.root);
        if (!root || !root.isDirectory() || root.uid !== uid() || objectID(root) !== this.rootId) fail();
    }

    /** Add only objects just created by the caller. Named metadata verifies the held facts. */
    add(file: string, item: fs.BigIntStats) {
        const relative = this.relative(file);
        const fact = creationFacts(item);
        const observed = named(file);
        if (this.entries.has(relative) || !observed || !isDeepStrictEqual(creationFacts(observed),fact)) fail();
        this.entries.set(relative,fact);
    }

    require(file: string) {
        const original = this.entries.get(this.relative(file));
        const current = named(file);
        if (!isDeepStrictEqual(original,current===undefined?undefined:creationFacts(current))) fail();
        return original;
    }

    forget(file: string) {
        this.entries.delete(this.relative(file));
    }

    renameDirectory(source: string, destination: string) {
        this.checkRoot();
        const existing = this.require(source);
        if (existing?.kind !== 'directory' || this.require(destination) !== undefined) fail();
        const from = this.relative(source), to = this.relative(destination);
        fs.renameSync(source,destination);
        const current = named(destination);
        if (!current || !isDeepStrictEqual(creationFacts(current),existing)) fail();
        for(const [key,value] of [...this.entries]){
            if (key===from || key.startsWith(from+'/')){
                this.entries.delete(key);
                this.entries.set(to+key.slice(from.length),value);
            }
        }
    }

    removeFile(file: string) {
        const prior = this.require(file);
        if (prior === undefined) return;
        if (prior.kind !== 'file') fail();
        fs.unlinkSync(file);
        this.forget(file);
    }

    removeWrapper(directory: string) {
        if (this.require(directory)?.kind !== 'directory') fail();
        fs.rmdirSync(directory);
        this.forget(directory);
    }

    finish(fd: number) {
        this.checkRoot();
        if (this.entries.size>65536) fail();
        let bytes=0;
        for(const relative of this.entries.keys()){
            const length=Buffer.byteLength(relative,'utf8');
            bytes+=length;
            if(length>1024 || bytes>16*1024*1024) fail();
        }
        const output=Buffer.from(JSON.stringify({version:1,root:this.rootId,entries:Object.fromEntries(this.entries)}));
        if(output.length>MAX_RECEIPT) fail();
        fs.writeFileSync(fd,output);
        fs.fsyncSync(fd);
    }
}

export async function writeCapturedFile(file: string, bytes: string, creation?: PortableCreation) {
    if (!creation) return fsp.writeFile(file,bytes,{flag:'wx',mode:0o600});
    const target=await fsp.open(file,'wx',0o600);
    try {
        await target.writeFile(bytes);
        await target.sync();
        creation.add(file,await target.stat({bigint:true}));
    } finally { await target.close(); }
}
