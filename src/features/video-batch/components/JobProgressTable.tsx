import { DownloadOutlined, EyeOutlined, RedoOutlined } from '@ant-design/icons';
import { Button, Progress, Space, Table, Tag, Tooltip, Typography } from 'antd';
import type { ColumnsType } from 'antd/es/table';

import type { JobStatus, RenderJobContract } from '../../../domain/contracts';
import {
  JOB_STATUS_LABEL,
  formatBytes,
  formatResolution,
  formatSegment,
} from '../../../shared/utils/formatters';

export interface JobProgressTableProps {
  jobs: readonly RenderJobContract[];
  queueRunning: boolean;
  onPreview: (job: RenderJobContract) => void;
  onDownload: (job: RenderJobContract) => void;
  onRetryJob: (jobId: string) => void;
}

const STATUS_TAG_COLOR: Record<JobStatus, string> = {
  queued: 'default',
  rendering: 'processing',
  completed: 'success',
  failed: 'error',
  cancelled: 'warning',
};

export default function JobProgressTable({
  jobs,
  queueRunning,
  onPreview,
  onDownload,
  onRetryJob,
}: JobProgressTableProps) {
  const columns: ColumnsType<RenderJobContract> = [
    {
      title: '#',
      dataIndex: 'slotIndex',
      width: 56,
      render: (idx: number) => <Typography.Text strong>#{idx + 1}</Typography.Text>,
    },
    {
      title: 'Video & phân đoạn nguồn',
      key: 'title',
      render: (_, job) => (
        <Space orientation="vertical" size={2}>
          <Typography.Text strong>{job.title}</Typography.Text>
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            Đoạn cắt: {formatSegment(job.segment)}
          </Typography.Text>
          {job.error && (
            <Typography.Text type="danger" style={{ fontSize: 12 }}>
              {job.error}
            </Typography.Text>
          )}
        </Space>
      ),
    },
    {
      title: 'Trạng thái',
      dataIndex: 'status',
      width: 128,
      render: (status: JobStatus) => (
        <Tag color={STATUS_TAG_COLOR[status]}>{JOB_STATUS_LABEL[status]}</Tag>
      ),
    },
    {
      title: 'Tiến độ',
      dataIndex: 'progress',
      width: 170,
      render: (ratio: number, job) => (
        <Space orientation="vertical" size={2} style={{ width: '100%' }}>
          <Progress
            percent={Math.round(ratio * 100)}
            size="small"
            status={
              job.status === 'failed'
                ? 'exception'
                : job.status === 'completed'
                  ? 'success'
                  : job.status === 'rendering'
                    ? 'active'
                    : 'normal'
            }
          />
          {job.stageLabel && (
            <Typography.Text type="secondary" style={{ fontSize: 11 }}>
              {job.stageLabel}
            </Typography.Text>
          )}
        </Space>
      ),
    },
    {
      title: 'Đầu ra',
      key: 'output',
      width: 165,
      render: (_, job) =>
        job.output ? (
          <Space orientation="vertical" size={0}>
            <Typography.Text style={{ fontSize: 12 }}>
              {formatBytes(job.output.sizeBytes)} ·{' '}
              {formatResolution(job.output.width, job.output.height)}
            </Typography.Text>
            <Typography.Text type="secondary" style={{ fontSize: 11 }}>
              {job.output.mimeType}
            </Typography.Text>
          </Space>
        ) : (
          <Typography.Text type="secondary">—</Typography.Text>
        ),
    },
    {
      title: 'Thao tác',
      key: 'actions',
      width: 180,
      render: (_, job) => (
        <Space size="small">
          {job.status === 'completed' && job.output && (
            <>
              <Tooltip title="Xem trước video thành phẩm">
                <Button size="small" icon={<EyeOutlined />} onClick={() => onPreview(job)} />
              </Tooltip>
              <Button
                size="small"
                type="primary"
                icon={<DownloadOutlined />}
                onClick={() => onDownload(job)}
              >
                Tải về
              </Button>
            </>
          )}
          {(job.status === 'failed' || job.status === 'cancelled') && (
            <Button
              size="small"
              icon={<RedoOutlined />}
              disabled={queueRunning}
              onClick={() => onRetryJob(job.id)}
            >
              Chạy lại
            </Button>
          )}
        </Space>
      ),
    },
  ];

  return (
    <Table<RenderJobContract>
      rowKey="id"
      dataSource={[...jobs]}
      columns={columns}
      pagination={false}
      size="middle"
      scroll={{ x: 760 }}
      locale={{ emptyText: 'Chưa có job nào trong hàng đợi.' }}
    />
  );
}
