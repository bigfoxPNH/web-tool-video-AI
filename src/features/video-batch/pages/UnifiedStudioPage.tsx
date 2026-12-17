import {
  CheckCircleOutlined,
  CloseCircleOutlined,
  CustomerServiceOutlined,
  DeleteOutlined,
  DownloadOutlined,
  EyeOutlined,
  FileZipOutlined,
  InboxOutlined,
  KeyOutlined,
  PictureOutlined,
  PlayCircleOutlined,
  PlusOutlined,
  ReloadOutlined,
  RobotOutlined,
  RocketOutlined,
  SettingOutlined,
  SoundOutlined,
  StopOutlined,
  ThunderboltOutlined,
  UploadOutlined,
} from '@ant-design/icons';
import {
  Alert,
  App as AntApp,
  Button,
  Card,
  Col,
  Collapse,
  Divider,
  Input,
  InputNumber,
  Modal,
  Progress,
  Row,
  Segmented,
  Select,
  Slider,
  Space,
  Switch,
  Tag,
  Tooltip,
  Typography,
  Upload,
} from 'antd';
import type { UploadProps } from 'antd';
import { useEffect, useState } from 'react';

import {
  ASPECT_RATIOS,
  COLOR_GRADE_PRESETS,
  DEFAULT_BGM_CONFIG,
  DEFAULT_BRAND_KIT,
  DEFAULT_CLOUD_TTS_BASE_URL,
  DEFAULT_LOCAL_TTS_BASE_URL,
  DEFAULT_OVERLAY_STYLE,
  DEFAULT_VOICE_CONFIG,
  LIMITS,
  LOGO_POSITIONS,
  MARKETING_ANGLES,
  MULTI_SOURCE_STRATEGIES,
  PRODUCT_TONE_STYLES,
  type AnalyzedSceneRoleTag,
  type ColorGradePreset,
  type LogoPosition,
  type MarketingAngle,
  type MultiSourceStrategy,
  type NarrativeBeatIntent,
  type ProductToneStyle,
  type RenderJobContract,
  type SceneShotContract,
  type TtsVoice,
} from '../../../domain/contracts';
import {
  MARKETING_ANGLE_COLORS,
  MARKETING_ANGLE_LABELS,
  PRODUCT_TONE_LABELS,
} from '../../../domain/formatters';
import { PUBLIC_CLOUD_TTS_BASE_URL } from '../../../domain/ttsConfig';
import {
  TTS_VOICE_LABELS,
  TTS_VOICE_ORDER,
  formatBytes,
  formatDuration,
  formatResolution,
} from '../../../shared/utils/formatters';
import { SafeZone916Overlay } from '../components/SourcePreviewCard';
import { batchStudioActions, useBatchStudioStore } from '../state/useBatchStudioStore';

const STYLE_LABELS: Record<string, string> = {
  'dynamic-fast': 'Dynamic Fast',
  'cinematic-smooth': 'Cinematic Smooth',
  'viral-punch': 'Viral Punch',
  'clean-minimal': 'Clean Minimal',
  'warm-story': 'Warm Story',
};

const COLOR_GRADE_LABELS: Record<ColorGradePreset, string> = {
  'auto-rotate': 'Tự động xoay vòng (Auto-Rotate)',
  'clean-bright': 'Clean Bright (Sáng trong)',
  'warm-luxury': 'Warm Luxury (Ấm sang trọng)',
  'viral-contrast': 'Viral Contrast (Tương phản mạnh)',
  'film-matte': 'Film Matte (Điện ảnh dịu)',
};

const LOGO_POSITION_LABELS: Record<LogoPosition, string> = {
  'top-left': 'Góc trên trái',
  'top-right': 'Góc trên phải',
  'bottom-left': 'Góc dưới trái',
  'bottom-right': 'Góc dưới phải',
};

const ROLE_TAG_META: Record<AnalyzedSceneRoleTag, { label: string; color: string }> = {
  'hook-candidate': { label: 'Hook Highlight', color: '#fa8c16' },
  'action-highlight': { label: 'Action Highlight', color: '#722ed1' },
  'detail-closeup': { label: 'Cận cảnh (Slow)', color: '#13c2c2' },
  'b-roll': { label: 'B-Roll (Nhanh)', color: '#52c41a' },
  'low-quality': { label: 'Chất lượng thấp', color: '#8c8c8c' },
};

const INTENT_DISPLAY_META: Record<NarrativeBeatIntent, { label: string; color: string }> = {
  'hook-impact': { label: 'Hook', color: '#fa8c16' },
  'product-closeup': { label: 'Cận cảnh SP', color: '#13c2c2' },
  'action-demo': { label: 'Hành động', color: '#722ed1' },
  'lifestyle-benefit': { label: 'Lợi ích', color: '#52c41a' },
  'cta-closing': { label: 'CTA', color: '#eb2f96' },
};

const MULTI_SOURCE_STRATEGY_LABELS: Record<MultiSourceStrategy, string> = {
  'cross-mix-all': 'Trộn chéo tất cả video',
  'balanced-rotation': 'Xoay vòng cân bằng',
  'per-video-focus': 'Tập trung từng video',
};

function formatClockRange(startSec: number, endSec: number): string {
  const fmt = (sec: number) => {
    const clamped = Math.max(0, sec);
    const mm = String(Math.floor(clamped / 60)).padStart(2, '0');
    const ss = (clamped % 60).toFixed(1).padStart(4, '0');
    return `${mm}:${ss}`;
  };
  return `${fmt(startSec)}–${fmt(endSec)}`;
}

function summarizeTimelineMetrics(shots: readonly SceneShotContract[]): {
  beatCount: number;
  repeatPct: number;
  avgQuality: number | null;
} {
  if (shots.length === 0) return { beatCount: 0, repeatPct: 0, avgQuality: null };
  const beatIndices = new Set<number>();
  let overlappingCount = 0;
  let qualitySum = 0;
  let qualityCount = 0;

  for (let i = 0; i < shots.length; i += 1) {
    const shot = shots[i]!;
    if (typeof shot.matchedBeatIndex === 'number') beatIndices.add(shot.matchedBeatIndex);
    if (typeof shot.qualityScore === 'number') {
      qualitySum += shot.qualityScore;
      qualityCount += 1;
    }
    const srcA = shot.sourceAssetId ?? '__single__';
    for (let j = 0; j < i; j += 1) {
      const prev = shots[j]!;
      const srcB = prev.sourceAssetId ?? '__single__';
      if (
        srcA === srcB &&
        shot.sourceStartSec < prev.sourceEndSec - 0.05 &&
        shot.sourceEndSec > prev.sourceStartSec + 0.05
      ) {
        overlappingCount += 1;
        break;
      }
    }
  }

  return {
    beatCount: beatIndices.size > 0 ? beatIndices.size : shots.length,
    repeatPct: Math.round((overlappingCount / shots.length) * 100),
    avgQuality: qualityCount > 0 ? Math.round(qualitySum / qualityCount) : null,
  };
}

