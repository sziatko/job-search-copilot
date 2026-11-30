import { MAX_LENGTH } from '@job-search-copilot/core';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsOptional,
  IsString,
  IsUrl,
  Matches,
  MaxLength,
} from 'class-validator';
import { IsNestedItems } from '../../common/is-nested-items';
import { IsTagNames } from '../../tags/dto/tag-vacancies.dto';

/** An http(s) link with its scheme, the only kind core stores (`normalizeApplyUrl`).
 * Limit: validator's 2083-character cap applies; set `validate_length: false` if a
 * collector's tracking links ever outgrow it. */
export const HTTP_URL = { protocols: ['http', 'https'], require_protocol: true };

const NOT_BLANK = '$property must not be blank';

/** Every field core needs is required here, so a bad entry is a 400 naming the field
 * rather than core's 422 naming the index. */
class IntakeEntryDto {
  @IsUrl(HTTP_URL)
  applyUrl!: string;

  @IsString()
  @Matches(/\S/, { message: NOT_BLANK })
  @MaxLength(MAX_LENGTH.name)
  company!: string;

  @IsString()
  @Matches(/\S/, { message: NOT_BLANK })
  @MaxLength(MAX_LENGTH.name)
  title!: string;

  /** Where it was found (`justjoin`, `linkedin`, …). */
  @IsOptional()
  @IsString()
  @MaxLength(MAX_LENGTH.name)
  source?: string;
}

/** `POST /vacancies/intake` — one transaction per call. */
export class IntakeVacanciesDto {
  /** Put on the vacancies this call creates only; a new name creates the tag. */
  @IsTagNames()
  tags?: string[];

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @IsNestedItems(() => IntakeEntryDto)
  items!: IntakeEntryDto[];
}
