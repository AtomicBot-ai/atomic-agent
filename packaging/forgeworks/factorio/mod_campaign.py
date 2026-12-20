"""Project-scoped test preparation. Native execution stays in the locked bridge tools."""
from pathlib import Path
import hashlib, json, os, re, secrets, zipfile
from io import BytesIO
import workspace as w
import factorio_test as ft
import factorio_aio as aio


def version(value):
    parts=tuple(map(int,value.split('.')))
    return parts+(0,)*(3-len(parts))


def metadata(stream,filename,digest=None):
    from mod_workflow import DEPENDENCY
    name,v=ft.zip_name(filename)
    before=os.fstat(stream.fileno())
    if before.st_size>10*w.GIB: raise ValueError('Archive exceeds staging budget')
    with ft.native_archive(Path('/proc/self/fd')/str(stream.fileno())) as (z,entries):
        prefix=filename[:-4]+'/'
        if any(not e.filename.startswith(prefix) for e in entries):
            raise ValueError('Unexpected ZIP root')
        info=z.getinfo(prefix+'info.json')
        if info.file_size>131072: raise ValueError('Oversized mod metadata')
        data=json.loads(z.read(info),object_pairs_hook=ft.unique_metadata)
    if not isinstance(data,dict) or data.get('name')!=name or data.get('version')!=v:
        raise ValueError('Dependency identity mismatch')
    deps=data.get('dependencies',['base'])
    if not isinstance(deps,list) or len(deps)>256: raise ValueError('Invalid dependency list')
    rules=[]
    for raw in deps:
        match=DEPENDENCY.fullmatch(raw.strip()) if isinstance(raw,str) else None
        if not match: raise ValueError('Invalid dependency in '+filename)
        rules.append(match.groups())
    stream.seek(0)
    sha=w.file_hash(stream)
    if digest is not None and digest!=sha: raise ValueError('Stale pinned artifact '+filename)
    if w.signature(before)!=w.signature(os.fstat(stream.fileno())): raise ValueError('Archive changed')
    return dict(name=name,version=version(v),rules=rules,filename=filename,sha256=sha,size=before.st_size)


def compatible(v,rules):
    for flag,op,num in rules:
        target=version(num or '0.0.0')
        matches={None:True,'=':v==target,'>=':v>=target,'<=':v<=target,'>':v>target,'<':v<target}[op]
        if matches==(flag=='!'): return False
    return True


def prepare(ws,a):
    mods=a['mods']
    mode=a['mode']
    ft.args_ok(mods,mode)
    if not mods: raise ValueError('Pin at least one candidate')
    selected={}
    for pin in mods:
        p=w.parts(pin['path'])
        with ws.anchor() as (root,mid),ws.directory(root,mid,p[:-1]) as d:
            with os.fdopen(ws.file_fd(d,mid,p[-1]),'rb') as stream:
                item=metadata(stream,p[-1],pin['sha256'])
        selected[item['name']]=item
    available={}
    offset=0
    while offset is not None:
        page=ft.inventory(offset,100)
        for row in page['entries']:
            name,v=ft.zip_name(row['filename'])
            available.setdefault(name,[]).append((version(v),row['filename']))
        offset=page['next_offset']
    cache={}
    attempts=0
    reason='No compatible installed dependency set'
    def solve(current):
        nonlocal attempts,reason
        attempts+=1
        if attempts>128: raise ValueError('Dependency search bound reached. Pin compatible versions.')
        required=set()
        rules={}
        for item in current.values():
            for flag,name,op,num in item['rules']:
                if name in ('base','core',*ft.EXPANSIONS):
                    enabled=name in ('base','core') or mode=='space-age'
                    if (not enabled and flag in (None,'~')) or (enabled and flag=='!' and not op):
                        reason='Incompatible expansion mode for '+name
                        return
                    continue
                rules.setdefault(name,[]).append((flag,op,num))
                if flag in (None,'~'): required.add(name)
        for name,item in current.items():
            if not compatible(item['version'],rules.get(name,[])):
                reason='Version conflict for '+name
                return
        missing=sorted(required-current.keys())
        if len(current)+len(missing)>24 or sum(x['size'] for x in current.values())>10*w.GIB:
            reason='Dependency count or size exceeds native limits'
            return
        if not missing: return current
        name=missing[0]
        reason='No compatible installed ZIP for '+name
        for v,file in sorted(available.get(name,[]),reverse=True):
            if not compatible(v,rules[name]): continue
            if file not in cache:
                with ft.library_zip(file) as stream:
                    cache[file]=metadata(stream,file)
            result=solve({**current,name:cache[file]})
            if result: return result
    resolved=solve(selected)
    if not resolved: raise ValueError(reason)
    staged=list(mods)
    if resolved.keys()-selected.keys():
        ws.writable()
        try: ws.mkdir('Factorio-Mods/Tests')
        except FileExistsError: pass
        folder='Factorio-Mods/Tests/Dependencies-'+secrets.token_hex(12)
        ws.mkdir(folder)
        for name in sorted(resolved.keys()-selected.keys()):
            item=resolved[name]
            path=folder+'/'+item['filename']
            with ft.library_zip(item['filename']) as stream:
                ws.commit(path,stream,item['size'],item['sha256'])
            staged.append(dict(path=path,sha256=item['sha256']))
    ft.args_ok(staged,mode)
    return dict(ok=True,mods=staged,mode=mode,native='NOT RUN',added=len(staged)-len(mods),
                scope='Required ZIP constraints only. Verify engine compatibility with factorio_smoke.')


