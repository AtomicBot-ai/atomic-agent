"""Private Local Bridge operations. All writes use workspace conflict checks."""
import fnmatch, io, json, os, re, secrets, shutil, tempfile
from pathlib import Path
import workspace as w
import factorio_test as ft

def spec(name,description,props,required,read=False):
    return dict(name=name,description=description,inputSchema=w.schema(props,required),
                annotations=dict(readOnlyHint=read,destructiveHint=False,openWorldHint=False))

EDIT_PAIRS=(('oldString','newString'),('old_string','new_string'),('old','new'),
            ('find','replace'),('old_text','new_text'))
EDIT_HELP=('factorio_edit requires path, expected_sha256 and either oldString, newString or edits (1-12 non-overlapping {oldString,newString} replacements against the original file, saved together). '
           'Use workspace_read with encoding utf8 first. Supply its current 64-character SHA-256 '
           'and one unique literal match. Example: {"path":"Factorio-Mods/MyMod/data.lua",'
           '"expected_sha256":"<current digest>","oldString":"count = 1","newString":"count = 2"}.')
EDIT_PROPS={'path':dict(w.PATH,description='Relative workspace file path under Factorio-Mods/'),
            'expected_sha256':dict(w.SHA,description='Current file SHA-256 from workspace_read')}
for before,after in EDIT_PAIRS:
    EDIT_PROPS[before]=dict(type='string',minLength=1,maxLength=16000,description='Exact existing text. Prefer oldString.')
    EDIT_PROPS[after]=dict(type='string',maxLength=16000,description='Literal replacement. Prefer newString.')

EDIT_PROPS['edits']=dict(type='array',minItems=1,maxItems=12,
    items=w.schema({k:EDIT_PROPS[k] for k in ('oldString','newString')},['oldString','newString']))

def edit_args(a):
    if set(a)=={'path','expected_sha256','edits'}:
        edits=a['edits']
        if (not isinstance(edits,list) or not 1<=len(edits)<=12 or
            any(not isinstance(e,dict) or set(e)!={'oldString','newString'} for e in edits)):
            raise ValueError(EDIT_HELP)
        return a
    for before,after in EDIT_PAIRS:
        if set(a)=={'path','expected_sha256',before,after}:
            if not w.sha_ok(a['expected_sha256']):
                raise ValueError('Invalid expected_sha256. '+EDIT_HELP)
            return dict(path=a['path'],expected_sha256=a['expected_sha256'],
                        oldString=a[before],newString=a[after])
    raise ValueError(EDIT_HELP+' Do not mix pairs or include extra options.')

