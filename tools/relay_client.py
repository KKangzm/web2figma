"""VM side of the Figma local relay: drop jobs into the shared queue folder and wait for results.
usage:
  python3 relay_client.py status <relay_dir>
  python3 relay_client.py import <relay_dir> <payload.json> [target_node_id] [title]
  python3 relay_client.py script <relay_dir> <file.js | -> [title]
"""
import json, os, sys, time, uuid


def paths(base):
    return {k: os.path.join(base, k) for k in ('queue', 'running', 'results')}


def status(base, probe=4.0):
    """connected = the plugin's heartbeat timestamp advanced during the probe window (clock-skew safe)"""
    f = os.path.join(base, 'status.json')
    def read():
        try:
            return json.load(open(f, encoding='utf-8'))
        except Exception:
            return None
    a = read()
    if a is None:
        return {'connected': False, 'reason': 'no status.json yet (relay or plugin not started)'}
    time.sleep(probe)
    b = read() or a
    b['connected'] = b.get('ts') != a.get('ts')
    if not b['connected']:
        b['reason'] = 'heartbeat not advancing: relay window or Figma plugin closed'
    return b


def submit(base, job):
    p = paths(base)
    os.makedirs(p['queue'], exist_ok=True)
    job.setdefault('id', time.strftime('%Y%m%d-%H%M%S-') + uuid.uuid4().hex[:6])
    tmp = os.path.join(p['queue'], job['id'] + '.tmp')
    with open(tmp, 'w', encoding='utf-8') as fh:
        json.dump(job, fh, ensure_ascii=False)
    os.replace(tmp, os.path.join(p['queue'], job['id'] + '.json'))
    return job['id']


def wait(base, jid, timeout=300):
    res = os.path.join(paths(base)['results'], jid + '.json')
    t0 = time.time()
    while time.time() - t0 < timeout:
        if os.path.exists(res):
            time.sleep(0.3)
            try:
                return json.load(open(res, encoding='utf-8'))
            except ValueError:
                pass
        time.sleep(1)
    queued = os.path.exists(os.path.join(paths(base)['queue'], jid + '.json'))
    return {'ok': False, 'message': 'timeout (%s)' % ('still queued: plugin not polling' if queued else
            'picked up, no result yet: still running in Figma; a minimized or background Figma window makes tasks very slow')}


if __name__ == '__main__':
    cmd, base = sys.argv[1], sys.argv[2]
    if cmd == 'status':
        print(json.dumps(status(base), ensure_ascii=False))
    elif cmd == 'import':
        payload = json.load(open(sys.argv[3], encoding='utf-8'))
        job = {'type': 'import', 'payload': payload, 'title': sys.argv[5] if len(sys.argv) > 5 else payload.get('frameName')}
        if len(sys.argv) > 4 and sys.argv[4]:
            job['target'] = sys.argv[4]
        jid = submit(base, job)
        print('submitted', jid, flush=True)
        print(json.dumps(wait(base, jid), ensure_ascii=False))
    elif cmd == 'script':
        code = sys.stdin.read() if sys.argv[3] == '-' else open(sys.argv[3], encoding='utf-8').read()
        jid = submit(base, {'type': 'script', 'code': code, 'title': sys.argv[4] if len(sys.argv) > 4 else 'script'})
        print('submitted', jid, flush=True)
        print(json.dumps(wait(base, jid, timeout=120), ensure_ascii=False))
