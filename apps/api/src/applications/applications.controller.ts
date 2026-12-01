import { ApplicationService } from '@job-search-copilot/core';
import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth } from '@nestjs/swagger';
import { AllowAnonymous } from '@thallesp/nestjs-better-auth';
import { ApiKeyGuard, CurrentUserId } from '../auth/api-key.guard';
import { ListApplicationsQueryDto } from './dto/list-applications.dto';

/** A read view of the pipeline: its writes are actions on the vacancy, under `/vacancies`.
 * A session or an API key (ADR-0039). */
@Controller('applications')
@AllowAnonymous()
@UseGuards(ApiKeyGuard)
@ApiBearerAuth()
export class ApplicationsController {
  constructor(private readonly applications: ApplicationService) {}

  /** `{ items, total, nextCursor }`; paged by `cursor` (ADR-0030). */
  @Get()
  list(@CurrentUserId() userId: string, @Query() query: ListApplicationsQueryDto) {
    return this.applications.list(userId, query);
  }
}
