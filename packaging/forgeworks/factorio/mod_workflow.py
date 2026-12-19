"""Private Local Bridge operations. All writes use workspace conflict checks."""
import fnmatch, io, json, os, re, secrets, shutil, tempfile
from pathlib import Path
import workspace as w
import factorio_test as ft

def spec(name,description,props,required,read=False):
    return dict(name=name,description=description,inputSchema=w.schema(props,required),
                annotations=dict(readOnlyHint=read,destructiveHint=False,openWorldHint=False))

TOOLS=[
    spec('factorio_dependencies','Compare a source folder info.json with installed Factorio ZIP names and versions. No changes to the installed library.',{'path':w.PATH},['path'],True),
    spec('factorio_find','List a Factorio-Mods directory with an optional glob. Highest numbered recovery folders first. Verify source identity before editing.',
         {'path':w.PATH,'pattern':w.PATH,'offset':w.int_schema(0,5000)},['path'],True),
    spec('factorio_edit','Replace one unique literal in an existing UTF-8 mod source. Use workspace_read first. Saves a backup and refuses a stale SHA-256.',
         {'path':w.PATH,'oldString':{'type':'string','minLength':1,'maxLength':16000},
          'newString':{'type':'string','maxLength':16000},'expected_sha256':w.SHA},
         ['path','oldString','newString','expected_sha256']),
    spec('factorio_extract_mod','Extract one canonical name_version.zip into a new private editable folder. Requires exact workspace_stat digest. Never launches scripts.',
         {'path':w.PATH,'sha256':w.SHA},['path','sha256'])
]
BY_NAME={t['name']:t for t in TOOLS}

def find(ws,a):
    pattern=a.get('pattern','*')
    offset=a.get('offset',0)
    if not w.integer(offset,0,5000) or not isinstance(pattern,str) or len(pattern)>255:
        raise ValueError('Invalid pattern or offset')
    entries=[]
    pos=0
    for _ in range(50):
        page=ws.list(a['path'],pos,100)
        entries.extend(e for e in page['entries'] if fnmatch.fnmatchcase(e['name'],pattern))
        pos=page['next_offset']
        if pos is None: break
    def rank(entry):
        m=re.search(r'recovery[-_ ]?([0-9]+)',entry['name'],re.I)
        return (-(int(m[1]) if m else -1),entry['name'])
    entries.sort(key=rank)
    return dict(path=a['path'],total=len(entries),entries=entries[offset:offset+100],
                next_offset=offset+100 if len(entries)>offset+100 else None)

def edit(ws,p,a):
    ws.writable()
    old,new=a['oldString'],a['newString']
    if (not all(isinstance(x,str) and len(x)<=16000 for x in (old,new)) or not old or old==new
        or not w.sha_ok(a['expected_sha256']) or Path(p[-1]).suffix not in ('.lua','.cfg','.json','.txt','.md')):
        raise ValueError('Expected one literal source change with a valid digest')
    with ws.anchor() as (root,mid),ws.directory(root,mid,p[:-1]) as d:
        with os.fdopen(ws.file_fd(d,mid,p[-1]),'rb') as f:
            data=f.read(4*1024**2+1)
        if len(data)>4*1024**2 or w.digest(data)!=a['expected_sha256']:
            raise ValueError('Stale or oversized source. Read again.')
        text=data.decode('utf8')
        if text.count(old)!=1: raise ValueError('Match must occur exactly once')
        updated=text.replace(old,new,1).encode()
        if p[-1].endswith('.json'): json.loads(updated,object_pairs_hook=ft.unique_metadata)
        for n in range(len(p)-1,1,-1):
            try:
                with ws.directory(root,mid,p[:n]) as folder:
                    os.close(ws.file_fd(folder,mid,'info.json'))
                break
            except FileNotFoundError: continue
        else: raise ValueError('No enclosing mod directory')
    result=ws.commit(a['path'],io.BytesIO(updated),len(updated),w.digest(updated),a['expected_sha256'])
    return dict(result,source='/'.join(p[:n]))

