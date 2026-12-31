"""Measure the same appearance bundle in two fresh, serial, owned 1 GiB Jobs."""
from contextlib import ExitStack
from datetime import datetime, timezone
from pathlib import Path
from queue import Empty, Queue
from runpy import run_path
from threading import Thread
from time import monotonic, sleep
import hashlib
import json
import sys

PROJECT = Path(__file__).resolve().parents[2]
STAGE = Path('E:/DevHub-WebView2-contrast-20261127-r1')
RUN = STAGE / 'paired-run-r3'
RESEARCH = PROJECT.parent / '.trellis/tasks/08-30-devhub-handtest-visual-capability-rework/research'
OLD = Path('C:/Users/HP/.codex/task-artifacts/devhub-r17-package-20261019-r1')
INITIAL = dict(palette='constructivism', density='compact', radiusFamily='sharp', motionLevel='balanced')
MIB = 2**20


def create_json(path, row):
    with path.open('x', encoding='utf-8', newline='\n') as stream:
        json.dump(row, stream, indent=2)
        stream.write('\n')


def pin(path, root):
    with path.open('rb') as stream:
        return dict(relative=path.relative_to(root).as_posix(), bytes=path.stat().st_size,
                    sha256=hashlib.file_digest(stream, 'sha256').hexdigest())


