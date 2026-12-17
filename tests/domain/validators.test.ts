import { describe, expect, it } from 'vitest';

import {
  CONTRACT_VERSION,
  DEFAULT_BGM_CONFIG,
  DEFAULT_BRAND_KIT,
  DEFAULT_OVERLAY_STYLE,
  DEFAULT_VOICE_CONFIG,
  SAFE_ZONE_9_16,
  createEmptyVideoScriptItem,
  type ValidatedBatchManifest,
} from '../../src/domain/contracts';
import {
  FIXTURE_BATCH_CONFIG,
  FIXTURE_RENDER_JOBS,
  FIXTURE_SCRIPTS_IMPORT_JSON,
  FIXTURE_SOURCE_ASSET,
  FIXTURE_VIDEO_SCRIPTS,
  createFixtureManifest,
} from '../../src/domain/fixtures';
import {
  ContractViolationError,
  assertValidatedManifest,
  isValidatedManifest,
  issuesForPath,
  parseScriptsImport,
  parseSessionDraft,
  validateBatchConfigContract,
  validateBatchManifest,
  validateOverlayStyle,
  validateRenderJobContract,
  validateSourceAnalysisContract,
  validateSourceAssetContract,
  validateSourceAssetList,
  validateVideoScriptItem,
  validateVideoScriptList,
} from '../../src/domain/validators';

