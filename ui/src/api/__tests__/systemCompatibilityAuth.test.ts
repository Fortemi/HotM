import { describe, expect, it } from 'vitest';
import authFixture from '../contracts/system-compatibility-auth.json';
import {
  normalizeSystemCompatibility,
  SUPPORTED_EXTERNAL_OIDC_VERIFIER_CONTRACT_VERSIONS,
  type SystemCompatibilityResponse,
} from '../systemCompatibility';

function compatibilityFixture(auth: unknown): SystemCompatibilityResponse {
  return {
    schema_version: authFixture.schema_version,
    contract_revision: authFixture.contract_revision,
    api: {
      name: 'fortemi', version: '2026.7.19', minimum_hotm_enterprise_client: '0.0.0-checkpoint',
      git_sha_present: true, build_date_present: true,
    },
    deployment: { mode: 'single_tenant_server', edition: 'community', hosted_multi_tenant_ready: false },
    auth: auth as SystemCompatibilityResponse['auth'],
    capabilities: {},
    links: { openapi: '/openapi.yaml', asyncapi: '/asyncapi.yaml', health: '/health', streaming_health: '/streaming/health' },
  };
}

function admit(auth: unknown) {
  return normalizeSystemCompatibility(compatibilityFixture(auth), '2026.7.1');
}

function expectAuthRejection(auth: unknown): void {
  expect(() => admit(auth)).toThrowError(expect.objectContaining({ code: 'unsupported_auth_contract' }));
}

describe('Fortemi auth-mode compatibility (HotM #321)', () => {
  it.each(Object.entries(authFixture.modes))('admits the producer %s auth fixture without changing fields', (_mode, auth) => {
    expect(admit(auth).auth).toEqual(auth);
  });

  it('keeps the verifier allow-list explicit', () => {
    expect(SUPPORTED_EXTERNAL_OIDC_VERIFIER_CONTRACT_VERSIONS).toEqual(['3.0.0', '4.0.0']);
  });

  it.each(['3.0.0', '4.0.0'])('admits external OIDC verifier %s without a hosted tuple', version => {
    const auth = { ...authFixture.modes.external_oidc, verifier_claim_contract_version: version };
    expect(admit(auth).auth).toEqual(auth);
    expect(auth).not.toHaveProperty('authority_release');
  });

  it.each([true, false])('preserves external OIDC local_oauth_disabled=%s', localOauthDisabled => {
    const auth = { ...authFixture.modes.external_oidc, local_oauth_disabled: localOauthDisabled };
    expect(admit(auth).auth).toEqual(auth);
  });

  it.each([
    { verifier_claim_contract_version: '5.0.0' },
    { verifier_claim_contract_version: '3.0.1' },
    { verifier_claim_contract_version: undefined },
    { verifier_claim_contract_profile: 'unknown-profile' },
    { verifier_claim_contract_profile: undefined },
    { issuer: 'http://idp.example.com' },
    { issuer: 'https://' },
    { issuer: '' },
    { issuer: undefined },
    { issuer: 42 },
    { audiences: [] },
    { audiences: [''] },
    { audiences: ['   '] },
    { audiences: ['https://fortemi.example.com', 42] },
    { audiences: 'https://fortemi.example.com' },
    { audiences: undefined },
    { local_oauth_disabled: 'true' },
    { local_oauth_disabled: undefined },
    { local_oauth_disabled: 0 },
    { required: false },
    { required: 'true' },
    { oauth_issuer_configured: false },
    { tenant_context_available: true },
  ])('rejects invalid external OIDC metadata %j', overrides => {
    expectAuthRejection({ ...authFixture.modes.external_oidc, ...overrides });
  });

  it.each(Object.values(authFixture.modes))('rejects an unknown mode even with valid fields: %j', auth => {
    expectAuthRejection({ ...auth, mode: 'future_auth' });
  });

  it('rejects an unknown verifier contract even when the hosted tuple is accepted', () => {
    expectAuthRejection({
      ...authFixture.modes.hosted_oauth,
      ...authFixture.modes.external_oidc,
      verifier_claim_contract_version: '5.0.0',
    });
  });

  it.each([
    { claim_contract_version: undefined },
    { claim_contract_version: '3.0.0' },
    { claim_contract_profile: 'unknown-profile' },
    { authority_release: undefined },
    { authority_release: 'v2026.10.2' },
    { required: false },
    { tenant_context_available: false },
    { tenant_context_available: undefined },
    { tenant_context_available: 'true' },
  ])('retains hosted tuple rejection for %j', overrides => {
    expectAuthRejection({ ...authFixture.modes.hosted_oauth, ...overrides });
  });

  it.each([
    { required: false },
    { required: 'true' },
    { oauth_issuer_configured: false },
    { tenant_context_available: true },
  ])('rejects inconsistent single-tenant OAuth metadata %j', overrides => {
    expectAuthRejection({ ...authFixture.modes.oauth, ...overrides });
  });

  it('rejects anonymous local metadata that requires authentication', () => {
    expectAuthRejection({ ...authFixture.modes.anonymous_local, required: true });
  });

  it.each(['hosted_oauth', 'oauth', 'anonymous_local'] as const)(
    'rejects tenantless compatibility on a hosted deployment (%s)', mode => {
      expect(() => normalizeSystemCompatibility({
        ...compatibilityFixture({ ...authFixture.modes[mode], tenant_context_available: false }),
        deployment: { mode: 'hosted_multi_tenant', edition: 'enterprise', hosted_multi_tenant_ready: true },
      }, '2026.7.1')).toThrowError(expect.objectContaining({ code: 'unsupported_auth_contract' }));
    },
  );

  it.each(Object.values(authFixture.modes))('keeps the accepted revision unchanged for %j', auth => {
    expect(() => normalizeSystemCompatibility({
      ...compatibilityFixture(auth), contract_revision: '2026-07-07',
    }, '2026.7.1')).toThrowError(expect.objectContaining({ code: 'unsupported_revision' }));
  });
});
