import { randomUUID } from 'node:crypto';
import type { ExecutionRequest, ExecutionResult, Runner } from './runner.js';

export type JobStatus = 'queued' | 'running' | 'succeeded' | 'failed';

export interface JobSnapshot {
  job_id: string;
  status: JobStatus;
  created_at: string;
  started_at?: string;
  finished_at?: string;
  attempt: number;
  error?: string;
}

export interface QueueSnapshot {
  running: number;
  queued: number;
  concurrency: number;
  jobs: JobSnapshot[];
}

export interface SubmitOptions {
  checkpoint?: { resumeFrom: string; path: string };
  maxAttempts?: number;
}

interface JobEntry {
  snapshot: JobSnapshot;
  runner: Runner;
  request: ExecutionRequest;
  options: SubmitOptions;
  resolve: (value: ExecutionResult) => void;
  reject: (error: unknown) => void;
}

export class JobQueue {
  private readonly concurrency: number;
  private readonly pending: JobEntry[] = [];
  private readonly active = new Map<string, JobEntry>();
  private readonly history = new Map<string, JobSnapshot>();

  constructor(concurrency = 1) {
    this.concurrency = Math.max(1, Math.trunc(concurrency));
  }

  submit(runner: Runner, request: ExecutionRequest, options: SubmitOptions = {}): Promise<ExecutionResult> {
    return new Promise<ExecutionResult>((resolve, reject) => {
      const entry: JobEntry = {
        snapshot: {
          job_id: request.runId, status: 'queued', created_at: new Date().toISOString(),
          attempt: 0, ...(options.checkpoint ? { resumed_from: options.checkpoint.resumeFrom } : {}),
        },
        runner, request, options, resolve, reject,
      };
      this.history.set(entry.snapshot.job_id, entry.snapshot);
      this.pending.push(entry);
      this.pump();
    });
  }

  snapshot(): QueueSnapshot {
    const jobs = [...this.history.values()].map((job) => ({ ...job }));
    return {
      running: this.active.size,
      queued: this.pending.length,
      concurrency: this.concurrency,
      jobs,
    };
  }

  private pump(): void {
    while (this.active.size < this.concurrency && this.pending.length > 0) {
      const entry = this.pending.shift()!;
      this.active.set(entry.snapshot.job_id, entry);
      void this.runEntry(entry).finally(() => {
        this.active.delete(entry.snapshot.job_id);
        this.pump();
      });
    }
  }

  private async runEntry(entry: JobEntry): Promise<void> {
    const maxAttempts = Math.max(1, entry.options.maxAttempts ?? 1);
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      entry.snapshot.status = 'running';
      entry.snapshot.attempt = attempt;
      entry.snapshot.started_at = new Date().toISOString();
      try {
        const result = await entry.runner.execute(entry.request);
        entry.snapshot.status = 'succeeded';
        entry.snapshot.finished_at = new Date().toISOString();
        entry.resolve({ ...result, ...(entry.options.checkpoint ? { resumed_from: entry.options.checkpoint.resumeFrom, checkpoint_path: entry.options.checkpoint.path } : {}) });
        return;
      } catch (error) {
        entry.snapshot.error = error instanceof Error ? error.message : String(error);
        if (attempt >= maxAttempts) {
          entry.snapshot.status = 'failed';
          entry.snapshot.finished_at = new Date().toISOString();
          entry.reject(error);
          return;
        }
      }
    }
  }
}

export function newJobId(): string {
  return `job_${randomUUID().replace(/-/g, '').slice(0, 16)}`;
}