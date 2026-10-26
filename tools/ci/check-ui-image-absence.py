#!/usr/bin/python3
"""Fail-closed absence check for the two immutable UI availability image tags."""
import base64
import json
import os
from pathlib import Path
import re
import resource
import signal
import ssl
import stat
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

TAG_RE = re.compile(r'ui-availability-[0-9]{4}\.(?:[1-9]|1[0-2])\.(?:0|[1-9][0-9]*)-[0-9a-f]{40}\Z')
REPO = 'fortemi/hotm-ui'
SCOPE = 'repository:fortemi/hotm-ui:pull'
OUTPUT = Path('ui-registry-absence.json')
CA = Path('ci/trust/integro-labs-root-ca-g2.crt')
ACCEPT = ', '.join((
    'application/vnd.oci.image.index.v1+json',
    'application/vnd.docker.distribution.manifest.list.v2+json',
    'application/vnd.oci.image.manifest.v1+json',
    'application/vnd.docker.distribution.manifest.v2+json',
))
BODY_LIMIT = 16384
WHOLE_SECONDS = 90


class GateError(Exception):
    pass


def require(value, category):
    if not value:
        raise GateError(category)


def interrupted(_signum, _frame):
    raise GateError('interrupted')


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def opener(context):
    context.minimum_version = ssl.TLSVersion.TLSv1_2
    return urllib.request.build_opener(urllib.request.ProxyHandler({}),
                                       urllib.request.HTTPSHandler(context=context), NoRedirect())


def request(client, url, headers, deadline, phase):
    remaining = deadline - time.monotonic()
    require(remaining > 0, phase + '-deadline')
    budget = min(20, remaining)
    signal.setitimer(signal.ITIMER_REAL, budget)
    try:
        req = urllib.request.Request(url, method='GET', headers=headers)
        try:
            response = client.open(req, timeout=budget)
        except urllib.error.HTTPError as error:
            response = error
        with response:
            require(response.geturl() == url, phase + '-redirect')
            status = response.status
            require(isinstance(status, int) and 100 <= status <= 599, phase + '-status')
            body = response.read(BODY_LIMIT + 1)
            require(len(body) <= BODY_LIMIT, phase + '-oversize')
            return status, response.headers, body
    except GateError:
        raise
    except Exception:
        raise GateError(phase + '-transport') from None
    finally:
        signal.setitimer(signal.ITIMER_REAL, max(0, deadline - time.monotonic()))


def distribution_code(body):
    try:
        errors = json.loads(body)['errors']
        require(isinstance(errors, list) and len(errors) == 1
                and isinstance(errors[0], dict), 'manifest-error-shape')
        code = errors[0]['code']
        require(isinstance(code, str), 'manifest-error-shape')
    except (ValueError, TypeError, KeyError):
        raise GateError('manifest-error-shape') from None
    return code if code in ('MANIFEST_UNKNOWN', 'NAME_UNKNOWN', 'UNAUTHORIZED', 'DENIED') else 'UNRECOGNIZED'


def classify_manifest(status, body):
    if status == 200:
        return 'EXISTS', 'NONE'
    code = distribution_code(body)
    if status == 404 and code in ('MANIFEST_UNKNOWN', 'NAME_UNKNOWN'):
        return 'ABSENT', code
    return 'INCONCLUSIVE', code


def challenge(headers, registry):
    require(registry in ('ghcr', 'gitea'), 'registry-shape')
    offered = headers.get_all('WWW-Authenticate', [])
    require(len(offered) == 1 and len(offered[0]) <= 2048 and offered[0].lower().startswith('bearer '),
            registry + '-challenge')
    fields = urllib.request.parse_http_list(offered[0][7:])
    require(len(fields) == 3, registry + '-challenge')
    values = {}
    for field in fields:
        key = field.partition('=')[0].strip()
        require(key in ('realm', 'service', 'scope') and key not in values,
                registry + '-challenge')
        values.update(urllib.request.parse_keqv_list([field]))
    expected = ('https://ghcr.io/token', 'ghcr.io', (SCOPE,)) if registry == 'ghcr' else (
        'https://git.integrolabs.net/v2/token', 'container_registry', ('*', SCOPE))
    require(values.get('realm') == expected[0] and values.get('service') == expected[1]
            and values.get('scope') in expected[2], registry + '-challenge')
    return expected[0], expected[1]


def basic(actor, token):
    require(isinstance(actor, str) and re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9_.-]{0,127}', actor),
            'actor-shape')
    require(isinstance(token, str) and 8 <= len(token) <= 512
            and re.fullmatch(r'[A-Za-z0-9._~-]+', token), 'credential-shape')
    return 'Basic ' + base64.b64encode((actor + ':' + token).encode('ascii')).decode('ascii')


def bearer_token(client, realm, service, authorization, deadline, report):
    url = realm + '?' + urllib.parse.urlencode({'service': service, 'scope': SCOPE})
    status, _, body = request(client, url, {'Authorization': authorization}, deadline, 'token')
    report['tokenHttpStatus'] = status
    if status != 200:
        try:
            report['tokenErrorCode'] = distribution_code(body)
        except GateError:
            report['tokenErrorCode'] = 'UNRECOGNIZED'
        raise GateError('token-status')
    try:
        decoded = json.loads(body)
        token = decoded.get('token') or decoded.get('access_token')
    except (ValueError, TypeError, AttributeError):
        raise GateError('token-shape') from None
    require(isinstance(token, str) and 8 <= len(token) <= 8192
            and re.fullmatch(r'[A-Za-z0-9._~+/-]+={0,2}', token), 'token-shape')
    return token


