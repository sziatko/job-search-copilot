import { ANALYSIS_BATCH_MAX, MAX_LENGTH, Recommendation } from '@job-search-copilot/core';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { IsNestedItems } from '../../common/is-nested-items';
import { IsRowId } from '../../common/row-id';
import { IsTagNames } from '../../tags/dto/tag-vacancies.dto';

/** One analysis in `POST /vacancies/analysis`. */
export class SubmitAnalysisItemDto {
  @IsRowId()
  id!: number;

  @IsInt()
  @Min(0)
  @Max(100)
  matchScore!: number;

  @IsEnum(Recommendation)
  recommendation!: Recommendation;

  /** Stored as the ANALYZER comment. */
  @IsString()
  @IsNotEmpty()
  @MaxLength(MAX_LENGTH.note)
  estimationComment!: string;

  /** Names to put on the vacancy; a bad one rejects the analysis too. */
  @IsTagNames()
  tags?: string[];
}

/** `POST /vacancies/analysis` — all or none, in one transaction. */
export class SubmitAnalysesDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(ANALYSIS_BATCH_MAX)
  @IsNestedItems(() => SubmitAnalysisItemDto)
  items!: SubmitAnalysisItemDto[];
}
