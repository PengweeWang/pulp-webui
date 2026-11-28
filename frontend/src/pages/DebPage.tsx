import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  CheckCircleOutlined,
  CloseCircleOutlined,
  CloudUploadOutlined,
  DeleteOutlined,
  HistoryOutlined,
  ReloadOutlined,
  RollbackOutlined,
  SafetyCertificateOutlined,
  SettingOutlined,
} from '@ant-design/icons';
import {
  Alert,
  Button,
  Card,
  Col,
  Descriptions,
  Empty,
  Flex,
  Input,
  Modal,
  Popconfirm,
  Row,
  Select,
  Space,
  Table,
  Tabs,
  Tag,
  Typography,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { apiFetch, cleanupTempSources, formatBytes, formatTime } from '../api/client';
import { useBreadcrumbContext } from '../components/Breadcrumbs';
import { ClientSetupPanel } from '../components/ClientSetupPanel';
import { CreateRepoModal } from '../components/CreateRepoModal';
import { FileSourcePicker } from '../components/FileSourcePicker';
import { RepoWorkspaceHeader } from '../components/RepoWorkspaceHeader';
import {
  useActionFeedback,
  useDebouncedValue,
  useInvalidateOnJob,
  usePublicEndpoints,
  useRepoSelection,
} from '../hooks/useWorkspace';
import type {
  DebInspectItem,
  DebPackage,
  DebRepo,
  DebVersion,
  Job,
  SourceRef,
  SystemOverview,
} from '../types/api';

const PAGE_SIZE = 50;

function inferCodenameFromRepo(repoName: string): string {
  const lower = repoName.toLowerCase();
  if (lower.includes('24') || lower.includes('noble')) return 'noble';
  if (lower.includes('22') || lower.includes('jammy')) return 'jammy';
  if (lower.includes('20') || lower.includes('focal')) return 'focal';
  if (lower.includes('bookworm') || lower.includes('12')) return 'bookworm';
  if (lower.includes('bullseye') || lower.includes('11')) return 'bullseye';
  return 'noble';
}

function summarizeVersionCounts(summary?: Record<string, Record<string, { count?: number }>>) {
  if (!summary) return { added: 0, removed: 0, present: 0 };
  const sumSection = (sec?: Record<string, { count?: number }>) =>
    Object.values(sec || {}).reduce((acc, item) => acc + (item?.count || 0), 0);
  return {
    added: sumSection(summary.added),
    removed: sumSection(summary.removed),
    present: sumSection(summary.present),
  };
}

export function DebPage({
  activeJobs,
  onOpenTaskDrawer,
}: {
  activeJobs: Job[];
  onOpenTaskDrawer: () => void;
}) {
  const qc = useQueryClient();
  const { runAction, isBusy, modal } = useActionFeedback();

  const [subTab, setSubTab] = useState<'packages' | 'versions' | 'setup'>('packages');
  const [searchPkg, setSearchPkg] = useState('');
  const debouncedSearchPkg = useDebouncedValue(searchPkg, 300);
  const [searchArch, setSearchArch] = useState('');
  const [offset, setOffset] = useState(0);

  const [setupCodename, setSetupCodename] = useState('noble');
  const [setupComponent, setSetupComponent] = useState('main');

  const [initOpen, setInitOpen] = useState(false);

  const [importOpen, setImportOpen] = useState(false);
  const [importCodename, setImportCodename] = useState('noble');
  const [importComponent, setImportComponent] = useState('main');
  const [autoImport, setAutoImport] = useState(true);
  const [inspectNotice, setInspectNotice] = useState<string | null>(null);
  const [inspected, setInspected] = useState<DebInspectItem[]>([]);

  const [selectedHrefs, setSelectedHrefs] = useState<string[]>([]);

  const overviewQuery = useQuery({
    queryKey: ['system-overview'],
    queryFn: () => apiFetch<SystemOverview>('/api/v1/system/overview'),
  });
  const reposQuery = useQuery({
    queryKey: ['deb-repos'],
    queryFn: () => apiFetch<DebRepo[]>('/api/v1/deb/repositories'),
  });

  const repos = reposQuery.data || [];
  const [selectedRepo, setSelectedRepo] = useRepoSelection(repos);

  useEffect(() => {
    if (selectedRepo) {
      const inferred = inferCodenameFromRepo(selectedRepo);
      setSetupCodename(inferred);
      setImportCodename(inferred);
    }
  }, [selectedRepo]);

  const currentRepo = repos.find((r) => r.name === selectedRepo);
  useBreadcrumbContext(selectedRepo || null);

  const packagesQuery = useQuery({
    queryKey: ['deb-packages', selectedRepo, debouncedSearchPkg, searchArch, offset],
    queryFn: () =>
      apiFetch<{ count: number; results: DebPackage[] }>(
        `/api/v1/deb/repositories/${encodeURIComponent(selectedRepo)}/packages?package=${encodeURIComponent(debouncedSearchPkg)}&architecture=${encodeURIComponent(searchArch)}&limit=${PAGE_SIZE}&offset=${offset}`
      ),
    enabled: Boolean(selectedRepo),
  });

  const versionsQuery = useQuery({
    queryKey: ['deb-versions', selectedRepo],
    queryFn: () =>
      apiFetch<DebVersion[]>(
        `/api/v1/deb/repositories/${encodeURIComponent(selectedRepo)}/versions`
      ),
    enabled: Boolean(selectedRepo) && subTab === 'versions',
  });

  useInvalidateOnJob(activeJobs, 'deb', [
    ['deb-packages', selectedRepo],
    ['deb-repos'],
    ['deb-versions', selectedRepo],
  ]);

  function clearInspected() {
    if (inspected.length > 0) {
      void cleanupTempSources(inspected.map((i) => ({ source: i.source, path: i.path })));
    }
    setInspected([]);
    setInspectNotice(null);
  }

  function closeImportModal() {
    clearInspected();
    setImportOpen(false);
  }

  async function handleInitRepo(values: { name: string; base_path: string; description?: string }) {
    await runAction(
      async () => {
        await apiFetch('/api/v1/deb/repositories/init', {
          method: 'POST',
          body: JSON.stringify({
            name: values.name,
            base_path: values.base_path || values.name,
            description: values.description || '',
          }),
        });
        await qc.invalidateQueries({ queryKey: ['deb-repos'] });
        await qc.invalidateQueries({ queryKey: ['system-overview'] });
        setSelectedRepo(values.name);
        setInitOpen(false);
      },
      {
        busyKey: 'init-repo',
        successMsg: `已创建 APT 仓库 ${values.name}`,
        errorPrefix: '创建 APT 仓库失败',
      }
    );
  }

  async function submitDebImport(itemsToImport: DebInspectItem[], autoTriggered = false) {
    if (!selectedRepo || !itemsToImport.length) return;
    await runAction(
      async () => {
        const job = await apiFetch<Job>(
          `/api/v1/deb/repositories/${encodeURIComponent(selectedRepo)}/import`,
          {
            method: 'POST',
            body: JSON.stringify({
              sources: itemsToImport.map((i) => ({ source: i.source, path: i.path })),
              distribution: importCodename.trim() || 'noble',
              component: importComponent.trim() || 'main',
              extract_zip: false,
            }),
          }
        );
        const skippedTemp = inspected
          .filter((orig) => !itemsToImport.some((used) => used.source === orig.source && used.path === orig.path))
          .map((orig) => ({ source: orig.source, path: orig.path }));
        if (skippedTemp.length > 0) {
          void cleanupTempSources(skippedTemp);
        }
        setImportOpen(false);
        setInspected([]);
        setInspectNotice(null);
        onOpenTaskDrawer();
        return job;
      },
      {
        busyKey: 'import',
        successMsg: autoTriggered
          ? (job) => `校验通过，已自动提交 ${itemsToImport.length} 个 .deb 入库 (${job.id})`
          : undefined,
        infoMsg: autoTriggered
          ? undefined
          : (job) => `已提交 .deb 批量入库任务 (${job.id})`,
        errorPrefix: '提交入库任务失败',
      }
    );
  }

  async function handleInspectSources(
    sources: SourceRef[],
    meta?: { extractZip: boolean }
  ) {
    setInspectNotice(null);
    const res = await runAction(
      () =>
        apiFetch<{ items: DebInspectItem[] }>('/api/v1/deb/inspect', {
          method: 'POST',
          body: JSON.stringify({ sources, extract_zip: meta?.extractZip ?? true }),
        }),
      {
        busyKey: 'inspect',
        errorPrefix: '解析 .deb 元数据失败',
      }
    );
    if (!res) return;

    if (res.items.length === 0) {
      setInspectNotice('未识别到有效的 .deb 软件包，请检查所选文件或 .zip 压缩包内容');
      setInspected([]);
      return;
    }

    const validItems = res.items.filter((i) => i.valid);
    const allValid = validItems.length === res.items.length;

    if (autoImport && allValid && importCodename.trim()) {
      await submitDebImport(validItems, true);
      return;
    }

    if (inspected.length > 0) {
      void cleanupTempSources(inspected.map((i) => ({ source: i.source, path: i.path })));
    }
    setInspected(res.items);
    if (autoImport && !allValid) {
      setInspectNotice(
        `共解析 ${res.items.length} 个文件，其中 ${res.items.length - validItems.length} 个异常，已暂停自动导入，请核对后手动提交`
      );
    } else if (autoImport && !importCodename.trim()) {
      setInspectNotice('请先填写 Ubuntu 系统代号 (distribution) 后点击入库');
    }
  }

  async function handleImport() {
    const validItems = inspected.filter((i) => i.valid);
    await submitDebImport(validItems, false);
  }

  async function handleManualPublish() {
    if (!selectedRepo) return;
    await runAction(
      async () => {
        const job = await apiFetch<Job>(
          `/api/v1/deb/repositories/${encodeURIComponent(selectedRepo)}/publish`,
          { method: 'POST' }
        );
        onOpenTaskDrawer();
        return job;
      },
      {
        busyKey: 'publish',
        infoMsg: (job) => `已触发 Publication 刷新 (${job.id})`,
        errorPrefix: '触发发布失败',
      }
    );
  }

  async function handleRemoveSelected() {
    if (!selectedRepo || !selectedHrefs.length) return;
    await runAction(
      async () => {
        await apiFetch(`/api/v1/deb/repositories/${encodeURIComponent(selectedRepo)}/remove`, {
          method: 'POST',
          body: JSON.stringify({ content_hrefs: selectedHrefs, republish: true }),
        });
        setSelectedHrefs([]);
        void qc.invalidateQueries({ queryKey: ['deb-packages', selectedRepo] });
        void qc.invalidateQueries({ queryKey: ['deb-versions', selectedRepo] });
      },
      {
        busyKey: 'remove-pkgs',
        successMsg: '已移除选中包并重新发布索引',
        errorPrefix: '移除包失败',
      }
    );
  }

  async function handleDeleteVersion(verNum: number) {
    if (!selectedRepo) return;
    await runAction(
      async () => {
        await apiFetch(
          `/api/v1/deb/repositories/${encodeURIComponent(selectedRepo)}/versions/${verNum}?republish=true`,
          { method: 'DELETE' }
        );
        void qc.invalidateQueries({ queryKey: ['deb-versions', selectedRepo] });
        void qc.invalidateQueries({ queryKey: ['deb-packages', selectedRepo] });
      },
      {
        busyKey: `rollback-${verNum}`,
        successMsg: `已回滚删除版本 #${verNum} 并重建索引`,
        errorPrefix: `回滚版本 #${verNum} 失败`,
      }
    );
  }

  function confirmDeleteRepo() {
    if (!selectedRepo) return;
    const target = selectedRepo;
    modal.confirm({
      title: `确认删除 APT 仓库 ${target}？`,
      content: '将解绑 APT Distribution 并删除 Pulp 仓库元数据，底层未引用文件需后续在概览页孤儿清理释放。',
      okText: '确认删除',
      okButtonProps: { danger: true },
      cancelText: '取消',
      onOk: () =>
        runAction(
          async () => {
            await apiFetch(`/api/v1/deb/repositories/${encodeURIComponent(target)}`, {
              method: 'DELETE',
            });
            setSelectedRepo('');
            void qc.invalidateQueries({ queryKey: ['deb-repos'] });
            void qc.invalidateQueries({ queryKey: ['system-overview'] });
          },
          {
            busyKey: 'delete-repo',
            successMsg: `已删除仓库 ${target}`,
            errorPrefix: `删除仓库 ${target} 失败`,
          }
        ),
    });
  }

  const { publicUrl } = usePublicEndpoints(overviewQuery.data?.public_url);
  const basePath = currentRepo?.base_path || selectedRepo || 'ubuntu-2404';
  const repoContentUrl = `${publicUrl}/pulp/content/${basePath}`;

  const pkgColumns: ColumnsType<DebPackage> = [
    {
      title: '包名',
      dataIndex: 'package',
      sorter: (a, b) => a.package.localeCompare(b.package),
      render: (v: string) => <strong>{v}</strong>,
    },
    {
      title: '版本',
      dataIndex: 'version',
      sorter: (a, b) => a.version.localeCompare(b.version),
      render: (v: string) => (
        <span className="tabular-nums" style={{ fontFamily: 'monospace' }}>
          {v}
        </span>
      ),
    },
    {
      title: '架构',
      dataIndex: 'architecture',
      width: 100,
      sorter: (a, b) => a.architecture.localeCompare(b.architecture),
      render: (a: string) => <Tag>{a}</Tag>,
    },
    {
      title: '存储路径',
      dataIndex: 'relative_path',
      ellipsis: true,
      sorter: (a, b) => a.relative_path.localeCompare(b.relative_path),
      render: (p: string) => (
        <Typography.Text type="secondary" style={{ fontFamily: 'monospace', fontSize: 12 }}>
          {p}
        </Typography.Text>
      ),
    },
  ];

  const versionColumns: ColumnsType<DebVersion> = [
    {
      title: '版本号',
      dataIndex: 'number',
      width: 100,
      sorter: (a, b) => a.number - b.number,
      render: (n: number) => <strong>#{n}</strong>,
    },
    {
      title: '变更摘要',
      key: 'summary',
      render: (_: unknown, v) => {
        const s = summarizeVersionCounts(
          v.content_summary as Record<string, Record<string, { count?: number }>> | undefined
        );
        return (
          <Space size={6} wrap>
            {s.added > 0 && <Tag color="success">+{s.added} 新增</Tag>}
            {s.removed > 0 && <Tag color="error">-{s.removed} 移除</Tag>}
            <Tag>总计 {s.present}</Tag>
          </Space>
        );
      },
    },
    {
      title: '创建时间',
      dataIndex: 'pulp_created',
      width: 180,
      sorter: (a, b) => a.pulp_created.localeCompare(b.pulp_created),
      render: (t: string) => <span className="tabular-nums">{formatTime(t)}</span>,
    },
    {
      title: '操作',
      key: 'action',
      width: 180,
      align: 'right',
      render: (_: unknown, v) =>
        v.number > 0 ? (
          <Popconfirm
            title={`确认回滚删除版本 #${v.number}？`}
            description="删除该版本后将自动重建 APT Publication 索引。"
            okText="确认回滚"
            okButtonProps={{ danger: true, loading: isBusy(`rollback-${v.number}`) }}
            cancelText="取消"
            onConfirm={() => void handleDeleteVersion(v.number)}
          >
            <Button
              size="small"
              danger
              icon={<RollbackOutlined />}
              loading={isBusy(`rollback-${v.number}`)}
            >
              删除并重建索引
            </Button>
          </Popconfirm>
        ) : (
          <Typography.Text type="secondary">初始空版本</Typography.Text>
        ),
    },
  ];

  const inspectColumns: ColumnsType<DebInspectItem> = [
    {
      title: '状态',
      dataIndex: 'valid',
      width: 130,
      render: (valid: boolean, row) =>
        valid ? (
          <Tag icon={<CheckCircleOutlined />} color="success">
            有效
          </Tag>
        ) : (
          <Tag icon={<CloseCircleOutlined />} color="error">
            {row.error || '异常'}
          </Tag>
        ),
    },
    {
      title: '包名 / 版本',
      key: 'pkg',
      render: (_: unknown, row) => (
        <span>
          <strong>{row.package}</strong> <span style={{ fontFamily: 'monospace' }}>{row.version}</span>
        </span>
      ),
    },
    {
      title: '架构',
      dataIndex: 'architecture',
      width: 100,
      render: (a: string) => <Tag>{a || '-'}</Tag>,
    },
    {
      title: '大小',
      dataIndex: 'size',
      width: 110,
      align: 'right',
      render: (s: number) => <span className="tabular-nums">{formatBytes(s)}</span>,
    },
  ];

  return (
    <Flex vertical gap={16}>
      {reposQuery.isError && (
        <Alert
          type="error"
          showIcon
          title={`加载 APT 仓库列表失败: ${(reposQuery.error as Error).message}`}
        />
      )}

      <RepoWorkspaceHeader
        title="Ubuntu APT 仓库管理 (pulp_deb)"
        repos={repos.map((r) => ({
          value: r.name,
          label: r.name,
          description: `/pulp/content/${r.base_path || r.name}/`,
        }))}
        selectedRepo={selectedRepo}
        onSelectRepo={(v) => {
          setSelectedRepo(v);
          setOffset(0);
          setSelectedHrefs([]);
        }}
        onCreateRepo={() => setInitOpen(true)}
        onDeleteRepo={confirmDeleteRepo}
        deleteLoading={isBusy('delete-repo')}
        onRefresh={() => {
          void reposQuery.refetch();
          if (selectedRepo) {
            void packagesQuery.refetch();
            if (subTab === 'versions') void versionsQuery.refetch();
          }
        }}
        refreshLoading={reposQuery.isFetching || packagesQuery.isFetching || versionsQuery.isFetching}
        onOpenImport={() => setImportOpen(true)}
        importLabel="导入 .deb 包"
        extraActions={
          <Button
            icon={<ReloadOutlined />}
            loading={isBusy('publish')}
            onClick={() => void handleManualPublish()}
          >
            刷新索引
          </Button>
        }
        metrics={[
          {
            label: 'APT 源地址',
            value: <code>{repoContentUrl}/</code>,
            copyText: `${repoContentUrl}/`,
          },
          {
            label: 'Distribution Base Path',
            value: <code>{basePath}</code>,
          },
          {
            label: '收录软件包数',
            value: <span className="tabular-nums">{packagesQuery.data?.count ?? 0} 个</span>,
          },
          {
            label: 'Publication 发布状态',
            value: currentRepo?.latest_publication ? (
              <Tag color="success" style={{ marginInlineEnd: 0 }}>
                已发布
              </Tag>
            ) : (
              <Tag color="warning" style={{ marginInlineEnd: 0 }}>
                待发布
              </Tag>
            ),
          },
        ]}
      />

      {!reposQuery.isLoading && repos.length === 0 ? (
        <Card size="small">
          <Empty description="暂无 Ubuntu APT 仓库，请先新建或按发行版初始化一个仓库">
            <Button type="primary" onClick={() => setInitOpen(true)}>
              新建 Ubuntu APT 仓库
            </Button>
          </Empty>
        </Card>
      ) : selectedRepo ? (
        <Card size="small">
          <Tabs
            activeKey={subTab}
            onChange={(k) => setSubTab(k as 'packages' | 'versions' | 'setup')}
            items={[
              {
                key: 'packages',
                label: (
                  <Space size={6}>
                    <SafetyCertificateOutlined />
                    <span>软件包清单 ({packagesQuery.data?.count ?? 0})</span>
                  </Space>
                ),
                children: (
                  <Flex vertical gap={12}>
                    {packagesQuery.isError && (
                      <Alert
                        type="error"
                        showIcon
                        title={`加载软件包失败: ${(packagesQuery.error as Error).message}`}
                      />
                    )}
                    <Flex justify="space-between" align="center" wrap="wrap" gap={8}>
                      <Space wrap>
                        <Input.Search
                          allowClear
                          placeholder="按包名过滤..."
                          value={searchPkg}
                          onChange={(e) => {
                            setSearchPkg(e.target.value);
                            setOffset(0);
                          }}
                          style={{ width: 220 }}
                        />
                        <Select<string>
                          aria-label="按架构过滤"
                          value={searchArch}
                          onChange={(v) => {
                            setSearchArch(v);
                            setOffset(0);
                          }}
                          style={{ width: 150 }}
                          options={[
                            { value: '', label: '全部架构' },
                            { value: 'amd64', label: 'amd64 (x86_64)' },
                            { value: 'arm64', label: 'arm64 (aarch64)' },
                            { value: 'all', label: 'all (通用包)' },
                          ]}
                        />
                      </Space>

                      {selectedHrefs.length > 0 && (
                        <Popconfirm
                          title={`确认移除选中的 ${selectedHrefs.length} 个包？`}
                          description="移除后将自动重新发布 APT 索引。"
                          okText="确认移除"
                          okButtonProps={{ danger: true, loading: isBusy('remove-pkgs') }}
                          cancelText="取消"
                          onConfirm={() => void handleRemoveSelected()}
                        >
                          <Button danger icon={<DeleteOutlined />} loading={isBusy('remove-pkgs')}>
                            移除选中 ({selectedHrefs.length})
                          </Button>
                        </Popconfirm>
                      )}
                    </Flex>

                    <Table<DebPackage>
                      size="small"
                      rowKey="pulp_href"
                      loading={packagesQuery.isLoading || packagesQuery.isFetching}
                      columns={pkgColumns}
                      dataSource={packagesQuery.data?.results || []}
                      scroll={{ x: 'max-content' }}
                      expandable={{
                        expandedRowRender: (pkg) => (
                          <Descriptions size="small" column={{ xs: 1, sm: 2 }} bordered>
                            <Descriptions.Item label="Maintainer">
                              {pkg.maintainer || '-'}
                            </Descriptions.Item>
                            <Descriptions.Item label="Section">
                              {pkg.section || '-'}
                            </Descriptions.Item>
                            <Descriptions.Item label="SHA256" span={2}>
                              <code style={{ wordBreak: 'break-all' }}>{pkg.sha256 || '-'}</code>
                            </Descriptions.Item>
                            <Descriptions.Item label="Pulp Href" span={2}>
                              <code style={{ wordBreak: 'break-all' }}>{pkg.pulp_href}</code>
                            </Descriptions.Item>
                          </Descriptions>
                        ),
                      }}
                      rowSelection={{
                        selectedRowKeys: selectedHrefs,
                        onChange: (keys) => setSelectedHrefs(keys.map(String)),
                      }}
                      pagination={{
                        current: Math.floor(offset / PAGE_SIZE) + 1,
                        pageSize: PAGE_SIZE,
                        total: packagesQuery.data?.count ?? 0,
                        showSizeChanger: false,
                        showTotal: (total, range) => `${range[0]}-${range[1]} / 共 ${total} 条`,
                        onChange: (page) => {
                          setOffset((page - 1) * PAGE_SIZE);
                          setSelectedHrefs([]);
                        },
                      }}
                      locale={{ emptyText: '暂无 .deb 软件包，请点击右上角「导入 .deb 包」' }}
                    />
                  </Flex>
                ),
              },
              {
                key: 'versions',
                label: (
                  <Space size={6}>
                    <HistoryOutlined />
                    <span>版本历史与回滚</span>
                  </Space>
                ),
                children: (
                  <Flex vertical gap={12}>
                    {versionsQuery.isError && (
                      <Alert
                        type="error"
                        showIcon
                        title={`加载版本历史失败: ${(versionsQuery.error as Error).message}`}
                      />
                    )}
                    <Table<DebVersion>
                      size="small"
                      rowKey="pulp_href"
                      loading={versionsQuery.isLoading || versionsQuery.isFetching}
                      columns={versionColumns}
                      dataSource={(versionsQuery.data || []).slice().reverse()}
                      scroll={{ x: 'max-content' }}
                      pagination={false}
                    />
                  </Flex>
                ),
              },
              {
                key: 'setup',
                label: (
                  <Space size={6}>
                    <SettingOutlined />
                    <span>客户端接入指南</span>
                  </Space>
                ),
                children: (
                  <Flex vertical gap={12}>
                    <Row gutter={12}>
                      <Col xs={24} sm={12} md={8}>
                        <Typography.Text strong style={{ display: 'block', marginBottom: 4, fontSize: 12 }}>
                          示例发行版代号 (distribution)
                        </Typography.Text>
                        <Input
                          size="small"
                          value={setupCodename}
                          onChange={(e) => setSetupCodename(e.target.value)}
                          placeholder="noble / jammy / focal"
                        />
                      </Col>
                      <Col xs={24} sm={12} md={8}>
                        <Typography.Text strong style={{ display: 'block', marginBottom: 4, fontSize: 12 }}>
                          示例组件 (component)
                        </Typography.Text>
                        <Input
                          size="small"
                          value={setupComponent}
                          onChange={(e) => setSetupComponent(e.target.value)}
                          placeholder="main"
                        />
                      </Col>
                    </Row>
                    <ClientSetupPanel
                      snippets={[
                        {
                          title: '/etc/apt/sources.list.d/pulp.list',
                          code: `deb [trusted=yes] ${repoContentUrl} ${setupCodename.trim() || 'noble'} ${setupComponent.trim() || 'main'}`,
                          probeUrl: `/pulp/content/${basePath}/dists/${setupCodename.trim() || 'noble'}/Release`,
                        },
                        {
                          title: '内网客户端验证命令',
                          code: 'sudo apt update\napt-cache policy <包名>',
                        },
                      ]}
                    />
                  </Flex>
                ),
              },
            ]}
          />
        </Card>
      ) : null}

      <Modal
        title={`导入 .deb 软件包到 ${selectedRepo}`}
        open={importOpen}
        onCancel={closeImportModal}
        footer={null}
        width={920}
        destroyOnHidden
      >
        <Flex vertical gap={16} style={{ paddingTop: 8 }}>
          <Row gutter={12}>
            <Col xs={24} sm={12}>
              <Typography.Text strong style={{ display: 'block', marginBottom: 6, fontSize: 12 }}>
                Ubuntu 系统代号 (distribution)
              </Typography.Text>
              <Input
                value={importCodename}
                onChange={(e) => setImportCodename(e.target.value)}
                placeholder="noble / jammy / focal"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
              />
            </Col>
            <Col xs={24} sm={12}>
              <Typography.Text strong style={{ display: 'block', marginBottom: 6, fontSize: 12 }}>
                组件 (component)
              </Typography.Text>
              <Input
                value={importComponent}
                onChange={(e) => setImportComponent(e.target.value)}
                placeholder="main"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
              />
            </Col>
          </Row>

          <FileSourcePicker
            accept=".deb,.zip"
            ecosystem="deb"
            packageExtensions=".deb"
            allowZipExtract
            autoImport={autoImport}
            onAutoImportChange={setAutoImport}
            disabled={isBusy('inspect') || isBusy('import')}
            actionLabel="解析所选 .deb 包"
            onSelectSources={handleInspectSources}
          />

          {inspectNotice && <Alert type="warning" showIcon title={inspectNotice} />}

          {inspected.length > 0 && (
            <Card
              size="small"
              title={`待入库 ${inspected.length} 个 .deb（有效 ${inspected.filter((i) => i.valid).length} 个）`}
              extra={
                <Space>
                  <Button size="small" onClick={clearInspected}>
                    清空
                  </Button>
                  <Button
                    type="primary"
                    size="small"
                    icon={<CloudUploadOutlined />}
                    loading={isBusy('import')}
                    disabled={!inspected.some((i) => i.valid)}
                    onClick={() => void handleImport()}
                  >
                    确认入库有效包 ({inspected.filter((i) => i.valid).length})
                  </Button>
                </Space>
              }
            >
              <Table<DebInspectItem>
                size="small"
                rowKey="path"
                columns={inspectColumns}
                dataSource={inspected}
                pagination={false}
                scroll={{ x: 'max-content', y: 260 }}
              />
            </Card>
          )}
        </Flex>
      </Modal>

      <CreateRepoModal
        open={initOpen}
        onClose={() => setInitOpen(false)}
        title="新建 Ubuntu APT 仓库"
        defaultName="ubuntu-2404"
        nameLabel="仓库名称 (如 ubuntu-2404)"
        loading={isBusy('init-repo')}
        onSubmit={handleInitRepo}
      />
    </Flex>
  );
}
