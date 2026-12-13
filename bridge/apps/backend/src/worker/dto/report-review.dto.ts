import { IsIn, IsInt, IsString, Max, MaxLength, Min } from 'class-validator';

import { REVIEW_STATES, type ReviewState } from '../entities/job.entity';

// Sent by a worker when the check of a job's result by a second model is over: how it ended and what the reviewer said (worker/src/review.ts).
export class ReportReviewDto {
  @IsIn(REVIEW_STATES)
  state: ReviewState;

  // How many times the main model redid the work after remarks.
  @IsInt()
  @Min(0)
  @Max(10)
  rounds: number;

  // The reviewer's summary and the remarks that were left; capped on arrival (the model's own words).
  @IsString()
  @MaxLength(20000)
  summary: string;
}
