import {
  DesktopOutlined,
  ExperimentOutlined,
  FileTextOutlined,
  HistoryOutlined,
  PlayCircleOutlined,
  ReloadOutlined,
  VideoCameraOutlined,
} from '@ant-design/icons';
import {
  App as AntApp,
  Badge,
  Button,
  Layout,
  Popconfirm,
  Space,
  Steps,
  Tag,
  Tooltip,
  Typography,
} from 'antd';
import type { StepsProps } from 'antd';
import type { ReactElement } from 'react';

import { CONTRACT_VERSION } from '../domain/contracts';
import BatchRunnerPage from '../features/video-batch/pages/BatchRunnerPage';
import ExportHistoryPage from '../features/video-batch/pages/ExportHistoryPage';
import ScriptEditorPage from '../features/video-batch/pages/ScriptEditorPage';
import SourceSetupPage from '../features/video-batch/pages/SourceSetupPage';
import {
  batchStudioActions,
  useBatchStudioStore,
  type StudioStep,
} from '../features/video-batch/state/useBatchStudioStore';
import { formatDateTime } from '../shared/utils/formatters';

const { Header, Content, Footer } = Layout;

const STEP_ORDER: readonly StudioStep[] = ['source', 'scripts', 'run', 'history'];

const PAGE_BY_STEP: Record<StudioStep, () => ReactElement> = {
  source: SourceSetupPage,
  scripts: ScriptEditorPage,
  run: BatchRunnerPage,
  history: ExportHistoryPage,
};

export default function StudioShell() {
  const { message } = AntApp.useApp();
  const step = useBatchStudioStore((s) => s.step);
  const validation = useBatchStudioStore((s) => s.validation);
  const queueStatus = useBatchStudioStore((s) => s.queue.status);
  const adapterAvailable = useBatchStudioStore((s) => s.adapterAvailable);
  const draftSavedAt = useBatchStudioStore((s) => s.draftSavedAt);

  const sourceReady = validation.sourceReady && validation.configValid;

  const stepItems: StepsProps['items'] = [
    {
      title: '1. Video nguồn & Cấu hình',
      content: 'Nạp suộc gốc, số lượng, thời lượng',
      icon: <VideoCameraOutlined />,
      status: sourceReady ? 'finish' : step === 'source' ? 'process' : 'wait',
    },
    {
      title: '2. Biên tập kịch bản',
      content: 'Hook · lời thoại · caption từng slot',
      icon: <FileTextOutlined />,
      status: validation.scriptsValid ? 'finish' : step === 'scripts' ? 'process' : 'wait',
    },
    {
      title: '3. Chạy Batch tự động',
      content: 'Hàng đợi sản xuất & tiến độ',
      icon: <PlayCircleOutlined />,
      status:
        queueStatus === 'completed'
          ? 'finish'
          : queueStatus === 'running' || step === 'run'
            ? 'process'
            : 'wait',
    },
    {
      title: '4. Xuất & Lịch sử',
      content: 'Tải video · batch-manifest.json',
      icon: <HistoryOutlined />,
      status: step === 'history' ? 'process' : 'wait',
    },
  ];

  const ActivePage = PAGE_BY_STEP[step];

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
        <Steps
          current={STEP_ORDER.indexOf(step)}
          items={stepItems}
          onChange={(index) => {
            const nextStep = STEP_ORDER[index];
            if (nextStep) batchStudioActions.goTo(nextStep);
          }}
          style={{ marginBottom: 24 }}
        />
        <ActivePage />
      </Content>

      <Footer style={{ textAlign: 'center' }}>
        <Typography.Text type="secondary">
          Chạy 100% cục bộ trên trình duyệt · Zero Backend ·{' '}
          {draftSavedAt
            ? `Đã lưu nháp lúc ${formatDateTime(draftSavedAt)}`
            : 'Tự động lưu nháp vào localStorage'}
        </Typography.Text>
      </Footer>
    </Layout>
  );
}
