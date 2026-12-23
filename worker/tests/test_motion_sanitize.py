import json
import re

from app.motion import public_motion_data
from scripts.sanitize_share_motion import sanitize_shares


def test_stored_motion_migration_paginates_preserves_measurements_and_is_idempotent():
    original = {
        'schemaVersion': 1, 'engine': 'InternalEngine',
        'frames': [{'t': 0, 'joints': {'left_knee': {'x': 0, 'y': 42, 'confidence': .9, 'status': 'detected'}}}],
        'method': {'coordinates': 'image pixels', 'confidenceThreshold': .5},
    }
    class Bucket:
        writes = 0
        value = json.dumps(original).encode()
        def list(self, prefix, options):
            if not prefix:
                # The only analyzed clip appears beyond the first page.
                return [{'name': f'share-{i:03d}'} for i in range(101)][options['offset']:options['offset'] + options['limit']]
            return [{'name': 'motion-v1.json'}] if prefix == 'share-100' else []
        def download(self, path):
            assert path == 'share-100/motion-v1.json'
            return self.value
        def upload(self, path, payload, options):
            assert options['cache-control'] == '60'
            self.writes += 1
            self.value = payload
    bucket = Bucket()
    pattern = re.compile(r'^share-\d+$')
    report = sanitize_shares(bucket, public_motion_data, pattern)
    assert report == {'sharesScanned': 101, 'analysesFound': 1, 'needsUpdate': 1, 'updated': 0}
    assert bucket.writes == 0
    report = sanitize_shares(bucket, public_motion_data, pattern, apply=True)
    assert report['updated'] == 1
    saved = json.loads(bucket.value)
    assert 'engine' not in saved
    assert saved['frames'] == original['frames'] and saved['method'] == original['method']
    assert sanitize_shares(bucket, public_motion_data, pattern, apply=True)['needsUpdate'] == 0
    assert bucket.writes == 1
