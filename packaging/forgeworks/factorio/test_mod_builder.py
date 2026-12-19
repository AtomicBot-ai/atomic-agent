import json, tempfile, unittest, zipfile
from pathlib import Path
from unittest.mock import patch
import bridge, workspace as w

class Build(unittest.TestCase):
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
    def call(self,mode='build',**kwargs):
        args={'path':self.path,**kwargs}
        return self.dispatch(args,mode)
    def test_package(self):
        (self.src/'.env').write_text('omit')
        (self.src/'old.zip').write_bytes(b'omit')
        a,b=self.call(),self.call()
        self.assertNotEqual(a['path'],b['path'])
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
if __name__=='__main__': unittest.main()