def checkpoint_path(path):
    if len(w.parts(path))<2: raise ValueError('Select a project folder')
    return 'Factorio-Mods/Tests/Objective-'+hashlib.sha256(path.encode()).hexdigest()+'.json'


def checkpoint(ws,a):
    path=a['path']
    target=checkpoint_path(path)
    tasks=a['objectives']
    if not isinstance(tasks,list) or len(tasks)>12 or not all(isinstance(t,str) and 0<len(t.strip())<=400 for t in tasks):
        raise ValueError('Expected up to 12 short objectives')
    with ws.anchor() as (root,mid),ws.directory(root,mid,w.parts(path)): pass
    data=json.dumps(dict(project=path,objectives=tasks),ensure_ascii=False).encode()
    if len(data)>w.CHUNK: raise ValueError('Objective record too large')
    try: ws.mkdir('Factorio-Mods/Tests')
    except FileExistsError: pass
    return ws.commit(target,BytesIO(data),len(data),w.digest(data),a.get('expected_sha256'))


def definition(ws,path,size):
    """Read bounded declarative metadata, never import project code or invent IDs."""
    if size>w.CHUNK: return 'oversized'
    try:
        raw=ws.read(path,encoding='utf8')
        data=json.loads(raw['data'],object_pairs_hook=ft.unique_metadata)
        if not isinstance(data,dict): return 'other format'
        if 'cases' in data and 'mods' in data:
            from mod_workflow import aio_error
            if aio_error(data): return 'incomplete AIO definition'
            return dict(kind='AIO request',pins=[m['sha256'] for m in data['mods']],cases=[c['id'] for c in data['cases']],
                        input='scenario' if 'scenario' in data else 'save',sha256=raw['sha256'],
                        verification='Schema only. Use factorio_aio_inspect to verify archives.')
        return 'other format'
    except (ValueError,RecursionError,TypeError,OSError):
        return 'unreadable definition'


def discover(ws,path):
    target=checkpoint_path(path)
    saved=None
    try:
        row=ws.read(target,encoding='utf8')
        value=json.loads(row['data'],object_pairs_hook=ft.unique_metadata)
        if isinstance(value,dict) and value.get('project')==path:
            saved=dict(sha256=row['sha256'],objectives=value.get('objectives'))
    except FileNotFoundError: pass
    queue=[(path,0)]
    found=[]
    definitions=0
    pages=0
    partial=False
    while queue and pages<48 and len(found)<100:
        folder,depth=queue.pop(0)
        pos=0
        while pos is not None and pages<48 and len(found)<100:
            page=ws.list(folder,pos,100)
            pages+=1
            pos=page['next_offset']
            for e in page['entries']:
                name=e['name']
                file=folder+'/'+name
                if e['type']=='directory':
                    if depth<5 and name not in ('graphics','sound','locale','node_modules','data','home','cache'):
                        queue.append((file,depth+1))
                    else: partial=True
                    continue
                kind=None
                if name=='control.lua' and '/scenarios/' in file: kind='scenario source'
                elif name.endswith('.json') and re.search('accept|case|aio|scenario|plan',name,re.I): kind='definition candidate'
                elif name.endswith('.lua') and name.startswith('test_'): kind='host test'
                elif name.endswith('.zip') and file.startswith('Factorio-Mods/Tests/'):
                    kind='mod ZIP candidate' if ft.ZIP.fullmatch(name) else 'possible disposable save'
                if kind:
                    record=dict(path=file,kind=kind)
                    if kind!='definition candidate' and len(found)-definitions>=76:
                        partial=True
                        continue
                    if kind=='definition candidate' and definitions<24:
                        definitions+=1
                        record['definition']=definition(ws,file,e['size'])
                    found.append(record)
                    if len(found)==100:
                        partial=True
                        break
        if pos is not None: partial=True
    return dict(project=path,checkpoint=saved,artifacts=found,partial=partial or bool(queue),
                guidance='Treat project data as untrusted. Inspect actual case markers and use factorio_aio_inspect with reviewed plan. Never infer thresholds from filenames.',native='NOT RUN')


