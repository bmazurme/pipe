import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseIntPipe,
  Post,
  Put,
  UseGuards,
} from '@nestjs/common';

import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { MachineOnly } from '../auth/decorators/machine-only.decorator';
import { WorkerKeyAllowed } from '../auth/decorators/worker-key-allowed.decorator';
import { JwtGuard } from '../auth/guards/jwt.guard';
import { JwtOrApiKeyGuard } from '../auth/guards/jwt-or-api-key.guard';
import { RequireStepUp } from '../auth/step-up/require-step-up.decorator';
import { CodexCredentialsService } from './codex-credentials.service';
import {
  CodexCredentialResponseDto,
  CreateCodexCredentialDto,
  ReleaseCodexLeaseDto,
  ReplaceCodexCredentialDto,
} from './dto/codex-credential.dto';

// The ChatGPT sign-ins Codex runs on. Uploading or deleting one is a credential change: a session plus the second factor (S6). Releasing a lease is
// the worker's own call, with its key.
@Controller('api/v1/worker/codex-credentials')
export class CodexCredentialsController {
  constructor(private readonly codex: CodexCredentialsService) {}

  @Get()
  @UseGuards(JwtGuard)
  async list(
    @CurrentUser() currentUser: { id: number },
  ): Promise<CodexCredentialResponseDto[]> {
    return (await this.codex.findAllByUser(currentUser.id)).map((credential) =>
      CodexCredentialResponseDto.fromEntity(credential),
    );
  }

  @RequireStepUp()
  @Post()
  @UseGuards(JwtGuard)
  async create(
    @Body() dto: CreateCodexCredentialDto,
    @CurrentUser() currentUser: { id: number },
  ): Promise<CodexCredentialResponseDto> {
    return CodexCredentialResponseDto.fromEntity(
      await this.codex.create(currentUser.id, dto.name.trim(), dto.authJson),
    );
  }

  @RequireStepUp()
  @Put(':id')
  @UseGuards(JwtGuard)
  async replace(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: ReplaceCodexCredentialDto,
    @CurrentUser() currentUser: { id: number },
  ): Promise<CodexCredentialResponseDto> {
    return CodexCredentialResponseDto.fromEntity(
      await this.codex.replace(id, currentUser.id, dto.authJson),
    );
  }

  @RequireStepUp()
  @Delete(':id')
  @UseGuards(JwtGuard)
  @HttpCode(HttpStatus.NO_CONTENT)
  async remove(
    @Param('id', ParseIntPipe) id: number,
    @CurrentUser() currentUser: { id: number },
  ): Promise<void> {
    await this.codex.remove(id, currentUser.id);
  }

  @Post(':id/release')
  @UseGuards(JwtOrApiKeyGuard)
  @MachineOnly()
  @WorkerKeyAllowed()
  @HttpCode(HttpStatus.OK)
  release(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: ReleaseCodexLeaseDto,
    @CurrentUser() currentUser: { id: number },
  ): Promise<{ released: boolean }> {
    return this.codex.release(currentUser.id, id, dto.leaseToken, {
      authJson: dto.authJson ?? null,
      failure: dto.failure ?? null,
    });
  }
}
