"""Bounded local reference retrieval and project-specific DEV handoffs."""
import io, json, os, re, stat
from pathlib import Path
import factorio_test as ft
import workspace as w

FILES={
    'rules':'UPDATED-FORGEWORKS-PROJECT-RULES.md',
    'continuation':'FORGEWORKS-CONTINUATION-TEMPLATE.md',
    'testing':'FORGEWORKS-TEST-KIT-TEMPLATE.md',
    'portal':'FORGEWORKS-MOD-PORTAL-TEMPLATE.md',
}
ROOT=Path(__file__).resolve().parent/'references'
PAGE=4800


def reference(a):
    name=a['document']
    section=a.get('section')
    offset=a.get('offset',0)
    if not isinstance(name,str) or name not in FILES or not w.integer(offset,0,524288):
        raise ValueError('Expected a known document and character offset')
    if section is not None and (name!='rules' or not w.integer(section,0,17)):
        raise ValueError('Only rules have numbered sections 0 to 17')
    with os.fdopen(os.open(ROOT/FILES[name],os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK),'rb') as f:
        if not stat.S_ISREG(os.fstat(f.fileno()).st_mode): raise ValueError('Expected a regular reference')
        data=f.read(524289)
    if len(data)>524288: raise ValueError('Reference exceeds 512 KiB')
    digest=w.digest(data)
    if a.get('sha256',digest)!=digest: raise ValueError('Reference changed. Restart at offset zero.')
    text=data.decode('utf8')
    if section is not None:
        match=re.search(r'^## '+str(section)+r'\. .*?(?=^## \d+\. |\Z)',text,re.M|re.S)
        if not match: raise ValueError('Rule section unavailable')
        text=match[0]
    if offset>len(text): raise ValueError('Offset exceeds section')
    return dict(document=name,section=section,sha256=digest,offset=offset,
                next_offset=offset+PAGE if offset+PAGE<len(text) else None,text=text[offset:offset+PAGE])


def read(ws,path,limit=512*1024):
    parts=w.parts(path)
    with ws.anchor() as (root,mid),ws.directory(root,mid,parts[:-1]) as d:
        with os.fdopen(ws.file_fd(d,mid,parts[-1]),'rb') as f:
            raw=f.read(limit+1)
    if len(raw)>limit: raise ValueError('Record exceeds size limit')
    return raw


def record(ws,path):
    raw=read(ws,path)
    value=json.loads(raw,object_pairs_hook=ft.unique_metadata)
    if not isinstance(value,dict): raise ValueError('Invalid project record')
    return value,w.digest(raw)


def ledger(ws,path):
    filename=path+'/RC1-ACCEPTANCE.json'
    data,digest=record(ws,filename)
    cases=data.get('cases')
    if not isinstance(cases,list) or len(cases)>2048: raise ValueError('Missing or oversized acceptance list')
    ids=set()
    required=[]
    pending=[]
    for case in cases:
        if (not isinstance(case,dict) or not isinstance(case.get('id'),str) or
            not case['id'].strip() or len(case['id'])>160 or case['id'] in ids or
            type(case.get('required')) is not bool):
            raise ValueError('Ambiguous acceptance ID or requirement')
        ids.add(case['id'])
        if case['required']:
            required.append(case['id'])
            if case.get('status')!='PASS': pending.append(case['id'])
    def count(key):
        values=data.get(key,[])
        if not isinstance(values,list): raise ValueError('Invalid '+key)
        return len(values)
    return dict(path=filename,sha256=digest,required=len(required),pending=len(pending),
                pending_ids=pending[:32],outstanding=count('outstanding_required'),
                blockers=count('release_blockers'),candidate_sha256=data.get('candidate_sha256'),
                core_sha256=data.get('core_sha256'),phase=data.get('phase'),ready=data.get('ready') is True)