import factorio_aio as aio
import mod_campaign as campaign
import mod_records
SCALAR={'type':['integer','boolean','string','null','object','array']}
TOOLS=[
    spec('workspace_source','Read UTF-8 source up to 4 MiB. Use one-based start_line and inclusive end_line or a literal symbol (definition preferred). Continue via next_line and expected_sha256. Repeat a range only after changes.',dict(path=w.PATH,start_line=w.int_schema(1,4194305),end_line=w.int_schema(1,4194305),symbol=dict(type='string',minLength=1,maxLength=120),expected_sha256=w.SHA),['path'],True),
    spec('factorio_fixture','Build an isolated scenario ZIP and AIO plan from a pinned Tests kit JSON contract. Contract requires mods, mode, ticks, cases and either control {path,sha256} for reviewed Lua emitting FWL_CASE markers or probe {path,sha256} for a separate marker-emitting mod in mods or save {path,sha256}. First mod is candidate. Never invent cases. No game launch.',dict(path=w.PATH,sha256=w.SHA),['path','sha256']),
    spec('factorio_native_prepare','Resolve required transitive installed ZIPs, preserve exact pins and stage missing dependencies privately. No launch. Pass returned mods unchanged to factorio_smoke.',dict(mods=aio.MODS,mode=aio.MODE),['mods','mode']),
    spec('forgeworks_reference','Read a local reference page. For rules select section 0 through 17. Pass next_offset as offset and pin sha256 on subsequent pages.',dict(document=dict(type='string',enum=list(mod_records.FILES)),section=w.int_schema(0,17),offset=w.int_schema(0,524288),sha256=w.SHA),['document'],True),
    spec('factorio_release_review','Screen a pinned candidate ZIP against RC1-ACCEPTANCE.json in project path and flag possible development files. Optional jobs are AIO directories for log replay. Never grants release approval.',dict(path=w.PATH,jobs=dict(type='array',items=w.PATH,maxItems=8,uniqueItems=True),candidate=w.schema(dict(path=w.PATH,sha256=w.SHA),['path','sha256'])),['path','candidate'],True),
    spec('factorio_campaign','Read project state, acceptance and continuation rules. Discover test definitions, scenarios, test ZIPs and saved objectives under one project folder. Read this on continuation.',dict(path=w.PATH),['path'],True),
    spec('factorio_checkpoint','Persist remaining objectives for this project folder across chats. Supply prior checkpoint SHA-256 when replacing. Empty list clears objectives.',dict(path=w.PATH,objectives=dict(type='array',maxItems=12,items=dict(type='string',maxLength=400)),expected_sha256=w.SHA),['path','objectives']),
    spec('factorio_regression','Guard 8 TEST supports paginated sibling rerouting. Prefer factorio_lua_tests with a mod folder and tests array for existing test files. A script file path maps to its mod folder and module. Generate and run isolated Lua assertions for an exported pure function. path is mod folder. module is relative without .lua. Use JSON null for Lua nil in args or expected. Supports plain nested JSON tables, 1-based arrays and exact first-result comparison. Omit nested nulls. Use sibling Lua tests for callable mocks. Only args and expected. Use [] for zero arguments, [null] for one nil. Use expected outcomes from the specification, never observed output alone.',dict(path=w.PATH,module=w.PATH,function=w.PATH,cases=dict(type='array',minItems=1,maxItems=32,items=w.schema(dict(args=dict(type='array',items=SCALAR,maxItems=12),expected=SCALAR),['args','expected']))),['path','module','function','cases']),
    spec('factorio_aio_inspect','Inspect a staged Factorio-Mods ZIP by path, optionally verify sha256. Supply project for automatic Tests kit discovery or plan for explicit verification. Optional plan is an existing factorio_aio JSON request under Factorio-Mods/Tests. Validate candidate, test mods, cases and scenario or disposable save. Does not launch the game or prove acceptance.',{'path':w.PATH,'sha256':w.SHA,'plan':w.PATH,'project':w.PATH},['path'],True),
    spec('factorio_lua_tests','Run isolated Lua 5.4 host tests. All Factorio-Mods/Tests/<kit>/modsrc/name_version kits: send only path to the editable mod directory. Automatically uses sibling kit tests and optional verified Core ZIP. Discovers project fixtures from selected tests or -- forgeworks-fixture: declarations. Optional tests array selects test filenames. Never pass production scripts. Other mods require a tests directory. No game launch.',
         {'path':w.PATH,'tests':{'oneOf':[w.PATH,{'type':'array','items':w.PATH,'minItems':1,'maxItems':128,'uniqueItems':True}]},'core':w.PATH},['path']),
    spec('factorio_dependencies','Compare a source folder info.json with installed Factorio ZIP names and versions. No changes to the installed library.',{'path':w.PATH},['path'],True),
    spec('factorio_find','List a Factorio-Mods directory with an optional glob. Highest numbered recovery folders first. Verify source identity before editing.',
         {'path':w.PATH,'pattern':w.PATH,'offset':w.int_schema(0,5000)},['path'],True),
    spec('factorio_edit',EDIT_HELP+' Rejects redundant Lua guards and new unreferenced local functions. Include the consumer in the same edit. Check lua_warnings for write-only locals. Complete related edits before testing and packaging once. Saves a backup. Never use workspace_write to retry a refused edit.',
         EDIT_PROPS,['path','expected_sha256']),
    spec('factorio_extract_mod','Extract one canonical name_version.zip into a new private editable folder. Requires exact workspace_stat digest. Never launches scripts.',
         {'path':w.PATH,'sha256':w.SHA},['path','sha256'])
]
BY_NAME={t['name']:t for t in TOOLS}

BY_NAME['factorio_edit']['inputSchema'].update(
    anyOf=[{'required':list(pair)} for pair in EDIT_PAIRS]+[dict(required=["edits"])],maxProperties=4)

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

def kit_test_source(ws,root,mid,p):
    """A Lua or JSON file under Factorio-Mods/Tests/<kit>/tests belongs to that kit's tests.

    Host tests and fixtures live beside modsrc, outside any info.json folder, so the
    owning source is the kit's single mod under modsrc when there is one, else the
    tests folder itself. Anything else is not editable here.
    """
    if len(p)<5 or p[:2]!=['Factorio-Mods','Tests'] or p[3]!='tests' or Path(p[-1]).suffix not in ('.lua','.json'):
        return None
    kit=p[:3]
    try:
        with ws.directory(root,mid,kit+['modsrc']) as d:
            mods=[e.name for e in os.scandir(d) if e.is_dir(follow_symlinks=False)]
    except (FileNotFoundError,NotADirectoryError):
        mods=[]
    return '/'.join(kit+['modsrc',mods[0]]) if len(mods)==1 else '/'.join(kit+['tests'])


