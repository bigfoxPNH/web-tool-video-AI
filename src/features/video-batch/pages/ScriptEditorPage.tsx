import {
  ArrowLeftOutlined,
  ArrowRightOutlined,
  CheckCircleOutlined,
  ClearOutlined,
  CodeOutlined,
  CopyOutlined,
  DeleteOutlined,
  DownloadOutlined,
  ExperimentOutlined,
  KeyOutlined,
  RobotOutlined,
  SafetyCertificateOutlined,
  StopOutlined,
  UploadOutlined,
} from '@ant-design/icons';
import {
  Alert,
  App as AntApp,
  Badge,
  Button,
  Card,
  Col,
  Collapse,
  Divider,
  Form,
  Input,
  InputNumber,
  Modal,
  Popconfirm,
  Row,
  Segmented,
  Select,
  Space,
  Tag,
  Typography,
  Upload,
} from 'antd';
import type { CollapseProps, UploadProps } from 'antd';
import { useState } from 'react';

import { LIMITS } from '../../../domain/contracts';
import ScriptSlotForm from '../components/ScriptSlotForm';
import {
  AI_TONES,
  AI_TONE_LABELS,
  batchStudioActions,
  useBatchStudioStore,
  type AiApplyMode,
  type AiTone,
} from '../state/useBatchStudioStore';

