import { MAX_LENGTH, PIPELINE_STATUSES, type PipelineStatus } from '@job-search-copilot/core';
import { IsBoolean, IsIn, IsOptional, IsString, MaxLength } from 'class-validator';

/** POST /vacancies/:id/apply — the apply dialog's fields; the vacancy is the path's. The
 * by-(company,title) path is MCP's `record_application` only. */
export class ApplyDto {
  @IsOptional()
  @IsString()
  @MaxLength(MAX_LENGTH.name)
  salaryInApplication?: string;

  @IsOptional()
  @IsBoolean()
  usedTailoredResume?: boolean;

  @IsOptional()
  @IsBoolean()
  sentCoverLetter?: boolean;

  /** Added as a comment on the vacancy: USER, or AGENT from an API key. */
  @IsOptional()
  @IsString()
  @MaxLength(MAX_LENGTH.note)
  comment?: string;

  /** Where the application already is; APPLIED is journaled first either way. */
  @IsOptional()
  @IsIn(PIPELINE_STATUSES)
  status?: PipelineStatus;
}
