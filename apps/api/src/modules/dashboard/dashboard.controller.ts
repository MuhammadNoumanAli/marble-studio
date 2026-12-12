import { Controller, Get } from "@nestjs/common";
import { DashboardService } from "./dashboard.service.js";
import { type DashboardSummary } from "./dashboard.service.js";

@Controller("dashboard")
export class DashboardController {
  constructor(private readonly dashboard: DashboardService) {}

  @Get()
  getSummary(): Promise<DashboardSummary> {
    return this.dashboard.getSummary();
  }
}