def edit(ws,p,a):
    ws.writable()
    edits=a.get('edits',[a])
    if not w.sha_ok(a['expected_sha256']) or Path(p[-1]).suffix not in ('.lua','.cfg','.json','.txt','.md'):
        raise ValueError('Expected source file with valid digest')
    for item in edits:
        old,new=item['oldString'],item['newString']
        if not all(isinstance(x,str) and len(x)<=16000 for x in (old,new)) or not old or old==new:
            raise ValueError('Expected a nonempty literal match and a different replacement')
    with ws.anchor() as (root,mid),ws.directory(root,mid,p[:-1]) as d:
        with os.fdopen(ws.file_fd(d,mid,p[-1]),'rb') as f:
            data=f.read(4*1024**2+1)
        if len(data)>4*1024**2 or w.digest(data)!=a['expected_sha256']:
            raise ValueError('Stale or oversized source. Read again.')
        text=data.decode('utf8')
        spans=[]
        for index,item in enumerate(edits,1):
            old=item['oldString']
            first=text.find(old)
            if first<0: raise ValueError(f'No literal match for edit {index}. Read the original file again.')
            if text.find(old,first+1)>=0: raise ValueError(f'Multiple matches for edit {index}. Include surrounding lines.')
            spans.append((first,first+len(old),item['newString']))
        parts=[]
        cursor=0
        for start,end,replacement in sorted(spans):
            if start<cursor: raise ValueError('Overlapping edits. Combine into one replacement.')
            parts.extend((text[cursor:start],replacement))
            cursor=end
        updated=(''.join(parts)+text[cursor:]).encode()
        if updated==data or len(updated)>4*1024**2:
            raise ValueError('Unchanged or oversized result. Nothing written.')
        if p[-1].endswith('.json'): json.loads(updated,object_pairs_hook=ft.unique_metadata)
        source=None
        for n in range(len(p)-1,1,-1):
            try:
                with ws.directory(root,mid,p[:n]) as folder:
                    os.close(ws.file_fd(folder,mid,'info.json'))
                source='/'.join(p[:n])
                break
            except FileNotFoundError: continue
        else:
            source=kit_test_source(ws,root,mid,p)
            if source is None: raise ValueError('No enclosing mod directory. Kit tests are editable under Factorio-Mods/Tests/<kit>/tests.')
    if p[-1].endswith('.lua') and redundant_guards(text,updated.decode()):
        raise ValueError('No functional change. Redundant Lua guards return the same literal without any observable action. File unchanged. Add a test that fails before the fix and implement the missing behavior, or choose another permitted task. Do not retry through another writer.')
    warnings=[]
    if p[-1].endswith('.lua'):
        current=lua_locals(updated.decode())
        previous=lua_locals(text)
        warnings=lua_warnings(a['path'],current)
        unused=current[0]-previous[0] if current and previous else set()
        if unused:
            raise ValueError('File unchanged. Unreferenced local function: '+sorted(unused)[0][:100]+
                             '. Include its real consumer in the same edit and test the observable result. '
                             'Do not add dummy calls or retry through another writer.')
    result=ws.commit(a['path'],io.BytesIO(updated),len(updated),w.digest(updated),a['expected_sha256'])
    kind=edit_kind(a['path'],text,updated.decode())
    if warnings:
        result['lua_warnings']=warnings
        result['review']='Edit saved. Review these findings before running tests or building. Verify an observable effect with a targeted test. Preserve unrelated code.'
    result['edit_kind']=kind
    result['replacement_count']=len(edits)
    if kind!='content changed':
        result['guidance']='No implementation demonstrated. Continue with a permitted functional change before packaging a development update.'
    return dict(result,source=source)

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
    if name=='factorio_edit': a=edit_args(a)
    schema=BY_NAME[name]['inputSchema']
    if not set(schema['required'])<=set(a)<=set(schema['properties']):
        raise ValueError(f"{name} requires {schema['required']}. Allowed keys {list(schema['properties'])}")
    if name=='workspace_source': return source_page(w.ws(),a)
    if name=='forgeworks_reference': return mod_records.reference(a)
    if name=='factorio_native_prepare': return campaign.prepare(w.ws(),a)
    p=w.parts(a['path'])
    if p[0]!='Factorio-Mods': raise ValueError('Expected Factorio-Mods workspace path')
    ws=w.ws()
    if name=='factorio_fixture': return fixture(ws,a)
    if name=='factorio_release_review': return mod_records.review(ws,a)
    if name=='factorio_campaign': return dict(campaign.discover(ws,a['path']),**mod_records.context(ws,a['path']))
    if name=='factorio_checkpoint': return campaign.checkpoint(ws,a)
    if name=='factorio_regression': return campaign.regression(ws,a)
    if name=='factorio_aio_inspect':
        if 'project' not in a: return inspect_aio(ws,p,a)
        project=a['project']
        parts=w.parts(project)
        if parts[:2]!=['Factorio-Mods','Tests'] or len(parts)<3 or 'plan' in a: raise ValueError('Choose one Tests kit or explicit plan')
        candidate=inspect_zip(ws,p,a)
        digest=candidate['mods'][0]['sha256']
        result=match_plan(ws,project,a['path'],digest)
        result.update(candidate=candidate['mods'][0],scenario_count=candidate['scenario_count'])
        record=mod_records.context(ws,project)
        pin=record.get('acceptance',{}).get('candidate_sha256')
        result['ledger_match']='MATCH' if pin==digest else 'MISMATCH' if pin else 'UNKNOWN'
        if result['ledger_match']=='MISMATCH' or result['partial'] or 'acceptance_error' in record:
            result['status']='REVIEW REQUIRED'
        result['next']='Review authorization and validated request before factorio_aio.' if result['status']=='INPUTS VALIDATED' else 'Review kit definitions and candidate pins. Never infer IDs or thresholds.'
        return result
    if name=='factorio_lua_tests':
        import mod_lua
        return mod_lua.direct(ws,p,a)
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

