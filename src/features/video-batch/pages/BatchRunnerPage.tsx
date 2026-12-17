import {
  ArrowLeftOutlined,
  BorderOuterOutlined,
  DownloadOutlined,
  FileDoneOutlined,
  KeyOutlined,
  PlayCircleOutlined,
  RedoOutlined,
  SafetyCertificateOutlined,
  SoundOutlined,
  StopOutlined,
} from '@ant-design/icons';
import {
  Alert,
  App as AntApp,
  Button,
  Card,
  Col,
  Modal,
  Row,
  Segmented,
  Select,
  Slider,
  Space,
  Statistic,
  Switch,
  Tag,
  Typography,
} from 'antd';
import { useEffect, useState } from 'react';

import {
  DEFAULT_VOICE_CONFIG,
  type RenderJobContract,
  type TtsProviderMode,
} from '../../../domain/contracts';
import {
  QUEUE_STATUS_LABEL,
  TTS_VOICE_LABELS,
  TTS_VOICE_ORDER,
} from '../../../shared/utils/formatters';
import JobProgressTable from '../components/JobProgressTable';
import { SafeZone916Overlay } from '../components/SourcePreviewCard';
import {
  AI_VOICE_CANVAS_ADAPTER_ID,
  batchStudioActions,
  useBatchStudioStore,
} from '../state/useBatchStudioStore';

