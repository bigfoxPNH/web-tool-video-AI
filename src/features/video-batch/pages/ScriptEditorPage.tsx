import {
  ArrowLeftOutlined,
  ArrowRightOutlined,
  CheckCircleOutlined,
  ClearOutlined,
  CodeOutlined,
  CopyOutlined,
  DownloadOutlined,
  ExperimentOutlined,
  SafetyCertificateOutlined,
  UploadOutlined,
} from '@ant-design/icons';
import {
  Alert,
  App as AntApp,
  Badge,
  Button,
  Card,
  Collapse,
  Input,
  Modal,
  Popconfirm,
  Space,
  Tag,
  Typography,
  Upload,
} from 'antd';
import type { CollapseProps, UploadProps } from 'antd';
import { useState } from 'react';

import ScriptSlotForm from '../components/ScriptSlotForm';
import { batchStudioActions, useBatchStudioStore } from '../state/useBatchStudioStore';

export default function ScriptEditorPage() {
  const { message } = AntApp.useApp();
  const source = useBatchStudioStore((s) => s.source);
  const config = useBatchStudioStore((s) => s.config);
  const scripts = useBatchStudioStore((s) => s.scripts);
  const validation = useBatchStudioStore((s) => s.validation);
  const queueRunning = useBatchStudioStore((s) => s.queue.status === 'running');

  const [jsonModalOpen, setJsonModalOpen] = useState(false);
  const [jsonInput, setJsonInput] = useState('');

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