AIO_HELP = ('factorio_aio requires mods [{path,sha256}], cases [{id,min_tick,min_players}] '
            'and exactly one scenario "MOD/SCENARIO" or probe {path,sha256} for a separate marker-emitting mod in mods or save {path,sha256} under Factorio-Mods/Tests. '
            'Use factorio_aio_inspect with path to a staged ZIP and optional plan. Zero embedded scenarios does not exclude a separate test mod or disposable save. Look for an existing aio.json in the test kit. Only FWL_CASE markers count. Never invent assertion IDs or thresholds. '
            'For authorized map smoke only use factorio_smoke. Smoke is not gameplay acceptance.')


def aio_error(a):
    import factorio_aio as aio
    schema = aio.SPECS['factorio_aio']
    try:
        if not set(schema['required']) <= set(a) <= set(schema['properties']):
            return AIO_HELP
        ft.args_ok(a['mods'],a.get('mode','base'))
        aio.cases_ok(a['cases'])
        if ('scenario' in a)==('save' in a):
            return AIO_HELP
        if 'save' in a:
            aio.valid_save(a['save'])
        elif not isinstance(a['scenario'],str) or not aio.SCENARIO.fullmatch(a['scenario']):
            return AIO_HELP
    except (ValueError,TypeError) as exc:
        return str(exc)[:160]+'. '+AIO_HELP


def scenarios(mod, paths, limit=32):
    import factorio_aio as aio
    found = []
    for path in sorted(paths):
        parts = path.split('/')
        if len(parts)==3 and parts[0]=='scenarios' and parts[2]=='control.lua':
            identifier = mod+'/'+parts[1]
            if aio.SCENARIO.fullmatch(identifier):
                found.append(identifier)
    return dict(scenarios=found[:limit],scenario_count=len(found),native='NOT RUN',requirements=AIO_HELP)


def match_plan(ws,project,path,digest):
    scan=campaign.discover(ws,project)
    plans=[r['path'] for r in scan['artifacts'] if isinstance(r.get('definition'),dict)
           and digest in r['definition'].get('pins',[])]
    if len(plans)!=1:
        return dict(status='REVIEW REQUIRED' if plans or scan['partial'] else 'INPUTS REQUIRED',
                    matching_plans=plans,partial=scan['partial'],native='NOT RUN',
                    leads=[x['path'] for x in scan['artifacts'] if x['kind'] in ('scenario source','definition candidate','possible disposable save') or (x['kind']=='mod ZIP candidate' and '/native/' in x['path'])][:20])
    result=inspect_aio(ws,w.parts(path),dict(path=path,sha256=digest,plan=plans[0]),same_bytes=True)
    return dict(partial=scan['partial'],status=result['status'],plan=plans[0],plan_sha256=result['plan_sha256'],
                request=result['request'],native='NOT RUN')


