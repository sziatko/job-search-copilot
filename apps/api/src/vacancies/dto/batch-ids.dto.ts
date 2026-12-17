import { ANALYSIS_BATCH_MAX } from '@job-search-copilot/core';
import { Transform } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray } from 'class-validator';
import { queryList } from '../../common/query-params';
import { IsRowId } from '../../common/row-id';

/** `?ids=1,2` — a repeated `?ids=1&ids=2` works too. `?ids=` or `?ids=a` is a 400. */
export class BatchIdsQueryDto {
  @Transform(({ value }) => queryList(value)?.map(Number))
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(ANALYSIS_BATCH_MAX)
  @IsRowId({ each: true })
  ids!: number[];
}
