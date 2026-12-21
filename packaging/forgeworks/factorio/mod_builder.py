"""Forgeworks Local Bridge extension. Build only from workspace file descriptors."""
import json, os, re, shutil, stat, subprocess, tempfile, time, zipfile
from pathlib import Path
import factorio_test as ft
import workspace as w
import mod_workflow as workflow

SPECS = {
    'factorio_mod_check': 'Check an edited Factorio-Mods folder containing info.json. Validate metadata, local literal PNG references and optional system luac syntax. No game launch.',
    'factorio_mod_build': 'Build an edited Factorio-Mods folder containing info.json. Report unreferenced local functions. Check and create a fresh private versioned ZIP. All modsrc kits run sibling Lua tests against the exact ZIP with optional pinned Core before delivery. Check host_lua and report failures. For authorized factorio_smoke use smoke_mods as mods plus any additional verified dependencies. Report any handoff_error. Attach absolute_path in reply. No installation or publishing. Use instead of shell packaging or building Lua.'
}
EXAMPLE = '{"path":"Factorio-Mods/Tests/MyProject/modsrc/MyMod_1.0.0"}'
HELP = ('Forgeworks Guard 8 TEST. Target Factorio 2.1 only. Provide only the mod directory containing info.json, relative to the bridge workspace. '
        'Example: '+EXAMPLE+'. Do not pass output paths, filenames or options.')
TOOLS = [dict(name=k, description=v+' '+HELP,
              inputSchema=w.schema({'path':dict(w.PATH,description=HELP)},['path']),
              annotations=dict(readOnlyHint=k.endswith('_check'),destructiveHint=False,openWorldHint=False))
         for k,v in SPECS.items()]

FOLDERS = {'path','folder','dir','directory','mod','mod_path','mod_dir','mod_folder','mod_folder_path',
           'source','source_path','source_dir','folder_path','modPath','modDir','modFolder',
           'sourcePath','sourceDir','project_path','project_dir','mod_root','modRoot'}

def folder_arg(a,root):
    # Accept one unambiguous folder only. Never infer a destination or run flags.
    if len(a)==1 and next(iter(a)) in ('arguments','args','input','params'):
        inner=next(iter(a.values()))
        if isinstance(inner,dict):
            a=inner
    keys=set(a)
    if len(keys)!=1 or not keys<=FOLDERS:
        names=', '.join(k[:40] if re.fullmatch('[A-Za-z0-9_-]+',k) else '?' for k in list(a)[:8])
        raise ValueError('Received argument keys ['+names+']. '+HELP)
    path=next(iter(a.values()))
    if not isinstance(path,str) or len(path)>2048:
        raise ValueError(HELP)
    # Strip only the configured root, then apply normal workspace checks.
    path=path.removeprefix(str(root).rstrip('/')+'/').removeprefix('./').removesuffix('/')
    if path.endswith('/info.json'):
        path=path.removesuffix('/info.json')
    base=w.parts(path)
    if len(base)<2 or base[0]!='Factorio-Mods' or base[1]=='Builds':
        raise ValueError(HELP)
    return base

TOOLS.extend(workflow.TOOLS)
MIB = 1024**2
ASSETS = set('lua json cfg png jpg jpeg ogg wav flac ttf otf txt md csv dat glsl vert frag webp'.split())

def files(ws, root, mid, base):
    total = entries = 0
    def walk(rel):
        nonlocal total, entries
        w.parts('/'.join(base+rel))
        with ws.directory(root,mid,base+rel) as d:
            names = []
            with os.scandir(d) as it:
                for entry in it:
                    entries += 1
                    if entries > 10000:
                        raise ValueError('Too many entries')
                    names.append(entry.name)
            for n in sorted(names):
                if n.startswith('.') or n in ('node_modules','__pycache__','Thumbs.db'):
                    continue
                if not w.name_ok(n) or ':' in n:
                    raise ValueError('Restricted path in source')
                path = rel+[n]
                mode = os.stat(n,dir_fd=d,follow_symlinks=False).st_mode
                if stat.S_ISDIR(mode):
                    yield from walk(path)
                elif not stat.S_ISREG(mode):
                    raise ValueError('Links and special files are not accepted')
                elif Path(n).suffix.lower()[1:] in ASSETS or n.upper() in ('LICENSE','COPYING','README'):
                    with os.fdopen(ws.file_fd(d,mid,n),'rb') as f:
                        before = os.fstat(f.fileno())
                        total += before.st_size
                        if total > w.GIB or (n.endswith('.lua') and before.st_size > 8*MIB):
                            raise ValueError('Mod or script exceeds build limit')
                        yield '/'.join(path), f
                        if w.signature(os.fstat(f.fileno())) != w.signature(before):
                            raise ValueError('Source changed during build')
    yield from walk([])