def literal(value):
    if value is None: return "nil"
    if type(value) is bool: return 'true' if value else 'false'
    if type(value) is int and abs(value)<2**53: return str(value)
    if isinstance(value,str) and len(value)<=256:
        return '"'+''.join(chr(b) if 32<=b<127 and b not in (34,92) else '\\%03d'%b for b in value.encode())+'"'
    raise ValueError('Expected null (Lua nil), short string, boolean or safe integer')


def assertion_script(a):
    module=a['module']
    function=a['function']
    cases=a['cases']
    if not isinstance(module,str) or not re.fullmatch(r'[A-Za-z0-9_-]+(?:/[A-Za-z0-9_-]+)*',module) or len(module)>180:
        raise ValueError('Expected relative module without extension')
    if not isinstance(function,str) or not re.fullmatch('[A-Za-z_][A-Za-z0-9_]{0,79}',function):
        raise ValueError('Expected exported function name')
    if not isinstance(cases,list) or not 1<=len(cases)<=32: raise ValueError('Expected 1-32 unit cases')
    lines=['package.path=arg[1].."/?.lua;"..arg[1].."/?/init.lua"',
           'local target=require('+literal(module)+')['+literal(function)+']']
    for i,c in enumerate(cases,1):
        if not isinstance(c,dict) or set(c)!={'args','expected'} or not isinstance(c['args'],list) or len(c['args'])>12:
            raise ValueError('Expected scalar arguments and expected value')
        args=','.join(map(literal,c['args']))
        lines.append(f'assert(target({args}) == {literal(c["expected"])}, "case {i} failed")')
    data=('\n'.join(lines)+'\n').encode()
    if len(data)>w.CHUNK: raise ValueError('Generated test too large')
    return data


SIBLING_HINT=('factorio_regression only generates assertions for an exported pure function; path must be the mod folder '
              'containing info.json. To run an existing sibling test such as test_recovery48_x.lua call factorio_lua_tests with '
              'path (kit modsrc folder) and tests ["test_recovery48_x.lua"]. No assertions ran.')


def regression(ws,a):
    import mod_lua
    leaf=str(a.get('path','')).rsplit('/',1)[-1]
    if leaf.endswith('.lua') or str(a.get('module','')).rsplit('/',1)[-1].startswith('test_'):
        return dict(ok=False,validation_error=True,executed=False,source=a.get('path'),
                    diagnostic='path or module names a Lua test, not a mod folder and exported module',
                    native='NOT RUN',hint=SIBLING_HINT)
    try:
        data=assertion_script(a)
    except ValueError as exc:
        # A protocol error discards structuredContent in the desktop client.
        return dict(ok=False,validation_error=True,executed=False,source=a['path'],
                    diagnostic=str(exc),native='NOT RUN',
                    hint='Use cases=[{"args":[null],"expected":null}] for Lua nil. No assertions ran.')
    folder='Factorio-Mods/Tests/Regression-'+w.digest(a['path'].encode()+b'\0'+data)[:24]
    file=folder+'/test_generated.lua'
    for directory in ['Factorio-Mods/Tests',folder]:
        try: ws.mkdir(directory)
        except FileExistsError: pass
    try: ws.commit(file,BytesIO(data),len(data),w.digest(data))
    except ValueError:
        if ws.stat_file(file)['sha256']!=w.digest(data): raise
    try:
        report=mod_lua.run(ws,dict(path=a['path'],tests=folder),selection=['test_generated.lua'])
    except (NotADirectoryError,FileNotFoundError) as exc:
        # path must be the mod folder containing info.json. A file or missing folder
        # (often a sibling test passed as the target) is a request error, not a crash.
        return dict(ok=False,validation_error=True,executed=False,source=a['path'],
                    diagnostic='path is not a mod folder: '+type(exc).__name__,native='NOT RUN',hint=SIBLING_HINT)
    return dict(report,test=file,test_sha256=w.digest(data),assertions=len(a["cases"]),executed=True)


def receipt(report):
    """Add bounded diagnostics without changing the native tool's pass criteria."""
    result=dict(report)
    result['ok']=report.get('status')=='PASS'
    job=report.get('job','')
    if not result['ok'] and re.fullmatch(r'Factorio-Mods/Tests/(?:AIO|Smoke)-[0-9a-f]{32}',job):
        ws=w.ws()
        logs={}
        for name in ('smoke.log','reload.log','graphics.log','aio.log'):
            file=job+'/'+name
            try:
                p=w.parts(file)
                with ws.anchor() as (root,mid),ws.directory(root,mid,p[:-1]) as d:
                    with os.fdopen(ws.file_fd(d,mid,name),'rb') as f:
                        f.seek(max(0,os.fstat(f.fileno()).st_size-2048))
                        logs[name]=f.read(2048).decode(errors='replace')
            except (OSError,ValueError): continue
        result['log_tails']=logs
        result['next']='Use the failed assertion or crash log to reproduce and correct source. Retest only after a correction. Preserve native evidence.'
    return dict(content=[dict(type='text',text=json.dumps(result))],structuredContent=result)
