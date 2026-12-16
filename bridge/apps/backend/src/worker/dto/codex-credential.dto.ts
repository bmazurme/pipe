import { IsNotEmpty, IsOptional, IsString, MaxLength } from 'class-validator';

import { MAX_AUTH_JSON_CHARS } from '../codex-auth';
import { CodexCredential } from '../entities/codex-credential.entity';

export class CreateCodexCredentialDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  name: string;

  // The whole ~/.codex/auth.json of a `codex login` with «Sign in with ChatGPT».
  @IsString()
  @IsNotEmpty()
  @MaxLength(MAX_AUTH_JSON_CHARS)
  authJson: string;
}

export class ReplaceCodexCredentialDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(MAX_AUTH_JSON_CHARS)
  authJson: string;
}

// What a worker sends when a Codex run ends: the lease token it was given, the auth.json as the CLI left it (it may have refreshed it), and the CLI's
// error when the run could not sign in.
export class ReleaseCodexLeaseDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  leaseToken: string;

  @IsOptional()
  @IsString()
  @MaxLength(MAX_AUTH_JSON_CHARS)
  authJson?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  failure?: string;
}

// Never carries the sign-in itself.
export class CodexCredentialResponseDto {
  id: number;
  name: string;
  createdAt: Date;
  accountEmail: string | null;
  plan: string | null;
  // Busy with a run until then; null = free.
  leaseUntil: Date | null;
  leaseHolder: string | null;
  lastUsedAt: Date | null;
  authFailedAt: Date | null;
  authFailedReason: string | null;

  static fromEntity(credential: CodexCredential): CodexCredentialResponseDto {
    const leased =
      credential.leaseUntil !== null && credential.leaseUntil > new Date();

    return {
      id: credential.id,
      name: credential.name,
      createdAt: credential.createdAt,
      accountEmail: credential.accountEmail,
      plan: credential.plan,
      leaseUntil: leased ? credential.leaseUntil : null,
      leaseHolder: leased ? credential.leaseHolder : null,
      lastUsedAt: credential.lastUsedAt,
      authFailedAt: credential.authFailedAt,
      authFailedReason: credential.authFailedReason,
    };
  }
}

// In a claimed job / chat turn: the sign-in a Codex run uses, and the token that ends its lease.
export class ClaimedCodexDto {
  credentialId: number;
  leaseToken: string;
  authJson: string;
}
