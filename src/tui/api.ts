import { randomUUID } from 'node:crypto';
import type { Event, Project } from '../domain/types.js';

export class TuiApiError extends Error {
  constructor(message: string, public readonly status?: number) {
    super(message);
    this.name = 'TuiApiError';
  }
}

export class TuiApi {
  readonly baseUrl: string;

  constructor(baseUrl: string) {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
  }

  url(path: string): string {
    return `${this.baseUrl}${path}`;
  }

  reportUrl(projectId: string): string {
    return this.url(`/api/v1/projects/${encodeURIComponent(projectId)}/report.html`);
  }

  packageUrl(projectId: string): string {
    return this.url(`/api/v1/projects/${encodeURIComponent(projectId)}/package`);
  }

  async ready(): Promise<boolean> {
    try {
      const response = await fetch(this.url('/readyz'), { signal: AbortSignal.timeout(2500) });
      return response.ok;
    } catch {
      return false;
    }
  }

  listProjects(): Promise<Project[]> {
    return this.request<Project[]>('/api/v1/projects');
  }

  getProject(id: string): Promise<Project> {
    return this.request<Project>(`/api/v1/projects/${encodeURIComponent(id)}`);
  }

  events(id: string, after = 0, limit = 300): Promise<Event[]> {
    return this.request<Event[]>(`/api/v1/projects/${encodeURIComponent(id)}/events?after=${after}&limit=${limit}`);
  }

  start(id: string): Promise<Project> {
    return this.mutate<Project>(`/api/v1/projects/${encodeURIComponent(id)}/start`);
  }

  selectClaims(id: string, claimIds: string[]): Promise<Project> {
    return this.mutate<Project>(`/api/v1/projects/${encodeURIComponent(id)}/claims`, { claim_ids: claimIds });
  }

  confirmPlan(id: string): Promise<unknown> {
    return this.mutate<unknown>(`/api/v1/projects/${encodeURIComponent(id)}/plan/confirm`);
  }

  approvePatch(id: string, approvedBy = 'tui-user'): Promise<unknown> {
    return this.mutate<unknown>(`/api/v1/projects/${encodeURIComponent(id)}/patch/approve`, { approved_by: approvedBy });
  }

  rejectPatch(id: string, reason = 'rejected from TUI'): Promise<Project> {
    return this.mutate<Project>(`/api/v1/projects/${encodeURIComponent(id)}/patch/reject`, { reason });
  }

  stop(id: string): Promise<Project> {
    return this.mutate<Project>(`/api/v1/projects/${encodeURIComponent(id)}/stop`);
  }

  regenerateReport(id: string): Promise<Project> {
    return this.mutate<Project>(`/api/v1/projects/${encodeURIComponent(id)}/report/summarize`);
  }

  private mutate<T>(path: string, body?: unknown): Promise<T> {
    return this.request<T>(path, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'idempotency-key': randomUUID(),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  }

  private async request<T>(path: string, init?: RequestInit): Promise<T> {
    let response: Response;
    try {
      response = await fetch(this.url(path), {
        ...init,
        signal: AbortSignal.timeout(15_000),
      });
    } catch (error) {
      throw new TuiApiError(`无法连接 ReproLens API：${(error as Error).message}`);
    }
    const text = await response.text();
    let data: unknown = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = { error: { message: text } };
    }
    if (!response.ok) {
      const message = (data as { error?: { message?: string } } | null)?.error?.message ?? `HTTP ${response.status}`;
      throw new TuiApiError(message, response.status);
    }
    return data as T;
  }
}