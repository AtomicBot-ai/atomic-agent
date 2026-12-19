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
        return json.loads(bridge.dispatch('tools/call',dict(name='factorio_mod_'+mode,arguments=args))['content'][0]['text'])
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
if __name__=='__main__': unittest.main()
