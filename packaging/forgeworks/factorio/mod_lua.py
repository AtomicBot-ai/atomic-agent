"""Bounded Lua-only host regression checks for local Factorio projects."""
import hashlib, os, subprocess, tempfile, time
from pathlib import Path

CORE = 'test_recovered_core.lua'
PAIRED = 'test_recovery33_core_deferred.lua'


def worker():
    import ctypes as c
    import sys
    import resource
    for kind, limit in ((resource.RLIMIT_CPU, 3), (resource.RLIMIT_AS, 268435456),
                        (resource.RLIMIT_FSIZE, 32768), (resource.RLIMIT_CORE, 0),
                        (resource.RLIMIT_NPROC, 0), (resource.RLIMIT_NOFILE, 32)):
        resource.setrlimit(kind, (limit, limit))
    lib = c.CDLL(sys.argv[1])
    ptr, string, num = c.c_void_p, c.c_char_p, c.c_int
    def bind(name, result, *args):
        fn = getattr(lib, name)
        fn.restype, fn.argtypes = result, args
        return fn
    state = bind('luaL_newstate', ptr)()
    if not state:
        raise MemoryError()
    bind('luaL_openlibs', None, ptr)(state)
    load = bind('luaL_loadstring', num, ptr, string)
    call = bind('lua_pcallk', num, ptr, num, num, num, ptr, ptr)
    check = b"""assert(_VERSION == 'Lua 5.4')
os.exit=nil
os.execute=nil
io.popen=nil
package.loadlib=nil
package.cpath=''
package.searchers[3]=nil
package.searchers[4]=nil
arg={[0]=select(1,...),select(2,...)}
dofile(arg[0])"""
    # Supply fixed paths as data, never interpolate test names into Lua.
    if load(state, check):
        raise RuntimeError('Lua bootstrap failed')
    push = bind('lua_pushstring', string, ptr, string)
    for arg in sys.argv[2:]:
        push(state, os.fsencode(arg))
    if call(state, len(sys.argv)-2, 0, 0, None, None):
        err = bind('lua_tolstring', string, ptr, num, ptr)(state, -1, None)
        raise SystemExit((err or b'Lua error')[:2048].decode(errors='replace'))


def runtime():
    if not Path('/usr/bin/bwrap').is_file():
        raise ValueError('Missing bubblewrap. No tests executed.')
    for folder in ('/usr/lib', '/usr/lib/x86_64-linux-gnu'):
        for soname in ('liblua5.4.so.0', 'liblua5.4.so.5.4', 'liblua5.4.so', 'liblua.so.5.4'):
            lib = Path(folder, soname)
            if lib.is_file():
                return str(lib)
    raise ValueError('Missing system Lua 5.4. On CachyOS or Arch run sudo pacman -S --needed lua54 then retry. Temporary libraries are excluded.')


def execute(folder, lib, case, seconds):
    args = ['/src/core'] if case == CORE else ['/src/core','/src/path'] if case == PAIRED else ['/src/path']
    cmd = ['/usr/bin/bwrap','--unshare-all','--die-with-parent','--new-session',
           '--cap-drop','ALL','--ro-bind','/usr','/usr','--symlink','usr/lib','/lib',
           '--symlink','usr/lib64','/lib64','--ro-bind',str(folder),'/src',
           '--ro-bind',str(Path(__file__).resolve()),'/worker.py','--chdir','/src',
           '/usr/bin/python3','-I','-B','-S','/worker.py',lib,'/src/tests/'+case,*args]
    with tempfile.TemporaryFile() as log:
        try:
            result = subprocess.run(cmd, env={'PATH':'/usr/bin','LANG':'C.UTF-8'},
                                    stdin=subprocess.DEVNULL,stdout=log,stderr=log,timeout=seconds)
        except subprocess.TimeoutExpired:
            return 'Sandbox time limit reached'
        if result.returncode:
            log.seek(max(0,log.tell()-1500))
            return log.read().decode(errors='replace') or f'Worker exited {result.returncode}'


def archive_files(path):
    import factorio_test as ft
    ft.validate_zip(path)
    with ft.native_archive(path) as (archive, entries):
        for item in sorted(entries, key=lambda i:i.filename):
            if item.is_dir():
                continue
            name = item.filename.split('/',1)[1]
            if name.endswith('.lua') or name=='info.json':
                with archive.open(item) as stream:
                    yield name, stream


def is_kit(base):
    return len(base)>=5 and base[:2]==['Factorio-Mods','Tests'] and base[-2]=='modsrc'


