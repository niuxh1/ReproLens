import type { AgentReportSummary, Claim, Diagnosis, Event, ExperimentPlan, Paper, Project, ReflectionTrigger, RepoSummary, Run, Verification } from '../domain/types.js';
export interface DiagnosisContext { plan?: ExperimentPlan; verification?: Verification; trigger?: ReflectionTrigger; }

export interface Analyzer {
  extractClaims(paper: Paper, repo: RepoSummary): Promise<Claim[]>;
  buildPlan(claim: Claim, paper: Paper, repo: RepoSummary): Promise<ExperimentPlan>;
  diagnose(run: Run, repo: RepoSummary, workspace: string, context?: DiagnosisContext): Promise<Diagnosis>;
  summarizeReport?(project: Project, events: Event[]): Promise<AgentReportSummary>;
}