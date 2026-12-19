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


def recovery(ws, base, target):
    """Use only the paired Core specified in this recovery kit."""
    import json, re
    import workspace as w
    import factorio_test as ft
    kit = base[:-2]
    with ws.anchor() as (root,mid), ws.directory(root,mid,kit) as parent:
        with os.fdopen(ws.file_fd(parent,mid,'SOURCE-RECORD.json'),'rb') as f:
            record = json.loads(f.read(1048577),object_pairs_hook=ft.unique_metadata)
        if not isinstance(record,dict) or not isinstance(record.get('packages'),dict):
            raise ValueError('Invalid recovery source record')
        packages = record['packages']
        matches = [k for k in packages if re.fullmatch(r'forgeworks-core_[0-9]+\.[0-9]+\.[0-9]+',k)]
        if len(matches)!=1 or target.stem not in packages:
            raise ValueError('Expected one paired Core and matching candidate identity')
        stem = matches[0]
        row = packages[stem]
        filename = stem+'.zip'
        if (not isinstance(row,dict) or row.get('path')!='mods/'+filename
                or not w.sha_ok(row.get('sha256')) or record.get('core_sha256')!=row['sha256']):
            raise ValueError('Invalid paired Core path or digest')
        core = target.parent/filename
        with ws.directory(root,mid,kit+['mods']) as d, os.fdopen(ws.file_fd(d,mid,filename),'rb') as f:
            data = f.read(33554433)
        if len(data)>33554432 or hashlib.sha256(data).hexdigest()!=row['sha256']:
            raise ValueError('Core ZIP oversized or changed since source record')
        core.write_bytes(data)
    args = dict(path='/'.join(base),tests='/'.join(kit+['tests']),core='/'.join(kit+['mods',filename]))
    report = run(ws,args,{'path':target,'core':core})
    report['core_zip'] = dict(path=args['core'],sha256=row['sha256'])
    return report


def run(ws, a, archives=None):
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
                dest = folder/key/name
                dest.parent.mkdir(parents=True,exist_ok=True)
                dest.write_bytes(data)
                digest.update(os.fsencode(key+'/'+name)+b'\0'+hashlib.sha256(data).digest())
            if key!='tests' and not (folder/key/'info.json').is_file():
                raise ValueError(key+' requires a mod folder with info.json')
        cases = sorted(x.name for x in (folder/'tests').glob('*.lua') if x.is_file())
        if not 1<=len(cases)<=128:
            raise ValueError('Expected 1 to 128 top-level Lua tests')
        if {CORE,PAIRED}.intersection(cases) and 'core' not in a:
            raise ValueError('Provide core pointing to the extracted Core source')
        lib = runtime()
        report = dict(ok=False,scope='Lua host only',native='NOT RUN',passed=0,
                      total=len(cases),snapshot_sha256=digest.hexdigest(),source=a['path'])
        for case in cases:
            remaining = deadline-time.monotonic()
            error = execute(folder,lib,case,min(5,remaining)) if remaining>0 else 'Suite timeout'
            if error:
                return dict(report,failed=case,diagnostic=error)
            report['passed'] += 1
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
