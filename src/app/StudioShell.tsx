import {
  DesktopOutlined,
  ExperimentOutlined,
  HistoryOutlined,
  ReloadOutlined,
  SettingOutlined,
} from '@ant-design/icons';
import {
  App as AntApp,
  Badge,
  Button,
  Drawer,
  Layout,
  Popconfirm,
  Space,
  Tag,
  Tabs,
  Tooltip,
  Typography,
} from 'antd';
import { useState } from 'react';

import { CONTRACT_VERSION } from '../domain/contracts';
import BatchRunnerPage from '../features/video-batch/pages/BatchRunnerPage';
import ExportHistoryPage from '../features/video-batch/pages/ExportHistoryPage';
import ScriptEditorPage from '../features/video-batch/pages/ScriptEditorPage';
import UnifiedStudioPage from '../features/video-batch/pages/UnifiedStudioPage';
import {
  batchStudioActions,
  useBatchStudioStore,
} from '../features/video-batch/state/useBatchStudioStore';
import { formatDateTime } from '../shared/utils/formatters';

const { Header, Content, Footer } = Layout;

export default function StudioShell() {
  const { message } = AntApp.useApp();
  const queueStatus = useBatchStudioStore((s) => s.queue.status);
  const adapterAvailable = useBatchStudioStore((s) => s.adapterAvailable);
  const draftSavedAt = useBatchStudioStore((s) => s.draftSavedAt);
  const [drawer, setDrawer] = useState<'history' | 'settings' | null>(null);

  return (
    <Layout style={{ minHeight: '100vh' }}>
      <Header
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 16,
          background: 'linear-gradient(90deg, #241a6b 0%, #5b47e0 100%)',
          paddingInline: 24,
        }}
      >
        <Space size="middle">
          <ExperimentOutlined style={{ color: '#fff', fontSize: 22 }} />
          <Typography.Title level={4} style={{ color: '#fff', margin: 0 }}>
            AI Video Batch Studio
          </Typography.Title>
          <Tag color="gold">DATA-CONTRACT v{CONTRACT_VERSION}</Tag>
        </Space>

        <Space size="middle">
          <Tooltip title="Giai đoạn 1: xử lý & render 100% cục bộ trên trình duyệt, không upload lên máy chủ">
            <Badge
              status={
                adapterAvailable === null ? 'processing' : adapterAvailable ? 'success' : 'error'
              }
              text={
                <span style={{ color: '#fff' }}>
                  <DesktopOutlined /> Trình duyệt cục bộ
                </span>
              }
            />
          </Tooltip>
          <Button
            ghost
            icon={<HistoryOutlined />}
            onClick={() => {
              setDrawer('history');
              void batchStudioActions.refreshHistory();
            }}
          >
            Lịch sử xuất
          </Button>
          <Button
            ghost
            icon={<SettingOutlined />}
            onClick={() => setDrawer('settings')}
          >
            Cài đặt AI/TTS
          </Button>

          <Popconfirm
            title="Tạo phiên làm việc mới?"
            description="Xoá bản nháp hiện tại, video nguồn và hàng đợi đang nạp (lịch sử đã xuất vẫn giữ nguyên)."
            okText="Làm mới"
            cancelText="Huỷ"
            onConfirm={() => {
              batchStudioActions.resetSession();
              void message.success('Đã tạo phiên làm việc mới.');
            }}
          >
            <Button ghost icon={<ReloadOutlined />} disabled={queueStatus === 'running'}>
              Phiên mới
            </Button>
          </Popconfirm>
        </Space>
      </Header>

      <Content
        style={{
          padding: '24px clamp(12px, 3vw, 40px)',
          maxWidth: 1320,
          width: '100%',
          margin: '0 auto',
        }}
      >
        <UnifiedStudioPage />
      </Content>

      <Footer style={{ textAlign: 'center' }}>
        <Typography.Text type="secondary">
          Chạy 100% cục bộ trên trình duyệt · Zero Backend ·{' '}
          {draftSavedAt
            ? `Đã lưu nháp lúc ${formatDateTime(draftSavedAt)}`
            : 'Tự động lưu nháp vào localStorage'}
        </Typography.Text>
      </Footer>
      <Drawer
        title={drawer === 'history' ? 'Lịch sử xuất' : 'Cài đặt AI / TTS nâng cao'}
        open={drawer !== null}
        width={drawer === 'settings' ? 'min(1200px, 96vw)' : 'min(1000px, 96vw)'}
        onClose={() => setDrawer(null)}
        destroyOnHidden
      >
        {drawer === 'history' ? (
          <ExportHistoryPage />
        ) : drawer === 'settings' ? (
          <Tabs
            items={[
              { key: 'ai', label: 'AI / BYOK & kịch bản', children: <ScriptEditorPage /> },
              { key: 'tts', label: 'TTS & tiến độ nâng cao', children: <BatchRunnerPage /> },
            ]}
          />
        ) : null}
      </Drawer>
    </Layout>
  );
}
