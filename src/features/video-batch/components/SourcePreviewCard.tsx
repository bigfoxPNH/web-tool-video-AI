import { BorderOuterOutlined, DeleteOutlined, VideoCameraOutlined } from '@ant-design/icons';
import {
  Alert,
  Button,
  Card,
  Descriptions,
  Empty,
  Progress,
  Space,
  Switch,
  Tag,
  Tooltip,
  Typography,
} from 'antd';
import type { DescriptionsProps } from 'antd';
import type { CSSProperties } from 'react';

import { SAFE_ZONE_9_16, type ValidationIssue } from '../../../domain/contracts';
import {
  formatBytes,
  formatDuration,
  formatPercent,
  formatResolution,
} from '../../../shared/utils/formatters';
import type { SourceState } from '../state/useBatchStudioStore';

const ZONE_LABEL_STYLE: CSSProperties = {
  fontSize: 10,
  fontWeight: 700,
  color: '#fff',
  background: 'rgba(0, 0, 0, 0.55)',
  padding: '1px 5px',
  borderRadius: 4,
  whiteSpace: 'nowrap',
};

/**
 * Preview-only Safe-Zone 9:16 guide overlay for TikTok / Shopee Video:
 * - Top forbidden zone: 15%
 * - Bottom forbidden zone: 25%
 * - Right forbidden zone: 15%
 */
