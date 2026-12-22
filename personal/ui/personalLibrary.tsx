import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Button } from '../../src/components/ui/button';
import { PageHeader, Panel } from '../../src/components/zeroos/primitives';
import { FileText, Image as ImageIcon } from 'lucide-react';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../../src/components/ui/dialog';
import { LibraryCategories, LibraryToolbar, LibraryRecords, LibraryRecordFrame, LibraryRecordHeader } from '../../src/components/zeroos/presentation/Library';
import { selectLibraryRecords, type LibraryRecord, type LibraryPreferences } from '../../src/lib/zeroos/libraryPresentation';
import { LIBRARY_LIMITS, isPersonalDocumentId, isPersonalDocumentName, type PersonalDocumentInfo } from '../../shared/contracts/personalLibrary';
import { PersonalRequestError, type PersonalClient } from '../../client/personalClient';
import { gallery, signedImageBlob, ImagePreviewBytes, previewImageIdentity } from './personalImagineClient';
import type { PersonalImage } from '../../shared/contracts/personalImagine';

type Transport = Pick<PersonalClient, 'read' | 'write'>;
const badResponse = () => new Error('zeroOS could not confirm the Library response. Refresh Library to try again.');

function info(raw: unknown): PersonalDocumentInfo {
  const value = raw as Partial<PersonalDocumentInfo> | null;
  if (!value || !isPersonalDocumentId(value.id) || !isPersonalDocumentName(value.name) ||
      typeof value.sizeBytes !== 'number' || !Number.isSafeInteger(value.sizeBytes) ||
      value.sizeBytes < 0 || value.sizeBytes > LIBRARY_LIMITS.documentBytes) throw badResponse();
  return { id: value.id, name: value.name, sizeBytes: value.sizeBytes };
}

function list(raw: unknown): PersonalDocumentInfo[] {
  const entries = (raw as { documents?: unknown } | null)?.documents;
  if (!Array.isArray(entries) || entries.length > LIBRARY_LIMITS.documents) throw badResponse();
  const documents = entries.map(info);
  if (new Set(documents.map(d => d.id)).size !== documents.length ||
      documents.reduce((total, item) => total + item.sizeBytes, 0) > LIBRARY_LIMITS.totalBytes) throw badResponse();
  return documents;
}

/** A lost grant, a different session, or an unmounted panel invalidates earlier operations. */
export async function uploadLibraryFile(client: Transport, file: File, current: () => boolean) {
  if (!current()) return;
  if (file.size > LIBRARY_LIMITS.documentBytes) throw new Error('Choose a file of 512 KiB or less.');
  if (!isPersonalDocumentName(file.name)) throw new Error('Choose a file with a valid filename of up to 255 bytes.');
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (!current()) return;
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 8192)
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
  const raw = await client.write('/library/upload', { name: file.name, contentBase64: btoa(binary) });
  if (!current()) return;
  const saved = info(raw);
  if (saved.name !== file.name || saved.sizeBytes !== file.size) throw badResponse();
  return saved;
}

export async function readLibraryFile(client: Transport, item: PersonalDocumentInfo, current: () => boolean) {
  if (!current() || !isPersonalDocumentId(item.id)) return;
  const raw = await client.read('/library/' + item.id);
  if (!current()) return;
  const returned = info(raw), content = raw?.contentBase64;
  if (returned.id !== item.id || returned.name !== item.name || returned.sizeBytes !== item.sizeBytes ||
      typeof content !== 'string' || content.length !== 4 * Math.ceil(item.sizeBytes / 3)) throw badResponse();
  let binary: string;
  try { binary = atob(content); } catch { throw badResponse(); }
  if (binary.length !== item.sizeBytes || btoa(binary) !== content) throw badResponse();
  return new Blob([Uint8Array.from(binary, char => char.charCodeAt(0))], {type: 'application/octet-stream'});
}

/** Metadata only; filenames never choose a host path or grant access to another tool. */
export function personalLibraryRecords(documents: readonly PersonalDocumentInfo[]): LibraryRecord[] {
  return documents.map(item => {
    const suffix = /\.[a-z0-9]{1,16}$/i.exec(item.name)?.[0].toLowerCase() ?? '';
    const image = ['.png', '.jpg', '.jpeg', '.webp'].includes(suffix);
    return {key: 'document:'+item.id, kind: image ? 'image' : 'file', name: item.name,
      type: (image ? 'image:' : 'file:') + suffix, typeLabel: suffix || 'File',
      size: item.sizeBytes, dateLabel: 'Created', searchText: (item.name + ' ' + suffix).toLowerCase()};
  });
}

