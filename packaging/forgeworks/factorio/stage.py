"""Prepare a private service overlay from the installed bridge. Never modify it."""
from pathlib import Path
import json, os, shutil, subprocess, sys, tempfile

def stage(base, dest):
    if not base.is_dir() or base.resolve()!=base or base.stat().st_uid!=os.getuid() or base.stat().st_mode&0o022:
        raise ValueError('Expected an owned private bridge directory')
    src=Path(__file__).resolve().parent
    for name,key in [('factorio_test.py','game_version_output'),('factorio_aio.py','version')]:
        source=(base/name).read_text()
        marker=f"report['{key}']=(out/'version.log').read_text(errors='replace')[:2048]"
        if source.count(marker)!=1:
            raise ValueError('Unrecognised version check in '+name)
        indent=source.split(marker)[0].split('\n')[-1]
        check=rf"""if not __import__('re').search(r'^Version: 2\.1\.[0-9]+(?:\s|$)',report['{key}'],8): raise ValueError('Native testing requires Factorio 2.1.x')"""
        (dest/name).write_text(source.replace(marker,marker+'\n'+indent+check))
    original=(base/'bridge.py').read_text()
    hook="if name in workspace.SPECS:"
    marker="TOOLS.extend(workspace.TOOLS)"
    if original.count(hook)!=1 or original.count(marker)!=1 or 'mod_builder' in original:
        raise ValueError('Unrecognised bridge hooks. Service unchanged.')
    for n in ('mod_builder.py','mod_campaign.py','mod_records.py','mod_workflow.py','mod_lua.py','test_mod_builder.py'):
        shutil.copyfile(src/n,dest/n)
    refs=src/'references'
    if refs.exists():
        if refs.is_symlink(): raise ValueError('Unsafe references folder')
        (dest/'references').mkdir(mode=0o700)
        for name in ('UPDATED-FORGEWORKS-PROJECT-RULES.md','FORGEWORKS-CONTINUATION-TEMPLATE.md',
                     'FORGEWORKS-TEST-KIT-TEMPLATE.md','FORGEWORKS-MOD-PORTAL-TEMPLATE.md'):
            f=refs/name
            if f.is_symlink() or not f.is_file() or f.stat().st_size>524288:
                raise ValueError('Invalid reference '+name)
            shutil.copyfile(f,dest/'references'/name)
    patch=original.replace(marker,marker+'\nsys.path.append('+repr(str(dest))+')\nimport mod_builder\nTOOLS.extend(mod_builder.TOOLS)')
    patch=patch.replace(hook,'if name in mod_builder.SPECS or name in mod_builder.workflow.BY_NAME: return mod_builder.call(name,a)\n        '+hook)
    guard="""if name=='workspace_write' and (not {'path','data'}<=set(a) or set(a)-{'path','data','encoding','expected_sha256'}):
            return {'isError':True,'content':txt('workspace_write requires path and data. Optional encoding and expected_sha256. For a literal mod edit use factorio_edit with path, expected_sha256, oldString and newString. Never retry a denied operation through another tool.')}
        """
    guard += """if name=='factorio_aio':
            hint=mod_builder.workflow.aio_error(a)
            if hint: return {'isError':True,'content':txt(hint)}
        """
    patch=patch.replace(hook,guard+hook)
    dispatch="if name in mod_builder.SPECS"
    patch=patch.replace(dispatch,"""if name in ('factorio_native_prepare','factorio_smoke'):
            try: a=mod_builder.workflow.campaign.smoke_request(name,a)
            except ValueError as exc: return {'isError':True,'content':txt(str(exc))}
        """+dispatch,1)
    patch=patch.replace('TOOLS.extend(mod_builder.TOOLS)', 'TOOLS.extend(mod_builder.TOOLS)\nfor _tool in factorio_aio.TOOLS:\n    if _tool["name"]=="factorio_aio": _tool["description"]=mod_builder.workflow.AIO_HELP+" "+_tool["description"]')
    # Keep both original native dispatch locks and adapter validation intact.
    for tool,adapter in [('factorio_smoke','adapter'),('factorio_aio','factorio_aio')]:
        line="return {'content':txt("+adapter+".handle(name,a))}"
        if line not in patch: raise ValueError('Unrecognised native dispatch')
        patch=patch.replace(line,"return mod_builder.workflow.campaign.receipt("+adapter+
                            ".handle(name,a)) if name=='"+tool+"' else "+line[7:])
    (dest/'bridge.py').write_text(patch)
    # Run against the actual installed modules, without touching the live workspace.
    with tempfile.TemporaryDirectory() as d:
        tmp=Path(d)
        for p in base.glob('*.py'):
            if p.name!='bridge.py':
                (tmp/p.name).symlink_to(dest/p.name if p.name in ('factorio_test.py','factorio_aio.py') else p)
        shutil.copyfile(dest/'bridge.py',tmp/'bridge.py')
        subprocess.run([sys.executable,'-I','-B','-c',
            'import sys,runpy;sys.path.insert(0,sys.argv.pop());runpy.run_path(sys.argv.pop(),run_name="__main__")',str(dest/'test_mod_builder.py'),d],
            cwd=d,check=True)
        def names(path):
            out=subprocess.check_output([sys.executable,'-I','-B',str(path),'--preflight'],timeout=20)
            return set(json.loads(out)['server_tools'])
        before=names(base/'bridge.py')
        if names(tmp/'bridge.py')!=before|{'factorio_mod_check','factorio_mod_build','factorio_edit','factorio_find','factorio_dependencies','factorio_extract_mod','factorio_lua_tests','factorio_aio_inspect','factorio_native_prepare','factorio_campaign','factorio_checkpoint','factorio_regression','forgeworks_reference','factorio_release_review','factorio_fixture','workspace_source'}:
            raise ValueError('Unexpected tool inventory')
        (dest/'tools.json').write_text(json.dumps(sorted(before)))
        # Check the staged MCP response before changing the service drop-in.
        request=dict(jsonrpc='2.0',id=1,method='tools/list',params={})
        response=subprocess.check_output([sys.executable,'-I','-B',str(tmp/'bridge.py'),'--stdio'],
            input=(json.dumps(request)+'\n').encode(),cwd=d,timeout=20)
        subprocess.run([sys.executable,'-I','-B',str(src/'verify.py'),str(dest/'tools.json'),'--staged'],
            input=response,timeout=20,check=True)

if __name__=='__main__':
    stage(Path(sys.argv[1]),Path(sys.argv[2]))
