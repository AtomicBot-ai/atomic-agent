"""Check the existing desktop endpoint without invoking any MCP tools."""
import json, sys, time, urllib.request
from pathlib import Path
url='http://127.0.0.1:8001/mcp'
class LocalOnly(urllib.request.HTTPRedirectHandler):
    def redirect_request(self,*args):
        return None
def connect():
    client=urllib.request.build_opener(urllib.request.ProxyHandler({}),LocalOnly())
    headers={'Content-Type':'application/json','Accept':'application/json, text/event-stream'}
    def send(method,params,i=None):
        body=dict(jsonrpc='2.0',method=method,params=params)
        if i: body['id']=i
        with client.open(urllib.request.Request(url,json.dumps(body).encode(),headers),timeout=180 if method=="tools/call" else 4) as r:
            if r.headers.get('Mcp-Session-Id'):
                headers['Mcp-Session-Id']=r.headers['Mcp-Session-Id']
            if not i: return
            if r.headers.get_content_type()=='text/event-stream':
                for line in r:
                    if line.startswith(b'data:'):
                        data=json.loads(line[5:])
                        if data.get('id')==i: return unpack(data,i)
                raise ValueError('Missing response')
            return unpack(json.load(r),i)
    init=send('initialize',dict(protocolVersion='2025-03-26',clientInfo=dict(name='forgeworks-check',version='1'),capabilities={}),1)
    headers['MCP-Protocol-Version']=init['protocolVersion']
    send('notifications/initialized',{})
    catalog={x['name']:x for x in send('tools/list',{},2)['tools']}
    return send,catalog

def unpack(data,i):
    if data.get('id')!=i: raise ValueError('MCP response ID mismatch')
    if 'error' in data: raise ValueError(str(data['error'])[:500])
    return data['result']

def verify():
    _,catalog=connect()
    validate_catalog(catalog,json.loads(Path(sys.argv[1]).read_text()))

def validate_catalog(catalog,baseline):
    names=set(catalog)
    required=set(baseline)|{'factorio_mod_build','factorio_mod_check','factorio_edit','factorio_find','factorio_dependencies','factorio_extract_mod','factorio_lua_tests','factorio_aio_inspect','factorio_native_prepare','factorio_campaign','factorio_checkpoint','factorio_regression','forgeworks_reference','factorio_release_review','factorio_fixture','workspace_source'}
    if required-names: raise ValueError('Missing tools: '+str(sorted(required-names)))
    for name in ('factorio_mod_check','factorio_mod_build'):
        tool=catalog[name]
        if tool['inputSchema'].get('required')!=['path'] or '{"path":"Factorio-Mods/' not in tool['description']:
            raise ValueError('Stale Factorio tool contract on port 8001')
    if 'All modsrc kits' not in catalog['factorio_mod_build']['description']:
        raise ValueError('Active bridge lacks cross-project candidate checks')
    if 'pinned Core' not in catalog['factorio_mod_build']['description']:
        raise ValueError('Recovery Lua checks missing from active bridge')
    if catalog['factorio_lua_tests']['inputSchema']['required']!=['path']:
        raise ValueError('Stale Lua recovery contract')
    if 'Discovers project fixtures' not in catalog['factorio_lua_tests']['description']:
        raise ValueError('Missing project fixture support on port 8001')
    if 'unreferenced local functions' not in catalog['factorio_mod_build']['description']:
        raise ValueError('Missing Lua helper checks on port 8001')
    if 'plan' not in catalog['factorio_aio_inspect']['inputSchema']['properties']:
        raise ValueError('AIO plan inspection unavailable')
    if "project" not in catalog["factorio_aio_inspect"]["inputSchema"]["properties"]: raise ValueError("Missing project AIO discovery")
    if 'paginated sibling rerouting' not in catalog['factorio_regression']['description']: raise ValueError('Missing paginated sibling rerouting on port 8001')
    case=catalog['factorio_regression']['inputSchema']['properties']['cases']['items']['properties']
    for item in (case['args']['items'],case['expected']):
        if not {'null','object','array'}.issubset(item.get('type',[])):
            raise ValueError('Stale regression schema. Lua nil support missing.')
    edit=catalog['factorio_edit']
    fields=edit['inputSchema'].get('properties',{})
    required_fields={'oldString','newString','old_string','new_string','find','replace','edits'}
    missing=sorted(required_fields-set(fields))
    if missing:
        raise ValueError('Missing factorio_edit fields: '+', '.join(missing))
    description=edit.get('description','')
    for feature in ('write-only locals','lua_warnings','redundant Lua guards'):
        if feature not in description:
            raise ValueError('Missing factorio_edit feature in description: '+feature)
    if 'Forgeworks Guard 9 TEST.' not in catalog['factorio_mod_build']['description']:
        raise ValueError('Older overlay active on port 8001. Expected Forgeworks Guard 9 TEST.')
    print('Forgeworks Guard 9 TEST active on the checked catalog. Factorio target 2.1.')
    print('Verified local MCP tools:',len(names))
if __name__=='__main__':
    if len(sys.argv)==3 and sys.argv[2]=='--staged':
        tools=json.load(sys.stdin)['result']['tools']
        validate_catalog({t['name']:t for t in tools},json.loads(Path(sys.argv[1]).read_text()))
        sys.exit(0)
    for attempt in range(6):
        try:
            verify()
            break
        except (OSError,ValueError,KeyError):
            if attempt==5: raise
            time.sleep(1)
