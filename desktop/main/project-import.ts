import { constants } from "node:fs";
import { mkdir, mkdtemp, rm, open, realpath } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";
import type { Readable } from "node:stream";
import { crc32 } from "node:zlib";
import { open as openArchive, fromBuffer, type Entry, type ZipFile } from "yauzl";

export type Source = { name: string; text: string; pinned?: boolean; linked?: boolean; unavailable?: boolean };
const limit = 16 * 1024 * 1024;
const allowed = /\.(?:md|txt|mdx|rst|json|jsonc|lua|cfg|ini|toml|ya?ml|csv|xml|html?|css|scss|[cm]?[jt]sx?|py|rs|go|java|kt|c|cpp|cs|h|hpp|sh|bash|fish|sql|vue|svelte|rb|php|swift|zig|diff|patch)$/i;
function safeName(name: string) {
  return name.length <= 1024 && !/[\\:\x00-\x1f]/.test(name) &&
    name.split("/").every(p => p && !p.startsWith(".") && !/^(node_modules|__MACOSX|target|dist|build)$/i.test(p)) &&
    !/(^|\/)(credentials|secrets?|auth|service-account)(\.|$)/i.test(name);
}
function decode(bytes: Buffer) {
  if (bytes.includes(0)) throw Error("Binary content");
  return new TextDecoder("utf-8", {fatal:true}).decode(bytes);
}

// The 3.4 async iterator is newer than the published type declarations.
type Archive = ZipFile & {
  eachEntry(): AsyncIterable<Entry>;
  openReadStreamPromise(entry: Entry): Promise<Readable>;
};
export async function importZip(bytes: Buffer, destination?:string) {
  if (bytes.length > 64 * 1024 * 1024) throw Error("ZIP exceeds 64 MiB.");
  return unpack(await new Promise<Archive>((resolve,reject) =>
    fromBuffer(bytes, {lazyEntries:true,strictFileNames:true,validateEntrySizes:true},
      (err,z)=>err ? reject(err) : resolve(z as Archive))),destination);
}

async function unpack(zip:Archive,destination?:string) {
  const files: Source[] = [];
  const names = new Set<string>();
  let skipped = 0, remaining = destination ? 1024*1024*1024 : limit, textLeft=limit;
  try {
    if (zip.entryCount > 10000) throw Error("ZIP exceeds 10,000 entries.");
    for await (const entry of zip.eachEntry()) {
      const name = entry.fileName;
      if (name.endsWith("/")) continue;
      const kind = (entry.externalFileAttributes >>> 16) & 0xf000;
      if (!safeName(name) || (!destination && !allowed.test(name)) || (kind && kind !== 0x8000) || entry.isEncrypted()) {
        skipped++;
        continue;
      }
      if (names.has(name)) throw Error("Duplicate ZIP path: " + name);
      names.add(name);
      if (destination && entry.uncompressedSize>remaining) throw Error("ZIP exceeds 1 GiB expanded.");
      if (!destination && (files.length >= 256 || entry.uncompressedSize > remaining)) throw Error("ZIP exceeds 256 files or 16 MiB of text.");
      const chunks: Buffer[] = [];
      const capture=!destination || (allowed.test(name) && files.length<256 && entry.uncompressedSize<=textLeft);
      let output;
      if(destination){
        const path=join(destination,name);
        await mkdir(dirname(path),{recursive:true,mode:0o700});
        if(await realpath(dirname(path))!==dirname(path)) throw Error("Unsafe extraction path.");
        output=await open(path,"wx",0o600);
      }
      let checksum=0,size=0;
      try {
        for await (const chunk of await zip.openReadStreamPromise(entry)) {
          remaining-=chunk.length;
          size+=chunk.length;
          if(remaining<0 || size>entry.uncompressedSize) throw Error("ZIP expansion limit exceeded.");
          checksum=crc32(chunk,checksum);
          if(output) await output.writeFile(chunk);
          if(capture) chunks.push(chunk);
        }
      } finally { await output?.close(); }
      if(size!==entry.uncompressedSize || checksum!==entry.crc32) throw Error("Damaged ZIP entry: "+name);
      if(capture){
        try {
          const text=decode(Buffer.concat(chunks));
          if(destination){
            const source={name:basename(destination)+"/"+name,text,linked:true};
            const cost=Buffer.byteLength(JSON.stringify(source))+1;
            if(cost<=textLeft-65536 && source.name.length<=1024){ files.push(source); textLeft-=cost; }
          } else files.push({name,text});
        } catch { if(!destination) skipped++; }
      }
    }
    if (!files.length && (!destination || !names.size)) throw Error("No supported UTF-8 source files in ZIP.");
    return destination ? {files,skipped,extracted:names.size} : {files,skipped};
  } finally { zip.close(); }
}

