import { FormatPainterOutlined } from '@ant-design/icons';
import {
  Alert,
  Button,
  Col,
  Divider,
  Form,
  Input,
  InputNumber,
  Row,
  Select,
  Slider,
  Space,
  Tooltip,
  Typography,
} from 'antd';
import type { CSSProperties } from 'react';

import {
  LIMITS,
  OVERLAY_BACKDROP_STYLES,
  OVERLAY_POSITIONS,
  type OverlayBackdropStyle,
  type OverlayPosition,
  type OverlayStyle,
  type ValidationIssue,
  type VideoScriptItem,
} from '../../../domain/contracts';
import type { VideoScriptPatch } from '../state/useBatchStudioStore';

export interface ScriptSlotFormProps {
  slot: VideoScriptItem;
  issues: readonly ValidationIssue[];
  clipDurationSec: number;
  sourceDurationSec: number | null;
  disabled?: boolean;
  onChange: (patch: VideoScriptPatch) => void;
  onApplyOverlayToAll: (overlay: OverlayStyle) => void;
}

const POSITION_LABEL: Record<OverlayPosition, string> = {
  top: 'Phía trên (Top)',
  center: 'Giữa khung (Center)',
  bottom: 'Phía dưới (Bottom)',
};

const BACKDROP_STYLE_LABEL: Record<OverlayBackdropStyle, string> = {
  'solid-pill': 'Khung bo tròn (solid-pill)',
  'outline-shadow': 'Viền chữ & đổ bóng (outline-shadow)',
  'subtitle-bar': 'Thanh phụ đề toàn ngang (subtitle-bar)',
};

function previewStyleForOverlay(overlay: OverlayStyle): CSSProperties {
  const base: CSSProperties = {
    color: overlay.textColor,
    fontWeight: 700,
    fontSize: Math.round(14 * Math.min(1.4, Math.max(0.75, overlay.fontScale))),
    lineHeight: 1.3,
    textAlign: 'center',
  };

  if (overlay.backdropStyle === 'solid-pill') {
    return {
      ...base,
      display: 'inline-block',
      padding: '4px 12px',
      borderRadius: 10,
      backgroundColor: `rgba(0, 0, 0, ${overlay.backgroundOpacity})`,
    };
  }
  if (overlay.backdropStyle === 'subtitle-bar') {
    return {
      ...base,
      display: 'block',
      width: '100%',
      padding: '6px 12px',
      backgroundColor: `rgba(0, 0, 0, ${Math.min(1, overlay.backgroundOpacity + 0.1)})`,
    };
  }
  return {
    ...base,
    display: 'inline-block',
    padding: '4px 8px',
    textShadow:
      '-1px -1px 0 rgba(0,0,0,0.92), 1px -1px 0 rgba(0,0,0,0.92), -1px 1px 0 rgba(0,0,0,0.92), 1px 1px 0 rgba(0,0,0,0.92), 0 2px 6px rgba(0,0,0,0.9)',
  };
}

