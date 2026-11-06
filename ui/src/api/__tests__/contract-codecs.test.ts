import { describe, expect, it } from 'vitest';
import { AccessDeniedError, ApiError, ContractDecodeError, NetworkError } from '../errors';
import { decodeCoreOperationFailure } from '../contract-codecs';
import { SystemCompatibilityContractError } from '../systemCompatibility';

describe('core operation failure decoding', () => {
  it('classifies bridge policy denials as forbidden and not retryable', () => {
    const failure = decodeCoreOperationFailure(new AccessDeniedError(new Error('private policy detail')));
    expect(failure).toEqual({
      kind: 'forbidden',
      message: 'Access denied by the browser or fetch bridge security policy.',
      retryable: false,
    });
    expect(JSON.stringify(failure)).not.toContain('private');
  });
  it.each([
    new SystemCompatibilityContractError('unsupported_revision', 'private revision detail'),
    new ContractDecodeError('operation', 'private response detail'),
    new NetworkError('private host detail'),
    new ApiError('private server detail', 500, { token: 'private-token' }),
    new Error('private unknown detail'),
  ])('never exposes raw error details from %s', (error) => {
    const failure = decodeCoreOperationFailure(error);
    expect(JSON.stringify(failure)).not.toMatch(/private|token/);
  });
});