export default function UnifiedStudioPage() {
  const { message } = AntApp.useApp();
  const source = useBatchStudioStore((state) => state.source);
  const bgm = useBatchStudioStore((state) => state.bgm);
  const logo = useBatchStudioStore((state) => state.logo);
  const config = useBatchStudioStore((state) => state.config);
  const scripts = useBatchStudioStore((state) => state.scripts);
  const productBrief = useBatchStudioStore((state) => state.productBrief);
  const factoryGenerating = useBatchStudioStore((state) => state.factoryGenerating);
  const validation = useBatchStudioStore((state) => state.validation);
  const queue = useBatchStudioStore((state) => state.queue);
  const ai = useBatchStudioStore((state) => state.ai);
  const tabHiddenDuringRun = useBatchStudioStore((state) => state.tabHiddenDuringRun);
  const zipExporting = useBatchStudioStore((state) => state.zipExporting);
  const ttsPreviewing = useBatchStudioStore((state) => state.ttsPreviewing);
  const ttsPreviewError = useBatchStudioStore((state) => state.ttsPreviewError);
  const localTtsHealth = useBatchStudioStore((state) => state.localTtsHealth);
  const plans = batchStudioActions.previewEditPlans();
  const running = queue.status === 'running';
  const voiceConfig = { ...DEFAULT_VOICE_CONFIG, ...config.voiceConfig };
  const bgmConfig = config.bgmConfig ?? DEFAULT_BGM_CONFIG;
  const brandKit = { ...DEFAULT_BRAND_KIT, ...config.brandKit };
  const colorGradePreset = config.colorGradePreset ?? 'auto-rotate';
  const enableSpeedRamp = config.enableSpeedRamp ?? true;
  const multiSourceStrategy: MultiSourceStrategy = config.multiSourceStrategy ?? 'cross-mix-all';
  const totalPoolDurationSec = source.pool.reduce((sum, item) => sum + item.asset.durationSec, 0);
  const totalPoolHighlights = source.pool.reduce(
    (sum, item) => sum + (item.analysis?.summary.highlightScenes ?? 0),
    0,
  );
  const sourceIndexById = new Map(
    source.pool.map((item, idx) => [
      item.asset.id,
      { index: idx + 1, fileName: item.asset.fileName },
    ]),
  );
  const completedJobCount = queue.jobs.filter(
    (job) => job.status === 'completed' && job.output,
  ).length;
  const subtitleOverlay = scripts[0]?.overlay ?? DEFAULT_OVERLAY_STYLE;
  const bottomMarginPct = subtitleOverlay.bottomMarginPct ?? DEFAULT_OVERLAY_STYLE.bottomMarginPct;
  const karaokeHighlight =
    subtitleOverlay.karaokeHighlight ?? DEFAULT_OVERLAY_STYLE.karaokeHighlight;
  const highlightColor = subtitleOverlay.highlightColor ?? DEFAULT_OVERLAY_STYLE.highlightColor;
  const [factoryDurationSec, setFactoryDurationSec] = useState<number>(30);
  const [showAdvancedTts, setShowAdvancedTts] = useState<boolean>(false);
  const [preview, setPreview] = useState<{ title: string; url: string } | null>(null);

  useEffect(() => {
    return () => {
      if (preview) URL.revokeObjectURL(preview.url);
    };
  }, [preview]);

  // TASK-024: Silently wake & auto-connect zero-config TTS server on studio load.
  useEffect(() => {
    void batchStudioActions.autoWakeTtsServer();
  }, []);

  useEffect(() => {
    if (!voiceConfig.enabled || voiceConfig.providerMode !== 'local-free') return;
    const timer = setTimeout(() => {
      void batchStudioActions.autoWakeTtsServer();
    }, 300);
    return () => clearTimeout(timer);
  }, [voiceConfig.enabled, voiceConfig.providerMode, voiceConfig.localBaseUrl]);

  const uploadProps: UploadProps = {
    accept: '.mp4,video/mp4',
    multiple: true,
    showUploadList: false,
    disabled: running || Boolean(source.batchAnalysis?.active),
    beforeUpload: (file, fileList) => {
      if (fileList[0]?.uid === file.uid) {
        void batchStudioActions.addSourceFiles(fileList).then((result) => {
          if (result.ok) void message.success(result.message);
          else void message.warning(result.message);
        });
      }
      return false;
    },
  };

  const csvProps: UploadProps = {
    accept: '.csv,text/csv',
    multiple: false,
    showUploadList: false,
    disabled: running,
    beforeUpload: (file) => {
      void file
        .text()
        .then((text) => {
          const result = batchStudioActions.importScriptsCsv(text);
          if (result.ok) void message.success(result.message);
          else
            void message.error(
              result.issues?.map((issue) => issue.message).join(' · ') || result.message,
            );
        })
        .catch((error: unknown) => {
          void message.error(error instanceof Error ? error.message : 'Không đọc được file CSV.');
        });
      return false;
    },
  };

  const bgmUploadProps: UploadProps = {
    accept: '.mp3,.wav,audio/mpeg,audio/wav',
    multiple: false,
    showUploadList: false,
    disabled: running,
    beforeUpload: (file) => {
      void batchStudioActions.loadBgmFile(file).then((result) => {
        if (result.ok) void message.success(result.message);
        else void message.error(result.message);
      });
      return false;
    },
  };

  const logoUploadProps: UploadProps = {
    accept: '.png,.webp,image/png,image/webp',
    multiple: false,
    showUploadList: false,
    disabled: running,
    beforeUpload: (file) => {
      void batchStudioActions.loadLogoFile(file).then((result) => {
        if (result.ok) void message.success(result.message);
        else void message.error(result.message);
      });
      return false;
    },
  };

  const openPreview = async (job: RenderJobContract) => {
    const blob = await batchStudioActions.getOutputBlob(job.id);
    if (!blob) {
      void message.error('Không tìm thấy video trong bộ nhớ trình duyệt.');
      return;
    }
    setPreview({ title: job.title, url: URL.createObjectURL(blob) });
  };

  const startBatch = () => {
    void batchStudioActions.startBatch().then((result) => {
      if (result.ok) void message.success(result.message);
      else
        void message.error(
          result.issues?.map((issue) => issue.message).join(' · ') || result.message,
        );
    });
  };

  return (
    <Space orientation="vertical" size="large" style={{ width: '100%' }}>
      <Card
        title="1. Video MP4 gốc & cấu hình xuất"
        extra={
          <Button
            icon={<InboxOutlined />}
            loading={source.status === 'generating'}
            disabled={running}
            onClick={() => {
              void batchStudioActions.loadFixtureDemo().then((result) => {
                if (result.ok) void message.success(result.message);
                else void message.error(result.message);
              });
            }}
          >
            Dùng video MP4 mẫu
          </Button>
        }
      >
        <Row gutter={[20, 20]}>
          <Col xs={24} lg={12}>
            <Upload.Dragger {...uploadProps}>
              <p className="ant-upload-drag-icon">
                <UploadOutlined />
              </p>
              <p className="ant-upload-text">
                Kéo thả 1 hoặc nhiều video gốc (.MP4) cùng lúc để tool tự tổng hợp &amp; cắt ghép
              </p>
              <p className="ant-upload-hint">
                Chỉ nhận file .mp4 (video/mp4), tối đa {LIMITS.maxSourceAssets} video/kho. Xử lý
                100% cục bộ trên thiết bị.
              </p>
            </Upload.Dragger>
            {source.batchAnalysis?.active && (
              <Card
                size="small"
                style={{ marginTop: 12 }}
                styles={{ body: { padding: '8px 12px' } }}
              >
                <Space orientation="vertical" size={4} style={{ width: '100%' }}>
                  <Typography.Text style={{ fontSize: 12 }}>
                    {source.batchAnalysis.label}
                  </Typography.Text>
                  <Progress percent={source.batchAnalysis.percent} size="small" status="active" />
                </Space>
              </Card>
            )}
            {source.rejectedFiles.length > 0 && (
              <Alert
                type="warning"
                showIcon
                title="Một số file đã bị bỏ qua khi nạp kho nguồn"
                description={source.rejectedFiles.join(' · ')}
                style={{ marginTop: 12 }}
              />
            )}
            {source.error && (
              <Alert type="error" showIcon title={source.error} style={{ marginTop: 12 }} />
            )}
          </Col>
          <Col xs={24} lg={12}>
            {source.previewUrl && source.asset ? (
              <Space orientation="vertical" style={{ width: '100%' }}>
                <div
                  style={{
                    position: 'relative',
                    background: '#111',
                    borderRadius: 8,
                    overflow: 'hidden',
                  }}
                >
                  <video
                    src={source.previewUrl}
                    controls
                    playsInline
                    style={{ display: 'block', maxHeight: 320, width: '100%' }}
                  />
                  {config.showSafeZoneOverlay && <SafeZone916Overlay />}
                  <div
                    aria-label="Xem trước vị trí phụ đề dưới cùng"
                    style={{
                      position: 'absolute',
                      left: '8%',
                      right: '8%',
                      bottom: `${bottomMarginPct}%`,
                      pointerEvents: 'none',
                      textAlign: 'center',
                      zIndex: 3,
                    }}
                  >
                    <span
                      style={{
                        display: 'inline-block',
                        padding: '4px 10px',
                        borderRadius: 8,
                        background: 'rgba(0, 0, 0, 0.65)',
                        color: '#ffffff',
                        fontWeight: 800,
                        fontSize: 13,
                        lineHeight: 1.3,
                        textShadow: '0 1px 4px rgba(0, 0, 0, 0.95)',
                      }}
                    >
                      Phụ đề khóa đáy{' '}
                      <span
                        style={{
                          color: karaokeHighlight ? highlightColor : '#ffffff',
                          display: 'inline-block',
                          transform: karaokeHighlight ? 'scale(1.06)' : undefined,
                        }}
                      >
                        nổi bật
                      </span>{' '}
                      rõ nét
                    </span>
                  </div>
                </div>
                <Typography.Text type="secondary">
                  {source.asset.fileName} · {formatDuration(source.asset.durationSec)} ·{' '}
                  {formatResolution(source.asset.width, source.asset.height)} ·{' '}
                  {formatBytes(source.asset.sizeBytes)}
                </Typography.Text>
                {source.analysisStatus === 'analyzing' && (
                  <Card size="small" styles={{ body: { padding: '8px 12px' } }}>
                    <Space orientation="vertical" size={4} style={{ width: '100%' }}>
                      <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                        {source.analysisStage ?? 'Đang quét chuyển cảnh & chất lượng suộc gốc…'}
                      </Typography.Text>
                      <Progress
                        percent={Math.round(source.analysisProgress * 100)}
                        size="small"
                        status="active"
                      />
                    </Space>
                  </Card>
                )}
                {source.analysisStatus === 'ready' && source.analysis && (
                  <Alert
                    type="success"
                    showIcon
                    title={`Đã phân tích suộc gốc: phát hiện ${source.analysis.summary.totalScenes} cảnh thật • ${source.analysis.summary.highlightScenes} cảnh Highlight đẹp • Đã tự động lọc bỏ ${source.analysis.summary.filteredLowQualityScenes} đoạn tối/mờ`}
                    description={
                      source.analysis.audioPeakTimestampsSec.length > 0
                        ? `Nhận diện ${source.analysis.audioPeakTimestampsSec.length} mốc đỉnh âm thanh để căn cắt đúng nhịp.`
                        : undefined
                    }
                  />
                )}
              </Space>
            ) : (
              <Alert
                type={source.status === 'inspecting' ? 'info' : 'warning'}
                showIcon
                title={
                  source.status === 'inspecting' ? 'Đang kiểm tra video MP4…' : 'Chưa nạp video MP4'
                }
                description={validation.sourceIssues.map((issue) => issue.message).join(' · ')}
              />
            )}
          </Col>
        </Row>

        {source.pool.length > 0 && (
          <Card
            size="small"
            type="inner"
            style={{ marginTop: 16 }}
            title={
              <Space wrap>
                <Typography.Text strong>
                  Kho video suộc MP4 ({source.pool.length}/{LIMITS.maxSourceAssets} file)
                </Typography.Text>
                <Tag color="blue">Tổng thời lượng: {formatDuration(totalPoolDurationSec)}</Tag>
                {totalPoolHighlights > 0 && (
                  <Tag color="green">{totalPoolHighlights} cảnh Highlight đẹp</Tag>
                )}
              </Space>
            }
            extra={
              <Space wrap size="small">
                <Select<MultiSourceStrategy>
                  size="small"
                  value={multiSourceStrategy}
                  disabled={running}
                  style={{ minWidth: 190 }}
                  options={MULTI_SOURCE_STRATEGIES.map((strategy) => ({
                    value: strategy,
                    label: MULTI_SOURCE_STRATEGY_LABELS[strategy],
                  }))}
                  onChange={(strategy) =>
                    batchStudioActions.updateConfig({ multiSourceStrategy: strategy })
                  }
                />
                <Upload {...uploadProps}>
                  <Button
                    size="small"
                    icon={<PlusOutlined />}
                    disabled={
                      running ||
                      Boolean(source.batchAnalysis?.active) ||
                      source.pool.length >= LIMITS.maxSourceAssets
                    }
                  >
                    Thêm video .MP4
                  </Button>
                </Upload>
                <Button
                  size="small"
                  danger
                  icon={<DeleteOutlined />}
                  disabled={running}
                  onClick={() => batchStudioActions.clearSource()}
                >
                  Xóa toàn bộ kho
                </Button>
              </Space>
            }
          >
            <Row gutter={[10, 10]}>
              {source.pool.map((item, idx) => {
                const isSelected = item.asset.id === source.activeSourceId;
                return (
                  <Col key={item.asset.id} xs={24} sm={12} md={8}>
                    <div
                      onClick={() => batchStudioActions.selectActiveSource(item.asset.id)}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 10,
                        padding: 8,
                        borderRadius: 8,
                        border: isSelected ? '1.5px solid #1677ff' : '1px solid #e5e7eb',
                        background: isSelected ? '#f0f7ff' : '#fafafa',
                        cursor: 'pointer',
                      }}
                    >
                      {item.thumbnailUrl ? (
                        <img
                          src={item.thumbnailUrl}
                          alt={item.asset.fileName}
                          style={{
                            width: 56,
                            height: 40,
                            objectFit: 'cover',
                            borderRadius: 4,
                            flexShrink: 0,
                            background: '#111',
                          }}
                        />
                      ) : (
                        <div
                          style={{
                            width: 56,
                            height: 40,
                            borderRadius: 4,
                            background: '#222',
                            color: '#fff',
                            fontSize: 11,
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            flexShrink: 0,
                          }}
                        >
                          MP4
                        </div>
                      )}
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <Space size={4} style={{ display: 'flex', alignItems: 'center' }}>
                          <Tag color="geekblue" style={{ marginInlineEnd: 0 }}>
                            #{idx + 1}
                          </Tag>
                          <Typography.Text
                            strong
                            ellipsis={{ tooltip: item.asset.fileName }}
                            style={{ fontSize: 12 }}
                          >
                            {item.asset.fileName}
                          </Typography.Text>
                        </Space>
                        <Space size={6} wrap style={{ marginTop: 2 }}>
                          <Typography.Text type="secondary" style={{ fontSize: 11 }}>
                            {formatDuration(item.asset.durationSec)}
                          </Typography.Text>
                          {item.analysisStatus === 'analyzing' ? (
                            <Tag color="processing" style={{ fontSize: 10, marginInlineEnd: 0 }}>
                              Đang quét {Math.round(item.analysisProgress * 100)}%
                            </Tag>
                          ) : item.analysis ? (
                            <Tag color="success" style={{ fontSize: 10, marginInlineEnd: 0 }}>
                              {item.analysis.summary.highlightScenes} Highlight ·{' '}
                              {item.analysis.summary.totalScenes} cảnh
                            </Tag>
                          ) : null}
                        </Space>
                      </div>
                      <Button
                        size="small"
                        type="text"
                        danger
                        icon={<DeleteOutlined />}
                        disabled={running}
                        aria-label={`Xóa ${item.asset.fileName}`}
                        onClick={(event) => {
                          event.stopPropagation();
                          void batchStudioActions.removeSourceFromPool(item.asset.id);
                        }}
                      />
                    </div>
                  </Col>
                );
              })}
            </Row>
          </Card>
        )}

        <Row gutter={[16, 8]} align="middle" style={{ marginTop: 20 }}>
          <Col xs={24} md={8}>
            <Typography.Text strong>Số lượng video cần xuất</Typography.Text>
            <Space wrap style={{ display: 'flex', marginTop: 8 }}>
              {[3, 5, 10].map((count) => (
                <Button
                  key={count}
                  type={config.videoCount === count ? 'primary' : 'default'}
                  disabled={running}
                  onClick={() => batchStudioActions.updateConfig({ videoCount: count })}
                >
                  {count}
                </Button>
              ))}
              <InputNumber
                min={1}
                max={30}
                precision={0}
                value={config.videoCount}
                disabled={running}
                onChange={(videoCount) => {
                  if (typeof videoCount === 'number')
                    batchStudioActions.updateConfig({ videoCount });
                }}
              />
            </Space>
          </Col>
          <Col xs={24} md={8}>
            <Typography.Text strong>Tỷ lệ khung hình</Typography.Text>
            <Select
              value={config.aspectRatio}
              disabled={running}
              style={{ display: 'block', width: '100%', marginTop: 8 }}
              options={ASPECT_RATIOS.map((ratio) => ({ value: ratio, label: ratio }))}
              onChange={(aspectRatio) => batchStudioActions.updateConfig({ aspectRatio })}
            />
          </Col>
          <Col xs={24} md={8}>
            <Space style={{ marginTop: 24 }}>
              <Switch
                checked={config.showSafeZoneOverlay}
                disabled={running}
                onChange={(showSafeZoneOverlay) =>
                  batchStudioActions.updateConfig({ showSafeZoneOverlay })
                }
              />
              <Typography.Text>Lưới Safe-Zone 9:16</Typography.Text>
            </Space>
          </Col>
        </Row>

        <Divider titlePlacement="start" style={{ marginBlock: 16 }}>
          Vị trí phụ đề (Dưới cùng)
        </Divider>
        <Row gutter={[16, 12]} align="middle">
          <Col xs={24} md={10}>
            <Space style={{ width: '100%', justifyContent: 'space-between' }}>
              <Typography.Text strong>Cách đáy (%)</Typography.Text>
              <Tag color="blue">{bottomMarginPct}% chiều cao khung hình</Tag>
            </Space>
            <Slider
              min={LIMITS.minBottomMarginPct}
              max={LIMITS.maxBottomMarginPct}
              step={1}
              value={bottomMarginPct}
              disabled={running}
              onChange={(value) =>
                batchStudioActions.applySubtitleSettingsToAll({ bottomMarginPct: value })
              }
            />
          </Col>
          <Col xs={24} md={8}>
            <Typography.Text strong style={{ display: 'block', marginBottom: 8 }}>
              Chọn nhanh vị trí
            </Typography.Text>
            <Space wrap>
              <Button
                size="small"
                type={bottomMarginPct === 8 ? 'primary' : 'default'}
                disabled={running}
                onClick={() =>
                  batchStudioActions.applySubtitleSettingsToAll({ bottomMarginPct: 8 })
                }
              >
                Sát đáy (8%)
              </Button>
              <Button
                size="small"
                type={bottomMarginPct === 22 ? 'primary' : 'default'}
                disabled={running}
                onClick={() =>
                  batchStudioActions.applySubtitleSettingsToAll({ bottomMarginPct: 22 })
                }
              >
                Né Safe-Zone (22%)
              </Button>
            </Space>
          </Col>
          <Col xs={24} md={6}>
            <Space style={{ marginTop: 18 }}>
              <Switch
                checked={karaokeHighlight}
                disabled={running}
                onChange={(checked) =>
                  batchStudioActions.applySubtitleSettingsToAll({ karaokeHighlight: checked })
                }
              />
              <Typography.Text>Hiệu ứng Karaoke từng từ</Typography.Text>
            </Space>
          </Col>
        </Row>

        <Divider titlePlacement="start" style={{ marginBlock: 16 }}>
          Cinema Color Grading, Speed Ramp &amp; Nhạc nền (BGM)
        </Divider>
        <Row gutter={[16, 12]} align="middle">
          <Col xs={24} md={8}>
            <Typography.Text strong>Tone màu Cinema</Typography.Text>
            <Select<ColorGradePreset>
              value={colorGradePreset}
              disabled={running}
              style={{ display: 'block', width: '100%', marginTop: 8 }}
              options={COLOR_GRADE_PRESETS.map((preset) => ({
                value: preset,
                label: COLOR_GRADE_LABELS[preset],
              }))}
              onChange={(preset) => batchStudioActions.updateConfig({ colorGradePreset: preset })}
            />
          </Col>
          <Col xs={24} md={6}>
            <Space style={{ marginTop: 22 }}>
              <Switch
                checked={enableSpeedRamp}
                disabled={running}
                onChange={(checked) =>
                  batchStudioActions.updateConfig({ enableSpeedRamp: checked })
                }
              />
              <Typography.Text>Speed Ramp tự động</Typography.Text>
            </Space>
          </Col>
          <Col xs={24} md={10}>
            <Typography.Text strong style={{ display: 'block', marginBottom: 8 }}>
              Nhạc nền dùng chung (.MP3 / .WAV)
            </Typography.Text>
            <Space wrap>
              <Upload {...bgmUploadProps}>
                <Button icon={<CustomerServiceOutlined />} disabled={running}>
                  {bgm.fileName ? 'Đổi nhạc nền' : 'Chọn / thả file .mp3, .wav'}
                </Button>
              </Upload>
              {bgm.fileName && (
                <>
                  <Tag color={bgmConfig.enabled ? 'green' : 'default'}>
                    {bgm.fileName}
                    {bgm.sizeBytes > 0 ? ` · ${formatBytes(bgm.sizeBytes)}` : ''}
                  </Tag>
                  <Switch
                    checked={bgmConfig.enabled}
                    disabled={running || !bgm.blob}
                    checkedChildren="Bật BGM"
                    unCheckedChildren="Tắt"
                    onChange={(enabled) => batchStudioActions.updateBgmConfig({ enabled })}
                  />
                  <Button
                    size="small"
                    danger
                    icon={<DeleteOutlined />}
                    disabled={running}
                    onClick={() => void batchStudioActions.clearBgmFile()}
                  >
                    Xóa
                  </Button>
                </>
              )}
            </Space>
            {bgm.error && (
              <Typography.Text type="danger" style={{ display: 'block', marginTop: 4 }}>
                {bgm.error}
              </Typography.Text>
            )}
          </Col>
        </Row>

        {bgm.fileName && (
          <Row gutter={[16, 12]} align="middle" style={{ marginTop: 12 }}>
            <Col xs={24} md={8}>
              <Space style={{ width: '100%', justifyContent: 'space-between' }}>
                <Typography.Text>Âm lượng nhạc nền</Typography.Text>
                <Tag>{Math.round(bgmConfig.baseVolume * 100)}%</Tag>
              </Space>
              <Slider
                min={0}
                max={100}
                step={1}
                value={Math.round(bgmConfig.baseVolume * 100)}
                disabled={running || !bgmConfig.enabled}
                onChange={(val) => batchStudioActions.updateBgmConfig({ baseVolume: val / 100 })}
              />
            </Col>
            <Col xs={24} md={8}>
              <Space style={{ width: '100%', justifyContent: 'space-between' }}>
                <Typography.Text>Mức hạ khi có lời (Ducking)</Typography.Text>
                <Tag color="gold">{Math.round(bgmConfig.duckedVolume * 100)}%</Tag>
              </Space>
              <Slider
                min={0}
                max={60}
                step={1}
                value={Math.round(bgmConfig.duckedVolume * 100)}
                disabled={running || !bgmConfig.enabled}
                onChange={(val) => batchStudioActions.updateBgmConfig({ duckedVolume: val / 100 })}
              />
            </Col>
            <Col xs={24} md={8}>
              <Space style={{ width: '100%', justifyContent: 'space-between' }}>
                <Typography.Text>Fade-out cuối video</Typography.Text>
                <Tag>{bgmConfig.fadeOutSec.toFixed(1)}s</Tag>
              </Space>
              <Slider
                min={0}
                max={5}
                step={0.5}
                value={bgmConfig.fadeOutSec}
                disabled={running || !bgmConfig.enabled}
                onChange={(fadeOutSec) => batchStudioActions.updateBgmConfig({ fadeOutSec })}
              />
            </Col>
          </Row>
        )}

        <Divider titlePlacement="start" style={{ marginBlock: 16 }}>
          Brand Kit Watermark &amp; CTA End-Card
        </Divider>
        <Row gutter={[16, 12]} align="middle">
          <Col xs={24} md={12}>
            <Typography.Text strong style={{ display: 'block', marginBottom: 8 }}>
              Logo Watermark (.PNG / .WebP — lưu trong IndexedDB)
            </Typography.Text>
            <Space wrap align="center">
              <Upload {...logoUploadProps}>
                <Button icon={<PictureOutlined />} disabled={running}>
                  {logo.fileName ? 'Đổi Logo' : 'Nạp Logo PNG/WebP'}
                </Button>
              </Upload>
              {logo.previewUrl && (
                <img
                  src={logo.previewUrl}
                  alt="Logo preview"
                  style={{
                    height: 30,
                    maxWidth: 80,
                    objectFit: 'contain',
                    background: '#141414',
                    padding: 3,
                    borderRadius: 4,
                  }}
                />
              )}
              {logo.fileName && (
                <>
                  <Tag color={brandKit.logoEnabled ? 'blue' : 'default'}>{logo.fileName}</Tag>
                  <Switch
                    checked={brandKit.logoEnabled}
                    disabled={running || !logo.blob}
                    checkedChildren="Bật"
                    unCheckedChildren="Tắt"
                    onChange={(logoEnabled) => batchStudioActions.updateBrandKit({ logoEnabled })}
                  />
                  <Button
                    size="small"
                    danger
                    icon={<DeleteOutlined />}
                    disabled={running}
                    onClick={() => void batchStudioActions.clearLogoFile()}
                  >
                    Xóa
                  </Button>
                </>
              )}
            </Space>
            {logo.error && (
              <Typography.Text type="danger" style={{ display: 'block', marginTop: 4 }}>
                {logo.error}
              </Typography.Text>
            )}
          </Col>
          <Col xs={24} md={12}>
            <Space style={{ marginBottom: 8 }}>
              <Switch
                checked={brandKit.endCardEnabled}
                disabled={running}
                onChange={(endCardEnabled) => batchStudioActions.updateBrandKit({ endCardEnabled })}
              />
              <Typography.Text strong>Cảnh kết CTA End-Card cuối video</Typography.Text>
              {brandKit.endCardEnabled && (
                <Tag color="volcano">{brandKit.endCardDurationSec.toFixed(1)}s cuối</Tag>
              )}
            </Space>
            {brandKit.endCardEnabled && (
              <Row gutter={[8, 8]}>
                <Col xs={24} sm={12}>
                  <Input
                    size="small"
                    value={brandKit.endCardHeadline}
                    maxLength={LIMITS.maxEndCardHeadlineLength}
                    disabled={running}
                    placeholder="Tiêu đề CTA nổi bật"
                    onChange={(e) =>
                      batchStudioActions.updateBrandKit({ endCardHeadline: e.target.value })
                    }
                  />
                </Col>
                <Col xs={24} sm={12}>
                  <Input
                    size="small"
                    value={brandKit.endCardSubtext}
                    maxLength={LIMITS.maxEndCardSubtextLength}
                    disabled={running}
                    placeholder="Mô tả phụ kêu gọi hành động"
                    onChange={(e) =>
                      batchStudioActions.updateBrandKit({ endCardSubtext: e.target.value })
                    }
                  />
                </Col>
                <Col xs={14}>
                  <Slider
                    min={LIMITS.minEndCardDurationSec}
                    max={LIMITS.maxEndCardDurationSec}
                    step={0.1}
                    value={brandKit.endCardDurationSec}
                    disabled={running}
                    onChange={(endCardDurationSec) =>
                      batchStudioActions.updateBrandKit({ endCardDurationSec })
                    }
                  />
                </Col>
                <Col xs={10}>
                  <Space size={4}>
                    {['#FF4D4F', '#FA8C16', '#1677FF', '#52C41A'].map((color) => (
                      <Button
                        key={color}
                        size="small"
                        disabled={running}
                        style={{
                          width: 24,
                          minWidth: 24,
                          padding: 0,
                          background: color,
                          border:
                            brandKit.endCardAccentColor.toLowerCase() === color.toLowerCase()
                              ? '2px solid #000'
                              : '1px solid #d9d9d9',
                        }}
                        aria-label={`Chọn màu CTA ${color}`}
                        onClick={() =>
                          batchStudioActions.updateBrandKit({ endCardAccentColor: color })
                        }
                      />
                    ))}
                  </Space>
                </Col>
              </Row>
            )}
          </Col>
        </Row>

        {logo.fileName && (
          <Row gutter={[16, 12]} align="middle" style={{ marginTop: 10 }}>
            <Col xs={24} md={8}>
              <Typography.Text>Vị trí Logo (tự né Safe-Zone 9:16)</Typography.Text>
              <Select<LogoPosition>
                size="small"
                value={brandKit.logoPosition}
                disabled={running || !brandKit.logoEnabled}
                style={{ display: 'block', width: '100%', marginTop: 6 }}
                options={LOGO_POSITIONS.map((pos) => ({
                  value: pos,
                  label: LOGO_POSITION_LABELS[pos],
                }))}
                onChange={(logoPosition) => batchStudioActions.updateBrandKit({ logoPosition })}
              />
            </Col>
            <Col xs={24} md={8}>
              <Space style={{ width: '100%', justifyContent: 'space-between' }}>
                <Typography.Text>Độ mờ Logo</Typography.Text>
                <Tag>{Math.round(brandKit.logoOpacity * 100)}%</Tag>
              </Space>
              <Slider
                min={10}
                max={100}
                step={5}
                value={Math.round(brandKit.logoOpacity * 100)}
                disabled={running || !brandKit.logoEnabled}
                onChange={(val) => batchStudioActions.updateBrandKit({ logoOpacity: val / 100 })}
              />
            </Col>
            <Col xs={24} md={8}>
              <Space style={{ width: '100%', justifyContent: 'space-between' }}>
                <Typography.Text>Kích thước Logo</Typography.Text>
                <Tag>{brandKit.logoScalePct}% chiều rộng</Tag>
              </Space>
              <Slider
                min={LIMITS.minLogoScalePct}
                max={LIMITS.maxLogoScalePct}
                step={1}
                value={brandKit.logoScalePct}
                disabled={running || !brandKit.logoEnabled}
                onChange={(logoScalePct) => batchStudioActions.updateBrandKit({ logoScalePct })}
              />
            </Col>
          </Row>
        )}
      </Card>

      <Card
        title={`2. Kịch bản & Kế hoạch dựng (${scripts.length} video)`}
        extra={
          <Space wrap>
            <Upload {...csvProps}>
              <Button disabled={running}>Import CSV nội dung</Button>
            </Upload>
            <Button
              icon={<RobotOutlined />}
              loading={ai.generating}
              disabled={running || ai.generating}
              onClick={() => {
                void batchStudioActions
                  .generateScriptsWithAi({
                    brief: {
                      productName: source.asset?.fileName.replace(/\.mp4$/iu, '') || 'Chủ đề video',
                      usp: 'Tạo nội dung video ngắn hấp dẫn từ video gốc',
                      targetAudience: 'Người xem video ngắn',
                      tone: 'experience-review',
                      count: scripts.length,
                    },
                    mode: 'overwrite',
                  })
                  .then((result) => {
                    if (result.ok) void message.success(result.message);
                    else void message.error(result.message);
                  });
              }}
            >
              Gợi ý nội dung bằng AI (BYOK)
            </Button>
            <Button
              disabled={running}
              onClick={() => {
                const result = batchStudioActions.loadFixtureScripts();
                if (result.ok) void message.success(result.message);
              }}
            >
              Nạp nội dung mẫu
            </Button>
          </Space>
        }
      >
        <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
          <Collapse
            defaultActiveKey={['product-factory']}
            style={{ background: '#f7faff', borderColor: '#d6e4ff' }}
            items={[
              {
                key: 'product-factory',
                label: (
                  <Space wrap size="small">
                    <RocketOutlined style={{ color: '#1677ff' }} />
                    <Typography.Text strong>
                      Nhà máy kịch bản &amp; dựng hàng loạt (1-Click Factory)
                    </Typography.Text>
                    <Tag color="blue" style={{ marginInlineEnd: 0 }}>
                      6 góc bán hàng • 100% cục bộ
                    </Tag>
                  </Space>
                ),
                extra: (
                  <Button
                    size="small"
                    icon={<ThunderboltOutlined />}
                    disabled={running || factoryGenerating}
                    onClick={(event) => {
                      event.stopPropagation();
                      const res = batchStudioActions.fillSampleProductBrief();
                      if (res.ok) void message.success(res.message);
                    }}
                  >
                    Điền mẫu Flyco
                  </Button>
                ),
                children: (
                  <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
                    <Row gutter={[12, 10]}>
                      <Col xs={24} md={12}>
                        <Typography.Text strong style={{ display: 'block', marginBottom: 4 }}>
                          Tên sản phẩm
                        </Typography.Text>
                        <Input
                          value={productBrief.productName}
                          maxLength={LIMITS.maxProductNameLength}
                          disabled={running || factoryGenerating}
                          placeholder="VD: Máy cạo râu Flyco 3D chống nước IPX7"
                          onChange={(event) =>
                            batchStudioActions.updateProductBrief({
                              productName: event.target.value,
                            })
                          }
                        />
                      </Col>
                      <Col xs={24} md={12}>
                        <Typography.Text strong style={{ display: 'block', marginBottom: 4 }}>
                          Khách hàng mục tiêu
                        </Typography.Text>
                        <Input
                          value={productBrief.targetAudience}
                          maxLength={LIMITS.maxTargetAudienceLength}
                          disabled={running || factoryGenerating}
                          placeholder="VD: Nam giới bận rộn, làm quà tặng bố hoặc người yêu"
                          onChange={(event) =>
                            batchStudioActions.updateProductBrief({
                              targetAudience: event.target.value,
                            })
                          }
                        />
                      </Col>
                    </Row>

                    <Row gutter={[12, 10]}>
                      {[0, 1, 2].map((uspIdx) => (
                        <Col key={uspIdx} xs={24} md={8}>
                          <Typography.Text strong style={{ display: 'block', marginBottom: 4 }}>
                            Điểm mạnh (USP #{uspIdx + 1})
                          </Typography.Text>
                          <Input
                            value={productBrief.uspList[uspIdx]}
                            maxLength={LIMITS.maxUspLength}
                            disabled={running || factoryGenerating}
                            placeholder={
                              uspIdx === 0
                                ? 'VD: Đầu lưỡi kép 3D tự mài ôm sát khuôn mặt'
                                : uspIdx === 1
                                  ? 'VD: Chống nước IPX7 rửa trực tiếp dưới vòi nước'
                                  : 'VD: Pin dùng 60 ngày kèm màn hình LED'
                            }
                            onChange={(event) => {
                              const nextUsps: [string, string, string] = [
                                productBrief.uspList[0],
                                productBrief.uspList[1],
                                productBrief.uspList[2],
                              ];
                              nextUsps[uspIdx] = event.target.value;
                              batchStudioActions.updateProductBrief({ uspList: nextUsps });
                            }}
                          />
                        </Col>
                      ))}
                    </Row>

                    <Row gutter={[12, 10]}>
                      <Col xs={24} md={12}>
                        <Typography.Text strong style={{ display: 'block', marginBottom: 4 }}>
                          Ưu đãi / CTA chốt đơn
                        </Typography.Text>
                        <Input
                          value={productBrief.offerCta}
                          maxLength={LIMITS.maxOfferCtaLength}
                          disabled={running || factoryGenerating}
                          placeholder="VD: Ưu đãi giảm 40% hôm nay, bấm ngay giỏ hàng góc trái"
                          onChange={(event) =>
                            batchStudioActions.updateProductBrief({ offerCta: event.target.value })
                          }
                        />
                      </Col>
                      <Col xs={24} md={12}>
                        <Typography.Text strong style={{ display: 'block', marginBottom: 4 }}>
                          Góc bán hàng xoay vòng ({productBrief.selectedAngles.length || 6}/6)
                        </Typography.Text>
                        <Select<MarketingAngle[]>
                          mode="multiple"
                          allowClear
                          style={{ width: '100%' }}
                          disabled={running || factoryGenerating}
                          value={productBrief.selectedAngles}
                          placeholder="Mặc định xoay vòng đủ 6 góc bán hàng"
                          options={MARKETING_ANGLES.map((angle) => ({
                            value: angle,
                            label: MARKETING_ANGLE_LABELS[angle],
                          }))}
                          onChange={(selectedAngles) =>
                            batchStudioActions.updateProductBrief({ selectedAngles })
                          }
                        />
                      </Col>
                    </Row>

                    <Row gutter={[16, 10]} align="middle">
                      <Col xs={24} sm={12} md={8}>
                        <Typography.Text strong style={{ display: 'block', marginBottom: 4 }}>
                          Phong cách lời thoại
                        </Typography.Text>
                        <Select<ProductToneStyle>
                          style={{ width: '100%' }}
                          disabled={running || factoryGenerating}
                          value={productBrief.toneStyle}
                          options={PRODUCT_TONE_STYLES.map((tone) => ({
                            value: tone,
                            label: PRODUCT_TONE_LABELS[tone],
                          }))}
                          onChange={(toneStyle) =>
                            batchStudioActions.updateProductBrief({ toneStyle })
                          }
                        />
                      </Col>
                      <Col xs={24} sm={12} md={7}>
                        <Typography.Text strong style={{ display: 'block', marginBottom: 4 }}>
                          Độ dài kịch bản mục tiêu
                        </Typography.Text>
                        <Segmented<number>
                          disabled={running || factoryGenerating}
                          value={factoryDurationSec}
                          options={[
                            { value: 15, label: '15s' },
                            { value: 30, label: '30s' },
                            { value: 45, label: '45s' },
                          ]}
                          onChange={(value) => setFactoryDurationSec(value)}
                        />
                      </Col>
                      <Col xs={24} md={9}>
                        <Space style={{ marginTop: 18 }}>
                          <Switch
                            checked={productBrief.autoRotateVoices}
                            disabled={running || factoryGenerating}
                            onChange={(autoRotateVoices) =>
                              batchStudioActions.updateProductBrief({ autoRotateVoices })
                            }
                          />
                          <Typography.Text strong>
                            Tự xoay vòng giọng Nam/Nữ từng video
                          </Typography.Text>
                        </Space>
                      </Col>
                    </Row>

                    <Space wrap>
                      <Button
                        icon={<ThunderboltOutlined />}
                        loading={factoryGenerating}
                        disabled={running || factoryGenerating}
                        onClick={() => {
                          void batchStudioActions
                            .generateBatchFromProductBrief({
                              targetDurationSec: factoryDurationSec,
                            })
                            .then((res) => {
                              if (res.ok) void message.success(res.message);
                              else void message.warning(res.message);
                            });
                        }}
                      >
                        Sinh {config.videoCount} kịch bản đa góc
                      </Button>
                      <Button
                        type="primary"
                        size="middle"
                        icon={<RocketOutlined />}
                        loading={factoryGenerating}
                        disabled={running || factoryGenerating}
                        onClick={() => {
                          void batchStudioActions
                            .oneClickProduceBatch({
                              targetDurationSec: factoryDurationSec,
                            })
                            .then((res) => {
                              if (res.ok) void message.success(res.message);
                              else void message.warning(res.message);
                            });
                        }}
                      >
                        1-Click: Sinh kịch bản &amp; Dựng thẳng cả lô
                      </Button>
                    </Space>
                  </Space>
                ),
              },
            ]}
          />

          {scripts.map((script) => {
            const duration = script.targetDurationSec;
            const plan = plans[script.slotIndex];
            const issues = validation.issuesBySlot[script.slotIndex] ?? [];
            const hasContent = script.contentText.trim().length > 0;
            return (
              <Card
                key={script.slotIndex}
                size="small"
                title={
                  <Space wrap>
                    <Typography.Text strong>Video #{script.slotIndex + 1}</Typography.Text>
                    {script.marketingAngle && (
                      <Tag
                        color={MARKETING_ANGLE_COLORS[script.marketingAngle]}
                        style={{ marginInlineEnd: 0 }}
                      >
                        {MARKETING_ANGLE_LABELS[script.marketingAngle]}
                      </Tag>
                    )}
                    <Typography.Text>{script.title}</Typography.Text>
                  </Space>
                }
                extra={
                  <Space wrap size="small">
                    <Select<TtsVoice | ''>
                      size="small"
                      disabled={running}
                      value={script.voiceOverride ?? ''}
                      style={{ minWidth: 195 }}
                      aria-label={`Chọn giọng đọc riêng cho Video #${script.slotIndex + 1}`}
                      options={[
                        { value: '', label: 'Giọng: Mặc định chung' },
                        ...TTS_VOICE_ORDER.map((voice) => ({
                          value: voice,
                          label: TTS_VOICE_LABELS[voice],
                        })),
                      ]}
                      onChange={(value) =>
                        batchStudioActions.updateScriptVoiceOverride(
                          String(script.slotIndex),
                          value === '' ? undefined : value,
                        )
                      }
                    />
                    {plan ? (
                      <Tag color="purple">
                        {STYLE_LABELS[plan.stylePreset]} · {plan.shots[0]?.transitionIn} ·{' '}
                        {plan.shots.length} cảnh cắt
                      </Tag>
                    ) : (
                      <Tag>Phong cách edit độc bản</Tag>
                    )}
                    <Button
                      size="small"
                      icon={<ReloadOutlined />}
                      disabled={running || !source.asset}
                      onClick={() => {
                        const res = batchStudioActions.reshuffleVideoPlan(script.slotIndex);
                        if (res.ok) void message.success(res.message);
                        else void message.warning(res.message);
                      }}
                    >
                      Đổi tổ hợp cảnh
                    </Button>
                  </Space>
                }
              >
                <Row gutter={16}>
                  <Col xs={24} md={8}>
                    <Typography.Text strong>Thời lượng riêng</Typography.Text>
                    <Space.Compact style={{ display: 'flex', marginTop: 8 }}>
                      <InputNumber
                        min={0}
                        max={2}
                        value={Math.floor(duration / 60)}
                        disabled={running}
                        addonBefore="Phút"
                        onChange={(minute) => {
                          const seconds = duration % 60;
                          batchStudioActions.updateScript(script.slotIndex, {
                            targetDurationSec: Math.max(0, (Number(minute) || 0) * 60 + seconds),
                          });
                        }}
                      />
                      <InputNumber
                        min={0}
                        max={59}
                        value={duration % 60}
                        disabled={running}
                        addonBefore="Giây"
                        onChange={(second) => {
                          const minutes = Math.floor(duration / 60);
                          batchStudioActions.updateScript(script.slotIndex, {
                            targetDurationSec: Math.max(0, minutes * 60 + (Number(second) || 0)),
                          });
                        }}
                      />
                    </Space.Compact>
                  </Col>
                  <Col xs={24} md={16}>
                    <Typography.Text strong>Nội dung video</Typography.Text>
                    <Input.TextArea
                      value={script.contentText}
                      rows={4}
                      maxLength={2000}
                      showCount
                      disabled={running}
                      status={!hasContent || duration < 3 ? 'error' : undefined}
                      placeholder="Nhập nội dung: câu đầu làm Hook, các câu giữa là thân bài, câu cuối là CTA."
                      style={{ marginTop: 8 }}
                      onChange={(event) =>
                        batchStudioActions.updateScript(script.slotIndex, {
                          contentText: event.target.value,
                        })
                      }
                    />
                  </Col>
                </Row>
                {plan &&
                  plan.shots.length > 0 &&
                  (() => {
                    const metrics = summarizeTimelineMetrics(plan.shots);
                    return (
                      <div style={{ marginTop: 12 }}>
                        <Space
                          wrap
                          style={{
                            width: '100%',
                            justifyContent: 'space-between',
                            marginBottom: 6,
                          }}
                        >
                          <Space wrap size={6}>
                            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                              Director Timeline ({plan.shots.length} cảnh ·{' '}
                              {plan.colorGradePreset
                                ? COLOR_GRADE_LABELS[plan.colorGradePreset]
                                : STYLE_LABELS[plan.stylePreset]}
                              )
                            </Typography.Text>
                            <Tag color="geekblue" style={{ marginInlineEnd: 0, fontSize: 11 }}>
                              Khớp {metrics.beatCount} nhịp kịch bản • {metrics.repeatPct}% lặp cảnh
                              {metrics.avgQuality !== null
                                ? ` • Điểm cảnh TB ${metrics.avgQuality}/100`
                                : ''}
                            </Tag>
                          </Space>
                          <Typography.Text type="secondary" style={{ fontSize: 11 }}>
                            Rê chuột vào từng đoạn để xem câu kịch bản khớp &amp; điểm chất lượng
                          </Typography.Text>
                        </Space>
                        <div
                          aria-label={`Visual Shot Timeline cho Video #${script.slotIndex + 1}`}
                          style={{
                            display: 'flex',
                            gap: 3,
                            height: 24,
                            width: '100%',
                            borderRadius: 6,
                            overflow: 'hidden',
                            background: '#f5f5f5',
                            padding: 2,
                          }}
                        >
                          {plan.shots.map((shot, shotIdx) => {
                            const intentMeta = shot.matchedIntent
                              ? INTENT_DISPLAY_META[shot.matchedIntent]
                              : null;
                            const role = shot.roleTag ?? 'b-roll';
                            const roleMeta = ROLE_TAG_META[role];
                            const barColor = intentMeta?.color ?? roleMeta.color;
                            const srcInfo = shot.sourceAssetId
                              ? sourceIndexById.get(shot.sourceAssetId)
                              : undefined;
                            const srcLabel = srcInfo
                              ? `Suộc #${srcInfo.index} (${srcInfo.fileName})`
                              : source.asset
                                ? `Suộc #1 (${source.asset.fileName})`
                                : `Cảnh #${shotIdx + 1}`;
                            const widthPct =
                              duration > 0
                                ? (shot.durationSec / duration) * 100
                                : 100 / plan.shots.length;
                            const beatSnippet = shot.matchedBeatText
                              ? shot.matchedBeatText.length > 72
                                ? `${shot.matchedBeatText.slice(0, 72)}…`
                                : shot.matchedBeatText
                              : null;
                            const tooltipNode = (
                              <div style={{ fontSize: 12, lineHeight: 1.45 }}>
                                <div>
                                  <strong>
                                    {srcLabel} •{' '}
                                    {formatClockRange(shot.sourceStartSec, shot.sourceEndSec)} •{' '}
                                    {shot.playbackRate}x
                                  </strong>
                                </div>
                                <div>
                                  Ý định: <strong>{intentMeta?.label ?? roleMeta.label}</strong> ·{' '}
                                  Chuyển cảnh: {shot.transitionIn}
                                </div>
                                {beatSnippet && (
                                  <div style={{ fontStyle: 'italic', marginTop: 2 }}>
                                    &ldquo;{beatSnippet}&rdquo;
                                  </div>
                                )}
                                {(shot.qualityScore !== undefined || shot.selectionReason) && (
                                  <div style={{ opacity: 0.9, marginTop: 2 }}>
                                    {shot.qualityScore !== undefined
                                      ? `Chất lượng: ${Math.round(shot.qualityScore)}/100`
                                      : ''}
                                    {shot.qualityScore !== undefined && shot.selectionReason
                                      ? ' — '
                                      : ''}
                                    {shot.selectionReason ?? ''}
                                  </div>
                                )}
                              </div>
                            );
                            return (
                              <Tooltip
                                key={`${script.slotIndex}-shot-${shotIdx}`}
                                title={tooltipNode}
                              >
                                <div
                                  style={{
                                    width: `${widthPct}%`,
                                    minWidth: 16,
                                    height: '100%',
                                    background: barColor,
                                    borderRadius: 4,
                                    color: '#fff',
                                    fontSize: 10,
                                    fontWeight: 700,
                                    display: 'flex',
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                    cursor: 'default',
                                    whiteSpace: 'nowrap',
                                    overflow: 'hidden',
                                    paddingInline: 4,
                                  }}
                                >
                                  {source.pool.length > 1 && srcInfo
                                    ? `S${srcInfo.index} · ${intentMeta?.label ?? `#${shotIdx + 1}`}`
                                    : `${intentMeta?.label ?? `#${shotIdx + 1}`} · ${shot.playbackRate}x`}
                                </div>
                              </Tooltip>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })()}
                {(!hasContent ||
                  duration < 3 ||
                  issues.some((issue) => issue.severity === 'error')) && (
                  <Typography.Text type="danger" style={{ display: 'block', marginTop: 8 }}>
                    {!hasContent ? 'Nội dung không được để trống. ' : ''}
                    {duration < 3 ? 'Thời lượng tối thiểu là 3 giây.' : ''}
                    {issues
                      .filter((issue) => issue.severity === 'error')
                      .map((issue) => issue.message)
                      .join(' ')}
                  </Typography.Text>
                )}
              </Card>
            );
          })}
        </Space>
      </Card>

      <Card title="3. Dựng video & tiến độ realtime">
        <Space wrap style={{ marginBottom: 16 }}>
          <Button
            type="primary"
            size="large"
            icon={<PlayCircleOutlined />}
            disabled={!validation.canQueue || running}
            onClick={startBatch}
          >
            Bắt đầu dựng & xuất {scripts.length} video chuyên nghiệp
          </Button>
          <Space>
            <Switch
              checked={voiceConfig.enabled}
              disabled={running}
              onChange={(enabled) => batchStudioActions.updateVoiceConfig({ enabled })}
            />
            <Typography.Text>Giọng đọc AI TTS</Typography.Text>
          </Space>
          <Button
            danger
            icon={<StopOutlined />}
            disabled={!running}
            onClick={() => batchStudioActions.cancelBatch()}
          >
            Dừng toàn bộ
          </Button>
          {completedJobCount > 0 && (
            <Button
              type="default"
              icon={<FileZipOutlined />}
              loading={zipExporting}
              disabled={running || zipExporting}
              onClick={() =>
                void batchStudioActions.downloadCurrentBatchZip().then((res) => {
                  if (res.ok) void message.success(res.message);
                  else void message.error(res.message);
                })
              }
            >
              Tải toàn bộ lô (.ZIP) ({completedJobCount})
            </Button>
          )}
        </Space>
        {voiceConfig.enabled &&
          (() => {
            const ttsReady =
              voiceConfig.providerMode === 'byok-cloud'
                ? Boolean(ai.provider.apiKey.trim())
                : localTtsHealth.status === 'connected';
            const ttsConnecting =
              voiceConfig.providerMode === 'local-free' &&
              (localTtsHealth.status === 'checking' || localTtsHealth.status === 'idle');
            const advancedModeValue: 'auto' | 'local-free' | 'byok-cloud' =
              voiceConfig.providerMode === 'byok-cloud'
                ? 'byok-cloud'
                : PUBLIC_CLOUD_TTS_BASE_URL &&
                    voiceConfig.localBaseUrl.trim().replace(/\/+$/u, '') ===
                      PUBLIC_CLOUD_TTS_BASE_URL.trim().replace(/\/+$/u, '')
                  ? 'auto'
                  : 'local-free';

            return (
              <Card
                size="small"
                type="inner"
                style={{ marginBottom: 16, background: '#fafbff' }}
                title={
                  <Space wrap size="small">
                    <SoundOutlined />
                    <Typography.Text strong>Giọng đọc AI tiếng Việt</Typography.Text>
                    {ttsReady ? (
                      <Tag color="success" icon={<CheckCircleOutlined />}>
                        Giọng AI sẵn sàng
                      </Tag>
                    ) : ttsConnecting ? (
                      <Tag color="gold">Đang kết nối máy chủ giọng AI…</Tag>
                    ) : (
                      <Tooltip
                        title={
                          voiceConfig.providerMode === 'byok-cloud'
                            ? 'Chưa nhập API Key trong mục Cài đặt máy chủ / API riêng.'
                            : (localTtsHealth.error ??
                              'Mở Cài đặt máy chủ / API riêng để cấu hình hoặc kiểm tra kết nối.')
                        }
                      >
                        <Tag color="warning" icon={<CloseCircleOutlined />}>
                          Máy chủ giọng AI chưa sẵn sàng
                        </Tag>
                      </Tooltip>
                    )}
                  </Space>
                }
                extra={
                  <Button
                    size="small"
                    type="text"
                    icon={<SettingOutlined />}
                    onClick={() => setShowAdvancedTts((prev) => !prev)}
                  >
                    Cài đặt máy chủ / API riêng {showAdvancedTts ? '▴' : '▾'}
                  </Button>
                }
              >
                <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
                  <Row gutter={[16, 12]} align="middle">
                    <Col xs={24} md={10}>
                      <Typography.Text strong style={{ display: 'block', marginBottom: 6 }}>
                        Giọng đọc (6 giọng tiếng Việt)
                      </Typography.Text>
                      <Select<TtsVoice>
                        style={{ width: '100%' }}
                        disabled={running}
                        value={voiceConfig.voice}
                        options={TTS_VOICE_ORDER.map((voice) => ({
                          value: voice,
                          label: TTS_VOICE_LABELS[voice],
                        }))}
                        onChange={(voice) => batchStudioActions.updateVoiceConfig({ voice })}
                      />
                    </Col>
                    <Col xs={24} md={9}>
                      <Space
                        style={{ width: '100%', justifyContent: 'space-between', marginBottom: 4 }}
                      >
                        <Typography.Text strong>Tốc độ đọc</Typography.Text>
                        <Tag color="blue">{voiceConfig.speechRate.toFixed(2)}x</Tag>
                      </Space>
                      <Slider
                        min={0.85}
                        max={1.5}
                        step={0.05}
                        disabled={running}
                        value={voiceConfig.speechRate}
                        marks={{ 0.85: '0.85x', 1.05: '1.05x', 1.3: '1.3x', 1.5: '1.5x' }}
                        onChange={(speechRate) =>
                          batchStudioActions.updateVoiceConfig({ speechRate })
                        }
                      />
                    </Col>
                    <Col xs={24} md={5}>
                      <Button
                        block
                        icon={<SoundOutlined />}
                        loading={ttsPreviewing}
                        disabled={running || ttsPreviewing}
                        style={{ marginTop: 18 }}
                        onClick={() =>
                          void batchStudioActions.previewTtsVoice().then((res) => {
                            if (res.ok) void message.success(res.message);
                            else void message.error(res.message);
                          })
                        }
                      >
                        Nghe thử giọng (3s)
                      </Button>
                    </Col>
                  </Row>

                  {showAdvancedTts && (
                    <div
                      style={{
                        borderTop: '1px dashed #d9d9d9',
                        paddingTop: 12,
                      }}
                    >
                      <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
                        <Space wrap style={{ width: '100%', justifyContent: 'space-between' }}>
                          <Segmented<'auto' | 'local-free' | 'byok-cloud'>
                            disabled={running}
                            value={advancedModeValue}
                            options={[
                              { value: 'auto', label: 'Tự động (Mặc định dự án)' },
                              { value: 'local-free', label: 'Server Local' },
                              { value: 'byok-cloud', label: 'Cloud BYOK' },
                            ]}
                            onChange={(mode) => {
                              if (mode === 'auto') {
                                batchStudioActions.resetTtsToDefaultEndpoint();
                              } else if (mode === 'local-free') {
                                batchStudioActions.updateVoiceConfig({
                                  providerMode: 'local-free',
                                  localBaseUrl: DEFAULT_LOCAL_TTS_BASE_URL,
                                });
                              } else {
                                batchStudioActions.updateVoiceConfig({
                                  providerMode: 'byok-cloud',
                                });
                              }
                            }}
                          />
                          <Space size="small">
                            {voiceConfig.providerMode === 'local-free' ? (
                              <Button
                                size="small"
                                icon={<ReloadOutlined />}
                                loading={localTtsHealth.status === 'checking'}
                                disabled={running}
                                onClick={() =>
                                  void batchStudioActions.checkLocalTtsHealth(
                                    voiceConfig.localBaseUrl,
                                  )
                                }
                              >
                                Kiểm tra lại
                              </Button>
                            ) : ai.provider.apiKey.trim() ? (
                              <Button
                                size="small"
                                danger
                                icon={<KeyOutlined />}
                                disabled={running}
                                onClick={() => {
                                  const res = batchStudioActions.clearAiKey();
                                  if (res.ok) void message.info(res.message);
                                }}
                              >
                                Xóa API Key phiên
                              </Button>
                            ) : null}
                          </Space>
                        </Space>

                        {voiceConfig.providerMode === 'local-free' ? (
                          <div>
                            <Typography.Text strong style={{ display: 'block', marginBottom: 6 }}>
                              Địa chỉ máy chủ TTS (tự lưu cục bộ, không cần API Key)
                            </Typography.Text>
                            <Input
                              value={voiceConfig.localBaseUrl}
                              disabled={running}
                              placeholder={DEFAULT_LOCAL_TTS_BASE_URL}
                              onChange={(event) =>
                                batchStudioActions.updateVoiceConfig({
                                  localBaseUrl: event.target.value,
                                })
                              }
                            />
                            {localTtsHealth.status === 'disconnected' && localTtsHealth.error && (
                              <Typography.Text
                                type="danger"
                                style={{ display: 'block', marginTop: 6, fontSize: 12 }}
                              >
                                {localTtsHealth.error}
                              </Typography.Text>
                            )}
                          </div>
                        ) : (
                          <Row gutter={[12, 10]}>
                            <Col xs={24} md={12}>
                              <Typography.Text strong style={{ display: 'block', marginBottom: 6 }}>
                                Base URL (OpenAI-compatible)
                              </Typography.Text>
                              <Input
                                value={voiceConfig.cloudBaseUrl}
                                disabled={running}
                                placeholder={DEFAULT_CLOUD_TTS_BASE_URL}
                                onChange={(event) =>
                                  batchStudioActions.updateVoiceConfig({
                                    cloudBaseUrl: event.target.value,
                                  })
                                }
                              />
                            </Col>
                            <Col xs={24} md={12}>
                              <Typography.Text strong style={{ display: 'block', marginBottom: 6 }}>
                                API Key (chỉ lưu tạm trong sessionStorage)
                              </Typography.Text>
                              <Input.Password
                                value={ai.provider.apiKey}
                                disabled={running}
                                placeholder="sk-..."
                                onChange={(event) =>
                                  batchStudioActions.updateAiProvider({
                                    apiKey: event.target.value,
                                  })
                                }
                              />
                            </Col>
                          </Row>
                        )}

                        <Space>
                          <Switch
                            size="small"
                            checked={Boolean(voiceConfig.fallbackToNoVoiceOnError)}
                            disabled={running}
                            onChange={(fallbackToNoVoiceOnError) =>
                              batchStudioActions.updateVoiceConfig({ fallbackToNoVoiceOnError })
                            }
                          />
                          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                            Tự tiếp tục không giọng AI nếu TTS lỗi
                          </Typography.Text>
                        </Space>
                      </Space>
                    </div>
                  )}
                </Space>
              </Card>
            );
          })()}
        {ttsPreviewError && (
          <Alert
            type="error"
            showIcon
            title="Lỗi kiểm tra giọng đọc AI TTS"
            description={ttsPreviewError}
            style={{ marginBottom: 16 }}
          />
        )}
        {tabHiddenDuringRun && running && (
          <Alert
            type="warning"
            showIcon
            title="Phát hiện bạn vừa chuyển sang tab khác khi đang dựng video — hãy giữ tab này hiển thị để trình duyệt không bóp tốc độ khung hình."
            style={{ marginBottom: 16 }}
          />
        )}
        {!validation.canQueue && (
          <Alert
            type="warning"
            showIcon
            title="Hoàn thiện video MP4 và nội dung hợp lệ trước khi dựng."
            style={{ marginBottom: 16 }}
          />
        )}
        {queue.jobs.length === 0 ? (
          <Typography.Text type="secondary">
            Tiến độ video sẽ hiển thị tại đây sau khi bắt đầu.
          </Typography.Text>
        ) : (
          <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
            {queue.jobs.map((job) => {
              const plan = plans[job.slotIndex];
              return (
                <Card key={job.id} size="small">
                  <Space orientation="vertical" style={{ width: '100%' }}>
                    <Space wrap style={{ justifyContent: 'space-between', width: '100%' }}>
                      <Typography.Text strong>{job.title}</Typography.Text>
                      <Typography.Text type="secondary">
                        {plan
                          ? `${plan.shots.length} cảnh · ${STYLE_LABELS[plan.stylePreset]}`
                          : 'Đang chờ lập cảnh'}
                      </Typography.Text>
                    </Space>
                    <Progress
                      percent={Math.round(job.progress * 100)}
                      status={
                        job.status === 'failed'
                          ? 'exception'
                          : job.status === 'completed'
                            ? 'success'
                            : running
                              ? 'active'
                              : 'normal'
                      }
                    />
                    <Space wrap style={{ justifyContent: 'space-between', width: '100%' }}>
                      <Typography.Text type={job.status === 'failed' ? 'danger' : 'secondary'}>
                        {job.status === 'failed'
                          ? job.stageLabel
                            ? `Lỗi (${job.stageLabel}): ${job.errorMessage ?? job.error ?? 'Dựng video thất bại.'}`
                            : (job.errorMessage ?? job.error ?? 'Dựng video thất bại.')
                          : job.status === 'completed'
                            ? (job.stageLabel ?? 'Hoàn tất')
                            : (job.stageLabel ?? 'Đang chờ')}
                      </Typography.Text>
                      <Space>
                        {job.status === 'completed' && job.output && (
                          <>
                            <Button
                              size="small"
                              icon={<EyeOutlined />}
                              onClick={() => void openPreview(job)}
                            >
                              Xem trước
                            </Button>
                            <Button
                              size="small"
                              icon={<DownloadOutlined />}
                              onClick={() =>
                                void batchStudioActions
                                  .downloadOutput(job.id, job.output!.fileName)
                                  .then((result) => {
                                    if (result.ok) void message.success(result.message);
                                    else void message.error(result.message);
                                  })
                              }
                            >
                              Tải video
                            </Button>
                          </>
                        )}
                        {job.status === 'failed' && (
                          <Button
                            size="small"
                            onClick={() => void batchStudioActions.retryJob(job.id)}
                          >
                            Chạy lại
                          </Button>
                        )}
                      </Space>
                    </Space>
                  </Space>
                </Card>
              );
            })}
          </Space>
        )}
      </Card>

      <Modal
        title={preview?.title ?? 'Xem trước video'}
        open={preview !== null}
        footer={null}
        destroyOnHidden
        onCancel={() => {
          setPreview(null);
        }}
      >
        {preview && (
          <video
            src={preview.url}
            controls
            autoPlay
            playsInline
            style={{ display: 'block', maxHeight: '70vh', width: '100%' }}
          />
        )}
      </Modal>
    </Space>
  );
}
