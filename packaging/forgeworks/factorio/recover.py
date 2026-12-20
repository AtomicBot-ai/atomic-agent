"""Owner-invoked DEV recovery through the existing local MCP endpoint."""
import hashlib, json, os, re, sys, zipfile
from pathlib import Path
import verify

def digest(stream):
    return hashlib.file_digest(stream,'sha256').hexdigest()

def validate_zip(root,result):
    path=result['path']
    if not re.fullmatch(r'Factorio-Mods/Builds/[a-f0-9]{20}/[A-Za-z0-9_. -]+_[0-9]+\.[0-9]+\.[0-9]+\.zip',path):
        raise ValueError('Unexpected output location')
    file=root/path
    if file.resolve()!=file or str(file)!=result['absolute_path'] or file.stem!=result['mod']:
        raise ValueError('Output identity mismatch')
    with file.open('rb') as stream:
        if digest(stream)!=result['sha256']: raise ValueError('Candidate digest mismatch')
        with zipfile.ZipFile(stream) as z:
            names=z.namelist()
            if (len(names)!=result['files'] or len(set(names))!=len(names) or
                any(not n.startswith(file.stem+'/') or '..' in n.split('/') or '\\' in n for n in names)
                or sum(x.file_size for x in z.infolist())>1024**3 or z.testzip()):
                raise ValueError('Archive structure or CRC mismatch')
            meta=json.loads(z.read(file.stem+'/info.json'))
            if meta['name']+'_'+meta['version']!=file.stem: raise ValueError('Metadata mismatch')
    return file

def recover(send,path,root):
    if not path.startswith('Factorio-Mods/') or any(x in ('','.','..') for x in path.split('/')):
        raise ValueError('Use the workspace-relative mod directory')
    for i,name in enumerate(('factorio_mod_check','factorio_mod_build'),3):
        response=send('tools/call',dict(name=name,arguments=dict(path=path)),i)
        data=response.get('structuredContent') or {}
        if response.get('isError') or data.get('ok') is not True or data.get('source')!=path:
            raise ValueError(name+' failed '+json.dumps(response,ensure_ascii=True)[:1800])
        if data.get('crc')!='PASS' or not isinstance(data.get('lua_files'),int) or data.get('syntax_passed')!=data['lua_files']:
            raise ValueError(name+' missing verified static results')
    host=data.get('host_lua')
    if host is not None or ('/modsrc/' in path and data['mod'].startswith('forgeworks-orbital-industry_')):
        if not host or host.get('ok') is not True or host.get('candidate_sha256')!=data['sha256'] or not host.get('total') or host['total']!=host.get('passed'):
            raise ValueError('Missing or failed candidate host tests')
    file=validate_zip(root,data)
    evidence=dict(source=path,zip=str(file),sha256=data['sha256'],files=data['files'],syntax=data['syntax_passed'],
                  host_cases=host['passed'] if host else 'NOT RUN',native='NOT RUN',stage='DEV',
                  handoff=data.get('handoff',data.get('handoff_error')))
    return evidence

def main():
    send,catalog=verify.connect()
    verify.validate_catalog(catalog,[])
    if len(sys.argv)==1: return
    if len(sys.argv)!=2: raise ValueError('Supply one relative mod folder')
    root=Path('/mnt/other/ChatGPT-Workspace')
    report=recover(send,sys.argv[1],root)
    print(json.dumps(report,indent=2))
    receipt=Path.home()/'Downloads'/('Forgeworks-DEV-'+Path(report['zip']).parent.name+'.json')
    receipt.parent.mkdir(exist_ok=True)
    with receipt.open('x') as out: json.dump(report,out,indent=2)
    print('Saved receipt',receipt)

if __name__=='__main__':
    try: main()
    except (OSError,ValueError,TypeError,KeyError,zipfile.BadZipFile) as exc:
        sys.exit('BLOCKED '+str(exc))
