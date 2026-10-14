export type SystemCompatibilityBlockCode =
  | 'compatibility_unavailable'
  | 'malformed_contract'
  | 'unsupported_schema'
  | 'unsupported_revision'
  | 'invalid_minimum_client'
  | 'minimum_client_not_met'
  | 'invalid_api_version'
  | 'server_api_too_old'
  | 'server_api_too_new'
  | 'unsupported_auth_contract';

export class SystemCompatibilityContractError extends Error {
  constructor(
    public readonly code: SystemCompatibilityBlockCode,
    message: string,
  ) {
    super(message);
    this.name = 'SystemCompatibilityContractError';
  }
}