def context(ws,path):
    result={}
    try:
        result['acceptance']=ledger(ws,path)
    except FileNotFoundError: pass
    except (ValueError,OSError,RecursionError):
        result['acceptance_error']='Acceptance ledger unreadable or invalid'
    try:
        raw=read(ws,path+'/FORGEWORKS-PROJECT-STATE.md')
        result['specification']=dict(path=path+'/FORGEWORKS-PROJECT-STATE.md',sha256=w.digest(raw),
                                     excerpt=raw.decode('utf8')[:1600])
    except FileNotFoundError: pass
    except (ValueError,OSError):
        result['specification_error']='Project state unavailable'
    if (ROOT/FILES['rules']).is_file():
        try:
            rules=reference(dict(document='rules',section=16))
            result['continuation']=dict(sha256=rules['sha256'],excerpt=rules['text'][:1100],
                                        resume_offset=min(1100,len(rules['text'])))
        except (ValueError,OSError):
            result['reference_error']='Check the installed rules'
    return result


def audit(paths):
    flagged=[]
    for file in sorted(paths):
        if re.search(r'(^|/)(?:__devart__|tests?|fixtures?|testdata|__tests__|qa|debug|aio)(?:/|$)|(^|/)(?:test_|qa-|debug-|aio-).*\.lua$',file,re.I):
            flagged.append(file)
    return dict(flagged_count=len(flagged),flagged=flagged[:20],
                scope='Path screen only. Review runtime registrations, commands, artwork rights and native evidence separately.')


def handoff(ws,result,base,paths):
    source=result['source']
    project='/'.join(base[:-2]) if len(base)>=4 and base[-2]=='modsrc' else source
    context_data=context(ws,project)
    acceptance=context_data.get('acceptance',{})
    from mod_campaign import checkpoint_path
    objectives=[]
    try:
        state,_=record(ws,checkpoint_path(project))
        if state.get('project')==project and isinstance(state.get('objectives'),list):
            objectives=[str(x)[:400] for x in state['objectives'][:12]]
    except (FileNotFoundError,ValueError,RecursionError): pass
    host=result.get('host_lua',{})
    core=host.get('core_zip') or {}
    screen=audit(paths)
    lines=['# '+result['mod']+' — DEV','', '## Source',source,result['path'],
           'SHA-256 '+result['sha256'],'Paired Core SHA-256 '+str(core.get('sha256','unconfirmed')),
           '', '## Evidence at build time','Archive CRC '+result['crc'],
           f"Lua syntax {result['syntax_passed']}/{result['lua_files']} ({result['compiler']})",
           'Host Lua '+(str(host.get('passed'))+'/'+str(host.get('total')) if host.get('ok') else 'NOT RUN'),
           'Native NOT RUN at build time. Check later receipts separately.',
           'Production path findings '+str(screen['flagged_count']),
           '', '## Acceptance']
    if acceptance:
        lines.extend(['Ledger SHA-256 '+acceptance['sha256'],
                      'Ledger candidate '+('MATCH' if acceptance.get('candidate_sha256')==result['sha256'] else 'MISMATCH OR MISSING'),
                      f"Required pending {acceptance['pending']}/{acceptance['required']}",
                      'Outstanding items '+str(acceptance['outstanding']),
                      'Release blockers '+str(acceptance['blockers'])])
    else: lines.append('No readable acceptance ledger. Release unverified.')
    lines+=['','## Continue']+['- '+x.replace('\n',' ') for x in objectives]
    lines+=['','cont '+result['mod'],'','DEV only. This record does not approve publication.']
    raw=('\n'.join(lines)+'\n').encode()
    target=result['path'].rsplit('/',1)[0]+'/FORGEWORKS-PROJECT-STATE.md'
    try:
        if ws.stat_file(target)['sha256']!=w.digest(raw):
            target=target[:-3]+'-'+w.digest(raw)[:16]+'.md'
        if ws.stat_file(target)['sha256']!=w.digest(raw): raise ValueError('Handoff conflict')
    except FileNotFoundError:
        ws.commit(target,io.BytesIO(raw),len(raw),w.digest(raw))
    return dict(path=target,sha256=w.digest(raw),project=project,production_screen=screen,
                ledger_match=acceptance.get('candidate_sha256')==result['sha256'],stage='DEV')