def direct(ws, base, args):
    if is_kit(base):
        with tempfile.TemporaryDirectory() as tmp:
            return recovery(ws,base,None,Path(tmp),args)
    if not isinstance(args.get('tests'),str):
        raise ValueError('Expected tests directory. For test kits use only path to the mod under modsrc.')
    return run(ws,args)


def recovery(ws, base, target, scratch=None, request=None, meta=None):
    """Use only the paired Core specified in this recovery kit."""
    import json, re
    import workspace as w
    import factorio_test as ft
    kit = base[:-2]
    with ws.anchor() as (root,mid), ws.directory(root,mid,kit) as parent:
        if meta is None:
            with ws.directory(root,mid,base) as src, os.fdopen(ws.file_fd(src,mid,'info.json'),'rb') as f:
                meta=json.loads(f.read(131073),object_pairs_hook=ft.unique_metadata)
        if not isinstance(meta,dict) or base[-1]!=f"{meta.get('name')}_{meta.get('version')}" or (target and target.stem!=base[-1]):
            raise ValueError('Expected modsrc/name_version matching info.json')
        try:
            fd=ws.file_fd(parent,mid,'SOURCE-RECORD.json')
        except FileNotFoundError:
            record={'packages':{base[-1]:{}}}
        else:
            with os.fdopen(fd,'rb') as f:
                record=json.loads(f.read(1048577),object_pairs_hook=ft.unique_metadata)
        if not isinstance(record,dict) or not isinstance(record.get('packages'),dict):
            raise ValueError('Invalid recovery source record')
        packages = record['packages']
        matches = [k for k in packages if re.fullmatch(r'forgeworks-core_[0-9]+\.[0-9]+\.[0-9]+',k)]
        candidate = target.stem if target else base[-1]
        if candidate not in packages:
            raise ValueError('Missing candidate in source record')
        from mod_workflow import DEPENDENCY
        deps=meta.get('dependencies',[])
        if not isinstance(deps,list) or not all(isinstance(d,str) for d in deps):
            raise ValueError('Invalid dependency list')
        rules=[]
        for dep in deps:
            m=DEPENDENCY.fullmatch(dep.strip())
            if not m: raise ValueError('Invalid dependency')
            if m[2]=='forgeworks-core': rules.append((m[1],m[3],m[4]))
        required=any(flag in (None,'~') for flag,_,_ in rules)
        paired=meta['name']!='forgeworks-core' and (bool(matches) or required or 'core_sha256' in record)
        if paired:
            if len(matches)!=1:
                raise ValueError('Expected one paired Core and matching candidate identity')
            stem = matches[0]
            row = packages[stem]
            filename = stem+'.zip'
            if (not isinstance(row,dict) or row.get('path')!='mods/'+filename
                    or not w.sha_ok(row.get('sha256')) or record.get('core_sha256')!=row['sha256']):
                raise ValueError('Invalid paired Core path or digest')
            core = (target.parent if target else scratch)/filename
            with ws.directory(root,mid,kit+['mods']) as d, os.fdopen(ws.file_fd(d,mid,filename),'rb') as f:
                data = f.read(33554433)
            if len(data)>33554432 or hashlib.sha256(data).hexdigest()!=row['sha256']:
                raise ValueError('Core ZIP oversized or changed since source record')
            core.write_bytes(data)
            import mod_campaign
            with core.open('rb') as stream:
                pin=mod_campaign.metadata(stream,filename,row['sha256'])
            if not mod_campaign.compatible(pin['version'],rules):
                raise ValueError('Pinned Core violates candidate dependency requirements')
    args = dict(path='/'.join(base),tests='/'.join(kit+['tests']))
    if paired:
        args['core']='/'.join(kit+['mods',filename])
    elif request and 'core' in request:
        raise ValueError('No paired Core in source record')
    selection = None
    archives = {'core':core} if paired else {}
    if target:
        archives['path'] = target
    else:
        supplied = request.get('core',args.get('core'))
        aliases = ['/'.join(kit+['modsrc']), '/'.join(kit+['modsrc',stem]), '/'.join(kit+['mods'])] if paired else []
        if paired and supplied not in [args['core'],*aliases]:
            raise ValueError('Core differs from the recovery record. Omit core and send only path.')
        tests = request.get('tests',args['tests'])
        if isinstance(tests,list):
            if not 1<=len(tests)<=128:
                raise ValueError('Select 1 to 128 tests or omit tests for the full suite')
            selection = []
            for item in tests:
                if not isinstance(item,str):
                    raise ValueError('Expected test filenames')
                name = item.removeprefix(args['tests']+'/').removeprefix('tests/')
                if not re.fullmatch(r'test_[a-zA-Z0-9_-]+\.lua',name) or name in selection:
                    raise ValueError('Select unique test_*.lua names only. For scripts use factorio_mod_check. Send only path for all tests.')
                selection.append(name)
        elif tests!=args['tests']:
            raise ValueError('Use the kit tests directory or omit tests for the full suite')
    report = run(ws,args,archives,selection)
    report['input_kind'] = 'candidate ZIP' if target else 'editable source'
    report['selection'] = selection if selection else 'all'

    if paired: report['core_zip'] = dict(path=args['core'],sha256=row['sha256'])
    return report