export default function BatchRunnerPage() {
  const { message } = AntApp.useApp();
  const validation = useBatchStudioStore((s) => s.validation);
  const queue = useBatchStudioStore((s) => s.queue);
  const adapters = useBatchStudioStore((s) => s.adapters);
  const adapterId = useBatchStudioStore((s) => s.adapterId);
  const adapterAvailable = useBatchStudioStore((s) => s.adapterAvailable);
  const lastSummary = useBatchStudioStore((s) => s.lastSummary);
  const showSafeZoneOverlay = useBatchStudioStore((s) => s.config.showSafeZoneOverlay);
  const voiceConfig = useBatchStudioStore((s) => ({
    ...DEFAULT_VOICE_CONFIG,
    ...s.config.voiceConfig,
  }));
  const hasAiApiKey = useBatchStudioStore((s) => s.ai.provider.apiKey.trim().length > 0);
  const localTtsHealth = useBatchStudioStore((s) => s.localTtsHealth);
  const activeTtsBaseUrl =
    voiceConfig.providerMode === 'local-free' ? voiceConfig.localBaseUrl : voiceConfig.cloudBaseUrl;

  const [preview, setPreview] = useState<{ title: string; url: string } | null>(null);

  const selectedAdapter = adapters.find((a) => a.id === adapterId);
  const isAiVoiceAdapter =
    adapterId === AI_VOICE_CANVAS_ADAPTER_ID || Boolean(selectedAdapter?.supportsTts);

  useEffect(() => {
    return () => {
      if (preview?.url) URL.revokeObjectURL(preview.url);
    };
  }, [preview]);

  const running = queue.status === 'running';
  const completedCount = queue.jobs.filter((j) => j.status === 'completed').length;
  const failedCount = queue.jobs.filter((j) => j.status === 'failed').length;
  const cancelledCount = queue.jobs.filter((j) => j.status === 'cancelled').length;
  const unfinishedCount = failedCount + cancelledCount;

  const handleStartBatch = () => {
    void batchStudioActions.startBatch().then((res) => {
      if (res.ok) void message.success(res.message);
      else void message.warning(res.message);
    });
  };

  const handleRetryUnfinished = () => {
    void batchStudioActions.retryUnfinished().then((res) => {
      if (res.ok) void message.success(res.message);
      else void message.warning(res.message);
    });
  };

  const handleRetryJob = (jobId: string) => {
    void batchStudioActions.retryJob(jobId).then((res) => {
      if (res.ok) void message.success(res.message);
      else void message.warning(res.message);
    });
  };

  const handlePreviewJob = (job: RenderJobContract) => {
    void batchStudioActions.getOutputBlob(job.id).then((blob) => {
      if (!blob) {
        void message.error('Không tìm thấy dữ liệu video để xem trước.');
        return;
      }
      if (preview?.url) URL.revokeObjectURL(preview.url);
      setPreview({ title: job.title, url: URL.createObjectURL(blob) });
    });
  };

  const handleDownloadJob = (job: RenderJobContract) => {
    if (!job.output) return;
    void batchStudioActions.downloadOutput(job.id, job.output.fileName).then((res) => {
      if (res.ok) void message.success(res.message);
      else void message.error(res.message);
    });
  };

  return (
    <Space orientation="vertical" size="large" style={{ width: '100%' }}>
      <Card
        title={
          <Space wrap>
            <SafetyCertificateOutlined />
            <span>Điều khiển hàng đợi sản xuất Batch</span>
            <Tag
              color={running ? 'processing' : queue.status === 'completed' ? 'success' : 'default'}
            >
              {QUEUE_STATUS_LABEL[queue.status]}
            </Tag>
          </Space>
        }
        extra={
          <Space wrap>
            <Typography.Text type="secondary">Render Adapter:</Typography.Text>
            <Select
              style={{ minWidth: 260 }}
              disabled={running}
              value={adapterId}
              options={adapters.map((a) => ({ value: a.id, label: a.label }))}
              onChange={(nextId) => {
                void batchStudioActions.selectAdapter(nextId).then((res) => {
                  if (res.ok) void message.success(res.message);
                  else void message.error(res.message);
                });
              }}
            />
          </Space>
        }
      >
        <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
          {adapterAvailable === false && (
            <Alert
              type="error"
              showIcon
              title="Trình duyệt không hỗ trợ MediaRecorder / Canvas Capture"
              description="Hãy mở bằng Chrome, Edge hoặc Firefox phiên bản mới để render video cục bộ."
            />
          )}

          {!validation.canQueue && (
            <Alert
              type="warning"
              showIcon
              title={`Chưa đạt cổng kiểm định DATA-CONTRACT (${validation.errorCount} lỗi)`}
              description="Vui lòng hoàn thiện Video nguồn, Cấu hình batch và Kịch bản hợp lệ trước khi bấm chạy."
            />
          )}

          {isAiVoiceAdapter && (
            <Card
              size="small"
              type="inner"
              title={
                <Space wrap>
                  <SoundOutlined />
                  <span>Cấu hình nhanh AI Voiceover (TTS & Auto-Caption)</span>
                  {voiceConfig.providerMode === 'local-free' ? (
                    <Tag color={localTtsHealth.status === 'connected' ? 'success' : 'processing'}>
                      Server Local ({localTtsHealth.hostLabel})
                    </Tag>
                  ) : (
                    <Tag color={hasAiApiKey ? 'success' : 'warning'}>
                      {hasAiApiKey ? 'Đã có BYOK Key trong phiên' : 'Chưa nhập BYOK Key'}
                    </Tag>
                  )}
                </Space>
              }
              extra={
                <Button
                  size="small"
                  icon={<KeyOutlined />}
                  disabled={running}
                  onClick={() => batchStudioActions.goTo('scripts')}
                >
                  Cấu hình BYOK Key
                </Button>
              }
            >
              <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
                <Segmented<TtsProviderMode>
                  disabled={running}
                  value={voiceConfig.providerMode}
                  options={[
                    { value: 'local-free', label: 'Server Local (6 giọng Việt miễn phí)' },
                    { value: 'byok-cloud', label: 'Cloud API (BYOK)' },
                  ]}
                  onChange={(providerMode) =>
                    batchStudioActions.updateVoiceConfig({ providerMode })
                  }
                />
                {voiceConfig.providerMode === 'byok-cloud' && !hasAiApiKey && (
                  <Alert
                    type="info"
                    showIcon
                    title="Dùng chung kết nối OpenAI-compatible BYOK trong sessionStorage"
                    description={`Endpoint hiện tại: ${activeTtsBaseUrl}. Hãy nhập API Key ngay tại Mục 3 hoặc bấm "Cấu hình BYOK Key".`}
                  />
                )}
                <Row gutter={[16, 16]} align="middle">
                  <Col xs={24} sm={12} md={6}>
                    <Typography.Text strong style={{ display: 'block', marginBottom: 6 }}>
                      Giọng đọc AI
                    </Typography.Text>
                    <Select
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

                  <Col xs={24} sm={12} md={6}>
                    <Typography.Text strong style={{ display: 'block', marginBottom: 6 }}>
                      Tốc độ đọc: {voiceConfig.speechRate.toFixed(2)}x
                    </Typography.Text>
                    <Slider
                      min={0.85}
                      max={1.3}
                      step={0.05}
                      disabled={running}
                      value={voiceConfig.speechRate}
                      marks={{ 0.85: '0.85x', 1.05: '1.05x', 1.3: '1.3x' }}
                      onChange={(speechRate) =>
                        batchStudioActions.updateVoiceConfig({ speechRate })
                      }
                    />
                  </Col>

                  <Col xs={24} sm={12} md={6}>
                    <Typography.Text strong style={{ display: 'block', marginBottom: 6 }}>
                      Âm lượng tiếng gốc video: {Math.round(voiceConfig.sourceAudioVolume * 100)}%
                    </Typography.Text>
                    <Slider
                      min={0}
                      max={100}
                      step={5}
                      disabled={running}
                      value={Math.round(voiceConfig.sourceAudioVolume * 100)}
                      marks={{ 0: '0% (Tắt gốc)', 15: '15%', 100: '100%' }}
                      onChange={(pct) =>
                        batchStudioActions.updateVoiceConfig({ sourceAudioVolume: pct / 100 })
                      }
                    />
                  </Col>

                  <Col xs={24} sm={12} md={6}>
                    <Typography.Text strong style={{ display: 'block', marginBottom: 6 }}>
                      Tự căn thời lượng clip theo giọng đọc
                    </Typography.Text>
                    <Space>
                      <Switch
                        disabled={running}
                        checked={voiceConfig.syncDurationToVoice}
                        onChange={(syncDurationToVoice) =>
                          batchStudioActions.updateVoiceConfig({ syncDurationToVoice })
                        }
                      />
                      <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                        {voiceConfig.syncDurationToVoice
                          ? 'Khớp theo giọng đọc (tự lặp suộc, kẹp ≤ nguồn)'
                          : 'Giữ đúng thời lượng cắt gốc'}
                      </Typography.Text>
                    </Space>
                  </Col>
                </Row>
              </Space>
            </Card>
          )}

          {running && (
            <Alert
              type="info"
              showIcon
              title="Đang render hàng loạt trên trình duyệt — vui lòng giữ tab hiển thị"
              description="MediaRecorder ghi khung hình theo thời gian thực; chuyển tab nền có thể làm chậm tiến độ."
            />
          )}

          {lastSummary && !running && (
            <Alert
              type={
                lastSummary.failed === 0 && lastSummary.status === 'completed'
                  ? 'success'
                  : 'warning'
              }
              showIcon
              title={
                lastSummary.status === 'cancelled'
                  ? `Batch đã bị huỷ (${lastSummary.completed}/${lastSummary.total} hoàn tất)`
                  : `Batch kết thúc: ${lastSummary.completed}/${lastSummary.total} thành công, ${lastSummary.failed} lỗi`
              }
            />
          )}

          <Space wrap>
            <Button
              type="primary"
              size="large"
              icon={<PlayCircleOutlined />}
              disabled={!validation.canQueue || running || adapterAvailable === false}
              onClick={handleStartBatch}
            >
              Bắt đầu chạy Batch
            </Button>

            <Button
              danger
              size="large"
              icon={<StopOutlined />}
              disabled={!running}
              onClick={() => {
                batchStudioActions.cancelBatch();
                void message.info('Đang gửi tín hiệu huỷ hàng đợi…');
              }}
            >
              Huỷ hàng đợi
            </Button>

            <Button
              size="large"
              icon={<RedoOutlined />}
              disabled={running || unfinishedCount === 0}
              onClick={handleRetryUnfinished}
            >
              Chạy lại job lỗi/huỷ ({unfinishedCount})
            </Button>

            <Button
              size="large"
              icon={<DownloadOutlined />}
              disabled={completedCount === 0}
              onClick={() => {
                void batchStudioActions.downloadAllOutputs().then((res) => {
                  if (res.ok) void message.success(res.message);
                  else void message.warning(res.message);
                });
              }}
            >
              Tải tất cả ({completedCount})
            </Button>

            <Button
              size="large"
              icon={<FileDoneOutlined />}
              onClick={() => {
                const res = batchStudioActions.exportBatchManifestJson();
                void message.success(res.message);
              }}
            >
              Xuất batch-manifest.json
            </Button>
          </Space>

          <Row gutter={16}>
            <Col xs={12} sm={6}>
              <Statistic title="Tổng số job" value={queue.jobs.length} />
            </Col>
            <Col xs={12} sm={6}>
              <Statistic
                title="Hoàn tất"
                value={completedCount}
                styles={{ content: { color: '#389e0d' } }}
              />
            </Col>
            <Col xs={12} sm={6}>
              <Statistic
                title="Lỗi"
                value={failedCount}
                styles={{ content: { color: failedCount > 0 ? '#cf1322' : undefined } }}
              />
            </Col>
            <Col xs={12} sm={6}>
              <Statistic title="Đã huỷ" value={cancelledCount} />
            </Col>
          </Row>
        </Space>
      </Card>

      <Card
        title="Bảng tiến độ sản xuất hàng loạt"
        extra={
          <Space>
            <Button
              icon={<ArrowLeftOutlined />}
              disabled={running}
              onClick={() => batchStudioActions.goTo('scripts')}
            >
              Sửa kịch bản
            </Button>
            <Button onClick={() => batchStudioActions.goTo('history')}>Xem lịch sử xuất</Button>
          </Space>
        }
      >
        <JobProgressTable
          jobs={queue.jobs}
          queueRunning={running}
          onPreview={handlePreviewJob}
          onDownload={handleDownloadJob}
          onRetryJob={handleRetryJob}
        />
      </Card>

      <Modal
        title={
          <Space wrap>
            <span>{preview ? `Xem trước: ${preview.title}` : 'Xem trước video'}</span>
            <Space size={4}>
              <BorderOuterOutlined />
              <Typography.Text style={{ fontSize: 12 }}>Safe-Zone 9:16</Typography.Text>
              <Switch
                size="small"
                checked={showSafeZoneOverlay}
                onChange={(checked) =>
                  batchStudioActions.updateConfig({ showSafeZoneOverlay: checked })
                }
              />
            </Space>
          </Space>
        }
        open={preview !== null}
        footer={null}
        width={560}
        destroyOnHidden
        onCancel={() => {
          if (preview?.url) URL.revokeObjectURL(preview.url);
          setPreview(null);
        }}
      >
        {preview && (
          <div style={{ display: 'flex', justifyContent: 'center' }}>
            <div
              style={{
                position: 'relative',
                width: showSafeZoneOverlay ? 290 : '100%',
                aspectRatio: showSafeZoneOverlay ? '9 / 16' : undefined,
                maxHeight: 520,
                background: '#000',
                borderRadius: 8,
                overflow: 'hidden',
              }}
            >
              <video
                src={preview.url}
                controls
                autoPlay
                playsInline
                style={{
                  width: '100%',
                  height: '100%',
                  maxHeight: 520,
                  objectFit: showSafeZoneOverlay ? 'cover' : 'contain',
                  display: 'block',
                }}
              />
              {showSafeZoneOverlay && <SafeZone916Overlay />}
            </div>
          </div>
        )}
      </Modal>
    </Space>
  );
}
