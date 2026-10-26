"""Offline protocol and fail-closed tests for the fixed UI registry absence gate."""
from email.message import Message
import importlib.util
import json
import os
from pathlib import Path
import signal
import tempfile
import time
import unittest
from unittest.mock import patch

SCRIPT = Path(__file__).with_name('check-ui-image-absence.py')
spec = importlib.util.spec_from_file_location('check_ui_image_absence', SCRIPT)
gate = importlib.util.module_from_spec(spec)
spec.loader.exec_module(gate)
TAG = 'ui-availability-2026.10.1-' + 'a' * 40
GH_SECRET = 'ghp_SYNTHETIC_SECRET_123456'
GITEA_SECRET = 'gitea_SYNTHETIC_SECRET_123456'


def headers(challenge=None):
    result = Message()
    if challenge:
        result.add_header('WWW-Authenticate', challenge)
    return result


GH_CHALLENGE = ('Bearer realm="https://ghcr.io/token",service="ghcr.io",'
                'scope="repository:fortemi/hotm-ui:pull"')
GITEA_CHALLENGE = ('Bearer realm="https://git.integrolabs.net/v2/token",'
                   'service="container_registry",scope="*"')
MISSING = b'{"errors":[{"code":"MANIFEST_UNKNOWN"}]}'


class Response:
    def __init__(self, url, status, body=b'', challenge=None):
        self.url, self.status, self.body = url, status, body
        self.headers = headers(challenge)

    def __enter__(self):
        return self

    def __exit__(self, *_args):
        return False

    def geturl(self):
        return self.url

    def read(self, length):
        return self.body[:length]


class Opener:
    def __init__(self, steps):
        self.steps = list(steps)
        self.requests = []

    def open(self, request, timeout):
        self.requests.append(request)
        if not self.steps:
            raise AssertionError('unexpected registry request')
        step = self.steps.pop(0)
        if isinstance(step, Exception):
            raise step
        status, body, challenge = step
        return Response(request.full_url, status, body, challenge)


class RedirectOpener:
    def open(self, request, timeout):
        return Response('https://foreign.example/manifest', 302, b'')


def clients(gh_final=(404, MISSING, None), gitea=(404, MISSING, None),
            gh_token=(200, b'{"token":"bearer_GHCR_123456"}', None)):
    gh = Opener([(401, b'', GH_CHALLENGE), gh_token, gh_final])
    gt = Opener([gitea])
    return {'ghcr': gh, 'gitea': gt}