def handle(name,a):
    if name not in SPECS:
        raise ValueError('Unknown mod operation')
    ws = w.ws()
    base = folder_arg(a,ws.root)
    publish = name=='factorio_mod_build'
    if publish:
        ws.writable()
    compiler = next((p for p in ('/usr/bin/luac5.2','/usr/bin/luac5.4','/usr/bin/luac') if os.access(p,os.X_OK)),None)
    deadline = time.monotonic()+120
    with tempfile.TemporaryDirectory() as tmp, ws.anchor() as (root,mid):
        try:
            with ws.directory(root,mid,base) as d, os.fdopen(ws.file_fd(d,mid,'info.json'),'rb') as f:
                raw = f.read(131073)
        except (FileNotFoundError,NotADirectoryError) as e:
            raise ValueError('No mod metadata at '+'/'.join(base)+'/info.json. Use workspace_list to find the exact child folder. '+HELP) from e
        if len(raw)>131072:
            raise ValueError('Oversized info.json')
        info = json.loads(raw,object_pairs_hook=ft.unique_metadata)
        if not isinstance(info,dict) or not all(isinstance(info.get(k),str) and info[k].strip()
                for k in ('name','version','author','title','factorio_version')):
            raise ValueError('Check name, version, author, title and factorio_version')
        stem = info['name']+'_'+info['version']
        if ft.zip_name(stem+'.zip') != (info['name'],info['version']) or not re.fullmatch(r'[0-9]+\.[0-9]+',info['factorio_version']):
            raise ValueError('Invalid version or name')
        deps = info.get('dependencies',[])
        if not isinstance(deps,list) or not all(isinstance(x,str) and x.strip() for x in deps):
            raise ValueError('Invalid dependencies')
        target = Path(tmp)/(stem+'.zip')
        paths, refs, errors = set(), set(), []
        for dep in deps:
            match=workflow.DEPENDENCY.fullmatch(dep.strip())
            if not match: errors.append('Malformed dependency: '+dep[:120])
            elif match[2]==info['name']: errors.append('Self dependency')
        if info['factorio_version'] != '2.1':
            errors.append('Forgeworks requires factorio_version 2.1. Review API compatibility before migrating.')
        warnings = []
        lua = checked = 0
        with zipfile.ZipFile(target,'x',zipfile.ZIP_DEFLATED) as z:
            for rel,f in files(ws,root,mid,base):
                if time.monotonic()>deadline:
                    raise ValueError('Build time limit')
                paths.add(rel)
                entry = zipfile.ZipInfo(stem+'/'+rel)
                entry.compress_type = zipfile.ZIP_DEFLATED
                if rel=='info.json' and f.read(131073)!=raw:
                    raise ValueError('Metadata changed')
                f.seek(0)
                if rel.endswith('.lua'):
                    lua += 1
                    src = f.read(8*MIB+1)
                    if len(src)>8*MIB or src.startswith(b'\x1b'):
                        raise ValueError('Expected Lua source')
                    if len(warnings)<15:
                        warnings.extend(workflow.lua_warnings(rel,workflow.lua_locals(src.decode('utf8')))[:15-len(warnings)])
                    prefix = '__'+info['name']+'__/'
                    for ref in re.findall(r"""\b(?:icon|filename)\s*=\s*["']([^"'\r\n]{1,2048}\.png)["']""",src.decode('utf8')):
                        if ref.startswith(prefix):
                            refs.add(ref[len(prefix):])
                            if len(refs)>20000:
                                raise ValueError('Too many references')
                    if compiler:
                        run = subprocess.run([compiler,'-p','-'],input=src,cwd=tmp,env={'LC_ALL':'C'},
                                             capture_output=True,timeout=5)
                        if run.returncode:
                            errors.append(rel+' '+run.stderr[:300].decode(errors='replace'))
                        else:
                            checked += 1
                    z.writestr(entry,src)
                else:
                    with z.open(entry,'w') as out:
                        shutil.copyfileobj(f,out,MIB)
        if target.stat().st_size>500*MIB:
            raise ValueError('ZIP exceeds desktop limit')
        ft.validate_zip(target)
        with zipfile.ZipFile(target) as z:
            if z.testzip() is not None:
                raise ValueError('CRC failure')
        errors.extend('Missing local PNG: '+p for p in sorted(refs-paths)[:15])
        result = dict(target_factorio='2.1',source='/'.join(base),ok=not errors,errors=errors[:15],files=len(paths),lua_files=lua,
                      syntax_passed=checked,compiler=compiler or 'NOT RUN',native='NOT RUN',
                      declared_dependencies=deps,local_png_references=len(refs),crc='PASS',mod=stem)
        if warnings:
            result['lua_warnings']=warnings
        result['behavior_evidence']='Unverified. Syntax, archive integrity and passing suites alone do not prove changed behavior. Cite a specific assertion distinguishing old and new results or report the effect as unverified.'
        result['aio']=workflow.scenarios(info['name'],paths)
        if errors or not publish:
            return result
        import mod_lua
        if mod_lua.is_kit(base):
            try:
                report = mod_lua.recovery(ws,base,target,meta=info)
            except (ValueError,OSError,KeyError,zipfile.BadZipFile) as exc:
                report = dict(ok=False,diagnostic=str(exc)[:600],native='NOT RUN')
            result['host_lua'] = report
            if not report['ok'] or not report.get('total') or report.get('passed')!=report['total'] or report.get('input_kind')!='candidate ZIP':
                result.update(ok=False,errors=['Host Lua checks blocked delivery. Inspect host_lua before retrying.'])
                return result
        folder = 'Factorio-Mods/Builds'
        try:
            ws.mkdir(folder)
        except FileExistsError:
            pass
        with target.open('rb') as f:
            digest = w.file_hash(f)
            job=folder+'/'+w.digest((result['source']+'\0'+digest).encode())[:20]
            try: ws.mkdir(job)
            except FileExistsError: pass
            path=job+'/'+target.name
            try:
                existing=ws.stat_file(path)
            except FileNotFoundError:
                f.seek(0)
                ws.commit(path,f,target.stat().st_size,digest)
                result['reused']=False
            else:
                if existing['sha256']!=digest: raise ValueError('Build archive conflict. Preserve both sources and investigate.')
                result['reused']=True
        result.update(ws.stat_file(path))
        if result['sha256']!=digest:
            raise ValueError('Saved archive differs')
        if 'host_lua' in result:
            try:
                result['aio_discovery'] = workflow.match_plan(ws,'/'.join(base[:-2]),path,digest)
            except (ValueError,OSError,KeyError,RecursionError,TypeError,zipfile.BadZipFile) as exc:
                result['aio_discovery'] = dict(status='BLOCKED',reason=str(exc)[:240])
            result['host_lua']['candidate_sha256'] = digest
            result['smoke_mods'] = [dict(path=path,sha256=digest)]
            if report.get('core_zip'):
                result['smoke_mods'].append(report['core_zip'])
        pins=result.setdefault('smoke_mods',[dict(path=path,sha256=digest)])
        mode='base'
        for dep in deps:
            m=workflow.DEPENDENCY.fullmatch(dep.strip())
            if m and m[2]=='space-age' and m[1] not in ('!','?','(?)'):
                mode='space-age'
        result['native_prepare_args']=dict(mods=pins,mode=mode)
        result['native_next']='Call factorio_native_prepare with native_prepare_args for the required dependencies. Respect project overrides. Use smoke_args for authorized smoke only.'
        try:
            result['handoff']=workflow.mod_records.handoff(ws,result,base,paths)
        except (ValueError,OSError,RecursionError) as exc:
            result['handoff_error']=str(exc)[:300]
        result['absolute_path'] = str(Path(ws.root)/path)
        return result

