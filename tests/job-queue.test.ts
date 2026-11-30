import { describe, expect, it } from 'vitest';
import { JobQueue } from '../src/tools/job-queue.js';
import type { ExecutionRequest, ExecutionResult, Runner } from '../src/tools/runner.js';

function request(id: string, overrides: Partial<ExecutionRequest> = {}): ExecutionRequest {
  return {
    projectId: 'proj_1', runId: id, workspace: '.', evidenceDir: '.', command: 'python run.py', workDir: '.', seed: 42, timeoutMs: 5000,
    ...overrides,
  };
}

function result(id: string, status: 'succeeded' | 'failed' | 'timeout' = 'succeeded'): ExecutionResult {
  return {
    runner: 'fake', status, command: 'python run.py', workDir: '.', exitCode: status === 'succeeded' ? 0 : 1,
    startedAt: '2026-11-30T00:00:00.000Z', finishedAt: '2026-11-30T00:00:01.000Z', durationMs: 1000,
    stdout: `result:${id}`, stderr: '', env: {}, gpu: false,
  };
}

class RecordingRunner implements Runner {
  calls: ExecutionRequest[] = [];
  name(): string { return 'recording'; }
  async execute(execution: ExecutionRequest): Promise<ExecutionResult> { this.calls.push(execution); return result(execution.runId); }
}

describe('job queue', () => {
  it('runs jobs with bounded concurrency and preserves completion order', async () => {
    const queue = new JobQueue(2);
    const runner = new RecordingRunner();
    const done = await Promise.all(['a', 'b', 'c', 'd'].map((id) => queue.submit(runner, request(id))));
    expect(done.map((item) => item.stdout)).toEqual(['result:a', 'result:b', 'result:c', 'result:d']);
    expect(runner.calls).toHaveLength(4);
  });

  it('tracks queued, running, and finished jobs', async () => {
    const queue = new JobQueue(1);
    const runner = new RecordingRunner();
    const first = queue.submit(runner, request('a'));
    const second = queue.submit(runner, request('b'));
    expect(queue.snapshot().jobs.map((job) => job.job_id)).toEqual(['a', 'b']);
    await Promise.all([first, second]);
    const snapshot = queue.snapshot();
    expect(snapshot.jobs.every((job) => job.status === 'succeeded')).toBe(true);
    expect(snapshot.running).toBe(0);
    expect(snapshot.queued).toBe(0);
  });

  it('isolates a failed job and keeps the queue usable', async () => {
    const queue = new JobQueue(1);
    const failing = new (class extends RecordingRunner {
      override async execute(execution: ExecutionRequest): Promise<ExecutionResult> {
        if (execution.runId === 'bad') throw new Error('boom');
        return super.execute(execution);
      }
    })();
    await expect(queue.submit(failing, request('bad'))).rejects.toThrow('boom');
    const recovered = await queue.submit(failing, request('good'));
    expect(recovered.stdout).toBe('result:good');
  });

  it('supports per-job checkpoints for resumable work', async () => {
    const queue = new JobQueue(1);
    const runner = new RecordingRunner();
    const output = await queue.submit(runner, request('resume'), { checkpoint: { resumeFrom: 'step-3', path: 'ckpt-3.pt' } });
    expect(output.resumed_from).toBe('step-3');
    expect(output.checkpoint_path).toBe('ckpt-3.pt');
  });
});