def inspect_aio(ws,p,a,same_bytes=False):
    import factorio_aio as aio
    result=inspect_zip(ws,p,a,all_scenarios='plan' in a)
    result['status']='INPUTS REQUIRED'
    result['next']='Inspect the test kit for an explicit case list and a staged scenario mod or test save. Continue independent work if absent.'
    if 'plan' not in a:
        return result
    path=a['plan']
    parts=w.parts(path)
    if parts[:2]!=['Factorio-Mods','Tests'] or not path.endswith('.json'):
        raise ValueError('Expected an existing JSON plan under Factorio-Mods/Tests')
    if ws.stat_file(path)['size']>w.CHUNK:
        raise ValueError('Plan exceeds one workspace chunk')
    data=ws.read(path,encoding='utf8')
    if data['next_offset'] is not None:
        raise ValueError('Incomplete plan')
    try:
        request=json.loads(data['data'],object_pairs_hook=ft.unique_metadata)
    except RecursionError as exc:
        raise ValueError('Plan nesting limit exceeded') from exc
    if not isinstance(request,dict):
        raise ValueError('Expected factorio_aio request object')
    error=aio_error(request)
    if error: raise ValueError(error)
    candidate=result['mods'][0]
    if same_bytes and candidate not in request['mods']:
        matches=[m for m in request['mods'] if m['sha256']==candidate['sha256']
                 and m['path'].split('/')[-1]==candidate['path'].split('/')[-1]]
        if len(matches)==1:
            request['mods'][request['mods'].index(matches[0])]=candidate
    if candidate not in request['mods']:
        raise ValueError('Plan does not pin this exact candidate path and SHA-256')
    ticks=request.get('ticks',36000)
    phase=request.get('phase','journey')
    if (not w.integer(ticks,1,aio.MAX_TICKS) or not w.integer(request.get('timeout_seconds',120),15,180)
        or not isinstance(phase,str) or not aio.CASE.fullmatch(phase) or phase.startswith('-')):
        raise ValueError('Invalid native run bounds or phase')
    scenario=request.get('scenario')
    found=False
    total=0
    for artifact in request['mods']:
        total+=ws.stat_file(artifact['path'])['size']
        if total>10*w.GIB: raise ValueError('Aggregate size bound')
        inspected=result if artifact==candidate else inspect_zip(ws,w.parts(artifact['path']),artifact,all_scenarios=True)
        if scenario in inspected['scenarios']: found=True
    if scenario and not found:
        raise ValueError('Scenario missing from inspected staged mods')
    if 'save' in request:
        save=request['save']
        if total+ws.stat_file(save['path'])['size']>10*w.GIB:
            raise ValueError('Aggregate size bound')
        inspect_zip(ws,w.parts(save['path']),save,save_only=True)
    result['scenarios']=result['scenarios'][:32]
    result.update(status='INPUTS VALIDATED',plan_sha256=data['sha256'],request=request,
                  next='Review the pinned request and authorization before factorio_aio. Gameplay assertions have not run.')
    return result


def inspect_zip(ws,p,a,save_only=False,all_scenarios=False):
    import zipfile
    if not save_only: ft.zip_name(p[-1])
    with tempfile.TemporaryDirectory() as tmp, ws.anchor() as (root,mid),ws.directory(root,mid,p[:-1]) as d:
        target=Path(tmp)/p[-1]
        with os.fdopen(ws.file_fd(d,mid,p[-1]),'rb') as f,target.open('xb') as out:
            size=os.fstat(f.fileno()).st_size
            if size>500*1024**2: raise ValueError('ZIP exceeds 500 MiB')
            remaining=size
            while remaining:
                chunk=f.read(min(remaining,1024**2))
                if not chunk: raise ValueError('ZIP changed during inspection')
                out.write(chunk)
                remaining-=len(chunk)
            if f.read(1): raise ValueError('ZIP grew during inspection')
        with target.open('rb') as f:
            digest=w.file_hash(f)
        if 'sha256' in a and a['sha256']!=digest:
            raise ValueError('ZIP hash mismatch')
        try:
            if save_only:
                import factorio_aio as aio
                aio.validate_save(target)
                return
            name,version=ft.validate_zip(target)
            with ft.native_archive(target) as (z,entries):
                result=scenarios(name,[i.filename.split('/',1)[1] for i in entries if not i.is_dir()],limit=None if all_scenarios else 32)
        except (zipfile.BadZipFile,KeyError,IndexError,RuntimeError) as exc:
            raise ValueError('Invalid staged mod ZIP') from exc
        result.update(mods=[dict(path=a['path'],sha256=digest)],version=version)
        return result