def extract(ws,p,a):
    ws.writable()
    ft.zip_name(p[-1])
    if not w.sha_ok(a['sha256']): raise ValueError('Expected ZIP digest')
    with tempfile.TemporaryDirectory() as tmp, ws.anchor() as (root,mid),ws.directory(root,mid,p[:-1]) as d:
        target=Path(tmp)/p[-1]
        with os.fdopen(ws.file_fd(d,mid,p[-1]),'rb') as f, target.open('xb') as out:
            if os.fstat(f.fileno()).st_size>500*1024**2: raise ValueError('ZIP exceeds 500 MiB')
            shutil.copyfileobj(f,out)
        with target.open('rb') as f:
            if w.file_hash(f)!=a['sha256']: raise ValueError('ZIP digest mismatch')
        ft.validate_zip(target)
        with ft.native_archive(target) as (z,entries):
            size=sum(e.file_size for e in entries)
            if len(entries)>10000 or size>w.GIB: raise ValueError('Archive exceeds extraction bounds')
            folder='Factorio-Mods/Imported-'+secrets.token_hex(8)
            for e in entries:
                w.parts(folder+'/'+e.filename.rstrip('/'))
                if not e.is_dir() and Path(e.filename).suffix.lower() in ('.exe','.sh','.so','.dll','.py','.bat','.cmd'):
                    raise ValueError('Executable content refused')
            if z.testzip() is not None: raise ValueError('Bad ZIP CRC')
            ws.space(root,size)
            ws.mkdir(folder)
            dirs={folder}
            for e in entries:
                if e.is_dir(): continue
                parent=folder
                for component in e.filename.split('/')[:-1]:
                    parent+='/'+component
                    if parent not in dirs:
                        ws.mkdir(parent)
                        dirs.add(parent)
                with tempfile.TemporaryFile() as f,z.open(e) as stream:
                    shutil.copyfileobj(stream,f)
                    f.flush()
                    digest=w.file_hash(f)
                    f.seek(0)
                    ws.commit(folder+'/'+e.filename,f,e.file_size,digest)
            return dict(source=folder+'/'+target.stem,sha256=a['sha256'],bytes=size)

def run(name,a):
    schema=BY_NAME[name]['inputSchema']
    if not set(schema['required'])<=set(a)<=set(schema['properties']): raise ValueError('Check tool arguments')
    p=w.parts(a['path'])
    if p[0]!='Factorio-Mods': raise ValueError('Expected Factorio-Mods workspace path')
    ws=w.ws()
    if name=='factorio_dependencies': return dependencies(ws,p)
    if name=='factorio_find': return find(ws,a)
    if name=='factorio_edit': return edit(ws,p,a)
    return extract(ws,p,a)

DEPENDENCY=re.compile(r'([!?~]|\(\?\))?\s*([A-Za-z0-9_-]+)(?:\s*(>=|<=|=|>|<)\s*([0-9]+(?:\.[0-9]+){1,2}))?')

def dependencies(ws,p):
    """Compare declarations against the existing read-only owner ZIP inventory."""
    with ws.anchor() as (root,mid),ws.directory(root,mid,p) as d:
        with os.fdopen(ws.file_fd(d,mid,'info.json'),'rb') as f:
            raw=f.read(131073)
    if len(raw)>131072: raise ValueError('Oversized metadata')
    deps=json.loads(raw,object_pairs_hook=ft.unique_metadata).get('dependencies',['base'])
    if not isinstance(deps,list) or len(deps)>256: raise ValueError('Invalid dependencies')
    candidates={}
    offset=0
    while offset is not None:
        page=ft.inventory(offset,100)
        for row in page['entries']:
            name,version=ft.zip_name(row['filename'])
            candidates.setdefault(name,[]).append((tuple(map(int,version.split('.'))),row['filename']))
        offset=page['next_offset']
    result=[]
    for value in deps:
        m=DEPENDENCY.fullmatch(value.strip()) if isinstance(value,str) else None
        if not m: raise ValueError('Malformed dependency')
        flag,name,op,ver=m.groups()
        if name in ('base','core',*ft.EXPANSIONS):
            result.append(dict(dependency=value,status='CHECK IN GAME'))
            continue
        wanted=tuple(map(int,(ver or '0.0.0').split('.')))
        wanted=wanted+(0,)*(3-len(wanted))
        match=next((filename for v,filename in sorted(candidates.get(name,[]),reverse=True)
                    if {None:True,'>':v>wanted,'<':v<wanted,'>=':v>=wanted,'<=':v<=wanted,'=':v==wanted}[op]),None)
        if flag=='!': status='EXCLUDE' if match else 'ABSENT'
        elif match: status='CANDIDATE'
        elif flag in ('?','(?)'): status='OPTIONAL ABSENT'
        else: status='REQUIRED ZIP MISSING'
        result.append(dict(dependency=value,status=status,filename=match))
    return dict(inventory=result,scope='Installed ZIP filenames only. Confirm actual load and prototypes with factorio_smoke.')