class AbsenceGateTests(unittest.TestCase):
    def tearDown(self):
        signal.setitimer(signal.ITIMER_REAL, 0)

    def run_case(self, client_map):
        return gate.run_probe(TAG, 'roctibot', GH_SECRET, GITEA_SECRET,
                              client_map, time.monotonic() + 30)

    def test_both_authenticated_missing_tags_pass_and_secrets_are_absent(self):
        pair = clients()
        report = self.run_case(pair)
        self.assertEqual(report['status'], 'ABSENT')
        self.assertEqual(report['registries']['ghcr']['distributionCode'], 'MANIFEST_UNKNOWN')
        self.assertEqual(report['registries']['gitea']['distributionCode'], 'MANIFEST_UNKNOWN')
        self.assertEqual(report['registries']['ghcr']['anonymousHttpStatus'], 401)
        self.assertEqual(report['registries']['ghcr']['tokenHttpStatus'], 200)
        self.assertEqual(report['registries']['ghcr']['manifestHttpStatus'], 404)
        self.assertNotIn(GH_SECRET, json.dumps(report))
        self.assertNotIn(GITEA_SECRET, json.dumps(report))
        gh_requests = pair['ghcr'].requests
        self.assertIsNone(gh_requests[0].get_header('Authorization'))
        self.assertEqual(gh_requests[0].full_url,
                         'https://ghcr.io/v2/fortemi/hotm-ui/manifests/' + TAG)
        self.assertEqual(gh_requests[1].full_url,
                         'https://ghcr.io/token?service=ghcr.io&scope=repository%3Afortemi%2Fhotm-ui%3Apull')
        self.assertTrue(gh_requests[2].get_header('Authorization').startswith('Bearer '))

    def test_existing_tag_blocks_overwrite(self):
        report = self.run_case(clients(gh_final=(200, b'{}', None)))
        self.assertEqual(report['status'], 'BLOCKED')
        self.assertEqual(report['registries']['ghcr']['result'], 'EXISTS')

    def test_token_auth_failure_retains_only_status_and_category(self):
        pair = clients(gh_token=(403, b'{"errors":[{"code":"DENIED"}]}', None))
        report = self.run_case(pair)
        self.assertEqual(report['status'], 'BLOCKED')
        self.assertEqual(report['registries']['ghcr']['tokenHttpStatus'], 403)
        self.assertEqual(report['registries']['ghcr']['tokenErrorCode'], 'DENIED')
        self.assertEqual(report['registries']['ghcr']['category'], 'token-status')
        self.assertNotIn(GH_SECRET, json.dumps(report))

    def test_transport_and_oversize_fail_closed(self):
        pair = clients(gitea=(404, MISSING, None))
        pair['gitea'] = Opener([OSError('private token leaked only in exception')])
        report = self.run_case(pair)
        self.assertEqual(report['status'], 'BLOCKED')
        self.assertEqual(report['registries']['gitea']['category'], 'gitea-manifest-transport')
        self.assertNotIn('private token', json.dumps(report))
        report = self.run_case(clients(gitea=(404, b'x' * (gate.BODY_LIMIT + 1), None)))
        self.assertEqual(report['registries']['gitea']['category'], 'gitea-manifest-oversize')

    def test_redirect_and_name_unknown_are_distinguished(self):
        pair = clients()
        pair['gitea'] = RedirectOpener()
        report = self.run_case(pair)
        self.assertEqual(report['registries']['gitea']['category'], 'gitea-manifest-redirect')
        report = self.run_case(clients(gitea=(404, b'{"errors":[{"code":"NAME_UNKNOWN"}]}', None)))
        self.assertEqual(report['status'], 'ABSENT')

    def test_malformed_404_and_unrecognized_error_do_not_count_as_absence(self):
        report = self.run_case(clients(gitea=(404, b'not-json', None)))
        self.assertEqual(report['status'], 'BLOCKED')
        self.assertEqual(report['registries']['gitea']['category'], 'manifest-error-shape')
        mixed = b'{"errors":[{"code":"MANIFEST_UNKNOWN"},{"code":"UNAUTHORIZED"}]}'
        report = self.run_case(clients(gitea=(404, mixed, None)))
        self.assertEqual(report['registries']['gitea']['category'], 'manifest-error-shape')
        report = self.run_case(clients(gitea=(404, b'{"errors":[{"code":"OTHER"}]}', None)))
        self.assertEqual(report['registries']['gitea']['distributionCode'], 'UNRECOGNIZED')
        self.assertEqual(report['status'], 'BLOCKED')

    def test_challenges_are_fixed_and_pull_only(self):
        self.assertEqual(gate.challenge(headers(GH_CHALLENGE), 'ghcr'),
                         ('https://ghcr.io/token', 'ghcr.io'))
        self.assertEqual(gate.challenge(headers(GITEA_CHALLENGE), 'gitea'),
                         ('https://git.integrolabs.net/v2/token', 'container_registry'))
        for value in (GH_CHALLENGE.replace('pull"', 'pull,push"'),
                      GH_CHALLENGE.replace('ghcr.io/token', 'other.example/token'),
                      GH_CHALLENGE.replace('ghcr.io"', 'other.example"'),
                      GH_CHALLENGE + ',scope="repository:fortemi/hotm-ui:pull"'):
            with self.assertRaises(gate.GateError):
                gate.challenge(headers(value), 'ghcr')

    def test_gitea_bearer_fallback_requests_fixed_pull_scope(self):
        pair = clients()
        pair['gitea'] = Opener([(401, b'', GITEA_CHALLENGE),
                                (200, b'{"token":"bearer_GITEA_123456"}', None),
                                (404, MISSING, None)])
        report = self.run_case(pair)
        self.assertEqual(report['status'], 'ABSENT')
        self.assertEqual(pair['gitea'].requests[1].full_url,
                         'https://git.integrolabs.net/v2/token?service=container_registry&scope=repository%3Afortemi%2Fhotm-ui%3Apull')

    def test_diagnostic_writer_completes_partial_writes_and_rejects_zero_write(self):
        actual_write = os.write
        calls = []

        def short_write(fd, data):
            amount = min(3, len(data))
            calls.append(amount)
            return actual_write(fd, data[:amount])

        with tempfile.TemporaryFile() as output:
            with patch.object(gate.os, 'write', side_effect=short_write):
                gate.write_report(output.fileno(), {'status': 'ABSENT'})
            output.seek(0)
            self.assertEqual(json.loads(output.read()), {'status': 'ABSENT'})
        self.assertGreater(len(calls), 1)

        with tempfile.TemporaryFile() as output:
            with patch.object(gate.os, 'write', return_value=0):
                with self.assertRaises(OSError):
                    gate.write_report(output.fileno(), {'status': 'ABSENT'})


if __name__ == '__main__':
    unittest.main()