def edit_kind(path,before,after):
    if path.endswith(('.md','.txt')):
        return 'documentation'
    if path.endswith('.lua'):
        # Be conservative with Lua long strings and escaped line breaks.
        if not re.search(r'\[=*\[|\\(?:z|[\r\n])',before+after):
            def code(text):
                return [line.rstrip() for line in text.split('\n')
                        if line.strip() and not line.lstrip().startswith('--')]
            if code(before)==code(after):
                return 'comments or whitespace'
    return 'content changed'

# Narrow Lua check for inserted, side-effect-free guards at a literal return.
# Preserve quoted tokens and operator boundaries. Abstain on long brackets.
_LUA_TOKEN = re.compile(r"""--[^\r\n]*|"(?:\\.|[^"\\\r\n])*"|'(?:\\.|[^'\\\r\n])*'|\w+|~=|==|<=|>=|//|>>|<<|::|\.\.\.?|\S""")

def redundant_guards(before, after):
    if 'if' not in after or re.search(r'\[=*\[|\\(?:z|[\r\n])', before+after):
        return False

    def tokens(source):
        return [m[0] for m in _LUA_TOKEN.finditer(source) if not m[0].startswith('--')]

    old, new = tokens(before), tokens(after)
    if len(new) <= len(old) or any(t in ('"', "'") for t in new):
        return False
    i = next((j for j,t in enumerate(old) if new[j]!=t), len(old))
    if old[i:i+1]!=['return'] or new[i]!='if' or old[i+1:i+2] not in (['nil'],['true'],['false']):
        return False
    if old[i+2:i+3] not in ([], ['end'], ['else'], ['elseif'], ['until'], [';']):
        return False

    # Only trust names introduced by the immediately preceding declaration.
    # A global lookup or field read could invoke a metamethod.
    prefix = new[max(0,i-128):i]
    start = max((j for j,t in enumerate(prefix) if t in ('local','function')), default=-1)
    if start<0:
        return False
    decl = prefix[start:]
    try:
        if decl[0]=='function':
            if decl[-1]!=')': return False
            names=decl[decl.index('(')+1:-1]
        else:
            eq=decl.index('=')
            if set(decl[eq:]) & {'do','then','end','else','repeat','until','goto'}: return False
            names=decl[1:eq]
    except ValueError:
        return False
    if not names or any((t!=',' if j%2 else not t.isidentifier()) for j,t in enumerate(names)):
        return False

    literal=old[i+1]
    def branch(pos,depth):
        if depth>12: return None
        if new[pos:pos+2]==['return',literal]:
            return pos+2
        if new[pos:pos+1]!=['if']: return None
        pos+=1
        while True:
            if new[pos:pos+1]==['not']: pos+=1
            if pos>=len(new) or new[pos] not in names[::2]: return None
            pos+=1
            if new[pos:pos+1] in (['=='],['~=']):
                pos+=1
                if pos>=len(new) or (new[pos][0] not in "\"'" and new[pos] not in ('nil','true','false')):
                    return None
                pos+=1
            if new[pos:pos+1]==['then']: break
            if new[pos:pos+1] not in (['and'],['or']): return None
            pos+=1
        left=branch(pos+1,depth+1)
        if left is None: return None
        if new[left:left+1]==['end']: return branch(left+1,depth+1)
        if new[left:left+1]!=['else']: return None
        right=branch(left+1,depth+1)
        if right is not None and new[right:right+1]==['end']: return right+1
        return None

    end=branch(i,0)
    return end is not None and new[end:]==old[i+2:]

def lua_locals(source):
    """Lexical unused declarations and write-only locals. No scope resolution."""
    if 'local' not in source or len(source)>512*1024 or re.search(r'\[=*\[|\\(?:z|[\r\n])',source):
        return None
    from collections import Counter
    names=Counter()
    assignments=Counter()
    locals_seen=set()
    helpers=set()
    tables=set()
    prior=prev=last=None
    for match in _LUA_TOKEN.finditer(source):
        token=match[0]
        if token.startswith('--'):
            continue
        if token in ('"',"'"):
            return None
        if token.isidentifier():
            names[token]+=1
            if prev=='local' and last=='function':
                helpers.add(token)
        # Equality is a distinct token. A simple assignment target is not a read.
        if token=='=' and last and last.isidentifier() and prev not in ('.',':'):
            assignments[last]+=1
            if prev=='local' and not last.startswith('_'):
                locals_seen.add(last)
        if token=='{' and prior=='local' and prev.isidentifier() and last=='=':
            tables.add(prev)
        prior,prev,last=prev,last,token
    unused=[{name for name in group if names[name]==1} for group in (helpers,tables)]
    write_only={name for name in locals_seen if names[name]==assignments[name] and assignments[name]>1}
    return (*unused,write_only)