# Only fixture namespaces below the suite parent, never arbitrary workspace paths.
FIXTURE_ROOTS = ('native/', 'fixtures/', 'testdata/', 'tests/fixtures/', 'tests/testdata/')
FIXTURE_TYPES = ('.lua', '.json', '.txt', '.cfg', '.csv')


def fixture_refs(data):
    """Discover literal paths without evaluating project code or Lua expressions."""
    import re
    import workspace as w
    source = data.decode('utf-8')
    # A declaration also covers paths constructed at runtime.
    for line in source.splitlines():
        stripped = line.strip()
        if stripped.startswith('-- forgeworks-fixture:'):
            values = [stripped.partition(':')[2].strip()]
        elif stripped.startswith('--'):
            continue
        else:
            values = [m[1] or m[2] for m in re.finditer(
                r"""'([^']*)'|"([^"]*)"|--.*""",line) if m[1] or m[2]]
        for name in values:
            name = name.removeprefix('./')
            if not name.startswith(FIXTURE_ROOTS) or not name.endswith(FIXTURE_TYPES):
                if stripped.startswith('-- forgeworks-fixture:'):
                    raise ValueError('Unsupported fixture declaration')
                continue
            if ':' in name or chr(92) in name:
                raise ValueError('Invalid fixture path')
            w.parts(name)
            yield name


def stage_fixtures(ws, root, mid, suite, folder, cases, digest, remaining, deadline):
    import workspace as w
    pending = set()
    hashes = {}

    def discover(data):
        for name in fixture_refs(data):
            if name not in hashes:
                pending.add(name)
            if len(pending)+len(hashes)>128:
                raise ValueError('Too many fixture references')

    for case in cases:
        discover((folder/'tests'/case).read_bytes())
    if pending and len(suite)<3:
        raise ValueError('Fixtures require a project-specific tests directory')
    while pending:
        if time.monotonic()>deadline:
            raise ValueError('Fixture snapshot timeout')
        name = min(pending)
        pending.remove(name)
        parts = w.parts(name)
        dest = folder/name
        # tests is the sandbox alias of the caller-supplied suite directory.
        local = parts[0]=='tests'
        base = suite if local else suite[:-1]
        rel = parts[1:] if local else parts
        try:
            if local and dest.is_file():
                data = dest.read_bytes()
            else:
                source = base+rel
                w.parts('/'.join(source))
                with ws.directory(root,mid,source[:-1]) as d, os.fdopen(ws.file_fd(d,mid,source[-1]),'rb') as f:
                    before = w.signature(os.fstat(f.fileno()))
                    data = f.read(1048577)
                    if before != w.signature(os.fstat(f.fileno())):
                        raise ValueError('Fixture changed while reading')
                remaining -= len(data)
        except (OSError,ValueError) as exc:
            raise ValueError('Missing or unsafe fixture '+name) from exc
        if remaining<0 or len(data)>1048576 or data.startswith(b'\x1b') or b'\x00' in data:
            raise ValueError('Expected bounded text fixture at '+name)
        data.decode('utf-8')
        dest.parent.mkdir(parents=True,exist_ok=True)
        dest.write_bytes(data)
        hashes[name] = hashlib.sha256(data).hexdigest()
        if name.endswith('.lua'):
            discover(data)
    for name, value in sorted(hashes.items()):
        digest.update(os.fsencode(name)+b'\0'+bytes.fromhex(value))
    return hashes


from collections import OrderedDict
from threading import Lock
_passes = OrderedDict()
_pass_lock = Lock()