describe('DATA-CONTRACT validators', () => {
  describe('1. SourceAssetContract', () => {
    it('accepts the golden fixture source asset without warnings', () => {
      const res = validateSourceAssetContract(FIXTURE_SOURCE_ASSET);
      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.warnings).toHaveLength(0);
        expect(res.value.fileName).toBe(FIXTURE_SOURCE_ASSET.fileName);
      }
    });

    it('rejects unsupported mimeType, tiny dimensions, and invalid duration', () => {
      const res = validateSourceAssetContract({
        ...FIXTURE_SOURCE_ASSET,
        mimeType: 'video/x-msvideo',
        durationSec: 1,
        width: 100,
        sizeBytes: 0,
      });
      expect(res.ok).toBe(false);
      if (!res.ok) {
        const paths = res.issues.map((i) => i.path);
        expect(paths).toContain('source.mimeType');
        expect(paths).toContain('source.durationSec');
        expect(paths).toContain('source.width');
        expect(paths).toContain('source.sizeBytes');
      }
    });

    it('validates multi-source MP4 pools and reports non-MP4 filenames (.mov/.webm/.avi) clearly (TASK-017)', () => {
      const validPool = validateSourceAssetList([
        FIXTURE_SOURCE_ASSET,
        { ...FIXTURE_SOURCE_ASSET, id: 'src_2', fileName: 'unbox.mp4', durationSec: 22 },
      ]);
      expect(validPool.ok).toBe(true);
      if (validPool.ok) {
        expect(validPool.value).toHaveLength(2);
      }

      const mixedInvalid = validateSourceAssetList([
        FIXTURE_SOURCE_ASSET,
        {
          ...FIXTURE_SOURCE_ASSET,
          id: 'src_mov',
          fileName: 'clip-a.mov',
          mimeType: 'video/quicktime',
        },
        {
          ...FIXTURE_SOURCE_ASSET,
          id: 'src_webm',
          fileName: 'clip-b.webm',
          mimeType: 'video/webm',
        },
        {
          ...FIXTURE_SOURCE_ASSET,
          id: 'src_avi',
          fileName: 'clip-c.avi',
          mimeType: 'video/x-msvideo',
        },
      ]);
      expect(mixedInvalid.ok).toBe(false);
      if (!mixedInvalid.ok) {
        const joined = mixedInvalid.issues.map((i) => i.message).join(' ');
        expect(joined).toContain('clip-a.mov');
        expect(joined).toContain('clip-b.webm');
        expect(joined).toContain('clip-c.avi');
      }
    });
  });

  describe('2. BatchConfigContract', () => {
    it('accepts the golden fixture config against the fixture source', () => {
      const res = validateBatchConfigContract(FIXTURE_BATCH_CONFIG, FIXTURE_SOURCE_ASSET);
      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.warnings).toHaveLength(0);
      }
    });

    it('allows the per-batch duration default to exceed source duration', () => {
      const res = validateBatchConfigContract(
        { ...FIXTURE_BATCH_CONFIG, clipDurationSec: 25 },
        FIXTURE_SOURCE_ASSET,
      );
      expect(res.ok).toBe(true);
    });

    it('warns (non-blocking) when total batch length overlaps source duration', () => {
      const res = validateBatchConfigContract(
        { ...FIXTURE_BATCH_CONFIG, videoCount: 5, clipDurationSec: 6 },
        FIXTURE_SOURCE_ASSET,
      );
      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.warnings).toHaveLength(1);
        expect(res.warnings[0]?.code).toBe('overflow');
      }
    });

    it('rejects out-of-range videoCount, non-integer seed, and non-boolean showSafeZoneOverlay', () => {
      expect(SAFE_ZONE_9_16).toEqual({ topPct: 15, bottomPct: 25, rightPct: 15 });
      const res = validateBatchConfigContract({
        ...FIXTURE_BATCH_CONFIG,
        videoCount: 0,
        seed: 12.5,
        showSafeZoneOverlay: 'yes',
      });
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.issues.some((i) => i.path === 'config.videoCount')).toBe(true);
        expect(res.issues.some((i) => i.path === 'config.seed' && i.code === 'integer')).toBe(true);
        expect(
          res.issues.some((i) => i.path === 'config.showSafeZoneOverlay' && i.code === 'type'),
        ).toBe(true);
      }
    });

    it('supports optional voiceConfig with backward-compatible defaults and validates bounds', () => {
      const { voiceConfig: _omitted, ...legacyConfig } = FIXTURE_BATCH_CONFIG;
      const legacyRes = validateBatchConfigContract(legacyConfig, FIXTURE_SOURCE_ASSET);
      expect(legacyRes.ok).toBe(true);
      if (legacyRes.ok) {
        expect(legacyRes.value.voiceConfig).toEqual(DEFAULT_VOICE_CONFIG);
      }

      const invalidVoice = validateBatchConfigContract({
        ...FIXTURE_BATCH_CONFIG,
        voiceConfig: {
          enabled: 'yes',
          ttsModel: '',
          voice: 'unknown-voice',
          speechRate: 3.5,
          sourceAudioVolume: 1.5,
          syncDurationToVoice: 'true',
        },
      });
      expect(invalidVoice.ok).toBe(false);
      if (!invalidVoice.ok) {
        const paths = invalidVoice.issues.map((i) => i.path);
        expect(paths).toContain('config.voiceConfig.enabled');
        expect(paths).toContain('config.voiceConfig.ttsModel');
        expect(paths).toContain('config.voiceConfig.voice');
        expect(paths).toContain('config.voiceConfig.speechRate');
        expect(paths).toContain('config.voiceConfig.sourceAudioVolume');
        expect(paths).toContain('config.voiceConfig.syncDurationToVoice');
      }
    });

    it('supports backward-compatible colorGradePreset, enableSpeedRamp, and bgmConfig validation (TASK-013/014)', () => {
      const {
        colorGradePreset: _grade,
        enableSpeedRamp: _ramp,
        bgmConfig: _bgm,
        ...legacyConfig
      } = FIXTURE_BATCH_CONFIG;
      const legacyRes = validateBatchConfigContract(legacyConfig, FIXTURE_SOURCE_ASSET);
      expect(legacyRes.ok).toBe(true);
      if (legacyRes.ok) {
        expect(legacyRes.value.colorGradePreset).toBe('auto-rotate');
        expect(legacyRes.value.enableSpeedRamp).toBe(true);
        expect(legacyRes.value.bgmConfig).toEqual(DEFAULT_BGM_CONFIG);
      }

      const invalid = validateBatchConfigContract({
        ...FIXTURE_BATCH_CONFIG,
        colorGradePreset: 'neon-unknown',
        enableSpeedRamp: 'yes',
        bgmConfig: {
          enabled: 'true',
          fileName: '',
          baseVolume: 1.8,
          duckedVolume: -0.2,
          fadeOutSec: 25,
        },
      });
      expect(invalid.ok).toBe(false);
      if (!invalid.ok) {
        const paths = invalid.issues.map((i) => i.path);
        expect(paths).toContain('config.colorGradePreset');
        expect(paths).toContain('config.enableSpeedRamp');
        expect(paths).toContain('config.bgmConfig.enabled');
        expect(paths).toContain('config.bgmConfig.fileName');
        expect(paths).toContain('config.bgmConfig.baseVolume');
        expect(paths).toContain('config.bgmConfig.duckedVolume');
        expect(paths).toContain('config.bgmConfig.fadeOutSec');
      }
    });

    it('backfills BrandKitContract for legacy drafts and validates watermark & end-card bounds (TASK-015)', () => {
      const { brandKit: _omitted, ...legacyConfig } = FIXTURE_BATCH_CONFIG;
      const legacyRes = validateBatchConfigContract(legacyConfig, FIXTURE_SOURCE_ASSET);
      expect(legacyRes.ok).toBe(true);
      if (legacyRes.ok) {
        expect(legacyRes.value.brandKit).toEqual(DEFAULT_BRAND_KIT);
      }

      const invalid = validateBatchConfigContract({
        ...FIXTURE_BATCH_CONFIG,
        brandKit: {
          logoEnabled: true,
          logoFileName: 'logo.png',
          logoPosition: 'center-invalid',
          logoOpacity: 0.01,
          logoScalePct: 50,
          endCardEnabled: true,
          endCardDurationSec: 5.5,
          endCardHeadline: '   ',
          endCardSubtext: 'sub',
          endCardAccentColor: 'red',
        },
      });
      expect(invalid.ok).toBe(false);
      if (!invalid.ok) {
        const paths = invalid.issues.map((i) => i.path);
        expect(paths).toContain('config.brandKit.logoPosition');
        expect(paths).toContain('config.brandKit.logoOpacity');
        expect(paths).toContain('config.brandKit.logoScalePct');
        expect(paths).toContain('config.brandKit.endCardDurationSec');
        expect(paths).toContain('config.brandKit.endCardHeadline');
        expect(paths).toContain('config.brandKit.endCardAccentColor');
      }
    });
  });

  describe('3. VideoScriptItem & list', () => {
    it('accepts the golden fixture scripts with zero warnings', () => {
      const res = validateVideoScriptList(
        FIXTURE_VIDEO_SCRIPTS,
        FIXTURE_BATCH_CONFIG,
        FIXTURE_SOURCE_ASSET,
      );
      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.warnings).toHaveLength(0);
      }
    });

    it('rejects empty content, broken slotIndex sequence, and overflowing startOffsetSec', () => {
      const emptySlot = createEmptyVideoScriptItem(2);
      const res = validateVideoScriptItem(
        {
          ...emptySlot,
          startOffsetSec: 18,
          overlay: { ...emptySlot.overlay, textColor: 'red', backdropStyle: 'invalid-bg' },
        },
        { expectedIndex: 0, config: FIXTURE_BATCH_CONFIG, source: FIXTURE_SOURCE_ASSET },
      );
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.issues.some((i) => i.code === 'sequence')).toBe(true);
        expect(res.issues.some((i) => i.path === 'scripts[0]' && i.code === 'required')).toBe(true);
        expect(res.issues.some((i) => i.path === 'scripts[0].startOffsetSec')).toBe(true);
        expect(res.issues.some((i) => i.path === 'scripts[0].overlay.textColor')).toBe(true);
        expect(
          res.issues.some(
            (i) => i.path === 'scripts[0].overlay.backdropStyle' && i.code === 'enum',
          ),
        ).toBe(true);
      }
    });

    it('errors when script count mismatches config.videoCount', () => {
      const res = validateVideoScriptList(
        FIXTURE_VIDEO_SCRIPTS.slice(0, 2),
        FIXTURE_BATCH_CONFIG,
        FIXTURE_SOURCE_ASSET,
      );
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.issues.some((i) => i.code === 'mismatch')).toBe(true);
      }
    });

    it('warns when narration body exceeds recommended speaking pace', () => {
      const denseBody = Array.from({ length: 40 }, () => 'từ').join(' ');
      const res = validateVideoScriptItem(
        { ...FIXTURE_VIDEO_SCRIPTS[0], body: denseBody },
        { expectedIndex: 0, config: FIXTURE_BATCH_CONFIG, source: FIXTURE_SOURCE_ASSET },
      );
      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.warnings.some((w) => w.path === 'scripts[0].body')).toBe(true);
      }
    });
  });

  describe('4. RenderJobContract', () => {
    it('accepts all golden fixture render jobs (completed, queued, failed)', () => {
      for (const job of FIXTURE_RENDER_JOBS) {
        const res = validateRenderJobContract(job, FIXTURE_SOURCE_ASSET);
        expect(res.ok).toBe(true);
      }
    });

    it('enforces state invariants on completed, failed, queued jobs and segment bounds', () => {
      const badCompleted = validateRenderJobContract(
        {
          ...FIXTURE_RENDER_JOBS[0],
          status: 'completed',
          progress: 0.5,
          output: null,
          segment: { startSec: 15, endSec: 25 },
        },
        FIXTURE_SOURCE_ASSET,
      );
      expect(badCompleted.ok).toBe(false);
      if (!badCompleted.ok) {
        expect(
          badCompleted.issues.some((i) => i.path === 'job.progress' && i.code === 'state'),
        ).toBe(true);
        expect(badCompleted.issues.some((i) => i.path === 'job.output' && i.code === 'state')).toBe(
          true,
        );
        expect(badCompleted.issues.some((i) => i.path === 'job.segment.endSec')).toBe(true);
      }

      const badFailed = validateRenderJobContract({
        ...FIXTURE_RENDER_JOBS[2],
        status: 'failed',
        error: '   ',
      });
      expect(badFailed.ok).toBe(false);
      if (!badFailed.ok) {
        expect(badFailed.issues.some((i) => i.path === 'job.error' && i.code === 'state')).toBe(
          true,
        );
      }
    });
  });

  describe('BatchManifestContract gate & runtime brand', () => {
    it('returns a deep-frozen, WeakSet-registered ValidatedBatchManifest', () => {
      const raw = createFixtureManifest();
      expect(isValidatedManifest(raw)).toBe(false);

      const res = validateBatchManifest(raw);
      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(isValidatedManifest(res.value)).toBe(true);
        expect(() => assertValidatedManifest(res.value)).not.toThrow();
        expect(Object.isFrozen(res.value)).toBe(true);
        expect(Object.isFrozen(res.value.config)).toBe(true);
        expect(Object.isFrozen(res.value.scripts[0])).toBe(true);
      }
    });

    it('blocks forged manifests cast via TypeScript from passing assertValidatedManifest', () => {
      const forged = createFixtureManifest() as unknown as ValidatedBatchManifest;
      expect(() => assertValidatedManifest(forged)).toThrow(ContractViolationError);
    });

    it('rejects mismatched contractVersion', () => {
      const res = validateBatchManifest({
        ...createFixtureManifest(),
        contractVersion: '9.9.9',
      });
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.issues.some((i) => i.path === 'contractVersion' && i.code === 'version')).toBe(
          true,
        );
      }
    });
  });

  describe('JSON import, draft restore & path filtering helpers', () => {
    it('parses and validates the sample scripts JSON payload', () => {
      const res = parseScriptsImport(
        FIXTURE_SCRIPTS_IMPORT_JSON,
        FIXTURE_BATCH_CONFIG,
        FIXTURE_SOURCE_ASSET,
      );
      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.value).toHaveLength(3);
      }
    });

    it('restores valid localStorage session drafts and rejects wrong contractVersion', () => {
      const draft = parseSessionDraft({
        contractVersion: CONTRACT_VERSION,
        savedAt: '2026-01-01T00:00:00.000Z',
        sourceAsset: FIXTURE_SOURCE_ASSET,
        config: FIXTURE_BATCH_CONFIG,
        scripts: FIXTURE_VIDEO_SCRIPTS,
      });
      expect(draft).not.toBeNull();
      expect(draft?.scripts).toHaveLength(3);

      expect(parseSessionDraft({ contractVersion: '0.0.1' })).toBeNull();
    });

    it('migrates v1 scripts to per-video duration and merged content, requiring old sources to be reselected', () => {
      const {
        targetDurationSec: _duration,
        contentText: _content,
        ...legacyScript
      } = FIXTURE_VIDEO_SCRIPTS[0]!;
      const { mimeType: _mime, fileName: _name, ...oldSource } = FIXTURE_SOURCE_ASSET;
      const migrated = parseSessionDraft({
        contractVersion: '1.0.0',
        savedAt: '2026-01-01T00:00:00.000Z',
        sourceAsset: {
          ...oldSource,
          fileName: 'legacy-source.webm',
          mimeType: 'video/webm',
        },
        config: FIXTURE_BATCH_CONFIG,
        scripts: [legacyScript],
      });

      expect(migrated?.sourceAsset).toBeNull();
      expect(migrated?.scripts[0]?.targetDurationSec).toBe(FIXTURE_BATCH_CONFIG.clipDurationSec);
      expect(migrated?.scripts[0]?.contentText).toContain(legacyScript.hook);
      expect(migrated?.contractVersion).toBe(CONTRACT_VERSION);
    });

    it('filters issues cleanly by slot path prefix', () => {
      const res = validateVideoScriptList(
        [createEmptyVideoScriptItem(0), ...FIXTURE_VIDEO_SCRIPTS.slice(1)],
        FIXTURE_BATCH_CONFIG,
        FIXTURE_SOURCE_ASSET,
      );
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(issuesForPath(res.issues, 'scripts[0]').length).toBeGreaterThan(0);
        expect(issuesForPath(res.issues, 'scripts[1]')).toHaveLength(0);
      }
    });

    it('backfills bottom-locked subtitle fields for legacy OverlayStyle drafts and enforces bounds', () => {
      const legacy = validateOverlayStyle(
        {
          position: 'bottom',
          backdropStyle: 'solid-pill',
          fontScale: 1,
          textColor: '#ffffff',
          backgroundOpacity: 0.55,
        },
        'scripts[0].overlay',
      );
      expect(legacy.ok).toBe(true);
      if (legacy.ok) {
        expect(legacy.value.subtitlePosition).toBe('bottom');
        expect(legacy.value.bottomMarginPct).toBe(DEFAULT_OVERLAY_STYLE.bottomMarginPct);
        expect(legacy.value.karaokeHighlight).toBe(true);
        expect(legacy.value.highlightColor).toBe('#FFE033');
      }

      const invalid = validateOverlayStyle(
        {
          ...DEFAULT_OVERLAY_STYLE,
          bottomMarginPct: 45,
          karaokeHighlight: 'yes',
          highlightColor: 'yellow',
        },
        'scripts[0].overlay',
      );
      expect(invalid.ok).toBe(false);
      if (!invalid.ok) {
        const paths = invalid.issues.map((i) => i.path);
        expect(paths).toContain('scripts[0].overlay.bottomMarginPct');
        expect(paths).toContain('scripts[0].overlay.karaokeHighlight');
        expect(paths).toContain('scripts[0].overlay.highlightColor');
      }
    });

    it('validates SourceAnalysisContract bounds and rejects malformed scene scores', () => {
      const invalid = validateSourceAnalysisContract({
        sourceId: '',
        durationSec: 18,
        analyzedAt: 'not-a-date',
        sampleIntervalSec: 0.5,
        scenes: [
          {
            sceneId: 'scene-1',
            startSec: 5,
            endSec: 4,
            durationSec: -1,
            motionScore: 150,
            brightnessScore: 50,
            sharpnessScore: 50,
            audioEnergyScore: 50,
            qualityScore: 50,
            roleTag: 'unknown-tag',
          },
        ],
        audioPeakTimestampsSec: [999],
      });
      expect(invalid.ok).toBe(false);
      if (!invalid.ok) {
        const paths = invalid.issues.map((i) => i.path);
        expect(paths).toContain('sourceAnalysis.sourceId');
        expect(paths).toContain('sourceAnalysis.scenes[0].endSec');
        expect(paths).toContain('sourceAnalysis.scenes[0].motionScore');
        expect(paths).toContain('sourceAnalysis.scenes[0].roleTag');
        expect(paths).toContain('sourceAnalysis.audioPeakTimestampsSec[0]');
      }
    });
  });
});
