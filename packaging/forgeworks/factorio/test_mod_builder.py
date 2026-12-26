import json, tempfile, unittest, zipfile
from pathlib import Path
from unittest.mock import patch
import bridge, workspace as w

class Build(unittest.TestCase):
    def test_pages(self):
        file=self.root/'Other'
        file.mkdir()
        f=file/'code.lua'
        f.write_text('foo()\n'+'-- 🚆\n'*1100+'local function foo()\nend')
        def page(**kw):
            return self.workflow('workspace_source',dict(path='Other/code.lua',**kw))
        r=page(symbol='foo')['structuredContent']
        self.assertEqual(r['matches'],[1102,1])
        self.assertEqual(page(start_line=945,end_line=1100)['structuredContent']['end_line'],1100)
        self.assertEqual(page()['structuredContent']['next_line'],241)
        self.assertEqual(page(symbol='none')['structuredContent']['status'],'NO MATCH')
        self.assertTrue(page(start_line=0)['isError'])
        self.assertTrue(page(start_line=1104)['isError'])
        f.write_text('changed')
        self.assertTrue(page(expected_sha256=r['sha256'])['isError'])
        self.assertIn('changed',page()['structuredContent']['source'])
        f.write_bytes(b'a\x00b')
        self.assertTrue(page()['isError'])
    def test_archive_conflict(self):
        result=self.call()
        path=Path(result['absolute_path'])
        path.write_bytes(b'conflict')
        with self.assertRaisesRegex(ValueError,'archive conflict'): self.call()
        self.assertEqual(path.read_bytes(),b'conflict')
    def test_fixture(self):
        build=self.call()
        candidate={k:build[k] for k in ('path','sha256')}
        folder=self.root/'Factorio-Mods/Tests/kit'
        folder.mkdir(parents=True,exist_ok=True)
        def write(name,data):
            f=folder/name
            f.write_bytes(data)
            return dict(path=str(f.relative_to(self.root)),sha256=w.digest(data))
        control=write('probe.lua',b'-- FWL_CASE trip structural test only')
        contract=dict(mods=[candidate],mode='base',ticks=60,cases=[dict(id='trip',min_tick=12,min_players=0)],control=control)
        def invoke(**kw):
            return self.workflow('factorio_fixture',write('contract.json',json.dumps(dict(contract,**kw)).encode()))
        with patch.object(bridge.factorio_aio,'handle') as native:
            result=invoke()
            self.assertIn('structuredContent',result,result)
            x=result['structuredContent']
            self.assertEqual(x['native'],'NOT RUN')
            self.assertEqual(x['status'],'INPUTS VALIDATED')
            self.assertEqual(x['request'],invoke()['structuredContent']['request'])
            import io
            buf=io.BytesIO()
            with zipfile.ZipFile(buf,'w') as z:
                z.writestr('probe_1.0.0/info.json',json.dumps(dict(name='probe',version='1.0.0')))
                z.writestr('probe_1.0.0/control.lua','-- FWL_CASE trip structural test only')
            probe=write('probe_1.0.0.zip',buf.getvalue())
            external=dict(contract,mods=[candidate,probe],probe=probe)
            del external['control']
            out=self.workflow('factorio_fixture',write('external.json',json.dumps(external).encode()))
            self.assertEqual(out['structuredContent']['status'],'INPUTS VALIDATED')
            self.assertEqual(len(out['structuredContent']['request']['mods']),3)
            self.assertTrue(invoke(ticks=5)['isError'])
            self.assertTrue(invoke(cases=[])['isError'])
            self.assertTrue(invoke(control=dict(control,sha256='0'*64))['isError'])
            self.assertTrue(invoke(cases=[dict(id='missing',min_tick=5,min_players=0)])['isError'])
            native.assert_not_called()
    def test_arrays(self):
        import mod_campaign as c
        a=dict(module='data',function='count',cases=[dict(args='[]',expected=0)])
        self.assertIn(b'target() == 0',c.assertion_script(a))
        for obj,msg in [({'args':[]},'missing expected'),({'expected':0},'missing args'),(dict(args=[],expected=0,x=1),'extra fields'),(dict(args=[1]*13,expected=1),'12 arguments')]:
            with self.assertRaisesRegex(ValueError,msg): c.assertion_script(dict(a,cases=[obj]))
    def test_fixture_matching(self):
        import mod_campaign as c
        d=self.root/'Factorio-Mods/Tests/kit/tests'
        d.mkdir(parents=True)
        (d/'test_one.lua').write_text('local m=require("scripts/demo")\nassert(m.counter()==0)')
        (d/'test_two.lua').write_text('assert(m.counter()==0)')
        self.assertEqual(c.siblings(self.ws,dict(path='Factorio-Mods/Tests/kit/modsrc/ore',module='scripts/demo',function='counter'))['tests'],['test_one.lua'])
    def test_prior_smoke(self):
        import mod_campaign as c
        job='Factorio-Mods/Tests/Smoke-'+'a'*32
        folder=self.root/job
        folder.mkdir(parents=True)
        pins=[dict(sha256='9'*64)]
        r=dict(job=job,status='PASS',mode='base',exit_code=0,mods=pins,cases=dict(create='PASS'),game_version_output='Version: 2.1.25 (build)')
        f=folder/'report.json'
        f.write_text(json.dumps(r))
        self.assertFalse(c.prior_smoke(self.ws,pins,'base')[0]['reload_pass'])
        self.assertFalse(c.prior_smoke(self.ws,pins,'space-age'))
        self.assertFalse(c.prior_smoke(self.ws,pins*2,'base'))
        for change in [dict(status='FAIL'),dict(job='other'),dict(game_version_output='Version: 2.10.1 (build)')]:
            f.write_text(json.dumps({**r,**change}))
            self.assertFalse(c.prior_smoke(self.ws,pins,'base'))
    def test_nested_fixtures(self):
        import mod_campaign as c
        x={'end':[False,{'x"\\':9}]}
        data=c.assertion_script(dict(module='data',function='inspect',cases=[dict(args=[x],expected=x)]))
        self.assertIn(b'assert(equal((target(',data)
        for invalid in [[None],{'a':None},[1]*129,[[[[[[[[[1]]]]]]]]]]:
            with self.assertRaises(ValueError): c.literal(invalid)
    def setUp(self):
        t=tempfile.TemporaryDirectory()
        self.addCleanup(t.cleanup)
        self.root=Path(t.name)
        self.path='Factorio-Mods/work'
        self.src=self.root/self.path
        self.src.mkdir(parents=True)
        self.meta=self.src/'info.json'
        self.meta.write_text(json.dumps(dict(name='ore',author='Forgeworks',title='Test',version='1.2.3',factorio_version='2.1')))
        self.lua=self.src/'data.lua'
        self.lua.write_text('local ore = 1')
        self.ws=w.Workspace(t.name,w.containing_mount(t.name),True)
        self.enterContext(patch.object(w,'ws',return_value=self.ws))
        bridge.mod_builder._seen.clear()
    def call(self,mode='build',**kwargs):
        args={'path':self.path,**kwargs}
        return self.dispatch(args,mode)
    def test_target(self):
        for version in ('1.1','2.0','2.10','2.2'):
            self.meta.write_text(json.dumps(dict(json.loads(self.meta.read_text()),factorio_version=version)))
            result=self.call()
            self.assertFalse(result['ok'])
            self.assertNotIn('path',result)
    def test_smoke_request(self):
        import mod_campaign as c
        for dep,mode in [('space-age >= 2.1.22','space-age'),('? space-age','base'),('base','base')]:
            self.meta.write_text(json.dumps(dict(json.loads(self.meta.read_text()),dependencies=[dep])))
            args=self.call()['native_prepare_args']
            self.assertEqual(args['mode'],mode)
            raw=dict(args,mods=json.dumps(args['mods']),mode=mode.replace('-',' ').upper())
            self.assertEqual(c.smoke_request('factorio_native_prepare',raw),args)
        for bad in (dict(args,mode='smoke'),dict(args,mods='path'),dict(args,mods=[{}]),dict(args,mods=args['mods']*25)):
            with self.assertRaises(ValueError): c.smoke_request('factorio_smoke',bad)

    def test_package(self):
        (self.src/'.env').write_text('omit')
        (self.src/'old.zip').write_bytes(b'omit')
        a,b=self.call(),self.call()
        self.assertEqual(a['path'],b['path'])
        self.assertFalse(a['reused'])
        self.assertTrue(b['reused'])
        self.assertEqual(a['sha256'],b['sha256'])
        with zipfile.ZipFile(a['absolute_path']) as z:
            self.assertEqual(set(z.namelist()),{'ore_1.2.3/info.json','ore_1.2.3/data.lua'})
            self.assertIsNone(z.testzip())
        self.lua.write_text('local ore = 2')
        self.assertNotEqual(self.call()['sha256'],a['sha256'])
    def test_check(self):
        self.assertTrue(self.call('check')['ok'])
        self.assertFalse((self.src.parent/'Builds').exists())
    def test_graphics(self):
        self.lua.write_text('local x={icon="__ore__/bad.png"}')
        self.assertFalse(self.call()['ok'])
        self.assertFalse((self.src.parent/'Builds').exists())
    def test_bounds(self):
        for kw in [dict(path='../work'),dict(path='General/work'),dict(command='sh')]:
            with self.assertRaises(ValueError): self.call(**kw)
    def test_link(self):
        (self.src/'other.lua').symlink_to(self.lua)
        with self.assertRaises(ValueError): self.call()
    def test_metadata(self):
        self.meta.write_text('{"name":"a","name":"b"}')
        with self.assertRaises(ValueError): self.call()
    def test_read_only(self):
        self.ws.write=False
        self.assertTrue(self.call('check')['ok'])
        with self.assertRaises(ValueError): self.call()
    def test_invalid_lua(self):
        with patch('mod_builder.os.access',return_value=True),patch('mod_builder.subprocess.run') as run:
            run.return_value.returncode=1
            run.return_value.stderr=b'bad syntax'
            self.assertFalse(self.call()['ok'])
            self.assertEqual(run.call_args.args[0][1:],['-p','-'])
    def dispatch(self,args,mode="build"):
        reply=bridge.dispatch('tools/call',dict(name='factorio_mod_'+mode,arguments=args))
        if reply.get('isError'): raise ValueError(reply['content'][0]['text'])
        return json.loads(reply['content'][0]['text'])
    def test_arguments(self):
        expected=self.call()
        for args in [{'mod_folder_path':self.path},{'mod_dir':self.path},{'modPath':str(self.src)},
                     {'arguments':{'path':'./'+self.path+'/'}},
                     {'source_dir':self.path+'/info.json'}]:
            result=self.dispatch(args)
            self.assertEqual(result['sha256'],expected['sha256'])
            self.assertEqual(result['source'],self.path)
    def test_refuse_ambiguous(self):
        for args in [{},{'path':self.path,'mod':self.path},{'input':{'command':'anything'}},
                     {'path':self.path,'output':'some-value'},{'path':42},
                     {'mod_dir':'/tmp/Factorio-Mods/work'},{'modDir':self.path+'/../work'},
                     {'path':str(self.root)+'-other/'+self.path}]:
            with self.assertRaises(ValueError) as err: self.dispatch(args)
            self.assertNotIn('some-value',str(err.exception))
        self.assertFalse((self.src.parent/'Builds').exists())
    def test_descriptive_errors(self):
        with self.assertRaisesRegex(ValueError,'argument keys .*wrong.*"path"'):
            self.dispatch({'wrong':'a'})
        with self.assertRaisesRegex(ValueError,'workspace_list'):
            self.dispatch({'path':self.path+'/modsrc'})
    def test_wire_contract(self):
        err=bridge.dispatch('tools/call',dict(name='factorio_mod_build',arguments={}))
        self.assertTrue(err['isError'])
        self.assertIn('info.json',err['content'][0]['text'])
        tools=bridge.dispatch('tools/list',{})['tools']
        spec=next(t for t in tools if t['name']=='factorio_mod_build')
        self.assertEqual(spec['inputSchema']['required'],['path'])
        self.assertIn('{"path":"Factorio-Mods/',spec['description'])
    def workflow(self,name,args):
        return bridge.dispatch('tools/call',dict(name=name,arguments=args))
    def test_edit_package_extract(self):
        path=self.path+'/data.lua'
        args=dict(path=path,expected_sha256=self.ws.stat_file(path)['sha256'],oldString='ore = 1',newString='ore = 2')
        change=self.workflow('factorio_edit',args)['structuredContent']
        self.assertEqual(change['source'],self.path)
        self.assertTrue(self.workflow('factorio_edit',args)['isError'])
        receipt=self.call()
        source=self.workflow('factorio_extract_mod',dict(path=receipt['path'],sha256=receipt['sha256']))['structuredContent']['source']
        self.assertEqual((self.root/source/'data.lua').read_text(),'local ore = 2')
        self.assertTrue(self.workflow('factorio_extract_mod',dict(path=receipt['path'],sha256='0'*64))['isError'])
    def test_recovery_order(self):
        for n in (9,99,101): (self.src/('FOI-recovery'+str(n))).mkdir()
        result=self.workflow('factorio_find',dict(path=self.path,pattern='FOI*'))['structuredContent']
        self.assertEqual([e['name'] for e in result['entries']],['FOI-recovery101','FOI-recovery99','FOI-recovery9'])
    def test_dependency_check(self):
        info=json.loads(self.meta.read_text())
        info['dependencies']=['base >= 2.1.0','? useful-mod','! blocked-mod','(~ invalid)']
        self.meta.write_text(json.dumps(info))
        self.assertFalse(self.call()['ok'])
        self.assertFalse((self.src.parent/'Builds').exists())
    def test_linked_source(self):
        (self.src/'fake.lua').symlink_to(self.lua)
        with self.assertRaises(ValueError):
            w.ws().stat_file(self.path+'/fake.lua')
    def test_versions(self):
        info=json.loads(self.meta.read_text())
        info['dependencies']=['base >= 2.1.0','addon >= 1.0.0','core-mod >= 0.7.0','? optional','! addon']
        self.meta.write_text(json.dumps(info))
        files=[dict(filename=s) for s in ('addon_9.0.0.zip','addon_10.0.0.zip','core-mod_0.6.0.zip')]
        with patch.object(bridge.factorio_test,'inventory',return_value=dict(entries=files,next_offset=None)):
            data=self.workflow('factorio_dependencies',dict(path=self.path))['structuredContent']['inventory']
        self.assertEqual(data[1]['filename'],'addon_10.0.0.zip')
        self.assertEqual([e['status'] for e in data[2:]],['REQUIRED ZIP MISSING','OPTIONAL ABSENT','EXCLUDE'])
    def test_callback_spellings_and_packaged_bytes(self):
        import mod_lua
        self.recovery_fixture()
        folder=self.root/self.path
        (folder/'scripts').mkdir()
        file=folder/'scripts/cybersyn-route-callbacks.lua'
        file.write_text('local M = {}\n-- fixture 0\nfunction M.route_callback(...) return nil end\nreturn M\n')
        path=file.relative_to(self.root).as_posix()
        for i,(before,after) in enumerate([('oldString','newString'),('old_string','new_string'),
                                         ('old','new'),('find','replace'),('old_text','new_text')]):
            read=json.loads(self.workflow('workspace_read',dict(path=path,encoding='utf8'))['content'][0]['text'])
            args={'path':path,'expected_sha256':read['sha256'],before:f'fixture {i}',after:f'fixture {i+1}'}
            reply=self.workflow('factorio_edit',args)
            self.assertEqual(reply['structuredContent']['backup_sha256'],read['sha256'])
            self.assertIn(f'fixture {i+1}',file.read_text())
            self.assertTrue(self.workflow('factorio_edit',args)['isError'])
        with patch.object(mod_lua,'runtime',return_value='fixture'),patch.object(mod_lua,'execute',return_value=None):
            receipt=self.call()
        with zipfile.ZipFile(receipt['absolute_path']) as z:
            self.assertIsNone(z.testzip())
            self.assertEqual(z.read(folder.name+'/scripts/'+file.name),file.read_bytes())
    def test_invalid_edit_hints_and_no_writes(self):
        file=self.path+'/data.lua'
        digest=self.ws.stat_file(file)['sha256']
        base=dict(path=file,expected_sha256=digest)
        for args in [dict(path=file),base,dict(base,old='ore',new_string='x'),
                     dict(base,old='ore',new='x',oldString='ore',newString='x'),
                     dict(base,find='ore',replace='x',command='do-not-echo'),
                     dict(base,expected_sha256='bad',old='ore',new='x')]:
            result=self.workflow('factorio_edit',args)
            self.assertTrue(result['isError'])
            msg=result['content'][0]['text']
            for key in ['path','expected_sha256','oldString','newString']: self.assertIn(key,msg)
            self.assertNotIn('do-not-echo',msg)
        bad=self.workflow('workspace_write',dict(path=file,content='ignore'))
        self.assertTrue(bad['isError'])
        self.assertIn('path and data',bad['content'][0]['text'])
        self.assertEqual(self.ws.stat_file(file)['sha256'],digest)
    def test_overlapping_edit(self):
        self.lua.write_text('-- aaa')
        args=dict(path=self.path+'/data.lua',expected_sha256=w.digest(self.lua.read_bytes()),find='aa',replace='bb')
        self.assertTrue(self.workflow('factorio_edit',args)['isError'])
        self.assertEqual(self.lua.read_text(),'-- aaa')
    def test_advertised_contract(self):
        tool=next(t for t in bridge.dispatch('tools/list',{})['tools'] if t['name']=='factorio_edit')
        self.assertIn('oldString',tool['description'])
        schema=tool['inputSchema']
        self.assertEqual(set(schema['required']),{'path','expected_sha256'})
        self.assertEqual(len(schema['anyOf']),6)
        self.assertEqual(schema['maxProperties'],4)
    def test_lua_scope(self):
        for args in ({'path':self.path},dict(path=self.path,tests='../escape'),
                     dict(path=self.path,tests='other/tests'),
                     dict(path=self.path,tests=self.path,command='run')):
            self.assertTrue(self.workflow('factorio_lua_tests',args)['isError'])

    def test_lua_report(self):
        import mod_lua
        tests=self.src.parent/'tests'
        tests.mkdir()
        args=dict(path=self.path,tests='Factorio-Mods/tests')
        (tests/'test.lua').write_text('assert(true)')
        (tests/'notes.txt').write_text('excluded')
        (tests/mod_lua.PAIRED).write_text('assert(arg[2])')
        def run():
            return self.workflow('factorio_lua_tests',args)
        self.assertIn('core',run()['content'][0]['text'])
        args['core']=self.path
        def inspect(folder,lib,case,seconds):
            self.assertFalse((folder/'tests/notes.txt').exists())
            self.assertEqual((folder/'path/data.lua').read_text(),self.lua.read_text())
        with patch.object(mod_lua,'runtime',return_value='fixture'),patch.object(mod_lua,'execute',side_effect=inspect) as execute:
            first=run()['structuredContent']
            self.assertEqual(first['passed'],2)
            self.assertTrue(first['ok'])
            self.assertEqual(first['native'],'NOT RUN')
            self.lua.write_text('local ore = 3')
            execute.side_effect=[None,'assertion failed']
            second=run()['structuredContent']
            self.assertFalse(second['ok'])
            self.assertEqual(second['passed'],1)
            self.assertNotEqual(first['snapshot_sha256'],second['snapshot_sha256'])

    def test_lua_command(self):
        import mod_lua
        with patch.object(mod_lua.subprocess,'run') as proc:
            proc.return_value.returncode=1
            self.assertTrue(mod_lua.execute(self.root,'lib',mod_lua.PAIRED,2))
            cmd=proc.call_args.args[0]
            self.assertIn('--unshare-all',cmd)
            self.assertEqual(cmd[-2:],['/src/core','/src/path'])
            self.assertNotIn('LD_LIBRARY_PATH',proc.call_args.kwargs['env'])
            proc.side_effect=mod_lua.subprocess.TimeoutExpired('worker',2)
            self.assertIn('time limit',mod_lua.execute(self.root,'lib',mod_lua.CORE,2))

    def test_lua_runtime_discovery(self):
        import mod_lua
        with patch.object(Path,"is_file",lambda p: str(p) in ("/usr/bin/bwrap","/usr/lib/liblua5.4.so.5.4")):
            self.assertEqual(mod_lua.runtime(),"/usr/lib/liblua5.4.so.5.4")
        with patch.object(Path,"is_file",lambda p: str(p) in ("/usr/bin/bwrap","/usr/lib/liblua.so")):
            with self.assertRaisesRegex(ValueError,"pacman -S --needed lua54"):
                mod_lua.runtime()
    def standalone(self,name='ore',deps=None):
        kit=self.root/'Factorio-Mods/Tests/group/demo'
        (kit/'modsrc').mkdir(parents=True)
        (kit/'tests').mkdir()
        (kit/'tests/test_demo.lua').write_text('assert(true)')
        self.meta.write_text(json.dumps(dict(json.loads(self.meta.read_text()),name=name,dependencies=deps or [])))
        dest=kit/'modsrc'/(name+'_1.2.3')
        self.src.rename(dest)
        self.path=str(dest.relative_to(self.root))
        return kit

    def test_single_candidate(self):
        import mod_lua
        self.standalone()
        with patch.object(mod_lua,'runtime',return_value='fixture'),patch.object(mod_lua,'execute',return_value=None):
            res=self.call()
            direct=mod_lua.direct(self.ws,w.parts(self.path),dict(path=self.path,tests=['test_demo.lua']))
        self.assertEqual(direct['passed'],1)
        self.assertEqual(res['host_lua']['input_kind'],'candidate ZIP')
        self.assertEqual(res['smoke_mods'],[dict(path=res['path'],sha256=res['sha256'])])

    def test_core_never_paired_with_itself(self):
        import mod_lua
        kit=self.standalone('forgeworks-core')
        (kit/'SOURCE-RECORD.json').write_text(json.dumps(dict(packages={'forgeworks-core_1.2.3':{}})))
        with patch.object(mod_lua,'runtime',return_value='fixture'),patch.object(mod_lua,'execute',return_value=None):
            result=self.call()
        self.assertEqual(len(result['smoke_mods']),1)
        self.assertNotIn('core_zip',result['host_lua'])

    def test_required_pin_missing(self):
        self.standalone(deps=['forgeworks-core >= 0.7.0'])
        result=self.call()
        self.assertFalse(result['ok'])
        self.assertIn('paired Core',result['host_lua']['diagnostic'])
        self.assertNotIn('absolute_path',result)

    def test_empty_suite(self):
        kit=self.standalone()
        (kit/'tests/test_demo.lua').unlink()
        self.assertFalse(self.call()['ok'])

    def recovery_fixture(self):
        import hashlib, mod_lua
        kit=self.root/'Factorio-Mods/Tests/FOI-recovery52-owner-work'
        (kit/'mods').mkdir(parents=True)
        (kit/'tests').mkdir()
        (kit/'tests'/mod_lua.PAIRED).write_text('assert(true)')
        core=kit/'mods/forgeworks-core_0.7.0.zip'
        with zipfile.ZipFile(core,'w') as z:
            z.writestr(core.stem+'/info.json',json.dumps(dict(name='forgeworks-core',version='0.7.0')))
            z.writestr(core.stem+'/data.lua','return 7')
        sha=hashlib.sha256(core.read_bytes()).hexdigest()
        stem='forgeworks-orbital-industry_1.2.3'
        record=dict(core_sha256=sha,packages={core.stem:dict(path='mods/'+core.name,sha256=sha),stem:{}})
        (kit/'SOURCE-RECORD.json').write_text(json.dumps(record))
        self.meta.write_text(self.meta.read_text().replace('"ore"','"forgeworks-orbital-industry"'))
        (kit/'modsrc').mkdir()
        dest=kit/'modsrc'/stem
        self.src.rename(dest)
        self.path=str(dest.relative_to(self.root))
        return core

    def test_incompatible_core(self):
        self.recovery_fixture()
        meta=self.root/self.path/'info.json'
        meta.write_text(json.dumps(dict(json.loads(meta.read_text()),dependencies=['forgeworks-core >= 0.8.0'])))
        self.assertIn('violates',self.call()['host_lua']['diagnostic'])

    def test_recovery_build(self):
        import mod_lua
        core=self.recovery_fixture()
        def inspect(folder,*args):
            self.assertEqual((folder/'path/data.lua').read_text(),'local ore = 1')
            self.assertEqual((folder/'core/data.lua').read_text(),'return 7')
        with patch.object(mod_lua,'runtime',return_value='fixture'),patch.object(mod_lua,'execute',side_effect=inspect):
            result=self.call()
        self.assertTrue(result['ok'],result)
        self.assertEqual(result['host_lua']['candidate_sha256'],result['sha256'])
        self.assertEqual(result['host_lua']['passed'],1)
        self.assertEqual(result['smoke_mods'][1]['path'],str(core.relative_to(self.root)))
        self.assertEqual(result['native'],'NOT RUN')

    def test_recovery_failure(self):
        import mod_lua
        self.recovery_fixture()
        with patch.object(mod_lua,'runtime',return_value='fixture'),patch.object(mod_lua,'execute',return_value='assertion failed') as run:
            self.assertTrue(self.call('check')['ok'])
            run.assert_not_called()
            result=self.call()
        self.assertFalse(result['ok'])
        self.assertEqual(result['host_lua']['failed'],mod_lua.PAIRED)
        self.assertNotIn('absolute_path',result)

    def test_recovery_stale_core(self):
        self.recovery_fixture().write_bytes(b'changed')
        result=self.call()
        self.assertFalse(result['ok'])
        self.assertIn('Core ZIP',result['host_lua']['diagnostic'])
        self.assertFalse((self.root/'Factorio-Mods/Builds').exists())

    def test_direct_recovery(self):
        import mod_lua
        core=self.recovery_fixture()
        name='test_recovery44_cs2_pending_veto.lua'
        (core.parent.parent/'tests'/name).write_text('assert(true)')
        def inspect(folder,*args):
            self.assertEqual((folder/'core/data.lua').read_text(),'return 7')
            self.assertEqual((folder/'path/data.lua').read_text(),'local ore = 1')
        with patch.object(mod_lua,'runtime',return_value='fixture'),patch.object(mod_lua,'execute',side_effect=inspect):
            full=self.workflow('factorio_lua_tests',dict(path=self.path))['structuredContent']
            self.assertEqual(full['passed'],2)
            self.assertEqual(full['selection'],'all')
            for hint in ('modsrc','modsrc/forgeworks-core_0.7.0','mods/forgeworks-core_0.7.0.zip'):
                args=dict(path=self.path,tests=[name],core=self.path.rsplit('/',2)[0]+'/'+hint)
                report=self.workflow('factorio_lua_tests',args)['structuredContent']
                self.assertEqual(report['passed'],1)
                self.assertEqual(report['selection'],[name])
                self.assertEqual(report['input_kind'],'editable source')
                self.assertEqual(report['core_zip']['path'],str(core.relative_to(self.root)))
            self.assertEqual(self.call()['host_lua']['passed'],2)

    def test_direct_refuses_scripts_and_foreign_core(self):
        import mod_lua
        core=self.recovery_fixture()
        with patch.object(mod_lua,'execute') as execute:
            for extra in [dict(tests=['scripts/cybersyn-route-callbacks.lua']),dict(tests=['../test_fake.lua']),
                          dict(tests=[]),dict(tests=['test_missing.lua']),dict(tests=[mod_lua.PAIRED]*2),
                          dict(core='Factorio-Mods/other/modsrc'),dict(tests='Factorio-Mods/other/tests')]:
                self.assertTrue(self.workflow('factorio_lua_tests',dict(path=self.path,**extra))['isError'])
            core.write_bytes(b'changed')
            self.assertTrue(self.workflow('factorio_lua_tests',dict(path=self.path))['isError'])
            execute.assert_not_called()

    def test_lua_schema(self):
        tool=next(t for t in bridge.dispatch('tools/list',{})['tools'] if t['name']=='factorio_lua_tests')
        self.assertEqual(tool['inputSchema']['required'],['path'])
        self.assertIn('oneOf',tool['inputSchema']['properties']['tests'])
    def test_ltn_direct_and_packaged(self):
        import mod_lua as lua, hashlib
        kit=self.recovery_fixture().parent.parent
        (kit/'tests'/'test_recovery30_ltn_fixture.lua').write_text(
            "local fixture=arg[2] or debug.getinfo(1,'S').source:sub(2):gsub('tests/test_recovery30_ltn_fixture.lua$','native/recovery29/ltn.lua')")
        fixture=kit/'native/recovery29/ltn.lua'
        fixture.parent.mkdir(parents=True)
        fixture.write_text('return 29')
        (fixture.parent/'other.lua').write_text('error()')
        def inspect(folder,lib,case,timeout):
            self.assertEqual((folder/'native/recovery29/ltn.lua').read_bytes(),fixture.read_bytes())
            self.assertFalse((folder/'native/recovery29/ltn.lua').with_name('other.lua').exists())
        with patch.object(lua,'runtime',return_value='fixture'),patch.object(lua,'execute',side_effect=inspect):
            def direct():
                return self.workflow('factorio_lua_tests',dict(path=self.path,tests=['test_recovery30_ltn_fixture.lua']))['structuredContent']
            one=direct()
            build=self.call()
            self.assertEqual(one['fixtures'],{'native/recovery29/ltn.lua':hashlib.sha256(fixture.read_bytes()).hexdigest()})
            self.assertEqual(build['host_lua']['fixtures'],one['fixtures'])
            with zipfile.ZipFile(build['absolute_path']) as z:
                self.assertFalse(any(x.endswith('/ltn.lua') for x in z.namelist()))
            fixture.write_text('return 30')
            self.assertNotEqual(one['snapshot_sha256'],direct()['snapshot_sha256'])

    def test_ltn_unsafe_and_missing(self):
        import mod_lua as lua
        kit=self.recovery_fixture().parent.parent
        (kit/'tests'/'test_recovery30_ltn_fixture.lua').write_text(
            "local fixture=arg[2] or debug.getinfo(1,'S').source:sub(2):gsub('tests/test_recovery30_ltn_fixture.lua$','native/recovery29/ltn.lua')")
        fixture=kit/'native/recovery29/ltn.lua'
        fixture.parent.mkdir(parents=True)
        with patch.object(lua,'runtime',return_value='fixture'),patch.object(lua,'execute',return_value=None) as run:
            for data in (None,b'\x1bLua',b'x'*1048577):
                if data: fixture.write_bytes(data)
                result=self.call()
                self.assertFalse(result['ok'])
                self.assertIn('native/recovery29/ltn.lua',result['host_lua']['diagnostic'])
            fixture.unlink()
            fixture.symlink_to(kit/'tests'/lua.PAIRED)
            self.assertFalse(self.call()['ok'])
            run.assert_not_called()
            focused=self.workflow('factorio_lua_tests',dict(path=self.path,tests=[lua.PAIRED]))
            self.assertEqual(focused['structuredContent']['fixtures'],{})
    def test_unrelated_mod_nested_fixtures(self):
        import mod_lua as lua
        tests=self.src/'spec'
        tests.mkdir()
        (tests/'sample.lua').write_text("""-- 'fixtures/missing.lua'
local sample=dofile("fixtures/a.lua")
-- forgeworks-fixture: tests/testdata/input.csv
""")
        (tests/'testdata').mkdir()
        (tests/'testdata/input.csv').write_text('a,b')
        (self.src/'fixtures').mkdir()
        (self.src/'fixtures/a.lua').write_text("return dofile('native/example/b.lua')")
        (self.src/'native/example').mkdir(parents=True)
        (self.src/'native/example/b.lua').write_text("-- forgeworks-fixture: fixtures/a.lua")
        (self.src/'native/example/unused.lua').write_text('return false')
        def inspect(folder,*args):
            self.assertTrue((folder/'fixtures/a.lua').is_file())
            self.assertEqual((folder/'tests/testdata/input.csv').read_text(),'a,b')
            self.assertFalse((folder/'native/example/unused.lua').exists())
        with patch.object(lua,'runtime',return_value='fixture'),patch.object(lua,'execute',side_effect=inspect):
            result=self.workflow('factorio_lua_tests',dict(path=self.path,tests=self.path+'/spec'))
            self.assertEqual(len(result['structuredContent']['fixtures']),3)

    def test_generic_fixture_boundaries(self):
        import mod_lua as lua
        for ref in ['fixtures/../outside.lua','native/.hidden/data.lua','testdata/password.txt',
                    'fixtures/x.cfg/../../bad.lua','fixtures/file.py','/outside.lua']:
            with self.assertRaises(ValueError):
                list(lua.fixture_refs(('-- forgeworks-fixture: '+ref).encode()))
        self.assertEqual(list(lua.fixture_refs(b"return './fixtures/name.json' -- 'native/missing.lua'")),['fixtures/name.json'])
    def test_real_scenarios_only(self):
        self.assertEqual(self.call('check')['aio']['scenario_count'],0)
        folder=self.src/'scenarios'/'ore_trip'
        folder.mkdir(parents=True)
        (folder/'control.lua').write_text('return true')
        build=self.call()
        with patch.object(bridge.factorio_aio,'handle') as native:
            result=self.workflow('factorio_aio_inspect',{'path':build['path']})['structuredContent']
            self.assertEqual(result['scenarios'],['ore/ore_trip'])
            self.assertEqual(result['scenarios'],build['aio']['scenarios'])
            self.assertEqual(result['mods'],[dict(path=build['path'],sha256=build['sha256'])])
            self.assertEqual(result['native'],'NOT RUN')
            self.assertTrue(self.workflow('factorio_aio_inspect',dict(path=build['path'],sha256='0'*64))['isError'])
            native.assert_not_called()

    def test_aio_contract(self):
        import mod_workflow as m
        args=dict(mods=[dict(path='Factorio-Mods/work/ore_1.2.3.zip',sha256='1'*64)],
                  cases=[dict(id='trip',min_tick=10,min_players=0)],scenario='ore/trip')
        self.assertIsNone(m.aio_error(args))
        with patch.object(bridge.factorio_aio,'handle') as native:
            for data in [dict(path=self.path),dict(zip='a.zip'),dict(zip_path='a.zip'),
                         dict(args,cases=[]),dict(args,save={}),dict(args,scenario='bad')]:
                result=self.workflow('factorio_aio',data)
                self.assertTrue(result['isError'])
                self.assertIn('min_tick',result['content'][0]['text'])
            native.assert_not_called()
        self.assertIn('factorio_aio_inspect',next(t for t in bridge.TOOLS if t['name']=='factorio_aio')['description'])

    def test_comment_only_guidance(self):
        path=self.path+'/data.lua'
        result=self.workflow('factorio_edit',dict(path=path,expected_sha256=self.ws.stat_file(path)['sha256'],
                             oldString='local ore',newString='-- documentation\nlocal ore'))['structuredContent']
        self.assertEqual(result['edit_kind'],'comments or whitespace')
        self.assertIn('No implementation',result['guidance'])
        import mod_workflow as m
        self.assertEqual(m.edit_kind(path,'return 1','return 2'),'content changed')
        self.assertEqual(m.edit_kind(path,'[[\n--a\n]]','[[\n--b\n]]'),'content changed')

    def test_guard_only_edit_preserves_source(self):
        path=self.path+'/data.lua'
        original='local value,reason=inspect(...)\nreturn nil'
        self.lua.write_text(original)
        for guard in ["if not value then\nif reason~='a' and reason~='b' then return nil end\nreturn nil end -- rejected\nreturn nil",
                      "if value then return nil else return nil end"]:
            reply=self.workflow('factorio_edit',dict(path=path,expected_sha256=self.ws.stat_file(path)['sha256'],
                                oldString='return nil',newString=guard))
            self.assertTrue(reply['isError'])
            self.assertIn('Redundant Lua guards',reply['content'][0]['text'])
            self.assertEqual(self.lua.read_text(),original)

    def test_guard_exceptions(self):
        from mod_workflow import redundant_guards
        start='function allow(item)\n'
        old=start+'return false end'
        guard='if item then return false end '
        new=start+guard+'return false end'
        self.assertTrue(redundant_guards(old,new))
        self.assertFalse(redundant_guards(new,old))
        for change in ['if item then log(item) return false end ', 'if item then return true end ',
                       'if item.valid then return false end ', 'if probe() then return false end ',
                       'if external then return false end ', 'if item then return false,1 end ',
                       'if item then count=count+1 return false end ']:
            self.assertFalse(redundant_guards(old,start+change+'return false end'),change)
        self.assertFalse(redundant_guards(old,new.replace('allow','deny')))
        self.assertFalse(redundant_guards('return "a"','return "'+guard+'"'))
        self.assertFalse(redundant_guards(old.replace('false','false,2'),new.replace('false end end','false,2 end end')))


    def test_unwired_helper(self):
        path=self.path+'/data.lua'
        old=self.lua.read_text()
        new="local function track(x) return x end\n-- track(2)\nlocal label='track'\n"+old
        args=dict(path=path,expected_sha256=self.ws.stat_file(path)['sha256'],oldString=old,newString=new)
        reply=self.workflow('factorio_edit',args)
        self.assertIn('Unreferenced local function: track',reply['content'][0]['text'])
        self.assertEqual(self.lua.read_text(),old)
        args['newString']=new+'\nreturn track(ore)'
        self.assertFalse(self.workflow('factorio_edit',args).get('isError'))
        self.assertNotIn('lua_warnings',self.call())

    def test_legacy_helper_warning(self):
        path=self.path+'/data.lua'
        self.lua.write_text('local function legacy() end\nreturn 4')
        reply=self.workflow('factorio_edit',dict(path=path,expected_sha256=self.ws.stat_file(path)['sha256'],
                                                 oldString='return 4',newString='return 5'))
        self.assertFalse(reply.get('isError'))
        for mode in ('check','build'):
            result=self.call(mode)
            self.assertTrue(result['ok'])
            self.assertIn('unreferenced local function legacy',result['lua_warnings'][0])

    def test_helper_exports(self):
        from mod_workflow import lua_locals, lua_warnings
        for end in ['return {handler=f}', 'register(f)', 'return f', 'local text=[[f]]']:
            self.assertFalse(lua_warnings('x',lua_locals('local function f() end\n'+end)))


    def test_edit_review_before_build(self):
        path=self.path+'/data.lua'
        source="""local limits={a=1} -- limits
local seen={}
seen.a=1
return seen"""
        args=dict(path=path,expected_sha256=self.ws.stat_file(path)['sha256'],
                  oldString=self.lua.read_text(),newString=source)
        receipt=self.workflow('factorio_edit',args)['structuredContent']
        self.assertIn('before running tests',receipt['review'])
        self.assertEqual(len(receipt['lua_warnings']),1)
        self.assertIn('table limits',receipt['lua_warnings'][0])
        self.assertIn('table limits',self.call('check')['lua_warnings'][0])
        self.assertFalse((self.root/'Factorio-Mods/Builds').exists())
        args.update(expected_sha256=self.ws.stat_file(path)['sha256'],oldString='seen.a=1',newString='seen.a=limits.a')
        self.assertNotIn('lua_warnings',self.workflow('factorio_edit',args)['structuredContent'])
        self.assertNotIn('lua_warnings',self.call())

    def test_skipped_baseline_is_not_proof_of_new_helper(self):
        self.lua.write_text('local function legacy() end\nreturn [[old]]')
        path=self.path+'/data.lua'
        result=self.workflow('factorio_edit',dict(path=path,expected_sha256=self.ws.stat_file(path)['sha256'],
                             oldString='[[old]]',newString='"new"'))['structuredContent']
        self.assertIn('function legacy',result['lua_warnings'][0])
    def test_write_only_local_across_operations(self):
        path=self.path+'/data.lua'
        src="local drift=false\nlocal function tick(x) if x then drift=true end end\nreturn tick"
        result=self.workflow('factorio_edit',dict(path=path,expected_sha256=self.ws.stat_file(path)['sha256'],
                             oldString=self.lua.read_text(),newString=src))['structuredContent']
        for receipt in (result,self.call('check'),self.call()):
            self.assertIn('write-only local drift',receipt['lua_warnings'][0])
        self.lua.write_text(src.replace('return tick','return tick,function() return drift end'))
        build=self.call()
        self.assertNotIn('lua_warnings',build)
        self.assertIn('Unverified',build['behavior_evidence'])

    def test_assignment_is_not_read(self):
        from mod_workflow import lua_locals
        src="local n=0\nn=2 -- n\nprint('n')\n"
        self.assertEqual(lua_locals(src)[2],{'n'})
        for consumer in ['return n==2','if n~=0 then print(1) end','n=n+1','return {count=n}']:
            self.assertFalse(lua_locals(src+consumer)[2])
        self.assertFalse(lua_locals('local _=1; _=2')[2])
        self.assertFalse(lua_locals('local config={}; config.enabled=true')[2])

    def test_single_revision_batch(self):
        path=self.path+'/data.lua'
        args=dict(path=path,expected_sha256=self.ws.stat_file(path)['sha256'],edits=[
            dict(oldString='1',newString='price(3)'),
            dict(oldString='local ore',newString='local function price(n) return n*2 end\nlocal ore')])
        receipt=self.workflow('factorio_edit',args)['structuredContent']
        self.assertEqual(receipt['replacement_count'],2)
        self.assertTrue(self.lua.read_text().endswith('local ore = price(3)'))
        self.assertNotIn('lua_warnings',receipt)
        self.assertTrue(self.workflow('factorio_edit',args)['isError'])

    def test_invalid_batch_never_writes(self):
        path=self.path+'/data.lua'
        first=dict(oldString='ore',newString='item')
        for edits in [[],[first]*13,[first,dict(oldString='item',newString='x')],
                      [first,dict(oldString='local ore',newString='x')],[first,{}],
                      [first,dict(oldString='1',newString=None)]]:
            args=dict(path=path,expected_sha256=self.ws.stat_file(path)['sha256'],edits=edits)
            self.assertTrue(self.workflow('factorio_edit',args)['isError'])
            self.assertEqual(self.lua.read_text(),'local ore = 1')
    def test_external_aio_inputs(self):
        build=self.call()
        candidate={k:build[k] for k in ('path','sha256')}
        tests=self.root/'Factorio-Mods/Tests'
        tests.mkdir(exist_ok=True)
        def artifact(name,entries):
            target=tests/name
            with zipfile.ZipFile(target,'w') as z:
                for key,value in entries.items(): z.writestr(key,value)
            return dict(path=str(target.relative_to(self.root)),sha256=w.digest(target.read_bytes()))
        fixture=artifact('probe_1.0.0.zip',{'probe_1.0.0/info.json':'{"name":"probe","version":"1.0.0"}',
                        'probe_1.0.0/scenarios/journey/control.lua':'-- structural fixture only'})
        save=artifact('test.zip',{'test/level.dat':'fixture'})
        def inspect(plan):
            (tests/'aio.json').write_text(json.dumps(plan))
            return self.workflow('factorio_aio_inspect',dict(candidate,plan='Factorio-Mods/Tests/aio.json'))
        plan=dict(mods=[candidate,fixture],cases=[dict(id='trip',min_tick=1,min_players=0)],scenario='probe/journey')
        with patch.object(bridge.factorio_aio,'handle') as native:
            for valid in (plan,dict(mods=[candidate],cases=plan['cases'],save=save)):
                reply=inspect(valid)
                self.assertIn('structuredContent',reply)
                result=reply['structuredContent']
                self.assertEqual(result['scenario_count'],0)
                self.assertEqual(result['status'],'INPUTS VALIDATED')
                self.assertEqual(result['native'],'NOT RUN')
                self.assertEqual(result['request'],valid)
            rebuilt=self.call()
            directory=tests/'kit'
            directory.mkdir()
            (directory/'aio.json').write_text(json.dumps(plan))
            match=bridge.mod_builder.workflow.match_plan(self.ws,'Factorio-Mods/Tests/kit',rebuilt['path'],rebuilt['sha256'])
            self.assertEqual(match['request']['mods'][0]['path'],rebuilt['path'])
            self.assertEqual(match['native'],'NOT RUN')
            args=dict(project='Factorio-Mods/Tests/kit',path=rebuilt['path'],sha256=rebuilt['sha256'])
            result=self.workflow('factorio_aio_inspect',args)['structuredContent']
            self.assertEqual(result['status'],'INPUTS VALIDATED')
            (directory/'RC1-ACCEPTANCE.json').write_text(json.dumps(dict(cases=[],candidate_sha256='9'*64)))
            result=self.workflow('factorio_aio_inspect',args)['structuredContent']
            self.assertEqual(result['ledger_match'],'MISMATCH')
            self.assertEqual(result['status'],'REVIEW REQUIRED')
            for bad in (dict(plan,mods=[fixture]),dict(plan,scenario='probe/missing'),dict(plan,cases=[]),
                        dict(plan,save=save),dict(plan,mods=[candidate,dict(fixture,sha256='a'*64)]),
                        dict(plan,ticks=0),dict(mods=[candidate],cases=plan['cases'],save=dict(save,sha256='b'*64))):
                self.assertTrue(inspect(bad)['isError'])
            native.assert_not_called()
    def test_campaign_dependencies(self):
        import factorio_test as ft
        library=self.root/'library'
        library.mkdir()
        def installed(name,v,deps):
            stem=name+'_'+v
            with zipfile.ZipFile(library/(stem+'.zip'),'w') as z:
                z.writestr(stem+'/info.json',json.dumps(dict(name=name,version=v,dependencies=deps)))
        installed('a','2.0.0',['b >= 2.0'])
        installed('a','1.0.0',['b >= 1.0'])
        installed('b','1.0.0',[])
        meta=json.loads(self.meta.read_text())
        meta['dependencies']=['a >= 1.0','? c','! b >= 2.0','space-age']
        self.meta.write_text(json.dumps(meta))
        build=self.call()
        pin={k:build[k] for k in ('path','sha256')}
        def prepare(mode='space-age',candidate=pin):
            return self.workflow('factorio_native_prepare',dict(mods=[candidate],mode=mode))
        with patch.object(ft,'MODS',library):
            self.assertTrue(prepare('base')['isError'])
            self.assertTrue(prepare(candidate=dict(pin,sha256='0'*64))['isError'])
            result=prepare()
            self.assertIn('structuredContent',result)
            staged=result['structuredContent']['mods']
            self.assertEqual(staged[0],pin)
            self.assertEqual([Path(i['path']).name for i in staged[1:]],['a_1.0.0.zip','b_1.0.0.zip'])
            for item in staged[1:]:
                self.assertEqual(self.ws.stat_file(item['path'])['sha256'],item['sha256'])
            self.assertEqual(len(list(library.iterdir())),3)
            (library/'b_1.0.0.zip').unlink()
            self.assertTrue(prepare()['isError'])

    def test_campaign_persistence(self):
        (self.src/'aio.json').write_text('{}')
        args=dict(path=self.path,objectives=['Implement the next production requirement'])
        write=self.workflow('factorio_checkpoint',args)
        self.assertIn('structuredContent',write)
        self.assertTrue(self.workflow('factorio_checkpoint',args)['isError'])
        data=self.workflow('factorio_campaign',dict(path=self.path))['structuredContent']
        self.assertEqual(data['checkpoint']['objectives'],args['objectives'])
        self.assertEqual(data['artifacts'][0]['kind'],'definition candidate')
        reply=self.workflow('factorio_checkpoint',dict(args,objectives=[],expected_sha256=data['checkpoint']['sha256']))
        self.assertIn('structuredContent',reply)
        self.assertFalse(any(p.name.startswith('Objective-') for p in self.src.iterdir()))

    def test_native_diagnostic(self):
        import mod_campaign as c
        path='Factorio-Mods/Tests/Smoke-'+'1'*32
        folder=self.root/path
        folder.mkdir(parents=True)
        (folder/'smoke.log').write_text('x'*4000+'fatal')
        report=c.receipt(dict(job=path,status='FAIL'))['structuredContent']
        self.assertFalse(report['ok'])
        self.assertEqual(len(report['log_tails']['smoke.log']),2048)
        self.assertTrue(report['log_tails']['smoke.log'].endswith('fatal'))
        self.assertTrue(c.receipt(dict(job=path,status='PASS'))['structuredContent']['ok'])

    def test_generated_assertions(self):
        import mod_lua
        self.lua.write_text('return {price=function(n) return n*2 end}')
        args=dict(path=self.path,module='data',function='price',cases=[dict(args=[3],expected=6)])
        with patch.object(mod_lua,'runtime',return_value='fixture'),patch.object(mod_lua,'execute',return_value=None):
            result=self.workflow('factorio_regression',args)['structuredContent']
            self.assertIn('assert(target(3) == 6',(self.root/result['test']).read_text())
            self.assertTrue(result['ok'])
            again=self.workflow('factorio_regression',args)['structuredContent']
            self.assertEqual(again['test'],result['test'])
            self.assertFalse(again['executed'])
            self.assertTrue(again['cached'])
            self.assertEqual(mod_lua.execute.call_count,1)
            self.lua.write_text('return {price=function(n) return n+n end}')
            self.assertTrue(self.workflow('factorio_regression',args)['structuredContent']['executed'])
            self.assertEqual(mod_lua.execute.call_count,2)
        rejected=self.workflow('factorio_regression',dict(args,module='../outside'))['structuredContent']
        self.assertFalse(rejected['ok'])
        self.assertFalse(rejected['executed'])

    def test_unchanged_repeat_is_flagged_in_the_result(self):
        args=dict(path=self.path,pattern='*.lua')
        first=self.workflow('factorio_find',args)['structuredContent']
        self.assertNotIn('unchanged_repeat',first)
        second=self.workflow('factorio_find',args)
        self.assertTrue(second['structuredContent']['unchanged_repeat'])
        self.assertIn('UNCHANGED REPEAT',second['content'][0]['text'])
        third=self.workflow('factorio_find',args)
        self.assertEqual(second['content'],third['content'])
        (self.src/'extra.lua').write_text('return 1')
        self.assertNotIn('unchanged_repeat',self.workflow('factorio_find',args)['structuredContent'])
        bad=dict(path='Elsewhere/x')
        self.assertNotIn('UNCHANGED',self.workflow('factorio_find',dict(bad,pattern='x'))['content'][0]['text'])
        self.assertIn('already rejected',self.workflow('factorio_find',dict(bad,pattern='x'))['content'][0]['text'])
        edit=dict(path=self.path+'/data.lua',expected_sha256='0'*64,oldString='a',newString='b')
        for _ in range(2): self.assertNotIn('UNCHANGED',self.workflow('factorio_edit',edit)['content'][0]['text'])

    def test_edit_kit_test_outside_mod_folder(self):
        core=self.recovery_fixture()
        tests=core.parent.parent/'tests'
        (tests/'test_recovery38_x.lua').write_text('assert(1 == 1)\n')
        path=str((tests/'test_recovery38_x.lua').relative_to(self.root))
        args=dict(path=path,expected_sha256=self.ws.stat_file(path)['sha256'],oldString='1 == 1',newString='2 == 2')
        result=self.workflow('factorio_edit',args)
        self.assertNotIn('isError',result,result)
        self.assertEqual(result['structuredContent']['source'],self.path)
        self.assertEqual((tests/'test_recovery38_x.lua').read_text(),'assert(2 == 2)\n')
        (self.root/'Factorio-Mods/loose').mkdir()
        (self.root/'Factorio-Mods/loose/x.lua').write_text('local a = 1')
        loose=dict(path='Factorio-Mods/loose/x.lua',expected_sha256=self.ws.stat_file('Factorio-Mods/loose/x.lua')['sha256'],oldString='1',newString='2')
        self.assertTrue(self.workflow('factorio_edit',loose)['isError'])

    def test_regression_tidies_module_and_case_labels(self):
        import mod_lua
        self.lua.write_text('return {f=function(t) return t.n end}')
        with patch.object(mod_lua,'run',return_value=dict(ok=True,passed=1)) as run:
            for module in ('data.lua','./data',self.path+'/data.lua'):
                case=dict(name='table fixture',description='CS2 row',args=[{'n':3}],expected=3)
                result=self.workflow('factorio_regression',dict(path=self.path,module=module,function='f',cases=[case]))['structuredContent']
                self.assertTrue(result['ok'],result)
                self.assertTrue(result['request_tidied'])
                self.assertIn('require("data")',(self.root/result['test']).read_text())
            run.reset_mock()
            bad=dict(args=[],expected=1,returns=1)
            result=self.workflow('factorio_regression',dict(path=self.path,module='data',function='f',cases=[bad]))['structuredContent']
            self.assertTrue(result['validation_error'])
            self.assertIn('extra fields',result['diagnostic'])
            run.assert_not_called()

    def test_regression_maps_script_path_to_mod_folder(self):
        import mod_lua
        (self.src/'scripts').mkdir()
        (self.src/'scripts/calc.lua').write_text('return {f=function() return 1 end}')
        base=dict(function='f',cases=[dict(args=[],expected=1)])
        with patch.object(mod_lua,'run',return_value=dict(ok=True,passed=1)) as run:
            for module in ('data','scripts/calc'):
                args=dict(base,path=self.path+'/scripts/calc.lua',module=module)
                result=self.workflow('factorio_regression',args)['structuredContent']
                self.assertEqual(result['normalized_to'],dict(path=self.path,module='scripts/calc'))
                self.assertEqual(result['normalized_from']['path'],self.path+'/scripts/calc.lua')
                self.assertEqual(run.call_args.args[1]['path'],self.path)
                self.assertIn('scripts/calc',(self.root/result['test']).read_text())
            run.reset_mock()
            for path in ('Factorio-Mods/elsewhere/x.lua',self.path+'/scripts/missing_dir/../calc.txt'):
                result=self.workflow('factorio_regression',dict(base,path=path,module='data'))
                self.assertNotIn('normalized_to',result.get('structuredContent') or {})
            run.assert_not_called()

    def test_regression_reroutes_existing_kit_test(self):
        import mod_lua
        core=self.recovery_fixture()
        name='test_recovery48_cs2_dispatch_readback.lua'
        (core.parent.parent/'tests'/name).write_text('assert(true)')
        kit=self.path.rsplit('/',2)[0]
        base=dict(function='f',cases=[dict(args=[],expected=1)])
        with patch.object(mod_lua,'runtime',return_value='fixture'),patch.object(mod_lua,'execute',return_value=None) as execute:
            for args in (dict(base,path=self.path,module='tests/'+name[:-4]),dict(base,path=kit+'/tests/'+name,module='data')):
                report=self.workflow('factorio_regression',args)['structuredContent']
                self.assertEqual(report['rerouted_to'],'factorio_lua_tests')
                self.assertEqual(report['rerouted_test'],name)
                self.assertEqual(report['selection'],[name])
                self.assertEqual(report['passed'],1)
            self.assertEqual(execute.call_count,2)
            tests=core.parent.parent/'tests'
            for i in range(110): (tests/f'test_aaa_{i:03}.lua').write_text('assert(true)')
            late='test_zzz_after_first_page.lua'
            (tests/late).write_text('assert(true)')
            report=self.workflow('factorio_regression',dict(base,path=self.path,module='tests/'+late[:-4]))['structuredContent']
            self.assertEqual(report['rerouted_test'],late)
            execute.reset_mock()
            missing=dict(base,path=self.path,module='tests/test_not_there')
            result=self.workflow('factorio_regression',missing)['structuredContent']
            self.assertTrue(result['validation_error'])
            execute.assert_not_called()

    def test_regression_rejects_test_file_target(self):
        import mod_lua
        base=dict(function='f',cases=[dict(args=[],expected=1)])
        with patch.object(mod_lua,'run') as run:
            for args in (dict(base,path=self.path+'/test_x.lua',module='data'),dict(base,path=self.path,module='tests/test_recovery48_x')):
                result=self.workflow('factorio_regression',args)['structuredContent']
                self.assertTrue(result['validation_error'])
                self.assertFalse(result['executed'])
                self.assertIn('factorio_lua_tests',result['hint'])
            run.assert_not_called()
            run.side_effect=NotADirectoryError(20,'Not a directory')
            self.lua.write_text('return {f=function() return 1 end}')
            result=self.workflow('factorio_regression',dict(base,path=self.path,module='data'))['structuredContent']
            self.assertTrue(result['validation_error'])
            self.assertEqual(result['native'],'NOT RUN')

    def test_nil_assertions_and_validation(self):
        import mod_campaign,mod_lua
        args=dict(path=self.path,module='data',function='callback',cases=[dict(args=[None,False,None],expected=None)])
        self.assertIn(b'assert(target(nil,false,nil) == nil',mod_campaign.assertion_script(args))
        with patch.object(mod_lua,'run') as run:
            for case in [dict(args=[]),dict(args=[{"x":None}],expected=None),dict(args=[],expected=[None])]:
                result=self.workflow('factorio_regression',dict(args,cases=[case]))['structuredContent']
                self.assertTrue(result['validation_error'])
                self.assertFalse(result['executed'])
                self.assertEqual(result['source'],self.path)
            run.assert_not_called()
            run.return_value=dict(ok=False,failed='test_generated.lua')
            result=self.workflow('factorio_regression',args)['structuredContent']
            self.assertTrue(result['executed'])
            self.assertFalse(result['ok'])
            self.assertNotIn('validation_error',result)
    def test_campaign_case_discovery(self):
        plan=dict(mods=[dict(path='Factorio-Mods/Tests/ore_1.2.3.zip',sha256='a'*64)],
                  scenario='ore/trip',cases=[dict(id='trip',min_tick=3,min_players=0)])
        (self.src/'aio.json').write_text(json.dumps(plan))
        result=self.workflow('factorio_campaign',dict(path=self.path))['structuredContent']
        self.assertEqual(result['artifacts'][0]['definition']['cases'],['trip'])
        self.assertEqual(result['native'],'NOT RUN')
    def test_reference_pages(self):
        import mod_records as m
        with patch.object(m,'ROOT',self.root):
            f=self.root/m.FILES['rules']
            f.write_text('## 16. Continue\n'+'a'*5000+'\n## 17. Next\n')
            args=dict(document='rules',section=16)
            first=self.workflow('forgeworks_reference',args)['structuredContent']
            args.update(offset=first['next_offset'],sha256=first['sha256'])
            self.assertNotIn('Next',m.reference(args)['text'])
            f.write_text('changed')
            with self.assertRaises(ValueError): m.reference(args)
            with self.assertRaises(ValueError): m.reference(dict(document='../rules'))

    def test_dev_handoff(self):
        self.workflow('factorio_checkpoint',dict(path=self.path,objectives=['check trains']))
        a=self.call()
        file=self.root/a['handoff']['path']
        self.assertIn('check trains',file.read_text())
        self.assertIn(a['sha256'],file.read_text())
        self.assertEqual(w.digest(file.read_bytes()),a['handoff']['sha256'])
        self.assertFalse((self.src/file.name).exists())

    def test_candidate_review(self):
        (self.src/'debug-test.lua').write_text('return 1')
        a=self.call()
        artifact=dict(path=a['path'],sha256=a['sha256'])
        ledger=self.src/'RC1-ACCEPTANCE.json'
        case=dict(id='train',required=True,status='PENDING')
        ledger.write_text(json.dumps(dict(cases=[case],outstanding_required=['a','b'],candidate_sha256='0'*64)))
        args=dict(path=self.path,candidate=artifact)
        result=self.workflow('factorio_release_review',args)['structuredContent']
        self.assertEqual(result['status'],'BLOCKED')
        self.assertIn('Ledger candidate hash differs',result['blockers'])
        self.assertEqual(result['production_screen']['flagged_count'],1)
        self.assertEqual(result['acceptance']['pending'],1)
        self.assertEqual(result['acceptance']['outstanding'],2)
        ledger.write_text(json.dumps(dict(cases=[case,case])))
        self.assertTrue(self.workflow('factorio_release_review',args)['isError'])
        self.assertIn('acceptance_error',self.workflow('factorio_campaign',dict(path=self.path))['structuredContent'])
    def test_saved_native_markers(self):
        import mod_records as m
        job='Factorio-Mods/Tests/AIO-'+'a'*32
        folder=self.root/job
        folder.mkdir(parents=True)
        log=folder/'aio.log'
        log.write_text('FWL_CASE load PASS tick=25 players=1\n')
        report=dict(job=job,status='PASS',mode='base',reported_failures=[],exit_code=0,
                    mods=[dict(name='ore',sha256='b'*64)],
                    cases=dict(load=dict(status='PASS',required_tick=20,required_players=1,
                                          observations=[dict(tick=25,players=1)])))
        def save():
            report['logs']={'aio.log':self.ws.stat_file(job+'/aio.log')}
            (folder/'report.json').write_text(json.dumps(report))
        save()
        self.assertEqual(m.replay(self.ws,job,'b'*64,None)['markers'],['load'])
        for candidate,core in [('c'*64,None),('b'*64,'d'*64)]:
            with self.assertRaises(ValueError): m.replay(self.ws,job,candidate,core)
        log.write_text('FWL_CASE load FAIL tick=25 players=1\n')
        with self.assertRaisesRegex(ValueError,'identity'): m.replay(self.ws,job,'b'*64,None)
        save()
        with self.assertRaisesRegex(ValueError,'markers'): m.replay(self.ws,job,'b'*64,None)
if __name__=='__main__': unittest.main()