def review(ws,a):
    """Review one exact archive. Never infer a release from a ledger PASS count."""
    project=a['path']
    artifact=a['candidate']
    if not isinstance(artifact,dict) or set(artifact)!={'path','sha256'} or not w.sha_ok(artifact['sha256']):
        raise ValueError('Pin a candidate ZIP by path and SHA-256')
    parts=w.parts(artifact['path'])
    if parts[0]!='Factorio-Mods': raise ValueError('Outside Factorio workspace')
    from mod_campaign import metadata
    with ws.anchor() as (root,mid),ws.directory(root,mid,parts[:-1]) as d:
        with os.fdopen(ws.file_fd(d,mid,parts[-1]),'rb') as f:
            identity=metadata(f,parts[-1],artifact['sha256'])
            with ft.native_archive(Path('/proc/self/fd')/str(f.fileno())) as (_,entries):
                screen=audit([e.filename.split('/',1)[-1] for e in entries if not e.is_dir()])
    summary=ledger(ws,project)
    blockers=[]
    if summary['candidate_sha256']!=artifact['sha256']: blockers.append('Ledger candidate hash differs')
    if not summary['required']: blockers.append('No required cases declared')
    if summary['pending']: blockers.append('Required cases pending')
    if summary['outstanding'] or summary['blockers']: blockers.append('Open scope or release blockers')
    if not summary['ready']: blockers.append('Ledger not ready')
    if screen['flagged_count']: blockers.append('Development paths present')
    jobs=a.get('jobs',[])
    if not isinstance(jobs,list) or len(jobs)>8 or not all(isinstance(j,str) for j in jobs) or len(set(jobs))!=len(jobs):
        raise ValueError('Expected up to eight distinct AIO job directories')
    evidence=[]
    for job in jobs:
        try:
            evidence.append(replay(ws,job,artifact['sha256'],summary['core_sha256']))
        except (ValueError,OSError,RecursionError) as exc:
            blockers.append('Receipt '+job[:100]+' rejected '+str(exc)[:150])
    return dict(saved_evidence=evidence,candidate=artifact,mod=identity['name'],acceptance=summary,production_screen=screen,
                blockers=blockers,status='BLOCKED' if blockers else 'EVIDENCE REVIEW REQUIRED',
                scope='Read-only screening. No native rerun or release authorization.')


def replay(ws,job,candidate,core):
    """Recheck saved markers, without trusting a receipt as an approval."""
    import factorio_aio as aio
    import tempfile
    if not isinstance(job,str) or not re.fullmatch(r'Factorio-Mods/Tests/AIO-[0-9a-f]{32}',job):
        raise ValueError('Expected an isolated AIO job directory')
    report,digest=record(ws,job+'/report.json')
    if (report.get('job')!=job or report.get('status')!='PASS' or report.get('reported_failures')!=[]
        or not w.integer(report.get('exit_code'),0,0) or report.get('mode') not in ('base','space-age')):
        raise ValueError('Missing or failed native result')
    mods=report.get('mods')
    if not isinstance(mods,list) or not all(isinstance(m,dict) and w.sha_ok(m.get('sha256')) for m in mods):
        raise ValueError('Invalid receipt mod list')
    if candidate not in [m['sha256'] for m in mods]:
        raise ValueError('Receipt covers another candidate')
    if core is not None and [m['sha256'] for m in mods if m.get('name')=='forgeworks-core']!=[core]:
        raise ValueError('Receipt Core mismatch')
    rows=report.get('cases')
    if not isinstance(rows,dict) or not all(isinstance(v,dict) for v in rows.values()):
        raise ValueError('Missing assertions')
    cases=[dict(id=k,min_tick=v.get('required_tick'),min_players=v.get('required_players')) for k,v in rows.items()]
    aio.cases_ok(cases)
    logs=report.get('logs')
    item=logs.get('aio.log') if isinstance(logs,dict) else None
    path=job+'/aio.log'
    raw=read(ws,path,8*1024*1024)
    if not isinstance(item,dict) or item.get('path')!=path or item.get('sha256')!=w.digest(raw):
        raise ValueError('AIO log identity mismatch')
    with tempfile.TemporaryDirectory() as directory:
        log=Path(directory)/'aio.log'
        log.write_bytes(raw)
        replayed,errors=aio.assertions(log,cases)
    if errors or replayed!=rows or any(v['status']!='PASS' for v in replayed.values()):
        raise ValueError('AIO markers do not support the reported passes')
    return dict(job=job,report_sha256=digest,log_sha256=item['sha256'],mode=report['mode'],
                markers=list(rows),scope='Saved marker consistency only. Verify thresholds and scenario against the specification.')
