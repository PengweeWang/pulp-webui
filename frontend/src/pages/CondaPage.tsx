import { useCallback, useEffect, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  CheckCircleOutlined,
  ClearOutlined,
  CloseCircleOutlined,
  CloudUploadOutlined,
  DeleteOutlined,
  ExperimentOutlined,
  ReloadOutlined,
  SettingOutlined,
} from '@ant-design/icons';
import {
  Alert,
  Button,
  Card,
  Empty,
  Flex,
  Input,
  Modal,
  Popconfirm,
  Segmented,
  Space,
  Table,
  Tabs,
  Tag,
  Tooltip,
  Typography,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { apiFetch, cleanupTempSources, formatBytes } from '../api/client';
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
  CondaInspectItem,
  CondaPackage,
  FileRepo,
  Job,
  SourceRef,
  SystemOverview,
} from '../types/api';

export function CondaPage({
  activeJobs,
  onOpenTaskDrawer,
}: {
  activeJobs: Job[];
  onOpenTaskDrawer: () => void;
}) {
  const qc = useQueryClient();
  const { runAction, isBusy, modal } = useActionFeedback();

  const [subTab, setSubTab] = useState<'packages' | 'setup'>('packages');
  const [activeSubdir, setActiveSubdir] = useState<string>('');
  const [searchPkg, setSearchPkg] = useState('');
  const debouncedSearchPkg = useDebouncedValue(searchPkg, 250);

  const [initOpen, setInitOpen] = useState(false);

  const [importOpen, setImportOpen] = useState(false);
  const [autoImport, setAutoImport] = useState(true);
  const [inspectNotice, setInspectNotice] = useState<string | null>(null);
  const [inspected, setInspected] = useState<CondaInspectItem[]>([]);
  const [selectedRelPaths, setSelectedRelPaths] = useState<string[]>([]);

  const overviewQuery = useQuery({
    queryKey: ['system-overview'],
    queryFn: () => apiFetch<SystemOverview>('/api/v1/system/overview'),
  });
  const reposQuery = useQuery({
    queryKey: ['conda-repos'],
    queryFn: () => apiFetch<FileRepo[]>('/api/v1/conda/repositories'),
  });

  const repos = useMemo(
    () =>
      [...(reposQuery.data || [])].sort((a, b) => {
        const aPref = a.ecosystem === 'conda' || a.pulp_labels?.ecosystem === 'conda' ? 0 : 1;
        const bPref = b.ecosystem === 'conda' || b.pulp_labels?.ecosystem === 'conda' ? 0 : 1;
        return aPref - bPref || a.name.localeCompare(b.name);
      }),
    [reposQuery.data]
  );

  const preferCondaRepo = useCallback(
    (r: FileRepo) =>
      r.ecosystem === 'conda' ||
      r.pulp_labels?.ecosystem === 'conda' ||
      r.name.includes('conda'),
    []
  );
  const [selectedRepo, setSelectedRepo] = useRepoSelection(repos, preferCondaRepo);

  const currentRepo = repos.find((r) => r.name === selectedRepo);
  useBreadcrumbContext(selectedRepo || null);

  const packagesQuery = useQuery({
    queryKey: ['conda-packages', selectedRepo],
    queryFn: () =>
      apiFetch<{
        pulp_file_count: number;
        pulp_packages: { relative_path: string; sha256: string; pulp_href: string }[];
        repodata: Record<string, CondaPackage[]>;
      }>(`/api/v1/conda/repositories/${encodeURIComponent(selectedRepo)}/packages`),
    enabled: Boolean(selectedRepo),
  });

  const subdirMap = useMemo(() => {
    const map: Record<string, CondaPackage[]> = {};
    const data = packagesQuery.data;
    if (!data) return map;
    const repodataEntries = Object.entries(data.repodata || {});
    if (repodataEntries.length > 0) {
      for (const [sub, pkgs] of repodataEntries) {
        map[sub] = pkgs;
      }
    } else {
      for (const f of data.pulp_packages || []) {
        const [sub, ...rest] = f.relative_path.split('/');
        const fname = rest.join('/');
        if (!map[sub]) map[sub] = [];
        map[sub].push({
          filename: fname,
          relative_path: f.relative_path,
          subdir: sub,
          name: fname.split('-')[0] || fname,
          version: '-',
          build: '-',
          size: 0,
          sha256: f.sha256,
        });
      }
    }
    return map;
  }, [packagesQuery.data]);

  const subdirs = useMemo(() => Object.keys(subdirMap).sort(), [subdirMap]);

  useEffect(() => {
    if (subdirs.length > 0 && (!activeSubdir || !subdirs.includes(activeSubdir))) {
      setActiveSubdir(subdirs[0]);
    } else if (subdirs.length === 0 && activeSubdir) {
      setActiveSubdir('');
    }
  }, [subdirs, activeSubdir]);

  useInvalidateOnJob(activeJobs, 'conda', [['conda-packages', selectedRepo], ['conda-repos']]);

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
        await apiFetch('/api/v1/conda/repositories/init', {
          method: 'POST',
          body: JSON.stringify({
            name: values.name,
            base_path: values.base_path || values.name,
            description: values.description || '',
          }),
        });
        await qc.invalidateQueries({ queryKey: ['conda-repos'] });
        await qc.invalidateQueries({ queryKey: ['system-overview'] });
        setSelectedRepo(values.name);
        setInitOpen(false);
      },
      {
        busyKey: 'init-repo',
        successMsg: `已创建 Conda 频道 ${values.name}`,
        errorPrefix: '创建 Conda 频道失败',
      }
    );
  }

  async function submitCondaImport(itemsToImport: CondaInspectItem[], autoTriggered = false) {
    if (!selectedRepo || !itemsToImport.length) return;
    await runAction(
      async () => {
        const job = await apiFetch<Job>(
          `/api/v1/conda/repositories/${encodeURIComponent(selectedRepo)}/import`,
          {
            method: 'POST',
            body: JSON.stringify({
              sources: itemsToImport.map((i) => ({ source: i.source, path: i.path })),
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
          ? (job) => `校验通过，已自动提交 ${itemsToImport.length} 个 Conda 包入库并重建索引 (${job.id})`
          : undefined,
        infoMsg: autoTriggered
          ? undefined
          : (job) => `已提交 Conda 频道增量更新任务 (${job.id})`,
        errorPrefix: '提交 Conda 入库失败',
      }
    );
  }

  async function handleInspectSources(sources: SourceRef[], meta?: { extractZip: boolean }) {
    setInspectNotice(null);
    const res = await runAction(
      () =>
        apiFetch<{ items: CondaInspectItem[] }>('/api/v1/conda/inspect', {
          method: 'POST',
          body: JSON.stringify({ sources, extract_zip: meta?.extractZip ?? true }),
        }),
      {
        busyKey: 'inspect',
        errorPrefix: '解析 Conda 包失败',
      }
    );
    if (!res) return;

    if (res.items.length === 0) {
      setInspectNotice('未识别到 .conda / .tar.bz2 软件包，请检查所选目录或 .zip 压缩包');
      setInspected([]);
      return;
    }

    const validItems = res.items.filter((i) => i.valid);
    const allValid = validItems.length === res.items.length;
    if (autoImport && allValid) {
      await submitCondaImport(validItems, true);
      return;
    }

    if (inspected.length > 0) {
      void cleanupTempSources(inspected.map((i) => ({ source: i.source, path: i.path })));
    }
    setInspected(res.items);
    if (autoImport && !allValid) {
      setInspectNotice(
        `共解析 ${res.items.length} 个文件，其中 ${res.items.length - validItems.length} 个缺少 info/index.json，已暂停自动导入`
      );
    }
  }

  async function handleImport() {
    const validItems = inspected.filter((i) => i.valid);
    await submitCondaImport(validItems, false);
  }

  async function handleRemoveSelected() {
    if (!selectedRepo || !selectedRelPaths.length) return;
    await runAction(
      async () => {
        const job = await apiFetch<Job>(
          `/api/v1/conda/repositories/${encodeURIComponent(selectedRepo)}/remove`,
          {
            method: 'POST',
            body: JSON.stringify({ relative_paths: selectedRelPaths }),
          }
        );
        setSelectedRelPaths([]);
        onOpenTaskDrawer();
        return job;
      },
      {
        busyKey: 'remove-pkgs',
        infoMsg: (job) => `已提交 Conda 删包与索引重建任务 (${job.id})`,
        errorPrefix: '提交删包任务失败',
      }
    );
  }

  async function handleReindex() {
    if (!selectedRepo) return;
    await runAction(
      async () => {
        const job = await apiFetch<Job>(
          `/api/v1/conda/repositories/${encodeURIComponent(selectedRepo)}/reindex`,
          { method: 'POST' }
        );
        onOpenTaskDrawer();
        return job;
      },
      {
        busyKey: 'reindex',
        infoMsg: (job) => `已提交全频道索引重建任务 (${job.id})`,
        errorPrefix: '重建索引失败',
      }
    );
  }

  async function handleClearChannel() {
    if (!selectedRepo) return;
    await runAction(
      async () => {
        const job = await apiFetch<Job>(
          `/api/v1/conda/repositories/${encodeURIComponent(selectedRepo)}/clear`,
          { method: 'POST' }
        );
        setSelectedRelPaths([]);
        onOpenTaskDrawer();
        return job;
      },
      {
        busyKey: 'clear-channel',
        infoMsg: (job) => `已提交清空频道 ${selectedRepo} 任务 (${job.id})`,
        errorPrefix: '清空频道失败',
      }
    );
  }

  function confirmClearChannel() {
    if (!selectedRepo) return;
    modal.confirm({
      title: `确认清空 Conda 频道 ${selectedRepo} 的所有包？`,
      content: '将清空当前频道内所有软件包并重置索引（保留频道本身），操作不可撤销。',
      okText: '确认清空',
      okButtonProps: { danger: true },
      cancelText: '取消',
      onOk: () => handleClearChannel(),
    });
  }

  function confirmDeleteRepo() {
    if (!selectedRepo) return;
    const target = selectedRepo;
    modal.confirm({
      title: `确认删除 Conda 频道 ${target}？`,
      content: '将删除该 Conda 频道及其索引配置，底层残留文件可通过概览页「存储垃圾清理」释放。',
      okText: '确认删除',
      okButtonProps: { danger: true },
      cancelText: '取消',
      onOk: () =>
        runAction(
          async () => {
            await apiFetch(`/api/v1/conda/repositories/${encodeURIComponent(target)}`, {
              method: 'DELETE',
            });
            setSelectedRepo('');
            void qc.invalidateQueries({ queryKey: ['conda-repos'] });
            void qc.invalidateQueries({ queryKey: ['system-overview'] });
          },
          {
            busyKey: 'delete-repo',
            successMsg: `已删除 Conda 频道 ${target}`,
            errorPrefix: `删除频道 ${target} 失败`,
          }
        ),
    });
  }

  const { publicUrl } = usePublicEndpoints(overviewQuery.data?.public_url);
  const basePath = currentRepo?.base_path || selectedRepo || 'conda';
  const channelUrl = `${publicUrl}/pulp/content/${basePath}`;

  const needsHydration =
    Boolean(packagesQuery.data) &&
    Object.keys(packagesQuery.data?.repodata || {}).length === 0 &&
    (packagesQuery.data?.pulp_packages?.length || 0) > 0;

  const totalIndexedCount = Object.values(subdirMap).reduce((sum, list) => sum + list.length, 0);
  const currentPkgs = (subdirMap[activeSubdir] || []).filter(
    (p) =>
      !debouncedSearchPkg ||
      p.name.toLowerCase().includes(debouncedSearchPkg.toLowerCase()) ||
      p.filename.toLowerCase().includes(debouncedSearchPkg.toLowerCase())
  );

  const pkgColumns: ColumnsType<CondaPackage> = [
    {
      title: '包名',
      dataIndex: 'name',
      sorter: (a, b) => a.name.localeCompare(b.name),
      render: (n: string) => <strong>{n}</strong>,
    },
    {
      title: '版本',
      dataIndex: 'version',
      width: 120,
      sorter: (a, b) => a.version.localeCompare(b.version),
      render: (v: string) => (
        <span className="tabular-nums" style={{ fontFamily: 'monospace' }}>
          {v}
        </span>
      ),
    },
    {
      title: 'Build',
      dataIndex: 'build',
      width: 170,
      render: (b: string) => (
        <Typography.Text type="secondary" style={{ fontFamily: 'monospace', fontSize: 12 }}>
          {b}
        </Typography.Text>
      ),
    },
    {
      title: '文件名',
      dataIndex: 'filename',
      sorter: (a, b) => a.filename.localeCompare(b.filename),
      render: (f: string) => <span style={{ fontFamily: 'monospace' }}>{f}</span>,
    },
    {
      title: '大小',
      dataIndex: 'size',
      width: 100,
      align: 'right',
      sorter: (a, b) => (a.size || 0) - (b.size || 0),
      render: (s: number) => (
        <span className="tabular-nums">{s ? formatBytes(s) : '-'}</span>
      ),
    },
  ];

  const inspectColumns: ColumnsType<CondaInspectItem> = [
    {
      title: '状态',
      dataIndex: 'valid',
      width: 120,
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
    { title: '包名', dataIndex: 'name', render: (n: string) => <strong>{n || '-'}</strong> },
    {
      title: '版本 / Build',
      key: 'ver',
      render: (_: unknown, r) => (
        <span style={{ fontFamily: 'monospace' }}>
          {r.version} ({r.build})
        </span>
      ),
    },
    {
      title: '目标平台',
      dataIndex: 'subdir',
      width: 130,
      render: (s: string) => <Tag style={{ fontFamily: 'monospace' }}>{s || '-'}</Tag>,
    },
    {
      title: '目标路径',
      dataIndex: 'suggested_relative_path',
      render: (p: string) => (
        <Typography.Text type="secondary" style={{ fontFamily: 'monospace', fontSize: 12 }}>
          {p}
        </Typography.Text>
      ),
    },
    {
      title: '大小',
      dataIndex: 'size',
      width: 90,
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
          title={`加载 Conda 频道列表失败: ${(reposQuery.error as Error).message}`}
        />
      )}

      <RepoWorkspaceHeader
        title="Conda 频道"
        repos={repos.map((r) => ({
          value: r.name,
          label: r.name,
          description: `/pulp/content/${r.base_path || r.name}`,
        }))}
        selectedRepo={selectedRepo}
        onSelectRepo={(v) => {
          setSelectedRepo(v);
          setSelectedRelPaths([]);
        }}
        onCreateRepo={() => setInitOpen(true)}
        onDeleteRepo={confirmDeleteRepo}
        deleteLoading={isBusy('delete-repo') || isBusy('clear-channel')}
        moreMenuItems={[
          {
            key: 'clear-channel',
            danger: true,
            icon: <ClearOutlined />,
            label: '清空频道软件包',
            onClick: confirmClearChannel,
          },
        ]}
        onRefresh={() => {
          void reposQuery.refetch();
          if (selectedRepo) void packagesQuery.refetch();
        }}
        refreshLoading={reposQuery.isFetching || packagesQuery.isFetching}
        extraActions={
          <Button
            icon={<ReloadOutlined />}
            loading={isBusy('reindex')}
            onClick={() => void handleReindex()}
          >
            重建索引
          </Button>
        }
        onOpenImport={() => setImportOpen(true)}
        importLabel="导入 Conda 包"
        metrics={[
          {
            label: '频道地址 (.condarc)',
            value: <code>{channelUrl}</code>,
            copyText: channelUrl,
          },
          {
            label: '软件包数量',
            value: <span className="tabular-nums">{totalIndexedCount} 个</span>,
          },
          {
            label: '支持平台',
            value:
              subdirs.length > 0 ? (
                <Tooltip title={subdirs.join(', ')}>
                  <span className="tabular-nums">{subdirs.length} 个平台</span>
                </Tooltip>
              ) : (
                <span className="tabular-nums">0 个</span>
              ),
          },
          {
            label: '索引状态',
            value: needsHydration ? (
              <Tag color="warning" style={{ marginInlineEnd: 0 }}>
                待同步
              </Tag>
            ) : (
              <Tag color="success" style={{ marginInlineEnd: 0 }}>
                已同步
              </Tag>
            ),
          },
        ]}
      />

      {!reposQuery.isLoading && repos.length === 0 ? (
        <Card size="small">
          <Empty description="暂无 Conda 离线频道，请先创建频道仓库">
            <Button type="primary" onClick={() => setInitOpen(true)}>
              新建 Conda 离线频道
            </Button>
          </Empty>
        </Card>
      ) : selectedRepo ? (
        <Card size="small">
          <Tabs
            activeKey={subTab}
            onChange={(k) => setSubTab(k as 'packages' | 'setup')}
            items={[
              {
                key: 'packages',
                label: (
                  <Space size={6}>
                    <ExperimentOutlined />
                    <span>频道包管理 ({totalIndexedCount})</span>
                  </Space>
                ),
                children: (
                  <Flex vertical gap={12}>
                    {packagesQuery.isError && (
                      <Alert
                        type="error"
                        showIcon
                        title={`加载 Conda 包清单失败: ${(packagesQuery.error as Error).message}`}
                      />
                    )}

                    {needsHydration && (
                      <Alert
                        type="info"
                        showIcon
                        title="当前频道尚未同步包详情索引，点击「重建索引」可加载完整版本与大小信息"
                        action={
                          <Button
                            size="small"
                            type="primary"
                            ghost
                            loading={isBusy('reindex')}
                            onClick={() => void handleReindex()}
                          >
                            立即重建索引
                          </Button>
                        }
                      />
                    )}

                    <Flex justify="space-between" align="center" wrap="wrap" gap={10}>
                      {subdirs.length === 0 ? (
                        <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                          暂无平台目录
                        </Typography.Text>
                      ) : (
                        <Segmented<string>
                          size="small"
                          value={activeSubdir}
                          onChange={(sub) => {
                            setActiveSubdir(sub);
                            setSelectedRelPaths([]);
                          }}
                          options={subdirs.map((sub) => ({
                            value: sub,
                            label: `${sub} (${subdirMap[sub].length})`,
                          }))}
                        />
                      )}

                      <Space wrap>
                        <Input.Search
                          allowClear
                          placeholder="按包名或文件名过滤..."
                          value={searchPkg}
                          onChange={(e) => setSearchPkg(e.target.value)}
                          style={{ width: 220 }}
                        />
                        {selectedRelPaths.length > 0 && (
                          <Popconfirm
                            title={`确认移除选中的 ${selectedRelPaths.length} 个 Conda 包？`}
                            description="将重算 repodata.json 并重新发布频道。"
                            okText="确认移除"
                            okButtonProps={{ danger: true, loading: isBusy('remove-pkgs') }}
                            cancelText="取消"
                            onConfirm={() => void handleRemoveSelected()}
                          >
                            <Button
                              danger
                              icon={<DeleteOutlined />}
                              loading={isBusy('remove-pkgs')}
                            >
                              移除并重算索引 ({selectedRelPaths.length})
                            </Button>
                          </Popconfirm>
                        )}
                      </Space>
                    </Flex>

                    <Table<CondaPackage>
                      size="small"
                      rowKey="relative_path"
                      loading={packagesQuery.isLoading || packagesQuery.isFetching}
                      columns={pkgColumns}
                      dataSource={currentPkgs}
                      scroll={{ x: 'max-content' }}
                      rowSelection={{
                        selectedRowKeys: selectedRelPaths,
                        onChange: (keys) => setSelectedRelPaths(keys.map(String)),
                      }}
                      pagination={{
                        pageSize: 50,
                        showSizeChanger: true,
                        showTotal: (total, range) => `${range[0]}-${range[1]} / 共 ${total} 条`,
                      }}
                      locale={{ emptyText: '当前平台下暂无 Conda 软件包，请点击右上角「导入 Conda 包」' }}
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
                  <ClientSetupPanel
                    snippets={[
                      {
                        title: '~/.condarc（推荐配置）',
                        description: '建议禁用默认联网 defaults；纯 HTTP 环境用 micromamba 时需加 ssl_verify: false',
                        code: `channels:\n  - ${channelUrl}\nnodefaults: true\nshow_channel_urls: true\nssl_verify: false`,
                        probeUrl: `/pulp/content/${basePath}/channeldata.json`,
                      },
                      {
                        title: '命令行快速检索与创建环境',
                        code: `conda search --override-channels -c ${channelUrl} python\nconda create -n py312 --override-channels -c ${channelUrl} python=3.12`,
                      },
                    ]}
                  />
                ),
              },
            ]}
          />
        </Card>
      ) : null}

      <Modal
        title={`导入 Conda 包到频道 ${selectedRepo}`}
        open={importOpen}
        onCancel={closeImportModal}
        footer={null}
        width={960}
        destroyOnHidden
      >
        <Flex vertical gap={16} style={{ paddingTop: 8 }}>
          <FileSourcePicker
            accept=".conda,.tar.bz2,.zip"
            ecosystem="conda"
            packageExtensions=".conda,.tar.bz2"
            allowZipExtract
            autoImport={autoImport}
            onAutoImportChange={setAutoImport}
            disabled={isBusy('inspect') || isBusy('import')}
            actionLabel="解析包信息"
            onSelectSources={handleInspectSources}
          />

          {inspectNotice && <Alert type="warning" showIcon title={inspectNotice} />}

          {inspected.length > 0 && (
            <Card
              size="small"
              title={`已解析 ${inspected.length} 个 Conda 包（有效 ${inspected.filter((i) => i.valid).length} 个）`}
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
                    确认导入并更新索引 ({inspected.filter((i) => i.valid).length})
                  </Button>
                </Space>
              }
            >
              <Table<CondaInspectItem>
                size="small"
                rowKey="path"
                columns={inspectColumns}
                dataSource={inspected}
                pagination={false}
                scroll={{ x: 'max-content', y: 280 }}
              />
            </Card>
          )}
        </Flex>
      </Modal>

      <CreateRepoModal
        open={initOpen}
        onClose={() => setInitOpen(false)}
        title="新建 Conda 离线频道"
        defaultName="conda"
        nameLabel="频道仓库名称"
        submitLabel="创建频道"
        loading={isBusy('init-repo')}
        onSubmit={handleInitRepo}
      />
    </Flex>
  );
}
