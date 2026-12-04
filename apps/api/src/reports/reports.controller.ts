import { Controller, Get, HttpCode, Post, Query, Req } from "@nestjs/common";
import type { Request } from "express";
import { identityOf } from "../auth/access.guard";
import { ReportsService } from "./reports.service";

/** features/dashboard/mocks.ts. Rules in access-rules.ts: today.view and dashboard.view (finance). */
@Controller("reports")
export class ReportsController {
  constructor(private readonly reports: ReportsService) {}

  @Get("finance")
  finance(@Req() req: Request, @Query("today") today?: string, @Query("branch") branch?: string) {
    return this.reports.finance(identityOf(req)!, today, branch);
  }

  /** Finance export (Pro): the month's money report as JSON; the browser builds the .xlsx. No body. 200, as the mock. */
  @Post("finance/exports")
  @HttpCode(200)
  financeExport(@Req() req: Request, @Query("month") month?: string, @Query("branch") branch?: string) {
    return this.reports.financeExport(identityOf(req)!, month, branch);
  }

  @Get("today")
  today(@Req() req: Request, @Query("today") today?: string, @Query("branch") branch?: string) {
    return this.reports.today(identityOf(req)!, today, branch);
  }
}
