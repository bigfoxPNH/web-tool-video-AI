import {
  ArrowRightOutlined,
  ExperimentOutlined,
  InboxOutlined,
  SettingOutlined,
} from '@ant-design/icons';
import {
  Alert,
  App as AntApp,
  Button,
  Card,
  Col,
  Form,
  InputNumber,
  Row,
  Segmented,
  Select,
  Space,
  Switch,
  Typography,
  Upload,
} from 'antd';
import type { UploadProps } from 'antd';

import {
  ASPECT_RATIOS,
  FRAME_RATES,
  LIMITS,
  OUTPUT_FORMATS,
  SEGMENT_STRATEGIES,
  type AspectRatio,
  type FrameRate,
  type OutputFormat,
  type SegmentStrategy,
} from '../../../domain/contracts';
import SourcePreviewCard from '../components/SourcePreviewCard';
import { batchStudioActions, useBatchStudioStore } from '../state/useBatchStudioStore';

const STRATEGY_LABEL: Record<SegmentStrategy, string> = {
  'evenly-spaced': 'Rải đều toàn video nguồn',
  sequential: 'Cắt nối tiếp tuần tự',
  'random-seeded': 'Ngẫu nhiên theo Seed (tái lập được)',
};

const ASPECT_LABEL: Record<AspectRatio, string> = {
  '9:16': '9:16 (Dọc · Shorts/TikTok/Reels)',
  '16:9': '16:9 (Ngang · YouTube)',
  '1:1': '1:1 (Vuông · Feed)',
};

