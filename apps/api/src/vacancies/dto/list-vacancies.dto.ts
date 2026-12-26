import {
  LIST_LIMIT_MAX,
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
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { queryInstant, queryList, queryNumber } from '../../common/query-params';
import { IsRowId } from '../../common/row-id';

/** Max ids in `?tag=`, here and on /applications. */
export const TAG_FILTER_MAX = 20;

/** A query string's `true` / `false` as a boolean; anything else is left for `@IsBoolean` to refuse. */
function queryBoolean(value: unknown): unknown {
  if (value === 'true') return true;
  if (value === 'false') return false;
  return value;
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

  /** `?tag=1,2` — any of them. */
  @IsOptional()
  @Transform(({ value }) => queryList(value)?.map(Number))
  @IsArray()
  @ArrayMaxSize(TAG_FILTER_MAX)
  @IsRowId({ each: true })
  tag?: number[];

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
  // One page holds every match of a full `applyUrl` batch: the extension never pages.
  @ArrayMaxSize(LIST_LIMIT_MAX)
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
  @Max(LIST_LIMIT_MAX)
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
