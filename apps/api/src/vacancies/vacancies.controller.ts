import {
  type CommentSource,
  TagService,
  VacancyIntakeService,
  VacancyService,
} from '@job-search-copilot/core';
import {
  Body,
  Controller,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth } from '@nestjs/swagger';
import { AllowAnonymous } from '@thallesp/nestjs-better-auth';
import type { Response } from 'express';
import { ApiKeyGuard, CallerSource, CurrentUserId } from '../auth/api-key.guard';
import { ParseIdPipe } from '../common/row-id';
import { TagVacanciesDto } from '../tags/dto/tag-vacancies.dto';
import { IntakeVacanciesDto } from './dto/intake-vacancies.dto';
import { ListVacanciesQueryDto } from './dto/list-vacancies.dto';
import { MarkUnavailableDto } from './dto/mark-unavailable.dto';
import { SaveTextsDto } from './dto/save-texts.dto';
import { SaveVacancyDto } from './dto/save-vacancy.dto';
import { SubmitAnalysesDto, SubmitAnalysisDto } from './dto/submit-analysis.dto';
import { UpdateVacancyStatusDto } from './dto/update-vacancy-status.dto';

/** A session or an API key (ADR-0039). */
@Controller('vacancies')
@AllowAnonymous()
@UseGuards(ApiKeyGuard)
@ApiBearerAuth()
export class VacanciesController {
  constructor(
    private readonly vacancies: VacancyService,
    private readonly intakeService: VacancyIntakeService,
    private readonly tags: TagService,
  ) {}

  /**
   * Idempotent by applyUrl (the analysis is written once — ADR-0005, ADR-0033):
   * a new vacancy → 201 + Location; an applyUrl that already exists → 200, with this
   * analysis attached when the row had none (taken in by intake), else the stored
   * record untouched. Stays a POST — the id is server-assigned, so there's no
   * client-known URI to PUT to.
   */
  @Post()
  async save(
    @CurrentUserId() userId: string,
    @Body() dto: SaveVacancyDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    const { created, vacancy } = await this.vacancies.save(userId, dto);
    if (created) {
      res.status(201);
      res.setHeader('Location', `/api/v1/vacancies/${vacancy.id}`);
    } else {
      res.status(200);
    }
    return vacancy;
  }

  /**
   * Intake (ADR-0033), a collector's way in: `{ items }`, one per entry in order, each
   * `created` (a NEW vacancy, no text) or `duplicate` (`matchedBy`), with its id and
   * `needsText`. `tags` go on the created ones only. 200, not 201 — a batch can be all
   * duplicates.
   */
  @Post('intake')
  @HttpCode(200)
  intake(@CurrentUserId() userId: string, @Body() dto: IntakeVacanciesDto) {
    return this.intakeService.intakeMany(userId, dto.items, dto.tags);
  }

  /**
   * The posting texts, by the ids intake answered → 200 `{ saved: id[], skipped: id[] }`.
   * Never overwrites, moves no status; a short text (a captcha page), a row with text, an
   * unknown or another user's id is skipped.
   */
  @Post('text')
  @HttpCode(200)
  saveTexts(@CurrentUserId() userId: string, @Body() dto: SaveTextsDto) {
    return this.intakeService.saveTexts(userId, dto.items);
  }

  /**
   * The analysis of a vacancy that has none yet (ADR-0033) → 200 and the row. From NEW
   * it moves the vacancy by the rule; any other status is untouched. Already analysed →
   * 409, unknown id → 404 (DomainExceptionFilter).
   */
  @Post(':id/analysis')
  @HttpCode(200)
  submitAnalysis(
    @CurrentUserId() userId: string,
    @Param('id', new ParseIdPipe()) id: number,
    @Body() dto: SubmitAnalysisDto,
  ) {
    return this.vacancies.submitAnalysis(userId, { id, ...dto });
  }

  /** Up to ANALYSIS_BATCH_MAX analyses, all or none → 200 and the rows, in order. */
  @Post('analysis')
  @HttpCode(200)
  submitAnalyses(@CurrentUserId() userId: string, @Body() dto: SubmitAnalysesDto) {
    return this.vacancies.submitAnalyses(userId, dto.analyses);
  }

  /**
   * n8n's dead-posting check (ADR-0040): each vacancy still in the queue (NEW,
   * NOT_REVIEWED, SAVED_FOR_LATER) → UNAVAILABLE with its `reason` as a comment; any
   * other id — moved since, unknown, another user's — is skipped. 200
   * `{ moved: id[], skipped: id[] }`.
   */
  @Post('unavailable')
  @HttpCode(200)
  markUnavailable(
    @CurrentUserId() userId: string,
    @Body() dto: MarkUnavailableDto,
    @CallerSource() source: CommentSource,
  ) {
    return this.vacancies.markUnavailable(userId, dto.items, source);
  }

  /**
   * Adds and removes tags by name (ADR-0042), all or none → 204. A new name creates the tag.
   * An unknown vacancy → 404, a bad name or over the limit → 422.
   */
  @Post('tags')
  @HttpCode(204)
  tagVacancies(@CurrentUserId() userId: string, @Body() dto: TagVacanciesDto) {
    return this.tags.tagVacancies(userId, dto.items);
  }

  /** `{ items, total, nextCursor }`; paged by `cursor` (ADR-0030). */
  @Get()
  list(@CurrentUserId() userId: string, @Query() query: ListVacanciesQueryDto) {
    return this.vacancies.list(userId, query);
  }

  @Get(':id')
  async getById(@CurrentUserId() userId: string, @Param('id', new ParseIdPipe()) id: number) {
    const vacancy = await this.vacancies.getById(userId, id);
    if (!vacancy) {
      throw new NotFoundException(`Vacancy ${id} not found`);
    }
    return vacancy;
  }

  @Patch(':id/status')
  updateStatus(
    @CurrentUserId() userId: string,
    @Param('id', new ParseIdPipe()) id: number,
    @Body() dto: UpdateVacancyStatusDto,
    @CallerSource() source: CommentSource,
  ) {
    return this.vacancies.updateStatus(userId, id, dto.status, dto.comment, source);
  }
}
