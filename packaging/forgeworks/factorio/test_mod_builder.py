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
        for args in [{'mod_dir':self.path},{'modPath':str(self.src)},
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
if __name__=='__main__': unittest.main()