def lua_warnings(path, findings):
    if not findings:
        return []
    warnings=[]
    for name in sorted(findings[2])[:15]:
        warnings.append(path+' write-only local '+name[:100]+
                        '. Assignments found without a read. Check the intended outcome, avoid dummy reads.')
    for kind,names in zip(('function','table'),findings):
        for name in sorted(names)[:15-len(warnings)]:
            warnings.append(path+' unreferenced local '+kind+' '+name[:100]+
                            '. Verify a consumer before claiming behavior.')
    return warnings

def fixture(ws,a):
    import zipfile
    p=w.parts(a['path'])
    if p[:2]!=['Factorio-Mods','Tests'] or len(p)<4 or not p[-1].endswith('.json') or not w.sha_ok(a['sha256']):
        raise ValueError('Pin a JSON contract in one Tests kit')
    kit='/'.join(p[:-1])
    def read(pin):
        if not isinstance(pin,dict) or set(pin)!={'path','sha256'} or not w.sha_ok(pin['sha256']):
            raise ValueError('Pin path and SHA-256')
        row=ws.read(pin['path'],encoding='utf8',expected_sha256=pin['sha256'])
        if row['next_offset'] is not None: raise ValueError('Fixture input exceeds one workspace chunk')
        return row['data']
    data=json.loads(read(a),object_pairs_hook=ft.unique_metadata)
    required={'mods','mode','ticks','cases'}
    if not isinstance(data,dict) or set(data) not in (required|{'control'},required|{'probe'},required|{'save'}):
        raise ValueError('Expected mods, mode, ticks, cases and exactly one control, probe or save pin')
    mods=data['mods']
    ft.args_ok(mods,data['mode'])
    aio.cases_ok(data['cases'])
    if not mods or not w.integer(data['ticks'],1,aio.MAX_TICKS) or any(c['min_tick']>data['ticks'] for c in data['cases']):
        raise ValueError('Pin the candidate first and provide a reachable tick budget')
    if len(mods)>23 and 'save' not in data: raise ValueError('Reserve a slot for the probe')
    if 'save' in data: aio.valid_save(data['save'])
    elif 'probe' in data:
        probe=data.pop('probe')
        if probe not in mods[1:] or not probe['path'].startswith(kit+'/'):
            raise ValueError('Pin a distinct probe ZIP from this kit in mods')
        parts=w.parts(probe['path'])
        with ws.anchor() as (root,mid),ws.directory(root,mid,parts[:-1]) as d:
            with os.fdopen(ws.file_fd(d,mid,parts[-1]),'rb') as f:
                if os.fstat(f.fileno()).st_size>8*1024**2: raise ValueError('Probe exceeds 8 MiB')
                blob=f.read(8*1024**2+1)
        if w.digest(blob)!=probe['sha256']: raise ValueError('Probe changed')
        try:
            with zipfile.ZipFile(io.BytesIO(blob)) as z:
                info=z.getinfo(Path(parts[-1]).stem+'/control.lua')
                if info.file_size>262144: raise ValueError('Oversized probe control')
                code=z.read(info).decode()
        except (KeyError,zipfile.BadZipFile,RuntimeError) as exc: raise ValueError('Invalid probe control') from exc
        if 'FWL_CASE ' not in code or any(not re.search(r'(?<![A-Za-z0-9_-])'+re.escape(c['id'])+r'(?![A-Za-z0-9_-])',code) for c in data['cases']):
            raise ValueError('Probe source must reference all markers')
        src='-- External probe owns the assertions. No success markers generated.\n'
    else:
        pin=data.pop('control')
        src=read(pin) if isinstance(pin,dict) and isinstance(pin.get('path'),str) and pin['path'].startswith(kit+'/') and pin['path'].endswith('.lua') else None
        if not src or any(not re.search(r'FWL_CASE '+re.escape(c['id'])+r'\b(?!-)',src) for c in data['cases']):
            raise ValueError('Require kit Lua with literal FWL_CASE names for each declared case. No markers generated.')
    for m in mods: inspect_zip(ws,w.parts(m['path']),m)
    folder=kit+'/Fixture-'+a['sha256'][:24]
    try: ws.mkdir(folder)
    except FileExistsError: pass
    def put(name,blob):
        path=folder+'/'+name
        digest=w.digest(blob)
        try: ws.commit(path,io.BytesIO(blob),len(blob),digest)
        except (FileExistsError,ValueError):
            if ws.stat_file(path)['sha256']!=digest: raise
        return dict(path=path,sha256=digest)
    if 'save' not in data:
        name='forgeworks-probe-'+a['sha256'][:16]
        stem=name+'_1.0.0'
        meta=dict(name=name,version='1.0.0',factorio_version='2.1',title='Isolated test probe',author='Forgeworks',dependencies=['base >= 2.1.0'])
        buf=io.BytesIO()
        with zipfile.ZipFile(buf,'w') as z:
            for f,v in [('info.json',json.dumps(meta)),('scenarios/journey/control.lua',src)]:
                z.writestr(zipfile.ZipInfo(stem+'/'+f),v)
        mods.append(put(stem+'.zip',buf.getvalue()))
        data['scenario']=name+'/journey'
    error=aio_error(data)
    if error: raise ValueError(error)
    plan=put('aio.json',json.dumps(data,sort_keys=True).encode())
    result=inspect_aio(ws,w.parts(mods[0]['path']),dict(mods[0],plan=plan['path']))
    if result['plan_sha256']!=plan['sha256']: raise ValueError('Plan changed during verification')
    result['evidence_scope']='Input validation only. External probes may exercise copies. Verify candidate linkage before acceptance.'
    result.update(plan=plan['path'],contract_sha256=a['sha256'],native='NOT RUN')
    return result