def resource(gate):
    sample = gate['audited_definitions'](gate['PROVIDER'], gate['PROVIDER_SHA'],
        ['require', 'checked_bytes', 'make_sample', 'read_once'])['read_once']()
    return dict(availableMiB=sample['availablePages']//256,
                commitMiB=(sample['commitLimitPages']-sample['committedPages'])//256)


def environment(local):
    win = Path('C:/Windows')
    sys32 = win / 'System32'
    return {'SystemRoot': str(win), 'WINDIR': str(win), 'SystemDrive': 'C:', 'ComSpec': str(sys32 / 'cmd.exe'),
            'PATH': str(sys32)+';'+str(win), 'USERPROFILE': str(local), 'APPDATA': str(local/'roaming'),
            'LOCALAPPDATA': str(local/'local'), 'TEMP': str(local/'temp'), 'TMP': str(local/'temp')}


def perform(spec, phase, gate, cap, job_types, census):
    engine, local, binary, prefix = spec
    current = resource(gate)
    if current['availableMiB'] < 256 or current['commitMiB'] < 1536:
        return {'admitted': False, 'engine': engine, 'phase': phase, 'resource': current, 'starts': 0}
    begin = monotonic()
    job = cap['create_policy_job'](job_types, notification_deadline=begin+64)
    stdout, stderr, messages = [], [], Queue()
    threads, idle, result, contained = [], None, None, None
    samples, failure, process = [], None, None

    def drain(stream, rows, relay):
        try:
            for line in iter(lambda: stream.readline(4096), b''):
                if len(rows) >= 48:
                    continue
                rows.append(line)
                if relay:
                    messages.put(line)
        finally:
            stream.close()

    try:
        process = job.spawn([str(binary), *prefix, phase], local, environment(local))
        process.stdin.close()
        for stream, rows, relay in [(process.stdout, stdout, True), (process.stderr, stderr, False)]:
            worker = Thread(target=drain, args=(stream, rows, relay), daemon=True)
            threads.append(worker)
            worker.start()
        while monotonic() < begin+54 and (process.poll() is None or not messages.empty()):
            try:
                line = messages.get(timeout=.12)
            except Empty:
                line = b''
            if line.strip():
                row = json.loads(line)
                if row == {'event': 'idle-start'}:
                    assert idle is None and phase == 'first'
                    idle = monotonic()
                else:
                    assert result is None and row['engine'] == engine and row['result']['phase'] == phase
                    result = row
                    pids = {item['pid'] for item in row['processes']}
                    assert pids and all(type(pid) is int and pid > 0 for pid in pids)
                    contained = pids <= set(job.members())
            if idle is not None and len(samples) < 2 and monotonic() >= idle+(4,8)[len(samples)]:
                samples.append(census(job, -1, process.pid, idle, lambda _: 'unexpected-provider'))
    except Exception as error:
        failure = dict(type=type(error).__name__, message=str(error)[:260])
    finally:
        try:
            if job.process:
                now = monotonic()
                job.settle(now+3,now+9)
                process = job.process
                for thread in threads:
                    thread.join(2)
                for stream in (process.stdin, process.stdout, process.stderr):
                    if stream is not None and not stream.closed:
                        stream.close()
                process.verify()
                process._handle.Close()
        finally:
            job.close()
    label = f'{engine}-{phase}'
    for name, values in [('stdout', stdout), ('stderr', stderr)]:
        with (RUN / (label+'.'+name+'.log')).open('xb') as stream:
            stream.write(b''.join(values))
    notifications = job.notifications.snapshot()
    state = json.loads((local/'appearance.json').read_bytes())
    view = result['result'] if result else {}
    last = view['changes'][-1] if view.get('changes') else view.get('initial', {})
    durable = set(state) == set(INITIAL) and all(state[key] == last.get(key) for key in INITIAL)
    good_samples = [sum(row['privateCommitBytes'] for row in sample['rows']) for sample in samples
                    if sample['listed'] == sample['observed'] > 0]
    accepted = bool(process and process.returncode == 0 and view.get('ok') is True and contained and durable
                    and not failure and job.proof['emptyJobProved'] and job.proof['jobHandleClosed']
                    and not job.proof['forcedJobTermination'] and notifications['quotaEventCount'] == 0
                    and (phase == 'reopen' or len(good_samples) == 2))
    return dict(admitted=True, accepted=accepted, engine=engine, phase=phase, resource=current, starts=int(bool(process)),
                job=job.proof, quotaEvents=notifications['quotaEventCount'], exit=process.returncode if process else None,
                webRuntimePidsInJob=contained, observed=result, durable=durable, savedState=state,
                idleSamples=samples, idlePrivateCommitBytes=good_samples, failure=failure)


def main():
    assert __debug__ and sys.flags.isolated and sys.flags.dont_write_bytecode
    if sys.argv[1:] != ['--match-electron-100-once']:
        return 2
    assert not RUN.exists()
    gate = run_path(str(RESEARCH/'phase36-existing-install-update-20261018-r1/native_gates.py'))
    current = resource(gate)
    if current['availableMiB'] < 256 or current['commitMiB'] < 1536:
        print(json.dumps(dict(admitted=False, resource=current, starts=0)))
        return 75
    cap = run_path(str(OLD/'gui-r43-g29-source-r1/source-r11/final-r2/focused_job_cap.py'))
    job_types = run_path(str(OLD/'gui-r43-g29-source-r1/source-r12/final-r3/owned_job.py'))['native_types']
    census = run_path(str(OLD/'r49-thin-owned-app-r1/owned_family.py'))['census']
    lease = run_path(str(RESEARCH/'phase36-low-memory-validation-20261014/leased-runtime.py'))['RuntimeLease']
    electron = (PROJECT/'node_modules/electron/dist/electron.exe').resolve(strict=True)
    sources = [STAGE/'scenario-r2.js']
    for folder in ('renderer-r1', 'electron-host-r3'):
        sources.extend(p for p in (STAGE/folder).rglob('*') if p.is_file())
    assert len(sources) == 55
    prior = STAGE/'paired-run-r2'
    retained = [json.loads((prior/f'webview2-{phase}.json').read_bytes()) for phase in ('first','reopen')]
    assert all(row['accepted'] and row['observed']['result']['viewport'] == {'width':1000,'height':760,'scale':1}
               for row in retained)
    spec = ('electron', RUN/'electron', electron, [str(STAGE/'electron-host-r3/electron-host.cjs')])
    results = {'webview2': retained}
    with ExitStack() as stack:
        stack.enter_context(lease(STAGE, [pin(p, STAGE) for p in sources]))
        stack.enter_context(lease(electron.parent, [pin(electron, electron.parent)]))
        RUN.mkdir()
        engine, local = spec[:2]
        local.mkdir()
        for folder in ('local', 'roaming', 'temp'):
            (local/folder).mkdir()
        create_json(local/'appearance.json', INITIAL)
        first = perform(spec, 'first', gate, cap, job_types, census)
        create_json(RUN/(engine+'-first.json'), first)
        results[engine] = [first]
        if first.get('accepted'):
            reopen = perform(spec, 'reopen', gate, cap, job_types, census)
            create_json(RUN/(engine+'-reopen.json'), reopen)
            results[engine].append(reopen)
    left, right = (results[key] for key in ('electron', 'webview2'))
    complete = all(len(arm) == 2 and all(row.get('accepted') for row in arm) for arm in (left, right))
    comparable = complete and all(a['observed']['result'][field] == b['observed']['result'][field]
                                  for a,b in zip(left, right) for field in ('viewport','initial','changes'))
    summary = dict(recordedAt=datetime.now(timezone.utc).isoformat(), accepted=complete, comparable=comparable,
        nativeEvidenceDirectory=str(prior), matchedFields=['viewport','initial','changes'],
        results={engine: [dict(phase=row['phase'], passed=row.get('accepted',False), peakBytes=row.get('job',{}).get('peakJobCommitBytes'),
                               idleBytes=row.get('idlePrivateCommitBytes'), contained=row.get('webRuntimePidsInJob'))
                          for row in phases] for engine,phases in results.items()})
    create_json(RUN/'ComparisonR3.json',summary)
    print(json.dumps(summary))
    return 0 if comparable else 1


if __name__ == '__main__':
    raise SystemExit(main())