def probe_ghcr(client, tag, authorization, deadline, report):
    url = 'https://ghcr.io/v2/' + REPO + '/manifests/' + tag
    status, headers, _ = request(client, url, {'Accept': ACCEPT}, deadline, 'ghcr-anonymous')
    report['anonymousHttpStatus'] = status
    require(status == 401, 'ghcr-challenge-status')
    realm, service = challenge(headers, 'ghcr')
    token = bearer_token(client, realm, service, authorization, deadline, report)
    status, _, body = request(client, url, {'Accept': ACCEPT, 'Authorization': 'Bearer ' + token},
                              deadline, 'ghcr-manifest')
    report['manifestHttpStatus'] = status
    result, code = classify_manifest(status, body)
    report.update(result=result, distributionCode=code)


def probe_gitea(client, tag, authorization, deadline, report):
    url = 'https://git.integrolabs.net/v2/' + REPO + '/manifests/' + tag
    status, headers, body = request(client, url,
                                    {'Accept': ACCEPT, 'Authorization': authorization},
                                    deadline, 'gitea-manifest')
    if status == 401:
        realm, service = challenge(headers, 'gitea')
        token = bearer_token(client, realm, service, authorization, deadline, report)
        status, _, body = request(client, url,
                                  {'Accept': ACCEPT, 'Authorization': 'Bearer ' + token},
                                  deadline, 'gitea-bearer-manifest')
    report['manifestHttpStatus'] = status
    result, code = classify_manifest(status, body)
    report.update(result=result, distributionCode=code)


def run_probe(tag, actor, gh_token, gitea_token, clients, deadline):
    report = {'schemaVersion': 'hotm.ui-registry-absence.v1', 'profile': 'ui-availability',
              'tag': tag, 'status': 'INCONCLUSIVE', 'registries': {}}
    require(isinstance(tag, str) and TAG_RE.fullmatch(tag), 'tag-shape')
    for name, fn, credential in (
        ('ghcr', probe_ghcr, basic('fortemi', gh_token)),
        ('gitea', probe_gitea, basic(actor, gitea_token)),
    ):
        entry = {}
        report['registries'][name] = entry
        try:
            fn(clients[name], tag, credential, deadline, entry)
        except GateError as error:
            entry.update(result='INCONCLUSIVE', category=str(error))
        except Exception:
            entry.update(result='INCONCLUSIVE', category='unexpected')
    report['status'] = ('ABSENT' if all(entry.get('result') == 'ABSENT'
                                        for entry in report['registries'].values()) else 'BLOCKED')
    return report


def write_report(fd, report):
    raw = (json.dumps(report, sort_keys=True, separators=(',', ':')) + '\n').encode('ascii')
    os.lseek(fd, 0, os.SEEK_SET)
    os.ftruncate(fd, 0)
    remaining = memoryview(raw)
    while remaining:
        written = os.write(fd, remaining)
        if written <= 0:
            raise OSError('diagnostic write incomplete')
        remaining = remaining[written:]
    os.fsync(fd)


def main():
    os.umask(0o077)
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    require(len(sys.argv) == 1, 'arguments')
    for signum in (signal.SIGTERM, signal.SIGINT, signal.SIGALRM):
        signal.signal(signum, interrupted)
    fd = os.open(OUTPUT, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    try:
        require(stat.S_ISREG(os.fstat(fd).st_mode), 'output-type')
        report = {'schemaVersion': 'hotm.ui-registry-absence.v1', 'profile': 'ui-availability',
                  'status': 'INCONCLUSIVE', 'registries': {}}
        write_report(fd, report)
        deadline = time.monotonic() + WHOLE_SECONDS
        signal.setitimer(signal.ITIMER_REAL, WHOLE_SECONDS)
        try:
            tag = os.environ.get('IMAGE_TAG')
            actor = os.environ.get('REGISTRY_ACTOR')
            gh_token = os.environ.get('GH_PUBLISH_TOKEN')
            gitea_token = os.environ.get('BUILD_REPO_TOKEN')
            gh_tls = ssl.create_default_context()
            gitea_tls = ssl.create_default_context()
            gitea_tls.load_verify_locations(cafile=str(CA))
            report = run_probe(tag, actor, gh_token, gitea_token,
                               {'ghcr': opener(gh_tls), 'gitea': opener(gitea_tls)}, deadline)
        except GateError as error:
            report.update(status='BLOCKED', category=str(error))
        except Exception:
            report.update(status='BLOCKED', category='unexpected')
        finally:
            signal.setitimer(signal.ITIMER_REAL, 0)
            write_report(fd, report)
        return 0 if report['status'] == 'ABSENT' else 1
    finally:
        os.close(fd)


def cli():
    try:
        return main()
    except Exception:
        print('UI registry absence check blocked; see sanitized diagnostic JSON', file=sys.stderr)
        return 1


if __name__ == '__main__':
    sys.exit(cli())
