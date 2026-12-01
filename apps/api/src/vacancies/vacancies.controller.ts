import {
  ApplicationService,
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
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth } from '@nestjs/swagger';
import { AllowAnonymous } from '@thallesp/nestjs-better-auth';
import { ApiKeyGuard, CallerSource, CurrentUserId } from '../auth/api-key.guard';
import { ParseIdPipe } from '../common/row-id';
import { TagVacanciesDto } from '../tags/dto/tag-vacancies.dto';
import { AddCommentDto } from './dto/add-comment.dto';
import { ApplyDto } from './dto/apply.dto';
import { BatchIdsQueryDto } from './dto/batch-ids.dto';
import { IntakeVacanciesDto } from './dto/intake-vacancies.dto';
import { ListVacanciesQueryDto } from './dto/list-vacancies.dto';
import { MarkUnavailableDto } from './dto/mark-unavailable.dto';
import { SaveTextsDto } from './dto/save-texts.dto';
import { SubmitAnalysesDto } from './dto/submit-analysis.dto';
import { UpdateApplicationDto } from './dto/update-application.dto';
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
    private readonly applications: ApplicationService,
  ) {}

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
   * The analyses of vacancies that have none yet (ADR-0033), up to ANALYSIS_BATCH_MAX, all
   * or none → 200 and the rows, in order. From NEW each moves by the rule; any other
   * status is untouched. Already analysed → 409, an unknown id → 404.
   */
  @Post('analysis')
  @HttpCode(200)
  submitAnalyses(@CurrentUserId() userId: string, @Body() dto: SubmitAnalysesDto) {
    return this.vacancies.submitAnalyses(userId, dto.items);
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

  /**
   * Several as `GET /:id` returns each, fullText included, in `ids` order — the analysis
   * queue's read. An unknown id → 404 naming it. Declared before `:id`, which would take
   * `batch` for an id and 400.
   */
  @Get('batch')
  async getBatch(@CurrentUserId() userId: string, @Query() { ids }: BatchIdsQueryDto) {
    const rows = await Promise.all(ids.map((id) => this.vacancies.getById(userId, id)));
    const missing = ids.filter((_, i) => rows[i] === null);
    if (missing.length > 0) {
      throw new NotFoundException(`Vacancy ${missing.join(', ')} not found`);
    }
    return rows;
  }

  @Get(':id')
  async getById(@CurrentUserId() userId: string, @Param('id', new ParseIdPipe()) id: number) {
    const vacancy = await this.vacancies.getById(userId, id);
    if (!vacancy) {
      throw new NotFoundException(`Vacancy ${id} not found`);
    }
    return vacancy;
  }

  /**
   * Edits what was entered when applying — the apply dialog re-opened → 204. A field left
   * out is untouched, a blank salary clears; a non-blank `comment` is added, USER, or AGENT
   * from an API key. An unknown id → 404.
   */
  @Patch(':id')
  @HttpCode(204)
  async updateApplication(
    @CurrentUserId() userId: string,
    @Param('id', new ParseIdPipe()) id: number,
    @Body() dto: UpdateApplicationDto,
    @CallerSource() source: CommentSource,
  ) {
    await this.applications.update(userId, id, dto, source);
  }

  /** Any status, triage or pipeline → 204; the caller refetches what it shows. */
  @Patch(':id/status')
  @HttpCode(204)
  async updateStatus(
    @CurrentUserId() userId: string,
    @Param('id', new ParseIdPipe()) id: number,
    @Body() dto: UpdateVacancyStatusDto,
    @CallerSource() source: CommentSource,
  ) {
    await this.vacancies.updateStatus(userId, id, dto.status, dto.comment, source);
  }

  /** A comment on any vacancy, applied or not → 204. USER, or AGENT from an API key. */
  @Post(':id/comments')
  @HttpCode(204)
  async addComment(
    @CurrentUserId() userId: string,
    @Param('id', new ParseIdPipe()) id: number,
    @Body() dto: AddCommentDto,
    @CallerSource() source: CommentSource,
  ) {
    await this.applications.addComment(userId, id, dto.body, source);
  }

  /**
   * The user applied → 204: APPLIED (then `status`, if given) with the dialog's fields, in
   * one transaction. Already in the pipeline → 422, an unknown id → 404.
   */
  @Post(':id/apply')
  @HttpCode(204)
  async apply(
    @CurrentUserId() userId: string,
    @Param('id', new ParseIdPipe()) id: number,
    @Body() dto: ApplyDto,
    @CallerSource() source: CommentSource,
  ) {
    await this.applications.record(userId, { vacancyId: id, ...dto }, source);
  }
}