/** Raster previews only. SVG, HTML and arbitrary documents are never embedded. */
export function libraryRasterType(bytes: Uint8Array): string | null {
  if (bytes.length >= 8 && [137,80,78,71,13,10,26,10].every((value, i) => bytes[i] === value)) return 'image/png';
  if (bytes.length >= 3 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return 'image/jpeg';
  if (bytes.length >= 12 && String.fromCharCode(...bytes.subarray(0,4)) === 'RIFF' &&
      String.fromCharCode(...bytes.subarray(8,12)) === 'WEBP') return 'image/webp';
  return null;
}

function fileSize(bytes: number) {
  return bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(1)} KiB`;
}

export function PersonalLibrary({client, admitted, onError, imagine}: {
  client: Transport; admitted: () => boolean; onError: (err: unknown) => void;
  imagine?: {client:Transport;admitted:()=>boolean};
}) {
  const [documents, setDocuments] = useState<PersonalDocumentInfo[] | null>(null);
  const [images,setImages]=useState<PersonalImage[]>([]);
  const imagesAllowed=!!imagine&&admitted()&&imagine.admitted();
  const [status, setStatus] = useState(''), [busy, setBusy] = useState(false);
  const [query, setQuery] = useState(''), [details, setDetails] = useState<string | null>(null);
  const [preferences, setPreferences] = useState<LibraryPreferences>({category:'all', view:'grid', sort:'name', direction:'asc', type:'all'});
  const [preview, setPreview] = useState<{id: string; name: string; url: string} | null>(null);
  const [previewFailed, setPreviewFailed] = useState(false);
  const [thumbnails,setThumbnails]=useState<Record<string,string>>({});
  const [thumbnailFailures,setThumbnailFailures]=useState<Record<string,boolean>>({});
  const mounted=useRef(false);
  const imageBatch=useRef(0);
  const imageAccess=useRef<()=>boolean>(()=>false);imageAccess.current=()=>mounted.current&&admitted()&&!!imagine?.admitted();
  const bytes=useRef<ImagePreviewBytes|null>(null);
  if(!bytes.current)bytes.current=new ImagePreviewBytes(()=>imageAccess.current());
  const input = useRef<HTMLInputElement>(null), objectURLs = useRef<string[]>([]), epoch = useRef(0), working = useRef(false);
  const revokeURLs = () => { objectURLs.current.forEach(url => URL.revokeObjectURL(url)); objectURLs.current = []; };
  const createURL = (blob: Blob) => { const url = URL.createObjectURL(blob); objectURLs.current.push(url); return url; };
  useLayoutEffect(() => {
    mounted.current=true;
    return () => { mounted.current=false; epoch.current++; imageBatch.current++; working.current=false; revokeURLs(); bytes.current?.clear(); };
  }, []);
  useLayoutEffect(()=>{if(!imagesAllowed){epoch.current++;working.current=false;revokeURLs();bytes.current?.clear();setThumbnails({});setImages([]);setPreview(null);setBusy(false);}},[imagesAllowed]);
  useEffect(()=>{
    imageBatch.current++;
    let active=true;const urls:string[]=[];bytes.current!.clear();setThumbnails({});setThumbnailFailures({});
    if(imagesAllowed&&imagine)for(const image of images){
      void bytes.current!.load(previewImageIdentity(image),async()=>signedImageBlob(await imagine.client.read('/imagine/'+image.id),image)).then(blob=>{
        if(!active||!imageAccess.current()||!blob)return;
        const url=URL.createObjectURL(blob);urls.push(url);setThumbnails(prior=>({...prior,[image.id]:url}));
      },error=>{
        if(active&&imageAccess.current()){
          if(error instanceof PersonalRequestError&&error.kind==='operation')setThumbnailFailures(prior=>({...prior,[image.id]:true}));
          else {
            active=false;
            imageBatch.current++;
            bytes.current!.clear();
            urls.forEach(url=>URL.revokeObjectURL(url));urls.length=0;
            revokeURLs();setPreview(null);setThumbnails({});setImages([]);
          }
          onError(error);
        }
      });
    }
    return()=>{active=false;imageBatch.current++;bytes.current!.clear();urls.forEach(url=>URL.revokeObjectURL(url));};
  },[images,imagesAllowed]);

  async function run(pending: string, work: (current: () => boolean) => Promise<void>) {
    if (working.current || !mounted.current || !admitted()) return;
    const generation = ++epoch.current, current = () => mounted.current && generation === epoch.current && admitted();
    working.current = true; setBusy(true); revokeURLs(); setPreview(null); setStatus(pending);
    try { await work(current); }
    catch (err) {
      if (current()) {
        if (!(err instanceof PersonalRequestError && err.kind === 'operation')) {
          bytes.current?.clear();
          setDocuments(null);
          setImages([]);
          setDetails(null);
          setQuery('');
        }
        setStatus(err instanceof Error ? err.message : 'Library unavailable. Refresh to try again.');
        onError(err);
      }
    } finally {
      if (generation === epoch.current) { working.current = false; setBusy(false); }
    }
  }
  async function reload(current: () => boolean) {
    const include=imagine&&imagine.admitted();
    const [raw,pictures]=await Promise.all([client.read('/library'),include?imagine!.client.read('/imagine'):undefined]);
    if(!current())return;
    const uploads=list(raw),generated=include&&imagine?.admitted()?gallery(pictures).images:[];
    setDocuments(uploads);setImages(generated);
  }
  const refresh = () => run('Loading files…', async current => { await reload(current); if (current()) setStatus(''); });
  useEffect(() => { void refresh(); }, []);
  const upload = (file: File) => run('Uploading file…', async current => {
    const saved = await uploadLibraryFile(client, file, current);
    if (!saved || !current()) return;
    await reload(current);
    if (current()) setStatus('Uploaded ' + saved.name + '.');
  });
  const prepare = (item: PersonalDocumentInfo, key:string, image:PersonalImage|undefined, showPreview = false) => run(showPreview ? 'Loading preview…' : 'Preparing download…', async admittedNow => {
    const batch=imageBatch.current;
    const current=()=>admittedNow()&&(!image||(batch===imageBatch.current&&imageAccess.current()));
    if(!current())return;
    const blob = image?await bytes.current!.load(previewImageIdentity(image),async()=>signedImageBlob(await imagine!.client.read('/imagine/'+image.id),image)):await readLibraryFile(client, item, current);
    if (!blob || !current()) return;
    if (showPreview) {
      const type = libraryRasterType(new Uint8Array(await blob.slice(0,12).arrayBuffer()));
      if (!current()) return;
      if (!type) throw new PersonalRequestError('operation', 'This file cannot be previewed here. Download it to open it.');
      setPreviewFailed(false);
      setPreview({id:key, name:item.name, url:createURL(blob.slice(0,blob.size,type))});
    }
    else {
      // The verified read and current authority are checked above. Start the browser
      // download now; never require a second application-level Save click.
      const link = document.createElement('a');
      link.href = createURL(blob);
      link.download = image ? 'zeroOS-' + image.id + '.png' : item.name;
      document.body.append(link);
      try { link.click(); } finally { link.remove(); }
    }
    setStatus(showPreview ? '' : 'Download started.');
  });
  const changePreferences = (patch: Partial<LibraryPreferences>) => {
    if (!admitted()) return;
    setPreferences(previous => ({...previous, ...patch})); setDetails(null);
  };
  const permittedImages=imagesAllowed?images:[];
  const imageName=(image:PersonalImage)=>image.prompt.startsWith('Previous image requests (oldest first):')?'Generated image':image.prompt;
  const records:LibraryRecord[] = [...personalLibraryRecords(documents ?? []),...permittedImages.map((image):LibraryRecord=>({key:'imagine:'+image.id,kind:'image',name:imageName(image),type:'image:.png',typeLabel:'PNG',size:image.sizeBytes,date:image.createdAt,dateLabel:'Created',searchText:(imageName(image)+' png').toLowerCase()}))];
  const categoryRecords = records.filter(record => preferences.category === 'all' || record.kind === (preferences.category === 'images' ? 'image' : 'file'));
  const types = [...new Map(categoryRecords.map(record => [record.type,record.typeLabel])).entries()].sort(([a],[b]) => a.localeCompare(b));
  const effective = {...preferences, type:types.some(([type]) => type === preferences.type) ? preferences.type : 'all'};
  const shown = selectLibraryRecords(records, {...effective, query});

  return <section className="zero-personal-library zero-workspace zero-workspace-page h-full min-w-0 overflow-x-hidden overflow-y-auto p-4 sm:p-6">
    <PageHeader kicker="Stored content" title="Library" hint="Your files on this Mac. Search matches names and file types." actions={<>
      <Button variant="outline" disabled={busy} onClick={() => void refresh()}>Refresh</Button>
      <Button disabled={busy} onClick={() => { if (admitted()) input.current?.click(); }}>Upload file</Button>
      <input ref={input} type="file" hidden aria-label="Choose a Library file" onChange={event => {
        const file = event.target.files?.[0];
        event.target.value = '';
        if (file) void upload(file);
      }}/>
    </>}/>
    <LibraryCategories categories={['all','images','files']} selected={effective.category}
      onChange={category => changePreferences({category, type:'all'})}/>
    <LibraryToolbar query={query} onQuery={value => { if (admitted()) setQuery(value); }} preferences={effective}
      types={types} onChange={changePreferences} sorts={['name','date','size']} placeholder="Search names and file types"/>
    <p className="mb-3 text-sm text-muted">Uploads: up to 512 KiB per file{documents && <> · {documents.length} of 32 uploaded files · {fileSize(documents.reduce((total,item) => total + item.sizeBytes,0))} of 8 MiB used.</>}</p>
    <p role="status" className="mb-3 text-sm">{status}</p>
    {documents && shown.length === 0 && <Panel><p className="text-sm text-muted">{documents.length === 0 ? 'No files yet.' : 'No items match the current Library view.'}</p></Panel>}
    <LibraryRecords view={effective.view}>{shown.map(record => {
      const image=permittedImages.find(item=>'imagine:'+item.id===record.key);
      const item=image?{id:image.id,name:imageName(image),sizeBytes:image.sizeBytes}:documents!.find(item=>'document:'+item.id===record.key)!;
      const canRead=()=>admitted()&&(!image||!!imagine?.admitted());
      return <LibraryRecordFrame key={record.key}>
        {image&&effective.view==='grid'&&<button type="button" disabled={!thumbnails[image.id]||busy} aria-label={'Preview '+item.name+' thumbnail'} onClick={()=>void prepare(item,record.key,image,true)} className="mb-3 flex aspect-square w-full items-center justify-center overflow-hidden rounded-md border border-border bg-panel">
          {thumbnailFailures[image.id]?<span className="p-3 text-xs text-muted">Preview unavailable. Try Preview or Refresh.</span>
            :thumbnails[image.id]?<img src={thumbnails[image.id]} alt={item.name} width={512} height={512} className="h-full w-full object-contain" onError={()=>setThumbnailFailures(prior=>({...prior,[image.id]:true}))}/>
            :<span className="text-xs text-muted">Loading image…</span>}
        </button>}
        <LibraryRecordHeader name={record.name} metadata={`${record.typeLabel} · ${fileSize(item.sizeBytes)}`} icon={record.kind === 'image'
          ? <ImageIcon className="size-6 shrink-0 text-accent"/> : <FileText className="size-6 shrink-0 text-accent"/>}/>
        <div className="mt-3 flex flex-wrap gap-2">
          <Button type="button" size="sm" variant="outline" aria-expanded={details === record.key}
            onClick={() => { if (canRead()) setDetails(current => current === record.key ? null : record.key); }}>Details</Button>
          {record.kind === 'image' && <Button type="button" size="sm" variant="outline" disabled={busy}
            aria-label={'Preview ' + item.name} onClick={() => void prepare(item,record.key,image,true)}>Preview</Button>}
          <Button type="button" size="sm" variant="outline" disabled={busy} aria-label={'Download ' + item.name}
            onClick={() => void prepare(item,record.key,image)}>Download</Button>
        </div>
        {details === record.key && <dl className="mt-3 grid gap-1 border-t border-border pt-3 text-xs text-muted">
          <dt>Name</dt>
          <dd className="break-words">{item.name}</dd>
          <dt>Size</dt>
          <dd>{item.sizeBytes.toLocaleString()} bytes</dd>
          <dt>File ID</dt>
          <dd className="break-all">{item.id}</dd>
        </dl>}
      </LibraryRecordFrame>;
    })}</LibraryRecords>
    <Dialog open={preview !== null&&(!preview.id.startsWith('imagine:')||imagesAllowed)} onOpenChange={open => {
      if (!open) {
        setPreview(null);

        revokeURLs();
      }
    }}>
      <DialogContent className="zero-workspace zero-workspace-dialog flex h-[min(90dvh,52rem)] max-h-[calc(100dvh-1.5rem)] w-[min(calc(100vw-1.5rem),72rem)] max-w-none flex-col overflow-hidden">
        <DialogTitle>Preview image</DialogTitle>
        <DialogDescription className="break-words">{preview?.name}</DialogDescription>
        <div className="flex min-h-0 flex-1 items-center justify-center rounded-md bg-panel">
          {previewFailed ? <p role="status" className="p-4 text-sm text-muted">Preview unavailable. Download the file to open it.</p>
            : preview && (!preview.id.startsWith('imagine:')||imagesAllowed) && <img src={preview.url} alt={preview.name} className="max-h-full max-w-full object-contain" onError={() => setPreviewFailed(true)}/>}
        </div>
      </DialogContent>
    </Dialog>
  </section>;
}
