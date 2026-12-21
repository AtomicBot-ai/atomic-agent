"""Exercise the installer verification path using an actual staged MCP catalog."""
import copy, io, json, sys, unittest
from email.message import Message
from pathlib import Path
from unittest.mock import patch
import verify

@unittest.skipUnless(len(sys.argv)==3 and sys.argv[1].endswith("catalog.json"),"Supply staged catalog.json and tools.json")
class Verification(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.response=json.loads(Path(sys.argv[1]).read_text())
        cls.catalog={t['name']:t for t in cls.response['result']['tools']}

    def test_old_regression_description(self):
        tools=copy.deepcopy(self.catalog)
        tools["factorio_regression"]["description"]="old"
        with self.assertRaisesRegex(ValueError,"paginated sibling rerouting"):
            verify.validate_catalog(tools,[])

    def test_missing_capability(self):
        for field in ('write-only locals','lua_warnings','redundant Lua guards'):
            tools=copy.deepcopy(self.catalog)
            edit=tools['factorio_edit']
            edit[field]=True
            edit['description']=edit['description'].replace(field,'')
            with self.assertRaisesRegex(ValueError,field):
                verify.validate_catalog(tools,[])

    def test_missing_fields(self):
        tools=copy.deepcopy(self.catalog)
        del tools['factorio_edit']['inputSchema']['properties']['edits']
        with self.assertRaisesRegex(ValueError,'fields: edits'):
            verify.validate_catalog(tools,[])

    def test_missing_nil(self):
        tools=copy.deepcopy(self.catalog)
        fields=tools['factorio_regression']['inputSchema']['properties']['cases']['items']['properties']
        fields['expected']['type'].remove('null')
        with self.assertRaisesRegex(ValueError,'Lua nil'):
            verify.validate_catalog(tools,[])

    def test_http(self):
        for sse in (False,True):
            def reply(request,timeout):
                call=json.loads(request.data)
                if call['method']=='initialize':
                    data={'result':{'protocolVersion':'2025-03-26'},'id':1}
                else:
                    self.assertEqual(request.get_header('Mcp-session-id'),'fixture')
                    data=self.response if call['method']=='tools/list' else {}
                body=json.dumps(data).encode()
                r=io.BytesIO(b'data: '+body+b'\n\n' if sse else body)
                r.headers=Message()
                r.headers['Mcp-Session-Id']='fixture'
                r.headers['Content-Type']='text/event-stream' if sse else 'application/json'
                return r
            with patch.object(verify.urllib.request,'build_opener') as opener, patch.object(sys,'argv',['verify',sys.argv[2]]):
                opener.return_value.open.side_effect=reply
                verify.verify()
                self.assertEqual(opener.return_value.open.call_count,3)

if __name__=='__main__': unittest.main(argv=[sys.argv[0]])