export default function ScriptSlotForm({
  slot,
  issues,
  clipDurationSec,
  sourceDurationSec,
  disabled = false,
  onChange,
  onApplyOverlayToAll,
}: ScriptSlotFormProps) {
  const errors = issues.filter((i) => i.severity === 'error');
  const warnings = issues.filter((i) => i.severity === 'warning');
  const maxStartOffset =
    sourceDurationSec !== null
      ? Math.max(0, Number((sourceDurationSec - clipDurationSec).toFixed(1)))
      : undefined;

  return (
    <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
      {errors.length > 0 && (
        <Alert
          type="error"
          showIcon
          title={`Slot #${slot.slotIndex + 1} còn ${errors.length} lỗi DATA-CONTRACT`}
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
          title="Gợi ý tối ưu kịch bản"
          description={
            <ul style={{ margin: 0, paddingLeft: 18 }}>
              {warnings.map((issue, idx) => (
                <li key={`${issue.path}-${idx}`}>{issue.message}</li>
              ))}
            </ul>
          }
        />
      )}

      <Form layout="vertical" component={false}>
        <Row gutter={16}>
          <Col xs={24} md={14}>
            <Form.Item label="Tiêu đề video (bắt buộc)" required style={{ marginBottom: 12 }}>
              <Input
                value={slot.title}
                maxLength={LIMITS.maxTitleLength}
                showCount
                disabled={disabled}
                placeholder="Ví dụ: Mẹo tiết kiệm 30 phút buổi sáng"
                onChange={(e) => onChange({ title: e.target.value })}
              />
            </Form.Item>
          </Col>

          <Col xs={24} md={10}>
            <Form.Item
              label={
                <Tooltip title="Để trống để hệ thống tự động chọn điểm cắt theo chiến lược batch">
                  <span>Điểm bắt đầu thủ công (giây)</span>
                </Tooltip>
              }
              style={{ marginBottom: 12 }}
            >
              <InputNumber
                value={slot.startOffsetSec}
                min={0}
                max={maxStartOffset}
                step={0.5}
                disabled={disabled}
                placeholder="Tự động theo chiến lược"
                style={{ width: '100%' }}
                onChange={(val) =>
                  onChange({ startOffsetSec: typeof val === 'number' ? val : null })
                }
              />
            </Form.Item>
          </Col>
        </Row>

        <Form.Item label="Hook mở đầu (hiển thị 3 giây đầu)" style={{ marginBottom: 12 }}>
          <Input
            value={slot.hook}
            maxLength={LIMITS.maxHookLength}
            showCount
            disabled={disabled}
            placeholder="Câu mở đầu thu hút sự chú ý ngay lập tức"
            onChange={(e) => onChange({ hook: e.target.value })}
          />
        </Form.Item>

        <Form.Item
          label="Lời thoại / Phụ đề chính (chia nhịp tự động theo câu)"
          style={{ marginBottom: 12 }}
        >
          <Input.TextArea
            value={slot.body}
            maxLength={LIMITS.maxBodyLength}
            showCount
            rows={3}
            disabled={disabled}
            placeholder="Mỗi câu cách nhau bằng dấu chấm hoặc xuống dòng để hiển thị phụ đề đúng nhịp."
            onChange={(e) => onChange({ body: e.target.value })}
          />
        </Form.Item>

        <Form.Item label="Caption / CTA cố định xuyên suốt clip" style={{ marginBottom: 8 }}>
          <Input
            value={slot.caption}
            maxLength={LIMITS.maxCaptionLength}
            showCount
            disabled={disabled}
            placeholder="Ví dụ: Follow để xem phần 2 · Bình luận OK để nhận checklist"
            onChange={(e) => onChange({ caption: e.target.value })}
          />
        </Form.Item>

        <Divider titlePlacement="start" style={{ marginBlock: 12 }}>
          <Space>
            <Typography.Text type="secondary">Kiểu hiển thị lớp chữ Overlay</Typography.Text>
            <Button
              size="small"
              type="link"
              icon={<FormatPainterOutlined />}
              disabled={disabled}
              onClick={() => onApplyOverlayToAll(slot.overlay)}
            >
              Áp dụng cho tất cả slot
            </Button>
          </Space>
        </Divider>

        <Row gutter={16} align="middle">
          <Col xs={24} sm={12} md={6}>
            <Form.Item label="Vị trí chữ chính" style={{ marginBottom: 8 }}>
              <Select
                value={slot.overlay.position}
                disabled={disabled}
                options={OVERLAY_POSITIONS.map((pos) => ({
                  value: pos,
                  label: POSITION_LABEL[pos],
                }))}
                onChange={(position) => onChange({ overlay: { position } })}
              />
            </Form.Item>
          </Col>

          <Col xs={24} sm={12} md={7}>
            <Form.Item label="Kiểu nền chữ" style={{ marginBottom: 8 }}>
              <Select<OverlayBackdropStyle>
                value={slot.overlay.backdropStyle}
                disabled={disabled}
                options={OVERLAY_BACKDROP_STYLES.map((style) => ({
                  value: style,
                  label: BACKDROP_STYLE_LABEL[style],
                }))}
                onChange={(backdropStyle) => onChange({ overlay: { backdropStyle } })}
              />
            </Form.Item>
          </Col>

          <Col xs={12} sm={8} md={4}>
            <Form.Item label="Màu chữ (Hex)" style={{ marginBottom: 8 }}>
              <Input
                value={slot.overlay.textColor}
                disabled={disabled}
                placeholder="#ffffff"
                prefix={
                  <span
                    style={{
                      width: 14,
                      height: 14,
                      borderRadius: 3,
                      border: '1px solid #d9d9d9',
                      backgroundColor: slot.overlay.textColor,
                      display: 'inline-block',
                    }}
                  />
                }
                onChange={(e) => onChange({ overlay: { textColor: e.target.value } })}
              />
            </Form.Item>
          </Col>

          <Col xs={12} sm={8} md={3}>
            <Form.Item
              label={`Cỡ (${slot.overlay.fontScale.toFixed(1)}×)`}
              style={{ marginBottom: 8 }}
            >
              <Slider
                min={LIMITS.minFontScale}
                max={LIMITS.maxFontScale}
                step={0.1}
                disabled={disabled}
                value={slot.overlay.fontScale}
                onChange={(fontScale) => onChange({ overlay: { fontScale } })}
              />
            </Form.Item>
          </Col>

          <Col xs={24} sm={8} md={4}>
            <Form.Item
              label={`Nền (${Math.round(slot.overlay.backgroundOpacity * 100)}%)`}
              style={{ marginBottom: 8 }}
            >
              <Slider
                min={0}
                max={1}
                step={0.05}
                disabled={disabled || slot.overlay.backdropStyle === 'outline-shadow'}
                value={slot.overlay.backgroundOpacity}
                onChange={(backgroundOpacity) => onChange({ overlay: { backgroundOpacity } })}
              />
            </Form.Item>
          </Col>
        </Row>

        <div
          style={{
            marginTop: 4,
            padding: '10px 0',
            borderRadius: 8,
            background: 'linear-gradient(135deg, #2d3748 0%, #5b47e0 100%)',
            textAlign: 'center',
          }}
        >
          <span style={previewStyleForOverlay(slot.overlay)}>
            {slot.hook || slot.title || 'Xem trước kiểu nền chữ overlay'}
          </span>
        </div>
      </Form>
    </Space>
  );
}
