import {
  DeleteOutlined,
  DownloadOutlined,
  EyeOutlined,
  FileDoneOutlined,
  FileZipOutlined,
  HistoryOutlined,
  ReloadOutlined,
} from '@ant-design/icons';
import {
  Alert,
  App as AntApp,
  Button,
  Card,
  Empty,
  Modal,
  Popconfirm,
  Space,
  Table,
  Tag,
  Typography,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { useEffect, useState } from 'react';

import type { ExportHistoryEntry, JobStatus } from '../../../domain/contracts';
import {
  JOB_STATUS_LABEL,
  formatBytes,
  formatDateTime,
  formatResolution,
} from '../../../shared/utils/formatters';
import { batchStudioActions, useBatchStudioStore } from '../state/useBatchStudioStore';

type HistoryJobRow = ExportHistoryEntry['jobs'][number];

const STATUS_COLOR: Record<JobStatus, string> = {
  queued: 'default',
  rendering: 'processing',
  completed: 'success',
  failed: 'error',
  cancelled: 'warning',
};

export default function ExportHistoryPage() {
  const { message } = AntApp.useApp();
  const history = useBatchStudioStore((s) => s.history);
  const zipExporting = useBatchStudioStore((s) => s.zipExporting);
  const [preview, setPreview] = useState<{ title: string; url: string } | null>(null);

  useEffect(() => {
    void batchStudioActions.refreshHistory();
  }, []);

  useEffect(() => {
    return () => {
      if (preview?.url) URL.revokeObjectURL(preview.url);
    };
  }, [preview]);

  const handleDownloadJob = (job: HistoryJobRow) => {
    if (!job.output) return;
    void batchStudioActions.downloadOutput(job.id, job.output.fileName).then((res) => {
      if (res.ok) void message.success(res.message);
      else void message.error(res.message);
    });
  };

  const handlePreviewJob = (job: HistoryJobRow) => {
    void batchStudioActions.getOutputBlob(job.id).then((blob) => {
      if (!blob) {
        void message.warning('Video này không còn trong bộ nhớ trình duyệt (IndexedDB).');
        return;
      }
      if (preview?.url) URL.revokeObjectURL(preview.url);
      setPreview({ title: job.title, url: URL.createObjectURL(blob) });
    });
  };

  const jobColumns: ColumnsType<HistoryJobRow> = [
    {
      title: '#',
      dataIndex: 'slotIndex',
      width: 56,
      render: (idx: number) => `#${idx + 1}`,
    },
    {
      title: 'Tiêu đề',
      dataIndex: 'title',
    },
    {
      title: 'Trạng thái',
      dataIndex: 'status',
      width: 120,
      render: (status: JobStatus) => (
        <Tag color={STATUS_COLOR[status]}>{JOB_STATUS_LABEL[status]}</Tag>
      ),
    },
    {
      title: 'Thông số xuất',
      key: 'output',
      width: 190,
      render: (_, job) =>
        job.output ? (
          <Typography.Text style={{ fontSize: 12 }}>
            {formatBytes(job.output.sizeBytes)} ·{' '}
            {formatResolution(job.output.width, job.output.height)}
          </Typography.Text>
        ) : (
          <Typography.Text type="secondary">{job.error ?? '—'}</Typography.Text>
        ),
    },
    {
      title: 'Thao tác',
      key: 'actions',
      width: 165,
      render: (_, job) =>
        job.status === 'completed' && job.output ? (
          <Space size="small">
            <Button size="small" icon={<EyeOutlined />} onClick={() => handlePreviewJob(job)} />
            <Button
              size="small"
              type="primary"
              icon={<DownloadOutlined />}
              onClick={() => handleDownloadJob(job)}
            >
              Tải video
            </Button>
          </Space>
        ) : null,
    },
  ];

  return (
    <Space orientation="vertical" size="large" style={{ width: '100%' }}>
      <Card
        title={
          <Space wrap>
            <HistoryOutlined />
            <span>Lịch sử xuất hàng loạt (localStorage + IndexedDB)</span>
            {history.estimate && (
              <Tag color="blue">
                Bộ nhớ trình duyệt: {formatBytes(history.estimate.usageBytes)} /{' '}
                {formatBytes(history.estimate.quotaBytes)}
              </Tag>
            )}
          </Space>
        }
        extra={
          <Space wrap>
            <Button
              icon={<FileDoneOutlined />}
              onClick={() => {
                const res = batchStudioActions.exportBatchManifestJson();
                void message.success(res.message);
              }}
            >
              Xuất batch-manifest.json hiện tại
            </Button>
            <Button
              icon={<ReloadOutlined />}
              loading={history.loading}
              onClick={() => void batchStudioActions.refreshHistory()}
            >
              Tải lại
            </Button>
            <Popconfirm
              title="Xoá toàn bộ lịch sử phiên và video đã lưu cục bộ?"
              okText="Xoá tất cả"
              cancelText="Huỷ"
              onConfirm={() => {
                void batchStudioActions.clearHistory().then((res) => {
                  void message.success(res.message);
                });
              }}
            >
              <Button danger icon={<DeleteOutlined />} disabled={history.entries.length === 0}>
                Xoá toàn bộ
              </Button>
            </Popconfirm>
          </Space>
        }
      >
        <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
          {history.error && <Alert type="error" showIcon title={history.error} />}

          {history.entries.length === 0 ? (
            <Empty description="Chưa có lô sản xuất nào được lưu trong lịch sử." />
          ) : (
            history.entries.map((entry) => (
              <Card
                key={entry.id}
                size="small"
                type="inner"
                title={
                  <Space wrap>
                    <Typography.Text strong>{entry.sourceFileName}</Typography.Text>
                    <Tag>{entry.config.aspectRatio}</Tag>
                    <Tag>{entry.config.outputFormat.toUpperCase()}</Tag>
                    <Tag color={entry.summary.failed === 0 ? 'success' : 'warning'}>
                      {entry.summary.completed}/{entry.summary.total} thành công
                    </Tag>
                    <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                      {formatDateTime(entry.finishedAt)}
                    </Typography.Text>
                  </Space>
                }
                extra={
                  <Space size="small" wrap>
                    <Button
                      size="small"
                      type="primary"
                      icon={<FileZipOutlined />}
                      loading={zipExporting}
                      disabled={entry.summary.completed === 0 || zipExporting}
                      onClick={() => {
                        void batchStudioActions.downloadHistoryEntryZip(entry).then((res) => {
                          if (res.ok) void message.success(res.message);
                          else void message.error(res.message);
                        });
                      }}
                    >
                      Tải toàn bộ lô (.ZIP)
                    </Button>
                    <Button
                      size="small"
                      icon={<FileDoneOutlined />}
                      onClick={() => {
                        const res = batchStudioActions.exportBatchManifestJson(entry);
                        void message.success(res.message);
                      }}
                    >
                      batch-manifest.json
                    </Button>
                    <Popconfirm
                      title="Xoá lô lịch sử này?"
                      okText="Xoá"
                      cancelText="Huỷ"
                      onConfirm={() => {
                        void batchStudioActions.deleteHistoryEntry(entry.id).then((res) => {
                          void message.success(res.message);
                        });
                      }}
                    >
                      <Button size="small" danger icon={<DeleteOutlined />} />
                    </Popconfirm>
                  </Space>
                }
              >
                <Table<HistoryJobRow>
                  rowKey="id"
                  size="small"
                  pagination={false}
                  columns={jobColumns}
                  dataSource={entry.jobs}
                  scroll={{ x: 640 }}
                />
              </Card>
            ))
          )}
        </Space>
      </Card>

      <Modal
        title={preview ? `Xem trước: ${preview.title}` : 'Xem trước video'}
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
          <video
            src={preview.url}
            controls
            autoPlay
            playsInline
            style={{ width: '100%', maxHeight: 520, borderRadius: 8, background: '#000' }}
          />
        )}
      </Modal>
    </Space>
  );
}
