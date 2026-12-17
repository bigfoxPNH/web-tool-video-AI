import { describe, expect, it, vi } from 'vitest';

import type { SourceAnalysisContract } from '../../src/domain/contracts';
import {
  BGM_DUCK_RAMP_SEC,
  buildBgmGainSchedule,
  computeBgmLoopSegments,
  createMasteringAudioGraph,
  decodeBgmBlob,
  detectSpeechDuckingWindows,
  isSupportedBgmFile,
} from '../../src/services/audioMasteringService';

describe('audioMasteringService (TASK-014)', () => {
  it('validates supported .mp3 and .wav BGM files and rejects unsupported formats', () => {
    expect(isSupportedBgmFile({ name: 'track.mp3', type: 'audio/mpeg' })).toBe(true);
    expect(isSupportedBgmFile({ name: 'Beat.WAV', type: 'audio/wav' })).toBe(true);
    expect(isSupportedBgmFile({ name: 'video.mp4', type: 'video/mp4' })).toBe(false);
    expect(isSupportedBgmFile({ name: 'voice.ogg', type: 'audio/ogg' })).toBe(false);
  });

  it('tiles BGM seamlessly when output clip is longer than BGM duration', () => {
    const segments = computeBgmLoopSegments(5, 18);
    expect(segments).toEqual([
      { startAtSec: 0, offsetSec: 0, durationSec: 5 },
      { startAtSec: 5, offsetSec: 0, durationSec: 5 },
      { startAtSec: 10, offsetSec: 0, durationSec: 5 },
      { startAtSec: 15, offsetSec: 0, durationSec: 3 },
    ]);
    const total = segments.reduce((sum, seg) => sum + seg.durationSec, 0);
    expect(total).toBeCloseTo(18, 3);
  });

  it('builds smooth 0.25s auto-ducking ramps and final linear fade-out to 0', () => {
    const sourceAnalysis: SourceAnalysisContract = {
      sourceId: 'src_duck',
      durationSec: 12,
      analyzedAt: '2026-01-01T00:00:00.000Z',
      sampleIntervalSec: 0.5,
      scenes: [
        {
          sceneId: 'scene-quiet',
          startSec: 0,
          endSec: 4,
          durationSec: 4,
          motionScore: 30,
          brightnessScore: 85,
          sharpnessScore: 80,
          audioEnergyScore: 20,
          qualityScore: 70,
          roleTag: 'detail-closeup',
        },
        {
          sceneId: 'scene-loud',
          startSec: 4,
          endSec: 8,
          durationSec: 4,
          motionScore: 65,
          brightnessScore: 90,
          sharpnessScore: 84,
          audioEnergyScore: 82,
          qualityScore: 85,
          roleTag: 'hook-candidate',
        },
      ],
      audioPeakTimestampsSec: [5.2],
      summary: { totalScenes: 2, highlightScenes: 1, filteredLowQualityScenes: 0 },
    };

    const windows = detectSpeechDuckingWindows({
      targetDurationSec: 12,
      hasTtsVoice: false,
      shots: [
        {
          sourceStartSec: 0,
          sourceEndSec: 4,
          durationSec: 4,
          playbackRate: 1,
          transitionIn: 'crossfade',
          motionEffect: 'ken-burns-in',
        },
        {
          sourceStartSec: 4,
          sourceEndSec: 8,
          durationSec: 4,
          playbackRate: 1,
          transitionIn: 'whip-pan',
          motionEffect: 'static-punch',
        },
        {
          sourceStartSec: 0,
          sourceEndSec: 4,
          durationSec: 4,
          playbackRate: 1,
          transitionIn: 'light-leak',
          motionEffect: 'pan-left',
        },
      ],
      sourceAnalysis,
    });

    expect(windows).toHaveLength(1);
    expect(windows[0]!.startSec).toBeGreaterThan(4);
    expect(windows[0]!.endSec).toBeCloseTo(8, 2);

    const schedule = buildBgmGainSchedule({
      targetDurationSec: 12,
      bgmConfig: {
        enabled: true,
        fileName: 'lofi.mp3',
        baseVolume: 0.35,
        duckedVolume: 0.12,
        fadeOutSec: 1.5,
      },
      duckingWindows: windows,
    });

    // Starts at baseVolume because scene 1 is quiet
    expect(schedule[0]).toEqual({ timeSec: 0, targetGain: 0.35, mode: 'set' });

    // Dips smoothly over 0.25s to duckedVolume when loud scene starts
    const duckRamp = schedule.find((pt) => pt.mode === 'linearRamp' && pt.targetGain === 0.12);
    expect(duckRamp).toBeDefined();
    expect(duckRamp!.timeSec - windows[0]!.startSec).toBeCloseTo(BGM_DUCK_RAMP_SEC, 2);

    // Lifts back smoothly to baseVolume after the ducking window ends
    const releaseRamp = schedule.find(
      (pt) => pt.mode === 'linearRamp' && pt.targetGain === 0.35 && pt.timeSec > windows[0]!.endSec,
    );
    expect(releaseRamp).toBeDefined();

    // Ends with linearRamp fade-out to 0 over the last 1.5s
    const fadeStart = schedule[schedule.length - 2]!;
    const fadeEnd = schedule[schedule.length - 1]!;
    expect(fadeStart.timeSec).toBeCloseTo(10.5, 2);
    expect(fadeEnd).toEqual({ timeSec: 12, targetGain: 0, mode: 'linearRamp' });
  });

  it('falls back safely when decoding BGM in Node/jsdom environments', async () => {
    const fakeMp3 = new Blob([new Uint8Array(64_000)], { type: 'audio/mpeg' });
    const decoded = await decodeBgmBlob(fakeMp3);
    expect(decoded.fallback).toBe(true);
    expect(decoded.buffer).toBeNull();
    expect(decoded.durationSec).toBeGreaterThan(0);
  });

  it('wires DynamicsCompressorNode, loops BGM buffer, and schedules ducking + fade-out on AudioContext', () => {
    const setValueAtTime = vi.fn();
    const linearRampToValueAtTime = vi.fn();
    const startedSegments: Array<[number, number, number]> = [];
    const stoppedCount = { value: 0 };

    const compressor = {
      threshold: { value: 0 },
      knee: { value: 0 },
      ratio: { value: 0 },
      attack: { value: 0 },
      release: { value: 0 },
      connect: vi.fn(),
    };
    const makeGainNode = () => ({
      gain: { value: 1, setValueAtTime, linearRampToValueAtTime },
      connect: vi.fn(),
    });
    const makeBufferSource = () => ({
      buffer: null as AudioBuffer | null,
      playbackRate: { value: 1 },
      connect: vi.fn(),
      start: vi.fn((when = 0, offset = 0, duration = 0) => {
        startedSegments.push([when, offset, duration]);
      }),
      stop: vi.fn(() => {
        stoppedCount.value += 1;
      }),
    });

    const mockAudioCtx = {
      currentTime: 2,
      createDynamicsCompressor: vi.fn(() => compressor),
      createGain: vi.fn(makeGainNode),
      createBufferSource: vi.fn(makeBufferSource),
    } as unknown as AudioContext;

    const destination = {} as AudioNode;
    const fakeBgmBuffer = { duration: 4 } as AudioBuffer;

    const graph = createMasteringAudioGraph({
      audioContext: mockAudioCtx,
      destination,
      targetDurationSec: 10,
      bgmConfig: {
        enabled: true,
        fileName: 'loop.mp3',
        baseVolume: 0.35,
        duckedVolume: 0.12,
        fadeOutSec: 1.5,
      },
      bgmBuffer: fakeBgmBuffer,
      duckingWindows: [{ startSec: 1, endSec: 5, reason: 'tts' }],
      sourceVolume: 0.2,
    });

    expect(compressor.connect).toHaveBeenCalledWith(destination);
    expect(graph.loopSegments).toHaveLength(3); // 4s + 4s + 2s = 10s

    graph.start(2);

    expect(startedSegments).toEqual([
      [2, 0, 4],
      [6, 0, 4],
      [10, 0, 2],
    ]);
    expect(setValueAtTime).toHaveBeenCalled();
    // Final fade-out ramps smoothly to 0 at startTime (2) + targetDuration (10) = 12
    expect(linearRampToValueAtTime).toHaveBeenCalledWith(0, 12);

    graph.stop();
    expect(stoppedCount.value).toBe(3);
  });
});
