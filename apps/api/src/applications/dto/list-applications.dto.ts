import {
  APPLICATION_SORTS,
  APPLICATION_STATES,
  type ApplicationSort,
  type ApplicationState,
  LIST_LIMIT_MAX,
  MAX_LENGTH,
  PIPELINE_STATUSES,
  type PipelineStatus,
  Recommendation,
} from '@job-search-copilot/core';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsDate,
  IsEnum,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { queryInstant, queryList, queryNumber } from '../../common/query-params';
import { IsRowId } from '../../common/row-id';
import { TAG_FILTER_MAX } from '../../vacancies/dto/list-vacancies.dto';

export class ListApplicationsQueryDto {
  /** `?status=A,B` — any of them. */
  @IsOptional()
  @Transform(({ value }) => queryList(value))
  @IsIn(PIPELINE_STATUSES, { each: true })
  status?: PipelineStatus[];

  /** The derived Active / Timeout split (ADR-0031); ANDs with `status`. */
  @IsOptional()
  @IsIn(APPLICATION_STATES)
  state?: ApplicationState;

  /** `?recommendation=A,B` — any of them. */
  @IsOptional()
  @Transform(({ value }) => queryList(value))
  @IsEnum(Recommendation, { each: true })
  recommendation?: Recommendation[];

  /** `?tag=1,2` — any of them. */
  @IsOptional()
  @Transform(({ value }) => queryList(value)?.map(Number))
  @IsArray()
  @ArrayMaxSize(TAG_FILTER_MAX)
  @IsRowId({ each: true })
  tag?: number[];

  /** The score range, both ends included; an application without a score is in none. */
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

  /** Last moved from this instant, included. An instant, as `addedFrom` of /vacancies. */
  @IsOptional()
  @Transform(({ value }) => queryInstant(value))
  @IsDate()
  movedFrom?: Date;

  /** Last moved before this instant, excluded. */
  @IsOptional()
  @Transform(({ value }) => queryInstant(value))
  @IsDate()
  movedTo?: Date;

  @IsOptional()
  @IsString()
  @MaxLength(MAX_LENGTH.name)
  search?: string;

  /** Every row of this name's company, whatever its spelling (ADR-0032). */
  @IsOptional()
  @IsString()
  @MaxLength(MAX_LENGTH.name)
  sameCompanyAs?: string;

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
  @IsIn(APPLICATION_SORTS)
  sort?: ApplicationSort;
}