export default function SourceSetupPage() {
  const { message } = AntApp.useApp();
  const source = useBatchStudioStore((s) => s.source);
  const config = useBatchStudioStore((s) => s.config);
  const validation = useBatchStudioStore((s) => s.validation);
  const queueRunning = useBatchStudioStore((s) => s.queue.status === 'running');

  const busy = queueRunning || source.status === 'inspecting' || source.status === 'generating';

  const uploadProps: UploadProps = {
    accept: 'video/mp4,video/webm,video/quicktime,video/x-matroska,.mp4,.webm,.mov,.mkv',
    multiple: false,
    showUploadList: false,
    disabled: busy,
    beforeUpload: (file) => {
      void batchStudioActions.loadSourceFile(file).then((res) => {
        if (res.ok) void message.success(res.message);
        else void message.error(res.message);
      });
      return false;
    },
  };

  const configErrors = validation.configIssues.filter((i) => i.severity === 'error');
  const configWarnings = validation.configIssues.filter((i) => i.severity === 'warning');

  return (
    <Space orientation="vertical" size="large" style={{ width: '100%' }}>
      <Row gutter={[20, 20]}>
        <Col xs={24} lg={12}>
          <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
            <Card
              title="1. Nạp video suộc gốc (cục bộ 100%)"
              extra={
                <Button
                  icon={<ExperimentOutlined />}
                  loading={source.status === 'generating'}
                  disabled={busy && source.status !== 'generating'}
                  onClick={() => {
                    void batchStudioActions.loadFixtureDemo().then((res) => {
                      if (res.ok) void message.success('Đã sinh video mẫu & nạp bộ dữ liệu chuẩn.');
                      else void message.error(res.message);
                    });
                  }}
                >
                  Dùng dữ liệu mẫu
                </Button>
              }
            >
              <Upload.Dragger {...uploadProps}>
                <p className="ant-upload-drag-icon">
                  <InboxOutlined />
                </p>
                <p className="ant-upload-text">Kéo thả hoặc bấm để chọn 01 file video suộc gốc</p>
                <p className="ant-upload-hint">
                  Hỗ trợ MP4, WebM, MOV, MKV. File được đọc trực tiếp trên máy của bạn, không tải
                  lên máy chủ.
                </p>
              </Upload.Dragger>
            </Card>

            <SourcePreviewCard
              source={source}
              issues={validation.sourceIssues}
              showSafeZone={config.showSafeZoneOverlay}
              disabled={busy}
              onToggleSafeZone={(showSafeZoneOverlay) =>
                batchStudioActions.updateConfig({ showSafeZoneOverlay })
              }
              onClear={() => batchStudioActions.clearSource()}
            />
          </Space>
        </Col>

        <Col xs={24} lg={12}>
          <Card
            title={
              <Space>
                <SettingOutlined />
                <span>2. Cấu hình lô sản xuất (BatchConfigContract)</span>
              </Space>
            }
          >
            <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
              {configErrors.length > 0 && (
                <Alert
                  type="error"
                  showIcon
                  title="Cấu hình batch chưa đạt DATA-CONTRACT"
                  description={
                    <ul style={{ margin: 0, paddingLeft: 18 }}>
                      {configErrors.map((issue, idx) => (
                        <li key={`${issue.path}-${idx}`}>{issue.message}</li>
                      ))}
                    </ul>
                  }
                />
              )}

              {configWarnings.length > 0 && (
                <Alert
                  type="warning"
                  showIcon
                  title="Lưu ý phân đoạn"
                  description={
                    <ul style={{ margin: 0, paddingLeft: 18 }}>
                      {configWarnings.map((issue, idx) => (
                        <li key={`${issue.path}-${idx}`}>{issue.message}</li>
                      ))}
                    </ul>
                  }
                />
              )}

              <Form layout="vertical" component={false}>
                <Row gutter={16}>
                  <Col xs={24} sm={12}>
                    <Form.Item
                      label={`Số lượng video cần xuất (${LIMITS.minVideoCount}–${LIMITS.maxVideoCount})`}
                    >
                      <InputNumber
                        min={LIMITS.minVideoCount}
                        max={LIMITS.maxVideoCount}
                        step={1}
                        precision={0}
                        disabled={queueRunning}
                        value={config.videoCount}
                        style={{ width: '100%' }}
                        onChange={(val) => {
                          if (typeof val === 'number') {
                            batchStudioActions.updateConfig({ videoCount: val });
                          }
                        }}
                      />
                    </Form.Item>
                  </Col>

                  <Col xs={24} sm={12}>
                    <Form.Item
                      label={`Thời lượng mỗi video (${LIMITS.minClipDurationSec}–${LIMITS.maxClipDurationSec} giây)`}
                    >
                      <InputNumber
                        min={LIMITS.minClipDurationSec}
                        max={LIMITS.maxClipDurationSec}
                        step={1}
                        disabled={queueRunning}
                        value={config.clipDurationSec}
                        style={{ width: '100%' }}
                        onChange={(val) => {
                          if (typeof val === 'number') {
                            batchStudioActions.updateConfig({ clipDurationSec: val });
                          }
                        }}
                      />
                    </Form.Item>
                  </Col>
                </Row>

                <Form.Item label="Tỉ lệ khung hình đầu ra">
                  <Select<AspectRatio>
                    value={config.aspectRatio}
                    disabled={queueRunning}
                    options={ASPECT_RATIOS.map((ratio) => ({
                      value: ratio,
                      label: ASPECT_LABEL[ratio],
                    }))}
                    onChange={(aspectRatio) => batchStudioActions.updateConfig({ aspectRatio })}
                  />
                </Form.Item>

                <Row gutter={16}>
                  <Col xs={24} sm={12}>
                    <Form.Item label="Định dạng đầu ra">
                      <Segmented<OutputFormat>
                        block
                        disabled={queueRunning}
                        value={config.outputFormat}
                        options={OUTPUT_FORMATS.map((fmt) => ({
                          value: fmt,
                          label: fmt.toUpperCase(),
                        }))}
                        onChange={(outputFormat) =>
                          batchStudioActions.updateConfig({ outputFormat })
                        }
                      />
                    </Form.Item>
                  </Col>

                  <Col xs={24} sm={12}>
                    <Form.Item label="Tốc độ khung hình (FPS)">
                      <Segmented<FrameRate>
                        block
                        disabled={queueRunning}
                        value={config.fps}
                        options={FRAME_RATES.map((fps) => ({ value: fps, label: `${fps} fps` }))}
                        onChange={(fps) => batchStudioActions.updateConfig({ fps })}
                      />
                    </Form.Item>
                  </Col>
                </Row>

                <Row gutter={16}>
                  <Col xs={24} sm={config.segmentStrategy === 'random-seeded' ? 16 : 24}>
                    <Form.Item label="Chiến lược cắt đoạn từ video nguồn">
                      <Select<SegmentStrategy>
                        value={config.segmentStrategy}
                        disabled={queueRunning}
                        options={SEGMENT_STRATEGIES.map((strategy) => ({
                          value: strategy,
                          label: STRATEGY_LABEL[strategy],
                        }))}
                        onChange={(segmentStrategy) =>
                          batchStudioActions.updateConfig({ segmentStrategy })
                        }
                      />
                    </Form.Item>
                  </Col>

                  {config.segmentStrategy === 'random-seeded' && (
                    <Col xs={24} sm={8}>
                      <Form.Item label="Seed ngẫu nhiên">
                        <InputNumber
                          min={0}
                          max={LIMITS.maxSeed}
                          precision={0}
                          disabled={queueRunning}
                          value={config.seed}
                          style={{ width: '100%' }}
                          onChange={(val) => {
                            if (typeof val === 'number') {
                              batchStudioActions.updateConfig({ seed: val });
                            }
                          }}
                        />
                      </Form.Item>
                    </Col>
                  )}
                </Row>

                <Form.Item
                  label="Lưới Safe-Zone 9:16 (TikTok / Shopee)"
                  extra="Bật khung tham chiếu vùng cấm 15% trên, 25% đáy và 15% mép phải trên màn hình xem trước (không ghi vào video xuất)."
                  style={{ marginBottom: 8 }}
                >
                  <Switch
                    checked={config.showSafeZoneOverlay}
                    checkedChildren="Đang bật"
                    unCheckedChildren="Đang tắt"
                    onChange={(showSafeZoneOverlay) =>
                      batchStudioActions.updateConfig({ showSafeZoneOverlay })
                    }
                  />
                </Form.Item>
              </Form>

              <Space
                style={{
                  width: '100%',
                  justifyContent: 'space-between',
                  paddingTop: 8,
                }}
              >
                <Typography.Text type="secondary">
                  {validation.sourceReady && validation.configValid
                    ? 'Nguồn & cấu hình đã hợp lệ — sẵn sàng biên tập kịch bản.'
                    : 'Hãy nạp video nguồn hợp lệ và kiểm tra cấu hình trước khi tiếp tục.'}
                </Typography.Text>
                <Button
                  type="primary"
                  size="large"
                  icon={<ArrowRightOutlined />}
                  iconPlacement="end"
                  disabled={!validation.sourceReady || !validation.configValid}
                  onClick={() => batchStudioActions.goTo('scripts')}
                >
                  Tiếp tục: Biên tập kịch bản
                </Button>
              </Space>
            </Space>
          </Card>
        </Col>
      </Row>
    </Space>
  );
}
