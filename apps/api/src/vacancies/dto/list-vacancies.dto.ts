import {
  MAX_LENGTH,
  Recommendation,
  VACANCY_SORTS,
  VacancySort,
  VacancyStatus,
} from '@job-search-copilot/core';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsDate,
  IsEnum,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  isISO8601,
  isRFC3339,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { IsRowId } from '../../common/row-id';

// One page holds every match of a full `applyUrl` batch: the extension never pages.
const PAGE_MAX = 100;

/** A query string's `true` / `false` as a boolean; anything else is left for `@IsBoolean` to refuse. */
function queryBoolean(value: unknown): unknown {
  if (value === 'true') return true;
  if (value === 'false') return false;
  return value;
}

/** `A,B` as a list; a repeated `?x=A&x=B` gives the same one. */
function queryList(value: unknown): unknown {
  return value == null ? value : String(value).split(',');
}

/** A number; a blank string stays one for `@IsInt` to refuse, as `Number('')` is 0. */
function queryNumber(value: unknown): unknown {
  return String(value).trim() === '' ? value : Number(value);
}

/** An instant with its zone (`…Z`, `…+02:00`) as a Date; anything else, a bare day
 * included, is left for `@IsDate` to refuse. `strict` refuses 31 February. */
function queryInstant(value: unknown): unknown {
  return isRFC3339(value) && isISO8601(value, { strict: true }) ? new Date(String(value)) : value;
}

export class ListVacanciesQueryDto {
  /** `?recommendation=A,B` — any of them. */
  @IsOptional()
  @Transform(({ value }) => queryList(value))
  @IsEnum(Recommendation, { each: true })
  recommendation?: Recommendation[];

  /** `?status=A,B` — any of them. */
  @IsOptional()
  @Transform(({ value }) => queryList(value))
  @IsEnum(VacancyStatus, { each: true })
  status?: VacancyStatus[];

  /** The score range, both ends included; a vacancy without a score is in none. */
  @IsOptional()
  @Transform(({ value }) => queryNumber(value))
  @IsInt()
  @Min(0)
  @Max(100)
  minScore?: number;

  @IsOptional()
  @Transform(({ value }) => queryNumber(value))
  @IsInt()
  @Min(0)
  @Max(100)
  maxScore?: number;

  /** Added from this instant, included. An instant, not a day: only the browser knows the
   * user's time zone. */
  @IsOptional()
  @Transform(({ value }) => queryInstant(value))
  @IsDate()
  addedFrom?: Date;

  /** Added before this instant, excluded. */
  @IsOptional()
  @Transform(({ value }) => queryInstant(value))
  @IsDate()
  addedTo?: Date;

  @IsOptional()
  @IsString()
  @MaxLength(MAX_LENGTH.name)
  search?: string;

  @IsOptional()
  @IsString()
  @MaxLength(MAX_LENGTH.name)
  company?: string;

  /** Every row of this name's company, whatever its spelling (ADR-0032). */
  @IsOptional()
  @IsString()
  @MaxLength(MAX_LENGTH.name)
  sameCompanyAs?: string;

  /** `?applyUrl=A&applyUrl=B` — any of them, each normalized as saved. Repeated, not
   * comma-separated like `status`: a url can hold a comma. */
  @IsOptional()
  @Transform(({ value }) => (value == null ? value : [value].flat()))
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(PAGE_MAX)
  @IsString({ each: true })
  @IsNotEmpty({ each: true })
  @MaxLength(MAX_LENGTH.url, { each: true })
  applyUrl?: string[];

  /** `true` / `false` — with or without posting text. Anything else is a 400. */
  @IsOptional()
  @Transform(({ value }) => queryBoolean(value))
  @IsBoolean()
  hasText?: boolean;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(PAGE_MAX)
  limit?: number;

  /** The paging (ADR-0030): the previous page's `nextCursor`. */
  @IsOptional()
  @Type(() => Number)
  @IsRowId()
  cursor?: number;

  @IsOptional()
  @IsIn(VACANCY_SORTS)
  sort?: VacancySort;
}