def run(ws, a, archives=None, selection=None, reuse=False):
    import workspace as w
    from mod_builder import files
    digest = hashlib.sha256()
    total = 0
    deadline = time.monotonic()+45
    with tempfile.TemporaryDirectory() as tmp, ws.anchor() as (root,mid):
        folder = Path(tmp)
        for key, value in sorted(a.items()):
            base = w.parts(value)
            if len(base)<2 or base[0]!='Factorio-Mods':
                raise ValueError('Expected Factorio-Mods subfolder')
            inputs = archive_files(archives[key]) if archives and key in archives else files(ws,root,mid,base)
            for name, stream in inputs:
                if time.monotonic()>deadline:
                    raise ValueError('Snapshot timeout')
                if not name.endswith('.lua') and name!='info.json':
                    continue
                data = stream.read(8388609)
                total += len(data)
                if len(data)>8388608 or total>67108864:
                    raise ValueError('Lua snapshot limit exceeded')
                if key=='path' and name=='info.json' and archives and 'path' not in archives:
                    import json, factorio_test as ft
                    meta = json.loads(data,object_pairs_hook=ft.unique_metadata)
                    if not isinstance(meta,dict) or base[-1]!=f"{meta.get('name')}_{meta.get('version')}":
                        raise ValueError('Editable mod identity differs from recovery folder')
                dest = folder/key/name
                dest.parent.mkdir(parents=True,exist_ok=True)
                dest.write_bytes(data)
                digest.update(os.fsencode(key+'/'+name)+b'\0'+hashlib.sha256(data).digest())
            if key!='tests' and not (folder/key/'info.json').is_file():
                raise ValueError(key+' requires a mod folder with info.json')
        cases = sorted(x.name for x in (folder/'tests').glob('*.lua') if x.is_file())
        if not 1<=len(cases)<=128:
            raise ValueError('Expected 1 to 128 top-level Lua tests')
        if selection:
            if not set(selection)<=set(cases):
                raise ValueError('Unknown test in recovery tests directory. Send only path for all tests.')
            cases = selection
        if {CORE,PAIRED}.intersection(cases) and 'core' not in a:
            raise ValueError('Provide core pointing to the extracted Core source')
        fixtures = stage_fixtures(ws,root,mid,w.parts(a['tests']),folder,cases,digest,
                                  67108864-total,deadline)
        lib = runtime()
        report = dict(ok=False,scope='Lua host only',native='NOT RUN',passed=0,
                      total=len(cases),fixtures=fixtures,snapshot_sha256=digest.hexdigest(),source=a['path'])
        if reuse:
            key=(mid,tuple(sorted(a.items())),tuple(cases),digest.digest(),lib)
            with _pass_lock:
                previous=_passes.get(key)
                if previous is not None and time.monotonic()-previous<90:
                    return dict(report,ok=True,passed=len(cases),cached=True,
                                evidence='Prior host PASS for identical snapshot. No fresh execution.')
        for case in cases:
            remaining = deadline-time.monotonic()
            error = execute(folder,lib,case,min(5,remaining)) if remaining>0 else 'Suite timeout'
            if error:
                return dict(report,failed=case,diagnostic=error)
            report['passed'] += 1
        if reuse:
            with _pass_lock:
                _passes[key]=time.monotonic()
                _passes.move_to_end(key)
                while len(_passes)>64:
                    _passes.popitem(last=False)
        return dict(report,ok=True)


def preflight():
    lib = runtime()
    with tempfile.TemporaryDirectory() as tmp:
        folder = Path(tmp)
        (folder/'tests').mkdir()
        for name in ('core','path'):
            (folder/name).mkdir()
            (folder/name/'probe.lua').write_text("return '"+name+"'")
        fixture = folder/'tests'/PAIRED
        fixture.write_text("""assert(arg[1]=='/src/core' and arg[2]=='/src/path')
assert(dofile(arg[1]..'/probe.lua')=='core')
assert(dofile(arg[2]..'/probe.lua')=='path')
assert(not os.execute and not io.popen and not io.open('/etc/passwd'))
assert(not io.open('/src/write','w'))""")
        error = execute(folder,lib,PAIRED,5)
        if error:
            raise SystemExit(error)
        probe = folder/'fixtures/sample.lua'
        probe.parent.mkdir(parents=True)
        probe.write_text('return 29')
        (folder/'tests'/'test_sample.lua').write_text("""local path=debug.getinfo(1,'S').source:sub(2):gsub('tests/test_sample.lua$','fixtures/sample.lua')
assert(dofile(path)==29)
assert(not io.open(path,'a'))""")
        error = execute(folder,lib,'test_sample.lua',5)
        if error:
            raise SystemExit(error)
        fixture.write_text("error('expected failure')")
        if 'expected failure' not in (execute(folder,lib,PAIRED,5) or ''):
            raise SystemExit('Lua failure detection unavailable')
        print('Sandbox and Lua 5.4 diagnostics passed')


if __name__=='__main__':
    import sys
    if sys.argv[1:]==['--preflight']:
        try:
            preflight()
        except ValueError as exc:
            raise SystemExit(str(exc)) from None
    else:
        worker()