export function SafeZone916Overlay() {
  const { topPct, bottomPct, rightPct } = SAFE_ZONE_9_16;

  return (
    <div
      aria-label="Lưới Safe-Zone 9:16"
      style={{
        position: 'absolute',
        inset: 0,
        pointerEvents: 'none',
        zIndex: 2,
        overflow: 'hidden',
        borderRadius: 8,
      }}
    >
      {/* Vùng cấm 15% trên cùng */}
      <div
        style={{
          position: 'absolute',
          top: 0,
          left: 0,
          right: 0,
          height: `${topPct}%`,
          background: 'rgba(255, 77, 79, 0.28)',
          borderBottom: '1px dashed rgba(255, 77, 79, 0.95)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <span style={ZONE_LABEL_STYLE}>Vùng cấm {topPct}% trên</span>
      </div>

      {/* Vùng cấm 25% dưới đáy */}
      <div
        style={{
          position: 'absolute',
          bottom: 0,
          left: 0,
          right: 0,
          height: `${bottomPct}%`,
          background: 'rgba(255, 77, 79, 0.28)',
          borderTop: '1px dashed rgba(255, 77, 79, 0.95)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <span style={ZONE_LABEL_STYLE}>Vùng cấm {bottomPct}% đáy (Caption / Giỏ hàng)</span>
      </div>

      {/* Vùng cấm 15% mép phải */}
      <div
        style={{
          position: 'absolute',
          top: `${topPct}%`,
          bottom: `${bottomPct}%`,
          right: 0,
          width: `${rightPct}%`,
          background: 'rgba(250, 140, 22, 0.28)',
          borderLeft: '1px dashed rgba(250, 173, 20, 0.95)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <span
          style={{
            ...ZONE_LABEL_STYLE,
            writingMode: 'vertical-rl',
            textOrientation: 'mixed',
          }}
        >
          {rightPct}% phải
        </span>
      </div>

      {/* Khung vùng an toàn */}
      <div
        style={{
          position: 'absolute',
          top: `${topPct}%`,
          bottom: `${bottomPct}%`,
          left: 0,
          right: `${rightPct}%`,
          border: '1.5px dashed rgba(82, 196, 26, 0.95)',
          display: 'flex',
          alignItems: 'flex-start',
          justifyContent: 'flex-start',
          padding: 6,
        }}
      >
        <span
          style={{
            ...ZONE_LABEL_STYLE,
            background: 'rgba(56, 158, 13, 0.8)',
          }}
        >
          Vùng an toàn 9:16
        </span>
      </div>
    </div>
  );
}

export interface SourcePreviewCardProps {
  source: SourceState;
  issues: readonly ValidationIssue[];
  showSafeZone: boolean;
  disabled?: boolean;
  onToggleSafeZone: (enabled: boolean) => void;
  onClear: () => void;
}

export default function SourcePreviewCard({
  source,
  issues,
  showSafeZone,
  disabled = false,
  onToggleSafeZone,
  onClear,
}: SourcePreviewCardProps) {
  const errors = issues.filter((i) => i.severity === 'error');
  const warnings = issues.filter((i) => i.severity === 'warning');

  const metaItems: DescriptionsProps['items'] = source.asset
    ? [
        { key: 'name', label: 'Tên file', children: source.asset.fileName, span: 2 },
        {
          key: 'duration',
          label: 'Thời lượng',
          children: formatDuration(source.asset.durationSec),
        },
        {
          key: 'resolution',
          label: 'Độ phân giải',
          children: formatResolution(source.asset.width, source.asset.height),
        },
        { key: 'size', label: 'Dung lượng', children: formatBytes(source.asset.sizeBytes) },
        { key: 'mime', label: 'Định dạng', children: <Tag>{source.asset.mimeType}</Tag> },
      ]
    : [];

  return (
    <Card
      title={
        <Space wrap>
          <VideoCameraOutlined />
          <span>Xem trước video suộc gốc</span>
          {source.status === 'ready' && <Tag color="success">Đạt DATA-CONTRACT</Tag>}
          {source.status === 'error' && <Tag color="error">Không hợp lệ</Tag>}
        </Space>
      }
      extra={
        <Space size="small">
          <Tooltip title="Hiển thị vùng cấm TikTok/Shopee (15% trên, 25% đáy, 15% mép phải) chỉ trên khung xem trước">
            <Space size={4}>
              <BorderOuterOutlined />
              <Typography.Text style={{ fontSize: 12 }}>Safe-Zone 9:16</Typography.Text>
              <Switch size="small" checked={showSafeZone} onChange={onToggleSafeZone} />
            </Space>
          </Tooltip>
          {source.asset && (
            <Button
              size="small"
              danger
              icon={<DeleteOutlined />}
              disabled={disabled}
              onClick={onClear}
            >
              Gỡ video
            </Button>
          )}
        </Space>
      }
    >
      <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
        {source.pendingReselect && source.status === 'empty' && (
          <Alert
            type="info"
            showIcon
            title={`Phiên trước dùng "${source.pendingReselect.fileName}" (${formatDuration(source.pendingReselect.durationSec)})`}
            description="Trình duyệt không lưu file video gốc qua lần tải lại trang. Hãy chọn lại file đó hoặc dùng dữ liệu mẫu để tiếp tục."
          />
        )}

        {source.status === 'generating' && (
          <Space orientation="vertical" style={{ width: '100%' }}>
            <Typography.Text>
              Đang sinh video suộc mẫu ngay trên trình duyệt ({formatPercent(source.progress)})…
            </Typography.Text>
            <Progress percent={Math.round(source.progress * 100)} status="active" />
          </Space>
        )}

        {source.status === 'inspecting' && (
          <Alert
            type="info"
            showIcon
            title="Đang đọc metadata video nguồn bằng thẻ <video> cục bộ…"
          />
        )}

        {source.error && <Alert type="error" showIcon title={source.error} />}

        {source.previewUrl ? (
          <div
            style={{
              display: 'flex',
              justifyContent: 'center',
              background: '#111',
              borderRadius: 8,
              padding: showSafeZone ? 8 : 0,
            }}
          >
            <div
              style={{
                position: 'relative',
                width: showSafeZone ? 225 : '100%',
                aspectRatio: showSafeZone ? '9 / 16' : undefined,
                maxHeight: showSafeZone ? 400 : 280,
                background: '#000',
                borderRadius: 8,
                overflow: 'hidden',
              }}
            >
              <video
                src={source.previewUrl}
                poster={source.thumbnailUrl ?? undefined}
                controls
                playsInline
                style={{
                  width: '100%',
                  height: '100%',
                  maxHeight: showSafeZone ? 400 : 280,
                  objectFit: showSafeZone ? 'cover' : 'contain',
                  display: 'block',
                }}
              />
              {showSafeZone && <SafeZone916Overlay />}
            </div>
          </div>
        ) : source.status === 'empty' ? (
          <Empty description="Chưa nạp video suộc gốc" />
        ) : null}

        {source.asset && <Descriptions size="small" column={2} bordered items={metaItems} />}

        {errors.length > 0 && source.asset && (
          <Alert
            type="error"
            showIcon
            title="Vi phạm SourceAssetContract"
            description={
              <ul style={{ margin: 0, paddingLeft: 18 }}>
                {errors.map((issue, idx) => (
                  <li key={`${issue.path}-${idx}`}>{issue.message}</li>
                ))}
              </ul>
            }
          />
        )}

        {warnings.length > 0 && (
          <Alert
            type="warning"
            showIcon
            title="Cảnh báo video nguồn"
            description={
              <ul style={{ margin: 0, paddingLeft: 18 }}>
                {warnings.map((issue, idx) => (
                  <li key={`${issue.path}-${idx}`}>{issue.message}</li>
                ))}
              </ul>
            }
          />
        )}
      </Space>
    </Card>
  );
}
