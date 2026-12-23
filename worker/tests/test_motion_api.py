import json
import threading
import time

import pytest
from fastapi.testclient import TestClient

import app.main as main
from app.motion_jobs import MotionJobs

client = TestClient(main.app)
SHARE = 'motion-test-123'


class Bucket:
    def __init__(self):
        self.files = {f'{SHARE}/meta.json': b'{"assets":{"clean":"clip.mp4"}}', f'{SHARE}/clip.mp4': b'video'}
    def download(self, name):
        return self.files[name]
    def upload(self, name, data, options):
        self.files[name] = data


@pytest.fixture
def bucket(monkeypatch):
    bucket = Bucket()
    monkeypatch.setattr(main, '_share_storage', lambda: bucket)
    monkeypatch.setattr(main, 'MOTION_JOBS', MotionJobs())
    monkeypatch.setenv('RIDERLENS_CLIENT_KEY', 'mobile-secret-not-in-browser')
    monkeypatch.setenv('RIDERLENS_RATE_LIMIT_MAX', '1000')
    main.RATE_BUCKETS.clear()
    return bucket


def wait_for_status(jobs, share, expected):
    deadline = time.monotonic() + 3
    while time.monotonic() < deadline:
        status = jobs.status(share)
        if status and status['status'] == expected:
            return status
        time.sleep(.01)
    pytest.fail(f'Job did not reach {expected}: {jobs.status(share)}')


def test_on_demand_legacy_share_processing_and_persistent_cache(bucket, monkeypatch):
    calls = []
    def analyze(path, factory, source, progress):
        calls.append(source)
        progress(70)
        return {'schemaVersion': 1, 'frames': [], 'sourceKind': source}
    monkeypatch.setattr(main, 'analyze_motion', analyze)
    endpoint = f'/s/{SHARE}/technical'
    assert client.get(endpoint).json() == {'status': 'available'}
    assert not calls  # Reads must never launch work.
    assert client.post(endpoint).status_code == 202
    wait_for_status(main.MOTION_JOBS, SHARE, 'ready')
    assert calls == ['shared_video_may_contain_overlay']
    assert client.get(endpoint).json()['status'] == 'ready'
    assert client.post(endpoint).status_code == 200
    assert len(calls) == 1
    monkeypatch.setattr(main, 'MOTION_JOBS', MotionJobs())  # server restart
    assert client.get(endpoint).json()['status'] == 'ready'
    assert not main.CAPTURE_JOB_LOCK.locked()


def test_missing_share_foreign_origin_and_rate_limit(bucket, monkeypatch):
    endpoint = f'/s/{SHARE}/technical'
    assert client.post(endpoint, headers={'origin': 'https://unrelated.example'}).status_code == 403
    assert client.get('/s/nonexistent/technical').status_code == 404
    assert client.post('/s/nonexistent/technical').status_code == 404
    main.RATE_BUCKETS.clear()
    monkeypatch.setenv('RIDERLENS_RATE_LIMIT_MAX', '1')
    bucket.files[f'{SHARE}/{main.MOTION_ASSET}'] = b'{"schemaVersion":1,"frames":[]}'
    assert client.post(endpoint).status_code == 200
    assert client.post(endpoint).status_code == 429


def test_failed_analysis_releases_capture_slot(bucket, monkeypatch):
    def fail(*_):
        raise ValueError('No readable video.')
    monkeypatch.setattr(main, 'analyze_motion', fail)
    assert client.post(f'/s/{SHARE}/technical').status_code == 202
    status = wait_for_status(main.MOTION_JOBS, SHARE, 'failed')
    assert status['message'] == 'No readable video.'
    assert client.get(f'/s/{SHARE}/technical').json()['status'] == 'failed'
    assert not main.CAPTURE_JOB_LOCK.locked()


def test_bounded_jobs_and_deduplication():
    jobs = MotionJobs(capacity=1)
    release = threading.Event()
    calls = []
    def work(progress):
        calls.append(1)
        release.wait(2)
    try:
        jobs.start('first', work)
        assert jobs.start('first', work)['status'] == 'queued'
        assert jobs.start('second', work)['status'] == 'busy'
    finally:
        release.set()
    wait_for_status(jobs, 'first', 'ready')
    assert len(calls) == 1


def test_page_assets_and_no_inference_on_page_load(bucket):
    response = client.get(f'/{SHARE}?view=technical')
    assert response.status_code == 200
    assert '{{TECHNICAL_PANEL}}' not in response.text
    assert f'data-share-id="{SHARE}"' in response.text
    assert 'Skeleton only' in response.text
    assert client.get('/share-assets/technical-v1.js').status_code == 200
    assert client.get('/share-assets/technical-v1.css').status_code == 200
    assert main.MOTION_JOBS.status(SHARE) is None


def test_storage_outage_does_not_start_inference(bucket, monkeypatch):
    original = bucket.download
    def download(name):
        if name.endswith(main.MOTION_ASSET):
            raise RuntimeError('storage unavailable')
        return original(name)
    monkeypatch.setattr(bucket, 'download', download)
    assert client.post(f'/s/{SHARE}/technical').status_code == 503
    assert main.MOTION_JOBS.status(SHARE) is None


def test_legacy_cached_results_hide_implementation_metadata_without_reanalysis(bucket, monkeypatch):
    original = {
        'schemaVersion': 1, 'engine': 'InternalPoseEngine', 'internalDebug': 'private',
        'width': 1280, 'height': 720, 'frames': [{'t': .1, 'joints': {'left_knee': {'x': 100, 'y': 200, 'confidence': .9}}}],
        'method': {'positionUnit': 'px', 'confidenceThreshold': .5},
    }
    bucket.files[f'{SHARE}/{main.MOTION_ASSET}'] = json.dumps(original).encode()
    monkeypatch.setattr(main.MOTION_JOBS, 'start', lambda *_: pytest.fail('Cached data must not trigger reanalysis'))
    response = client.get(f'/s/{SHARE}/technical')
    assert response.status_code == 200
    data = response.json()['data']
    assert 'engine' not in data and 'internalDebug' not in data
    assert data['frames'] == original['frames']
    assert data['method'] == original['method']
    assert client.post(f'/s/{SHARE}/technical').json() == {'status': 'ready'}