export async function readBounded(path: string, maxBytes: number, confined = false) {
  const handle = await open(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
  try {
    if (confined && process.platform === "linux" && await realpath("/proc/self/fd/"+handle.fd) !== path)
      throw Error("File moved outside the project.");
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > maxBytes) throw Error("Not a regular file or import limit exceeded.");
    const bytes = Buffer.alloc(stat.size);
    let offset = 0;
    while (offset < bytes.length) {
      const {bytesRead} = await handle.read(bytes,offset,bytes.length-offset,offset);
      if (!bytesRead) throw Error("File changed during import.");
      offset += bytesRead;
    }
    return bytes;
  } finally { await handle.close(); }
}

export async function linkFiles(folder: string, paths: string[]) {
  if (paths.length > 256) throw Error("Select at most 256 files.");
  const root = await realpath(folder);
  const files: Source[] = [];
  let remaining = limit;
  for (const path of paths) {
    const name = relative(root,path).split(sep).join("/");
    if (isAbsolute(name) || !safeName(name) || await realpath(path) !== join(root,name))
      throw Error("Choose regular, non-hidden files inside this project.");
    const raw = await readBounded(join(root,name),remaining,true);
    remaining -= raw.length;
    files.push({name,text:decode(raw),linked:true});
  }
  return files;
}

export async function refreshLinked(folder: string, files: Source[]) {
  let remaining = limit;
  const result: Source[] = [];
  for (const f of files) {
    if (!f.linked) { result.push(f); continue; }
    try {
      if (!safeName(f.name)) throw Error();
      const [current] = await linkFiles(folder,[join(folder,f.name)]);
      if (!current || current.name !== f.name || Buffer.byteLength(current.text) > remaining) throw Error();
      remaining -= Buffer.byteLength(current.text);
      result.push(f.pinned ? {...current,pinned:true} : current);
    } catch { result.push({...(f.pinned?{pinned:true}:{}),name:f.name,linked:true,unavailable:true,text:""}); }
  }
  return result;
}

export async function developZip(bytes:Buffer|string,folder:string){
  const destination=await mkdtemp(join(await realpath(folder),"Imported-"));
  try {
    if(typeof bytes!=="string") return {...await importZip(bytes,destination),directory:basename(destination)};
    const handle=await open(bytes,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
    try {
      const before=await handle.stat();
      if(!before.isFile() || before.size>500*1024*1024) throw Error("Choose a regular ZIP up to 500 MiB.");
      // Reopen the pinned descriptor on Linux so yauzl owns its own handle.
      const path=process.platform==="linux"?"/proc/self/fd/"+handle.fd:bytes;
      const zip=await new Promise<Archive>((resolve,reject)=>openArchive(path,
        {lazyEntries:true,strictFileNames:true,validateEntrySizes:true,autoClose:false},
        (err,z)=>err?reject(err):resolve(z as Archive)));
      const result=await unpack(zip,destination);
      const after=await handle.stat();
      if(before.mtimeMs!==after.mtimeMs || before.size!==after.size) throw Error("Archive changed during import.");
      return {...result,directory:basename(destination)};
    } finally {await handle.close();}
  } catch(e){
    await rm(destination,{recursive:true,force:true});
    throw e;
  }
}
