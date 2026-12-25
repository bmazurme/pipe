import {
  IsBoolean,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
} from 'class-validator';

import { HOST_PATTERN } from '../../common/host-pattern';

// A machine's own alert, relayed by bridge (infra/notify's notify-telegram on a board or the cloud VM, when its direct way to Telegram does not answer).
export class BoardAlertDto {
  @IsString()
  @Matches(HOST_PATTERN)
  host: string;

  @IsString()
  @Matches(/\S/)
  @MaxLength(4000)
  text: string;

  @IsOptional()
  @IsBoolean()
  urgent?: boolean;
}
