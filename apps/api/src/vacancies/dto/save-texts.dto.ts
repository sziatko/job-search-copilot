import { MAX_LENGTH, POSTING_TEXTS_MAX } from '@job-search-copilot/core';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsString,
  MaxLength,
} from 'class-validator';
import { IsNestedItems } from '../../common/is-nested-items';
import { IsRowId } from '../../common/row-id';

export class PostingTextItemDto {
  @IsRowId()
  id!: number;

  /** The posting text; under core's MIN_TEXT_LENGTH it is skipped, not stored. */
  @IsString()
  @MaxLength(MAX_LENGTH.fullText)
  fullText!: string;
}

/** `POST /vacancies/text` — one transaction; a row with text, an unknown id or a short
 * text is skipped. */
export class SaveTextsDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(POSTING_TEXTS_MAX)
  @ArrayUnique((item: PostingTextItemDto) => item.id)
  @IsNestedItems(() => PostingTextItemDto)
  items!: PostingTextItemDto[];
}
