import {
  CustomerServiceOutlined,
  DeleteOutlined,
  DownloadOutlined,
  EyeOutlined,
  InboxOutlined,
  PlayCircleOutlined,
  RobotOutlined,
  StopOutlined,
  UploadOutlined,
} from '@ant-design/icons';
import {
  Alert,
  App as AntApp,
  Button,
  Card,
  Col,
  Divider,
  Input,
  InputNumber,
  Modal,
  Progress,
  Row,
  Select,
  Slider,
  Space,
  Switch,
  Tag,
  Typography,
  Upload,
} from 'antd';
import type { UploadProps } from 'antd';
import { useEffect, useState } from 'react';

import {
  ASPECT_RATIOS,
  COLOR_GRADE_PRESETS,
  DEFAULT_BGM_CONFIG,
  DEFAULT_OVERLAY_STYLE,
  DEFAULT_VOICE_CONFIG,
  LIMITS,
  type ColorGradePreset,
  type RenderJobContract,
} from '../../../domain/contracts';
import { formatBytes, formatDuration, formatResolution } from '../../../shared/utils/formatters';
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

export default function UnifiedStudioPage() {
  const { message } = AntApp.useApp();
  const source = useBatchStudioStore((state) => state.source);
  const bgm = useBatchStudioStore((state) => state.bgm);
  const config = useBatchStudioStore((state) => state.config);
  const scripts = useBatchStudioStore((state) => state.scripts);
  const validation = useBatchStudioStore((state) => state.validation);
  const queue = useBatchStudioStore((state) => state.queue);
  const ai = useBatchStudioStore((state) => state.ai);
  const plans = batchStudioActions.previewEditPlans();
  const running = queue.status === 'running';
  const voiceConfig = config.voiceConfig ?? DEFAULT_VOICE_CONFIG;
  const bgmConfig = config.bgmConfig ?? DEFAULT_BGM_CONFIG;
  const colorGradePreset = config.colorGradePreset ?? 'auto-rotate';
  const enableSpeedRamp = config.enableSpeedRamp ?? true;
  const subtitleOverlay = scripts[0]?.overlay ?? DEFAULT_OVERLAY_STYLE;
  const bottomMarginPct = subtitleOverlay.bottomMarginPct ?? DEFAULT_OVERLAY_STYLE.bottomMarginPct;
  const karaokeHighlight =
    subtitleOverlay.karaokeHighlight ?? DEFAULT_OVERLAY_STYLE.karaokeHighlight;
  const highlightColor = subtitleOverlay.highlightColor ?? DEFAULT_OVERLAY_STYLE.highlightColor;
  const [preview, setPreview] = useState<{ title: string; url: string } | null>(null);

  useEffect(() => {
    return () => {
      if (preview) URL.revokeObjectURL(preview.url);
    };
  }, [preview]);

  const uploadProps: UploadProps = {
    accept: '.mp4,video/mp4',
    multiple: false,
    showUploadList: false,
    disabled: running || source.status === 'inspecting',
    beforeUpload: (file) => {
      void batchStudioActions.loadSourceFile(file).then((result) => {
        if (result.ok) void message.success(result.message);
        else void message.error(result.message);
      });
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
              <p className="ant-upload-text">Kéo thả video gốc định dạng .MP4 vào đây</p>
              <p className="ant-upload-hint">
                Chỉ nhận file .mp4 (video/mp4). Video được xử lý cục bộ trên thiết bị.
              </p>
            </Upload.Dragger>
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
      </Card>

      <Card
        title={`2. Kịch bản riêng cho từng video (${scripts.length})`}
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
                    <Typography.Text>{script.title}</Typography.Text>
                  </Space>
                }
                extra={
                  plan ? (
                    <Tag color="purple">
                      {STYLE_LABELS[plan.stylePreset]} · {plan.shots[0]?.transitionIn} ·{' '}
                      {plan.shots.length} cảnh cắt
                    </Tag>
                  ) : (
                    <Tag>Phong cách edit độc bản</Tag>
                  )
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
        </Space>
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
                        {job.stageLabel ??
                          (job.status === 'completed'
                            ? 'Hoàn tất'
                            : job.status === 'failed'
                              ? job.error
                              : 'Đang chờ')}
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
