import { MAX_LENGTH } from '@job-search-copilot/core';
import { IsString, MaxLength } from 'class-validator';

/** A blank `body` passes here and is core's 422 (ApplicationService.addComment). */
export class AddCommentDto {
  @IsString()
  @MaxLength(MAX_LENGTH.note)
  body!: string;
}
