import { afterEach, describe, expect, it, vi } from 'vitest';
import authFixture from '../contracts/system-compatibility-auth.json';
import {
  assertCompatibleFortemi,
  requireCompatibleFortemi,
  resetCompatibilityAdmissionForTests,
  SUPPORTED_EXTERNAL_OIDC_VERIFIER_CONTRACT_VERSIONS,
} from '../compatibility.js';

function compatibilityFixture(auth: unknown) {
  return {
    schema_version: authFixture.schema_version,
    contract_revision: authFixture.contract_revision,
    api: { name: 'fortemi', version: '2026.7.19', minimum_hotm_enterprise_client: '0.0.0-checkpoint' },
    auth,
  };
}

function admit(auth: unknown) {
  return assertCompatibleFortemi(compatibilityFixture(auth));
}

function expectAuthRejection(auth: unknown): void {
  expect(() => admit(auth)).toThrowError(expect.objectContaining({ code: 'unsupported_auth_contract' }));
}

const expectedMetadata = {
  anonymous_local: { required: false, mode: 'anonymous_local' },
  oauth: { required: true, mode: 'oauth' },
  external_oidc: {
    required: true,
    mode: 'external_oidc',
    verifierClaimContractVersion: '3.0.0',
    verifierClaimContractProfile: 'rust-node-jwt-v1',
    issuer: authFixture.modes.external_oidc.issuer,
    audiences: authFixture.modes.external_oidc.audiences,
    localOauthDisabled: true,
  },
  hosted_oauth: {
    required: true,
    mode: 'hosted_oauth',
    claimContractVersion: '1.1.0',
    claimContractProfile: 'rust-node-jwt-v1',
    authorityRelease: authFixture.modes.hosted_oauth.authority_release,
  },
};

afterEach(() => {
  resetCompatibilityAdmissionForTests();
  vi.unstubAllGlobals();
});

describe('Fortemi auth-mode compatibility (HotM #321)', () => {
  it.each(['anonymous_local', 'oauth', 'external_oidc', 'hosted_oauth'] as const)(
    'admits the producer %s auth fixture and returns its metadata', mode => {
      expect(admit(authFixture.modes[mode])).toEqual({ auth: expectedMetadata[mode] });
    },
  );

  it('keeps the verifier allow-list explicit', () => {
    expect(SUPPORTED_EXTERNAL_OIDC_VERIFIER_CONTRACT_VERSIONS).toEqual(['3.0.0', '4.0.0']);
  });

  it.each(['3.0.0', '4.0.0'])('admits external OIDC verifier %s without a hosted tuple', version => {
    const auth = { ...authFixture.modes.external_oidc, verifier_claim_contract_version: version };
    expect(admit(auth)).toEqual({
      auth: { ...expectedMetadata.external_oidc, verifierClaimContractVersion: version },
    });
    expect(auth).not.toHaveProperty('authority_release');
  });

  it.each([true, false])('preserves external OIDC local_oauth_disabled=%s', localOauthDisabled => {
    expect(admit({ ...authFixture.modes.external_oidc, local_oauth_disabled: localOauthDisabled })).toEqual({
      auth: { ...expectedMetadata.external_oidc, localOauthDisabled },
    });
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

  it.each(Object.values(authFixture.modes))('keeps the accepted revision unchanged for %j', auth => {
    expect(() => assertCompatibleFortemi({
      ...compatibilityFixture(auth), contract_revision: '2026-07-07',
    })).toThrowError(expect.objectContaining({ code: 'unsupported_revision' }));
  });

  it('preserves external OIDC fields through fetch admission and its cache', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(new Response(
      JSON.stringify(compatibilityFixture(authFixture.modes.external_oidc)), { status: 200 },
    ));
    vi.stubGlobal('fetch', fetch);
    resetCompatibilityAdmissionForTests();
    const first = await requireCompatibleFortemi('https://fortemi.example.com/api/v1');
    const cached = await requireCompatibleFortemi('https://fortemi.example.com/api/v1');
    expect(first).toEqual({ auth: expectedMetadata.external_oidc });
    expect(cached).toBe(first);
    expect(fetch).toHaveBeenCalledOnce();
  });
});