from functools import lru_cache

@lru_cache(maxsize=4)
def source_index(digest,raw):
    if b'\0' in raw: raise ValueError('Binary source rejected')
    if raw.count(b'\n')>150000: raise ValueError('Too many source lines')
    return raw.decode('utf8').split('\n')

def source_page(ws,a):
    path=a['path']
    p=w.parts(path)
    limit=4*1024*1024
    with ws.anchor() as (root,mid),ws.directory(root,mid,p[:-1]) as d:
        with os.fdopen(ws.file_fd(d,mid,p[-1]),'rb') as f:
            before=os.fstat(f.fileno())
            if before.st_size>limit: raise ValueError('Over 4 MiB. Use workspace_read byte pages.')
            raw=f.read(limit+1)
            if len(raw)!=before.st_size or w.signature(before)!=w.signature(os.fstat(f.fileno())):
                raise ValueError('Source changed during read')
    digest=w.digest(raw)
    if a.get('expected_sha256',digest)!=digest: raise ValueError('Source hash changed. Refresh the relevant range.')
    rows=source_index(digest,raw)
    n=len(rows)
    start=a.get('start_line',1)
    end=a.get('end_line',n)
    if not w.integer(start,1,n) or not w.integer(end,start,limit+1):
        raise ValueError(f'Use 1-based inclusive lines within {n} lines')
    end=min(n,end)
    hits=[]
    if 'symbol' in a:
        sym=a['symbol']
        if not isinstance(sym,str) or not 1<=len(sym)<=120 or not sym.strip() or '\n' in sym: raise ValueError('Expected literal symbol')
        decl=re.compile(r'(?:\b(?:function|def|class|fn)\s+(?:[\w.:]+[.:])?'+re.escape(sym)+r'(?!\w)|\b'+re.escape(sym)+r'\s*=\s*function\b)')
        other=[]
        for i in range(start-1,end):
            line=rows[i]
            if sym in line:
                group=hits if decl.search(line) else other
                if len(group)<16: group.append(i+1)
        hits=(hits+other)[:16]
        if not hits: return dict(path=path,sha256=digest,total_lines=n,status='NO MATCH',matches=[],next_line=None)
        start=hits[0]
    lines=[]
    size=0
    for i in range(start-1,min(end,start+239)):
        line=str(i+1)+' | '+rows[i].rstrip('\r')
        cost=len(line.encode())+1
        if cost+size>20000: break
        lines.append(line)
        size+=cost
    if not lines: raise ValueError('Single line exceeds response limit. Use workspace_read byte pages.')
    last=start+len(lines)-1
    return dict(path=path,sha256=digest,total_lines=n,start_line=start,end_line=last,matches=hits,
                next_line=last+1 if last<end else None,source='\n'.join(lines))
