import { describe, expect, it } from 'vitest';

import { ProEditorCanvasAdapter } from '../../src/adapters/proEditorCanvasAdapter';
import { createFixtureManifest } from '../../src/domain/fixtures';
import { validateBatchManifest } from '../../src/domain/validators';
import { buildUniqueEditPlans } from '../../src/services/smartEditPlanner';

function createRequest(source = new Blob(['fixture-mp4'], { type: 'video/mp4' })) {
  const raw = createFixtureManifest();
  const editPlans = buildUniqueEditPlans({
    sourceDurationSec: raw.source.durationSec,
    scripts: raw.scripts,
    seed: raw.config.seed,
  });
  const result = validateBatchManifest({ ...raw, editPlans });
  if (!result.ok) throw new Error(result.issues.map((issue) => issue.message).join('; '));
  return {
    jobId: 'job-pro-test',
    manifest: result.value,
    slot: result.value.scripts[0]!,
    segment: { startSec: 0, endSec: 6 },
    source,
    signal: new AbortController().signal,
    onProgress: (_ratio: number, _stage?: string) => {},
  };
}

describe('ProEditorCanvasAdapter', () => {
  it('reports rising per-shot progress and produces the planned duration in test fallback mode', async () => {
    const adapter = new ProEditorCanvasAdapter({ fallbackMode: 'always' });
    const request = createRequest();
    const progress: number[] = [];
    const stages: string[] = [];

    const result = await adapter.render({
      ...request,
      onProgress: (ratio, stage) => {
        progress.push(ratio);
        if (stage) stages.push(stage);
      },
    });

    expect(progress[0]).toBe(0.02);
    expect(progress.at(-1)).toBe(1);
    expect(progress.every((ratio, index) => index === 0 || ratio >= progress[index - 1]!)).toBe(
      true,
    );
    expect(stages.some((stage) => stage.includes('cảnh'))).toBe(true);
    expect(result.durationSec).toBe(request.slot.targetDurationSec);
    expect(result.blob.size).toBeGreaterThan(0);
  });

  it('honors AbortSignal cancellation while reporting progress', async () => {
    const adapter = new ProEditorCanvasAdapter({ fallbackMode: 'always' });
    const request = createRequest();
    const controller = new AbortController();

    await expect(
      adapter.render({
        ...request,
        signal: controller.signal,
        onProgress: (ratio) => {
          if (ratio >= 0.15) controller.abort();
        },
      }),
    ).rejects.toMatchObject({ name: 'RenderAbortedError' });
  });

  it('rejects source blobs that are not MP4', async () => {
    const adapter = new ProEditorCanvasAdapter({ fallbackMode: 'always' });
    await expect(
      adapter.render(createRequest(new Blob(['not-mp4'], { type: 'video/webm' }))),
    ).rejects.toThrow('chỉ chấp nhận video nguồn .mp4');
  });
});