# Read-only tools whose identical repeats are flagged in the result itself, so the
# model sees it where it is looking instead of in a steering message.
REPEAT_TOOLS = frozenset({'factorio_mod_check','factorio_find','factorio_dependencies','factorio_lua_tests',
                          'factorio_regression','factorio_aio_inspect','factorio_campaign','factorio_release_review',
                          'workspace_source','forgeworks_reference'})
REPEAT_WINDOW = 1800
REPEAT_LIMIT = 256
# Constant text: no counters or times, so a desktop guard hashing results still sees the repeat.
REPEAT_NOTICE = ('UNCHANGED REPEAT: an earlier call with identical arguments returned this same result in this '
                 'session window. The files have not changed it. Do not call it again with the same arguments. '
                 'Use this result and take a different pending step, or report confirmed changes, tests and the blocker.')
_seen = {}


def _fingerprint(value):
    def strip(v):
        if isinstance(v,dict):
            return {k:strip(x) for k,x in v.items() if not re.search(r'(seconds|elapsed|duration|_ms|^at$|timestamp)',str(k))}
        if isinstance(v,list): return [strip(x) for x in v]
        return v
    return w.digest(json.dumps(strip(value),sort_keys=True,default=str).encode())


def repeated(name,args,outcome):
    """True when the same read-only call returned the same outcome within the window."""
    if name not in REPEAT_TOOLS: return False
    try: key=w.digest(json.dumps([name,args],sort_keys=True,default=str).encode())
    except (TypeError,ValueError): return False
    now=time.monotonic()
    for k in [k for k,(_,at) in _seen.items() if now-at>REPEAT_WINDOW]: del _seen[k]
    digest=_fingerprint(outcome)
    previous=_seen.pop(key,None)
    _seen[key]=(digest,now)
    while len(_seen)>REPEAT_LIMIT: del _seen[next(iter(_seen))]
    return previous is not None and previous[0]==digest


def call(name,args):
    """Return repairable MCP errors to the model without replaying writes."""
    try:
        result=workflow.run(name,args) if name in workflow.BY_NAME else handle(name,args)
    except (ValueError, FileNotFoundError, NotADirectoryError, zipfile.BadZipFile, KeyError) as exc:
        text=str(exc)[:700]
        if repeated(name,args,{'error':text}):
            text=REPEAT_NOTICE+' This identical request was already rejected; change the arguments.\n'+text
        return {'isError':True,'content':[{'type':'text','text':text}]}
    if repeated(name,args,result) and isinstance(result,dict):
        result=dict(unchanged_repeat=True,notice=REPEAT_NOTICE,**{k:v for k,v in result.items() if k not in ('unchanged_repeat','notice')},
                    **({'tool_notice':result['notice']} if 'notice' in result else {}))
    return {'structuredContent':result,'content':[{'type':'text','text':json.dumps(result,indent=2)}]}
