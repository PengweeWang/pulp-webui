import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowRightOutlined,
  CheckCircleOutlined,
  CloseCircleOutlined,
  ClusterOutlined,
  CodeOutlined,
  ContainerOutlined,
  DatabaseOutlined,
  DeleteOutlined,
  ExperimentOutlined,
  HddOutlined,
  PythonOutlined,
  ReloadOutlined,
  SafetyCertificateOutlined,
} from '@ant-design/icons';
import {
  Alert,
  Button,
  Card,
  Col,
  Empty,
  Flex,
  Popconfirm,
  Progress,
  Row,
  Space,
  Statistic,
  Table,
  Tag,
  theme,
  Typography,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { apiFetch, formatBytes } from '../api/client';
import { JobCard } from '../components/TaskDrawer';
import { useActionFeedback, usePublicEndpoints } from '../hooks/useWorkspace';
import type { Job, SystemOverview } from '../types/api';

interface DashboardPageProps {
  onNavigate: (tab: string) => void;
  onOpenTaskDrawer: () => void;
}

interface RegistryRow {
  key: string;
  title: string;
  protocol: string;
  count: number;
  unit: string;
  icon: React.ReactNode;
}

export function DashboardPage({ onNavigate, onOpenTaskDrawer }: DashboardPageProps) {
  const qc = useQueryClient();
  const { token } = theme.useToken();
  const { runAction, isBusy } = useActionFeedback();

  const overviewQuery = useQuery({
    queryKey: ['system-overview'],
    queryFn: () => apiFetch<SystemOverview>('/api/v1/system/overview'),
    refetchInterval: 15000,
  });

  const data = overviewQuery.data;
  const storage = data?.storage || {};
  const usedPct =
    storage.total && storage.used ? Math.round((storage.used / storage.total) * 100) : 0;

  async function handleOrphanCleanup() {
    await runAction(
      async () => {
        const job = await apiFetch<Job>('/api/v1/system/orphan-cleanup', {
          method: 'POST',
          body: JSON.stringify({ protection_time: 0 }),
        });
        onOpenTaskDrawer();
        void qc.invalidateQueries({ queryKey: ['system-overview'] });
        return job;
      },
      {
        busyKey: 'orphan-cleanup',
        infoMsg: '已提交存储垃圾清理任务',
        errorPrefix: '提交存储清理失败',
      }
    );
  }

  const registries: RegistryRow[] = [
    {
      key: 'deb',
      title: 'Ubuntu APT',
      protocol: 'Ubuntu / Debian APT 软件包仓库',
      count: data?.counts.deb_repos ?? 0,
      unit: '个仓库',
      icon: <SafetyCertificateOutlined />,
    },
    {
      key: 'pypi',
      title: 'PyPI 仓库',
      protocol: 'Python 包索引与分发 (pip / uv)',
      count: data?.counts.python_repos ?? 0,
      unit: '个仓库',
      icon: <PythonOutlined />,
    },
    {
      key: 'uv',
      title: 'uv Python 镜像',
      protocol: 'uv 托管 Python 解释器镜像',
      count: data?.counts.uv_repos ?? 0,
      unit: '个仓库',
      icon: <CodeOutlined />,
    },
    {
      key: 'conda',
      title: 'Conda 频道',
      protocol: 'Conda / Micromamba 离线频道',
      count: data?.counts.conda_repos ?? 0,
      unit: '个频道',
      icon: <ExperimentOutlined />,
    },
    {
      key: 'docker',
      title: '容器镜像',
      protocol: 'OCI / Docker 容器镜像仓库',
      count: data?.counts.docker_repos ?? 0,
      unit: '个镜像库',
      icon: <ContainerOutlined />,
    },
  ];

  const totalRepos = registries.reduce((sum, r) => sum + r.count, 0);

  const columns: ColumnsType<RegistryRow> = [
    {
      title: '制品类型',
      dataIndex: 'title',
      render: (_: string, r) => (
        <Space size={8}>
          <span style={{ color: token.colorPrimary }}>{r.icon}</span>
          <Typography.Text strong>{r.title}</Typography.Text>
        </Space>
      ),
    },
    {
      title: '用途与协议',
      dataIndex: 'protocol',
      render: (val: string) => <Typography.Text type="secondary">{val}</Typography.Text>,
    },
    {
      title: '仓库数量',
      dataIndex: 'count',
      sorter: (a, b) => a.count - b.count,
      render: (count: number, r) => (
        <span className="tabular-nums">
          {count} {r.unit}
        </span>
      ),
    },
    {
      title: '操作',
      key: 'action',
      align: 'right',
      render: (_: unknown, r) => (
        <Button type="link" size="small" icon={<ArrowRightOutlined />} onClick={() => onNavigate(r.key)}>
          管理
        </Button>
      ),
    },
  ];

  const { publicUrl: resolvedPublicUrl } = usePublicEndpoints(data?.public_url);
  const cleanupBusy = isBusy('orphan-cleanup');

  return (
    <Flex vertical gap={16}>
      <Flex justify="space-between" align="center" wrap="wrap" gap={12}>
        <Space wrap align="center">
          <Typography.Title level={4} style={{ margin: 0 }}>
            工作台概览
          </Typography.Title>
          {data?.public_url && (
            <Typography.Text type="secondary" style={{ fontFamily: 'monospace', fontSize: 12 }}>
              {resolvedPublicUrl}
            </Typography.Text>
          )}
        </Space>

        <Space wrap>
          <Button
            icon={<ReloadOutlined />}
            loading={overviewQuery.isFetching}
            onClick={() => void overviewQuery.refetch()}
          >
            刷新状态
          </Button>
          <Popconfirm
            title="确认执行存储垃圾清理？"
            description="将立即清理已删除仓库或下架软件包不再引用的残留文件与镜像层，释放磁盘空间，操作不可逆。"
            okText="确认清理"
            okButtonProps={{ danger: true, loading: cleanupBusy }}
            cancelText="取消"
            onConfirm={() => void handleOrphanCleanup()}
          >
            <Button danger icon={<DeleteOutlined />} loading={cleanupBusy}>
              存储垃圾清理
            </Button>
          </Popconfirm>
        </Space>
      </Flex>

      {overviewQuery.isError ? (
        <Alert
          type="error"
          showIcon
          title={`获取系统运行状态失败: ${(overviewQuery.error as Error).message}`}
        />
      ) : (
        <>
          <Row gutter={[16, 16]}>
            <Col xs={24} lg={8}>
              <Card
                size="small"
                loading={overviewQuery.isLoading}
                title="服务健康状态"
                extra={
                  data?.database_connected ? (
                    <Tag icon={<CheckCircleOutlined />} color="success">
                      运行正常
                    </Tag>
                  ) : (
                    <Tag icon={<CloseCircleOutlined />} color="error">
                      连接异常
                    </Tag>
                  )
                }
                style={{ height: '100%' }}
              >
                <Row gutter={16}>
                  <Col span={12}>
                    <Statistic
                      title="调度节点"
                      value={data?.online_workers ?? 0}
                      suffix="在线"
                      prefix={<ClusterOutlined />}
                    />
                  </Col>
                  <Col span={12}>
                    <Statistic
                      title="元数据服务"
                      value={data?.database_connected ? '正常' : '异常'}
                      prefix={<DatabaseOutlined />}
                    />
                  </Col>
                </Row>
              </Card>
            </Col>

            <Col xs={24} lg={16}>
              <Card
                size="small"
                loading={overviewQuery.isLoading}
                title={
                  <Space size={6}>
                    <HddOutlined />
                    <span>存储空间使用率 ({usedPct}%)</span>
                  </Space>
                }
                extra={
                  <Typography.Text type="secondary" className="tabular-nums" style={{ fontSize: 12 }}>
                    已用 <strong>{formatBytes(storage.used)}</strong> / 总计{' '}
                    <strong>{formatBytes(storage.total)}</strong> · 剩余{' '}
                    <strong>{formatBytes(storage.free)}</strong>
                  </Typography.Text>
                }
                style={{ height: '100%' }}
              >
                <Progress percent={usedPct} status="active" style={{ marginBottom: 14 }} />
                <Flex justify="space-between" align="center" wrap="wrap" gap={8}>
                  <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                    共托管 <strong className="tabular-nums">{totalRepos}</strong> 个制品仓库，覆盖 5 类离线制品生态
                  </Typography.Text>
                  <Button
                    type="link"
                    size="small"
                    style={{ padding: 0 }}
                    onClick={() => onNavigate('docs/architecture')}
                  >
                    查看底层架构与插件版本 →
                  </Button>
                </Flex>
              </Card>
            </Col>
          </Row>

          <Card size="small" title="制品仓库总览">
            <Table<RegistryRow>
              size="small"
              rowKey="key"
              loading={overviewQuery.isLoading}
              columns={columns}
              dataSource={registries}
              pagination={false}
              scroll={{ x: 'max-content' }}
              onRow={(record) => ({
                onClick: () => onNavigate(record.key),
                style: { cursor: 'pointer' },
              })}
            />
          </Card>
        </>
      )}

      <Card
        size="small"
        title="最近任务"
        extra={
          <Button type="link" size="small" onClick={() => onNavigate('tasks')}>
            查看全部 →
          </Button>
        }
      >
        {!data?.recent_jobs?.length ? (
          <Empty description="暂无任务记录" image={Empty.PRESENTED_IMAGE_SIMPLE} />
        ) : (
          <Row gutter={[12, 12]}>
            {data.recent_jobs.slice(0, 4).map((job) => (
              <Col xs={24} lg={12} key={job.id}>
                <JobCard job={job} />
              </Col>
            ))}
          </Row>
        )}
      </Card>
    </Flex>
  );
}
