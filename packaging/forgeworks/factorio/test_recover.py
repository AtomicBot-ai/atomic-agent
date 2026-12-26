import hashlib, json, tempfile, unittest, zipfile
from pathlib import Path
import recover

class Recovery(unittest.TestCase):
    def setUp(self):
        tmp=tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root=Path(tmp.name)
        self.path='Factorio-Mods/Tests/demo/modsrc/example_1.2.3'
        self.file=self.root/'Factorio-Mods/Builds'/('c'*20)/'example_1.2.3.zip'
        self.file.parent.mkdir(parents=True)
        with zipfile.ZipFile(self.file,'w') as z:
            z.writestr('example_1.2.3/info.json',json.dumps(dict(name='example',version='1.2.3')))
        sha=hashlib.sha256(self.file.read_bytes()).hexdigest()
        self.result=dict(ok=True,source=self.path,files=1,crc='PASS',lua_files=0,syntax_passed=0,
                         path=str(self.file.relative_to(self.root)),absolute_path=str(self.file),
                         mod=self.file.stem,sha256=sha,host_lua=dict(candidate_sha256=sha,ok=True,passed=51,total=51))
        self.calls=[]
    def send(self,method,params,i):
        self.assertEqual(method,'tools/call')
        self.assertEqual(params['arguments'],dict(path=self.path))
        self.calls.append(params['name'])
        return dict(structuredContent=self.result)
    def test_exact_candidate(self):
        report=recover.recover(self.send,self.path,self.root)
        self.assertEqual(self.calls,['factorio_mod_check','factorio_mod_build'])
        self.assertEqual(report['host_cases'],51)
        self.assertEqual(report['native'],'NOT RUN')
    def test_static_failure(self):
        self.result['ok']=False
        with self.assertRaises(ValueError): recover.recover(self.send,self.path,self.root)
        self.assertEqual(self.calls,['factorio_mod_check'])
    def test_stale_host(self):
        self.result['host_lua']['candidate_sha256']='a'*64
        with self.assertRaises(ValueError): recover.recover(self.send,self.path,self.root)
    def test_changed_archive(self):
        self.file.write_bytes(b'changed')
        with self.assertRaises(ValueError): recover.recover(self.send,self.path,self.root)
    def test_bad_path(self):
        with self.assertRaises(ValueError): recover.recover(self.send,'Factorio-Mods/../tmp',self.root)
        self.assertFalse(self.calls)
if __name__=='__main__': unittest.main()
