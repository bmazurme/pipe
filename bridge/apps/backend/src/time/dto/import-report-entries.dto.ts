import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

// A month's report is the GitLab issues of one month, so 2000 leaves ample
// headroom while bounding the size of one delete+insert transaction.
export const MAX_IMPORT_REPORT_ENTRIES = 2000;

export class ImportReportEntryDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  taskName: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  status: string;

  @IsNumber()
  @Min(0)
  @Max(744) // hours in a 31-day month; the column is numeric(6,2)
  hours: number;
}

export class ImportReportEntriesDto {
  @IsInt()
  @Min(2000)
  @Max(2100)
  year: number;

  @IsInt()
  @Min(1)
  @Max(12)
  month: number;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_IMPORT_REPORT_ENTRIES)
  @ValidateNested({ each: true })
  @Type(() => ImportReportEntryDto)
  entries: ImportReportEntryDto[];
}