const PROVIDER_PRESETS = [
  { label: 'OpenAI', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
  {
    label: 'Gemini (OpenAI-compat)',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    model: 'gemini-2.5-flash',
  },
  { label: 'Groq', baseUrl: 'https://api.groq.com/openai/v1', model: 'llama-3.3-70b-versatile' },
  { label: 'Ollama Local', baseUrl: 'http://localhost:11434/v1', model: 'qwen2.5:7b' },
] as const;

export default function ScriptEditorPage() {
  const { message } = AntApp.useApp();
  const source = useBatchStudioStore((s) => s.source);
  const config = useBatchStudioStore((s) => s.config);
  const scripts = useBatchStudioStore((s) => s.scripts);
  const validation = useBatchStudioStore((s) => s.validation);
  const queueRunning = useBatchStudioStore((s) => s.queue.status === 'running');
  const ai = useBatchStudioStore((s) => s.ai);

  const [jsonModalOpen, setJsonModalOpen] = useState(false);
  const [jsonInput, setJsonInput] = useState('');

  const [aiModalOpen, setAiModalOpen] = useState(false);
  const [productName, setProductName] = useState('');
  const [usp, setUsp] = useState('');
  const [targetAudience, setTargetAudience] = useState('');
  const [tone, setTone] = useState<AiTone>('direct-sales');
  const [aiCount, setAiCount] = useState<number>(config.videoCount);
  const [applyMode, setApplyMode] = useState<AiApplyMode>('overwrite');

  const handleValidateAndProceed = () => {
    const result = batchStudioActions.prepareManifest();
    if (!result.ok) {
      void message.error(
        `Còn ${result.issues.filter((i) => i.severity === 'error').length} lỗi DATA-CONTRACT cần sửa trước khi chạy batch.`,
      );
      return;
    }
    void message.success('Toàn bộ dữ liệu đã vượt qua cổng kiểm định DATA-CONTRACT!');
    batchStudioActions.goTo('run');
  };

  const handleImportJson = () => {
    const res = batchStudioActions.importScriptsJson(jsonInput);
    if (res.ok) {
      void message.success(res.message);
      setJsonModalOpen(false);
    } else {
      const detail = res.issues?.map((i) => i.message).join(' · ');
      void message.error(detail ? `${res.message} (${detail})` : res.message);
    }
  };

  const handleOpenAiModal = () => {
    setAiCount(config.videoCount);
    setAiModalOpen(true);
  };

  const handleCloseAiModal = () => {
    if (ai.generating) {
      batchStudioActions.cancelAiGeneration();
      void message.info('Đã huỷ yêu cầu tạo kịch bản AI.');
    }
    setAiModalOpen(false);
  };

  const handleGenerateAi = () => {
    void batchStudioActions
      .generateScriptsWithAi({
        brief: {
          productName,
          usp,
          targetAudience,
          tone,
          count: aiCount,
        },
        mode: applyMode,
      })
      .then((res) => {
        if (res.ok) {
          void message.success(res.message);
          setAiModalOpen(false);
        } else {
          void message.error(res.message);
        }
      });
  };

  const csvUploadProps: UploadProps = {
    accept: '.csv,text/csv',
    multiple: false,
    showUploadList: false,
    disabled: queueRunning,
    beforeUpload: (file) => {
      void file
        .text()
        .then((text) => {
          const res = batchStudioActions.importScriptsCsv(text);
          if (res.ok) {
            void message.success(res.message);
          } else {
            const detail = res.issues
              ?.slice(0, 3)
              .map((issue) => issue.message)
              .join(' · ');
            void message.error(detail ? `${res.message} (${detail})` : res.message);
          }
        })
        .catch(() => {
          void message.error('Không đọc được nội dung file CSV.');
        });
      return false;
    },
  };

  const collapseItems: CollapseProps['items'] = scripts.map((slot) => {
    const slotIssues = validation.issuesBySlot[slot.slotIndex] ?? [];
    const slotErrors = slotIssues.filter((i) => i.severity === 'error').length;
    const slotWarnings = slotIssues.filter((i) => i.severity === 'warning').length;

    return {
      key: String(slot.slotIndex),
      label: (
        <Space wrap>
          <Tag color="purple">Slot #{slot.slotIndex + 1}</Tag>
          <Typography.Text strong>{slot.title || '(Chưa đặt tiêu đề)'}</Typography.Text>
          {slotErrors > 0 ? (
            <Badge count={`${slotErrors} lỗi`} color="#ff4d4f" />
          ) : slotWarnings > 0 ? (
            <Badge count={`${slotWarnings} lưu ý`} color="#faad14" />
          ) : (
            <Tag icon={<CheckCircleOutlined />} color="success">
              Hợp lệ
            </Tag>
          )}
        </Space>
      ),
      children: (
        <ScriptSlotForm
          slot={slot}
          issues={slotIssues}
          clipDurationSec={config.clipDurationSec}
          sourceDurationSec={source.asset?.durationSec ?? null}
          disabled={queueRunning}
          onChange={(patch) => batchStudioActions.updateScript(slot.slotIndex, patch)}
          onApplyOverlayToAll={(overlay) => {
            batchStudioActions.applyOverlayToAll(overlay);
            void message.success('Đã áp dụng kiểu lớp chữ cho toàn bộ slot.');
          }}
        />
      ),
    };
  });

  return (
    <Space orientation="vertical" size="large" style={{ width: '100%' }}>
      <Card
        title={
          <Space wrap>
            <span>Biên tập kịch bản từng video ({scripts.length} slot)</span>
            <Tag color={validation.scriptsValid ? 'success' : 'error'}>
              {validation.scriptsValid ? 'Kịch bản đạt chuẩn' : 'Còn lỗi cần chỉnh'}
            </Tag>
          </Space>
        }
        extra={
          <Space wrap>
            <Button
              type="primary"
              ghost
              icon={<RobotOutlined />}
              disabled={queueRunning}
              onClick={handleOpenAiModal}
            >
              Tạo kịch bản bằng AI (BYOK)
            </Button>
            <Button
              icon={<DownloadOutlined />}
              onClick={() => {
                const res = batchStudioActions.downloadSampleScriptsCsv();
                void message.success(res.message);
              }}
            >
              Tải file CSV mẫu
            </Button>
            <Upload {...csvUploadProps}>
              <Button icon={<UploadOutlined />} disabled={queueRunning}>
                Import CSV kịch bản
              </Button>
            </Upload>
            <Button
              icon={<ExperimentOutlined />}
              disabled={queueRunning}
              onClick={() => {
                const res = batchStudioActions.loadFixtureScripts();
                void message.success(res.message);
              }}
            >
              Nạp kịch bản mẫu chuẩn
            </Button>
            <Button
              icon={<CodeOutlined />}
              disabled={queueRunning}
              onClick={() => {
                setJsonInput(batchStudioActions.exportScriptsJson());
                setJsonModalOpen(true);
              }}
            >
              Nhập / Xuất JSON
            </Button>
            <Popconfirm
              title="Xoá trắng nội dung toàn bộ kịch bản?"
              okText="Xoá trắng"
              cancelText="Huỷ"
              onConfirm={() => {
                batchStudioActions.resetScripts();
                void message.info('Đã đặt lại các slot kịch bản về trống.');
              }}
            >
              <Button icon={<ClearOutlined />} danger disabled={queueRunning}>
                Xoá trắng
              </Button>
            </Popconfirm>
          </Space>
        }
      >
        <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
          {!validation.sourceReady && (
            <Alert
              type="warning"
              showIcon
              title="Chưa nạp video suộc gốc"
              description="Bạn vẫn có thể soạn kịch bản trước, nhưng cần quay lại Bước 1 để nạp video suộc gốc trước khi chạy batch."
            />
          )}

          {validation.canQueue ? (
            <Alert
              type="success"
              showIcon
              icon={<SafetyCertificateOutlined />}
              title="Sẵn sàng kiểm định & chạy Batch"
              description={`Đủ ${scripts.length} kịch bản hợp lệ, khớp với thời lượng ${config.clipDurationSec}s/video.`}
            />
          ) : (
            <Alert
              type="info"
              showIcon
              title={`Trạng thái DATA-CONTRACT: ${validation.errorCount} lỗi · ${validation.warningCount} cảnh báo`}
              description="Mỗi slot bắt buộc có Tiêu đề và ít nhất 1 trường nội dung (Hook, Lời thoại hoặc Caption)."
            />
          )}

          <Collapse
            defaultActiveKey={scripts.map((s) => String(s.slotIndex))}
            items={collapseItems}
          />

          <Space style={{ width: '100%', justifyContent: 'space-between', paddingTop: 8 }}>
            <Button icon={<ArrowLeftOutlined />} onClick={() => batchStudioActions.goTo('source')}>
              Quay lại: Video nguồn
            </Button>
            <Button
              type="primary"
              size="large"
              icon={<ArrowRightOutlined />}
              iconPlacement="end"
              disabled={!validation.canQueue}
              onClick={handleValidateAndProceed}
            >
              Kiểm định & Chuyển sang Chạy Batch
            </Button>
          </Space>
        </Space>
      </Card>

      {/* Modal AI Script & Hook Generator (BYOK) */}
      <Modal
        title={
          <Space>
            <RobotOutlined />
            <span>Tạo kịch bản & Hook hàng loạt bằng AI (BYOK)</span>
          </Space>
        }
        open={aiModalOpen}
        width={740}
        destroyOnHidden
        onCancel={handleCloseAiModal}
        footer={
          <Space>
            {ai.generating ? (
              <Button
                danger
                icon={<StopOutlined />}
                onClick={() => {
                  batchStudioActions.cancelAiGeneration();
                  void message.info('Đã dừng yêu cầu AI.');
                }}
              >
                Dừng tạo
              </Button>
            ) : (
              <Button onClick={handleCloseAiModal}>Đóng</Button>
            )}
            <Button
              type="primary"
              icon={<RobotOutlined />}
              loading={ai.generating}
              onClick={handleGenerateAi}
            >
              {ai.generating ? 'Đang sinh biến thể kịch bản…' : 'Sinh kịch bản AI'}
            </Button>
          </Space>
        }
      >
        <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
          <Alert
            type="info"
            showIcon
            icon={<KeyOutlined />}
            title="Chế độ BYOK an toàn (sessionStorage)"
            description="API Key chỉ lưu tạm trong sessionStorage của tab hiện tại, tự xóa khi đóng tab và KHÔNG bao giờ lưu vào localStorage, bản nháp hay file xuất."
          />

          {ai.error && (
            <Alert type="error" showIcon title="Không thể tạo kịch bản" description={ai.error} />
          )}

          <Form layout="vertical" component={false}>
            <Divider titlePlacement="start" style={{ marginBlock: 8 }}>
              <Space wrap size="small">
                <Typography.Text strong>1. Kết nối OpenAI-compatible API</Typography.Text>
                {PROVIDER_PRESETS.map((preset) => (
                  <Tag
                    key={preset.label}
                    color="geekblue"
                    style={{ cursor: ai.generating ? 'not-allowed' : 'pointer' }}
                    onClick={() => {
                      if (!ai.generating) {
                        batchStudioActions.updateAiProvider({
                          baseUrl: preset.baseUrl,
                          model: preset.model,
                        });
                      }
                    }}
                  >
                    {preset.label}
                  </Tag>
                ))}
              </Space>
            </Divider>

            <Row gutter={12}>
              <Col xs={24} md={14}>
                <Form.Item label="Base URL (/chat/completions)" style={{ marginBottom: 10 }}>
                  <Input
                    value={ai.provider.baseUrl}
                    disabled={ai.generating}
                    placeholder="https://api.openai.com/v1"
                    onChange={(e) =>
                      batchStudioActions.updateAiProvider({ baseUrl: e.target.value })
                    }
                  />
                </Form.Item>
              </Col>
              <Col xs={24} md={10}>
                <Form.Item label="Model" style={{ marginBottom: 10 }}>
                  <Input
                    value={ai.provider.model}
                    disabled={ai.generating}
                    placeholder="gpt-4o-mini"
                    onChange={(e) => batchStudioActions.updateAiProvider({ model: e.target.value })}
                  />
                </Form.Item>
              </Col>
            </Row>

            <Form.Item
              label="API Key (lưu tạm sessionStorage)"
              style={{ marginBottom: 10 }}
              extra="Nếu dùng Ollama local (http://localhost:11434/v1) có thể để trống API Key."
            >
              <Space.Compact style={{ width: '100%' }}>
                <Input.Password
                  value={ai.provider.apiKey}
                  disabled={ai.generating}
                  placeholder="sk-..."
                  autoComplete="off"
                  onChange={(e) => batchStudioActions.updateAiProvider({ apiKey: e.target.value })}
                />
                <Button
                  danger
                  icon={<DeleteOutlined />}
                  disabled={ai.generating || !ai.provider.apiKey}
                  onClick={() => {
                    const res = batchStudioActions.clearAiKey();
                    void message.success(res.message);
                  }}
                >
                  Xóa Key khỏi phiên
                </Button>
              </Space.Compact>
            </Form.Item>

            <Divider titlePlacement="start" style={{ marginBlock: 8 }}>
              <Typography.Text strong>2. Thông tin sản phẩm / chủ đề video</Typography.Text>
            </Divider>

            <Row gutter={12}>
              <Col xs={24} md={14}>
                <Form.Item label="Tên sản phẩm / Chủ đề" required style={{ marginBottom: 10 }}>
                  <Input
                    value={productName}
                    disabled={ai.generating}
                    placeholder="Ví dụ: Bình giữ nhiệt inox 316 giữ lạnh 24h"
                    onChange={(e) => setProductName(e.target.value)}
                  />
                </Form.Item>
              </Col>
              <Col xs={24} md={10}>
                <Form.Item label="Giọng điệu kịch bản" style={{ marginBottom: 10 }}>
                  <Select<AiTone>
                    value={tone}
                    disabled={ai.generating}
                    options={AI_TONES.map((t) => ({ value: t, label: AI_TONE_LABELS[t] }))}
                    onChange={setTone}
                  />
                </Form.Item>
              </Col>
            </Row>

            <Form.Item label="Điểm nổi bật (USP)" style={{ marginBottom: 10 }}>
              <Input.TextArea
                rows={2}
                value={usp}
                disabled={ai.generating}
                placeholder="Ví dụ: Không đọng sương, nắp bật 1 tay, tặng kèm cọ rửa & ống hút silicon"
                onChange={(e) => setUsp(e.target.value)}
              />
            </Form.Item>

            <Form.Item label="Tệp khách hàng mục tiêu" style={{ marginBottom: 10 }}>
              <Input
                value={targetAudience}
                disabled={ai.generating}
                placeholder="Ví dụ: Nhân viên văn phòng, sinh viên hay mang đồ uống đi làm/đi học"
                onChange={(e) => setTargetAudience(e.target.value)}
              />
            </Form.Item>

            <Divider titlePlacement="start" style={{ marginBlock: 8 }}>
              <Typography.Text strong>3. Số lượng biến thể & Chế độ áp dụng</Typography.Text>
            </Divider>

            <Row gutter={12} align="middle">
              <Col xs={24} sm={8}>
                <Form.Item label="Số biến thể cần tạo" style={{ marginBottom: 0 }}>
                  <InputNumber
                    min={LIMITS.minVideoCount}
                    max={LIMITS.maxVideoCount}
                    precision={0}
                    disabled={ai.generating}
                    value={aiCount}
                    style={{ width: '100%' }}
                    onChange={(val) => {
                      if (typeof val === 'number') setAiCount(val);
                    }}
                  />
                </Form.Item>
              </Col>
              <Col xs={24} sm={16}>
                <Form.Item label="Cách điền vào danh sách slot" style={{ marginBottom: 0 }}>
                  <Segmented<AiApplyMode>
                    block
                    disabled={ai.generating}
                    value={applyMode}
                    options={[
                      { value: 'overwrite', label: 'Ghi đè toàn bộ slot' },
                      { value: 'fill-empty', label: 'Chỉ điền vào các slot đang trống' },
                    ]}
                    onChange={setApplyMode}
                  />
                </Form.Item>
              </Col>
            </Row>
          </Form>
        </Space>
      </Modal>

      {/* Modal JSON Import/Export */}
      <Modal
        title="Nhập / Xuất kịch bản hàng loạt bằng JSON"
        open={jsonModalOpen}
        width={720}
        destroyOnHidden
        okText="Áp dụng JSON"
        cancelText="Đóng"
        onOk={handleImportJson}
        onCancel={() => setJsonModalOpen(false)}
      >
        <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
          <Space wrap>
            <Button
              size="small"
              onClick={() => setJsonInput(batchStudioActions.sampleScriptsJson())}
            >
              Điền JSON mẫu
            </Button>
            <Button
              size="small"
              icon={<CopyOutlined />}
              onClick={() => {
                void navigator.clipboard?.writeText(jsonInput).then(() => {
                  void message.success('Đã sao chép JSON vào clipboard.');
                });
              }}
            >
              Sao chép JSON
            </Button>
          </Space>
          <Input.TextArea
            rows={14}
            value={jsonInput}
            style={{ fontFamily: 'ui-monospace, Menlo, Consolas, monospace', fontSize: 12 }}
            onChange={(e) => setJsonInput(e.target.value)}
          />
        </Space>
      </Modal>
    </Space>
  );
}
