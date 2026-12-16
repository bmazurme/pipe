import {
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUrl,
  Matches,
  MaxLength,
  ValidateBy,
  ValidateIf,
  ValidationOptions,
  buildMessage,
  isURL,
} from 'class-validator';

import { isDirectVlessLink } from '../subscription';

// Two shapes: an x-ui panel (panelUrl + panelApiToken + serverAddress) or a subscription link (subscriptionUrl alone — the
// server comes from the link). The controller rejects a body that mixes them.
const isPanel = (dto: CreateVpnConnectionDto) => !dto.subscriptionUrl;

// An https:// subscription address, or one vless:// link standing in for a subscription of its own.
function IsSubscriptionSource(options?: ValidationOptions): PropertyDecorator {
  return ValidateBy(
    {
      name: 'isSubscriptionSource',
      validator: {
        validate: (value: unknown) =>
          typeof value === 'string' &&
          (isDirectVlessLink(value) ||
            isURL(value, {
              protocols: ['https'],
              require_protocol: true,
              require_tld: true,
            })),
        defaultMessage: buildMessage(
          (eachPrefix) =>
            `${eachPrefix}$property must be an https:// address or a vless:// link`,
          options,
        ),
      },
    },
    options,
  );
}

export class CreateVpnConnectionDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  name: string;

  // An https:// address that answers with vless:// links (v2rayN / Hiddify style), or a single vless:// link. Either holds a
  // secret (the provider's token, or the server's keys), so it is stored encrypted and never read back.
  @IsOptional()
  @IsString()
  @MaxLength(2048)
  @IsSubscriptionSource()
  subscriptionUrl?: string;

  @ValidateIf(isPanel)
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  @IsUrl({
    protocols: ['http', 'https'],
    require_protocol: true,
    require_tld: false,
  })
  panelUrl?: string;

  @ValidateIf(isPanel)
  @IsString()
  @IsNotEmpty()
  @MaxLength(2048)
  panelApiToken?: string;

  // Hostname, IPv4 or IPv6 literal only: this value is interpolated into the
  // vless:// link and the Xray client config.
  @ValidateIf(isPanel)
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  @Matches(/^(?:[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?|[0-9A-Fa-f:]+)$/, {
    message: 'serverAddress must be a hostname or IP address',
  })
  serverAddress?: string;
}
