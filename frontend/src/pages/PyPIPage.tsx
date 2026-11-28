import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  CheckCircleOutlined,
  CloseCircleOutlined,
  CloudUploadOutlined,
  DeleteOutlined,
  PythonOutlined,
  SettingOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import {
  Alert,
  Button,
  Card,
  Checkbox,
  Col,
  Collapse,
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
  Job,
  PyPIInspectItem,
  PyPIPackage,
  PyPIRepo,
  SourceRef,
  SystemOverview,
} from '../types/api';

const PAGE_SIZE = 50;

type InspectRow = PyPIInspectItem & { custom_filename?: string };

function isUnextractedZip(item: InspectRow): boolean {
  return !item.valid && item.actual_filename.toLowerCase().endsWith('.zip');
}

export function PyPIPage({
  activeJobs,
  onOpenTaskDrawer,
}: {
  activeJobs: Job[];
  onOpenTaskDrawer: () => void;
}) {
  const qc = useQueryClient();
  const { runAction, isBusy, message, modal } = useActionFeedback();

  const [subTab, setSubTab] = useState<'packages' | 'setup'>('packages');
  const [searchField, setSearchField] = useState<'name' | 'filename'>('name');
  const [searchText, setSearchText] = useState('');
  const debouncedSearch = useDebouncedValue(searchText, 300);
  const [offset, setOffset] = useState(0);

  const [initOpen, setInitOpen] = useState(false);

  const [importOpen, setImportOpen] = useState(false);
  const [uploadMode, setUploadMode] = useState<'twine_legacy' | 'content_api'>('twine_legacy');
  const [autoNormalizeNames, setAutoNormalizeNames] = useState(true);
  const [skipExisting, setSkipExisting] = useState(true);
  const [autoImport, setAutoImport] = useState(true);
  const [inspectNotice, setInspectNotice] = useState<string | null>(null);
  const [inspected, setInspected] = useState<InspectRow[]>([]);

  const [selectedHrefs, setSelectedHrefs] = useState<string[]>([]);

  const overviewQuery = useQuery({
    queryKey: ['system-overview'],
    queryFn: () => apiFetch<SystemOverview>('/api/v1/system/overview'),
  });
  const reposQuery = useQuery({
    queryKey: ['pypi-repos'],
    queryFn: () => apiFetch<PyPIRepo[]>('/api/v1/pypi/repositories'),
  });

  const repos = reposQuery.data || [];
  const [selectedRepo, setSelectedRepo] = useRepoSelection(repos);

  const currentRepo = repos.find((r) => r.name === selectedRepo);
  useBreadcrumbContext(selectedRepo || null);

  const packagesQuery = useQuery({
    queryKey: ['pypi-packages', selectedRepo, searchField, debouncedSearch, offset],
    queryFn: () =>
      apiFetch<{ count: number; results: PyPIPackage[] }>(
        `/api/v1/pypi/repositories/${encodeURIComponent(selectedRepo)}/packages?${searchField}=${encodeURIComponent(debouncedSearch)}&limit=${PAGE_SIZE}&offset=${offset}`
      ),
    enabled: Boolean(selectedRepo),
  });

  useInvalidateOnJob(activeJobs, 'pypi', [['pypi-packages', selectedRepo], ['pypi-repos']]);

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
        await apiFetch('/api/v1/pypi/repositories/init', {
          method: 'POST',
          body: JSON.stringify({
            name: values.name,
            base_path: values.base_path || values.name,
            allow_uploads: true,
            description: values.description || '',
          }),
        });
        await qc.invalidateQueries({ queryKey: ['pypi-repos'] });
        await qc.invalidateQueries({ queryKey: ['system-overview'] });
        setSelectedRepo(values.name);
        setInitOpen(false);
      },
      {
        busyKey: 'init-repo',
        successMsg: `已创建 PyPI 仓库 ${values.name}`,
        errorPrefix: '创建 PyPI 仓库失败',
      }
    );
  }

  function resolveTargetFilename(item: InspectRow): string {
    if (item.custom_filename !== undefined) return item.custom_filename;
    if (autoNormalizeNames && item.valid) return item.canonical_filename;
    return item.actual_filename;
  }

  async function submitPyPIImport(itemsToImport: InspectRow[], autoTriggered = false) {
    if (!selectedRepo || !itemsToImport.length) return;
    if (itemsToImport.some((i) => !resolveTargetFilename(i).trim())) {
      message.warning('存在空的入库文件名，请填写后再提交');
      return;
    }
    await runAction(
      async () => {
        const job = await apiFetch<Job>(
          `/api/v1/pypi/repositories/${encodeURIComponent(selectedRepo)}/import`,
          {
            method: 'POST',
            body: JSON.stringify({
              skip_existing: skipExisting,
              upload_mode: uploadMode,
              items: itemsToImport.map((i) => ({
                source: i.source,
                path: i.path,
                target_filename: resolveTargetFilename(i).trim(),
              })),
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
          ? (job) => `校验通过，已自动提交 ${itemsToImport.length} 个 PyPI 包入库 (${job.id})`
          : undefined,
        infoMsg: autoTriggered ? undefined : (job) => `已提交 PyPI 入库任务 (${job.id})`,
        errorPrefix: '提交 PyPI 入库失败',
      }
    );
  }

  async function handleInspectSources(sources: SourceRef[], meta?: { extractZip: boolean }) {
    setInspectNotice(null);
    const res = await runAction(
      () =>
        apiFetch<{ items: PyPIInspectItem[] }>('/api/v1/pypi/inspect', {
          method: 'POST',
          body: JSON.stringify({
            repo_name: selectedRepo,
            sources,
            extract_zip: meta?.extractZip ?? true,
          }),
        }),
      {
        busyKey: 'inspect',
        errorPrefix: '解析 Python 包失败',
      }
    );
    if (!res) return;

    if (res.items.length === 0) {
      setInspectNotice('未识别到可入库的 Python 包 (.whl / .tar.gz / .zip)，请检查后重试');
      setInspected([]);
      return;
    }

    const allValid = res.items.every(
      (i) => i.valid && Boolean((autoNormalizeNames ? i.canonical_filename : i.actual_filename).trim())
    );
    if (autoImport && allValid) {
      await submitPyPIImport(res.items, true);
      return;
    }

    if (inspected.length > 0) {
      void cleanupTempSources(inspected.map((i) => ({ source: i.source, path: i.path })));
    }
    setInspected(res.items);
    if (autoImport && !allValid) {
      setInspectNotice('存在无法完整解析 METADATA/PKG-INFO 或需要手动确认的文件，已暂停自动导入');
    }
  }

  const uploadableItems = inspected.filter((i) => {
    if (isUnextractedZip(i)) return false;
    return uploadMode === 'twine_legacy' ? i.valid || i.can_upload_legacy : i.valid;
  });

  const hasEmptyTargetFilename = uploadableItems.some((i) => !resolveTargetFilename(i).trim());

  async function handleImport() {
    await submitPyPIImport(uploadableItems, false);
  }

  async function handleRemoveSelected() {
    if (!selectedRepo || !selectedHrefs.length) return;
    await runAction(
      async () => {
        await apiFetch(`/api/v1/pypi/repositories/${encodeURIComponent(selectedRepo)}/remove`, {
          method: 'POST',
          body: JSON.stringify({ content_hrefs: selectedHrefs }),
        });
        setSelectedHrefs([]);
        void qc.invalidateQueries({ queryKey: ['pypi-packages', selectedRepo] });
      },
      {
        busyKey: 'remove-pkgs',
        successMsg: '已下架选中 Python 包',
        errorPrefix: '下架 Python 包失败',
      }
    );
  }

  function confirmDeleteRepo() {
    if (!selectedRepo) return;
    const target = selectedRepo;
    modal.confirm({
      title: `确认删除 PyPI 仓库 ${target}？`,
      content: '将删除该 PyPI 仓库及其索引配置，底层残留文件可通过概览页「存储垃圾清理」释放。',
      okText: '确认删除',
      okButtonProps: { danger: true },
      cancelText: '取消',
      onOk: () =>
        runAction(
          async () => {
            await apiFetch(`/api/v1/pypi/repositories/${encodeURIComponent(target)}`, {
              method: 'DELETE',
            });
            setSelectedRepo('');
            void qc.invalidateQueries({ queryKey: ['pypi-repos'] });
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

  const { publicUrl, hostname: publicHost } = usePublicEndpoints(overviewQuery.data?.public_url);
  const basePath = currentRepo?.base_path || selectedRepo || 'local';
  const simpleUrl = `${publicUrl}/pypi/${basePath}/simple/`;
  const legacyUrl = `${publicUrl}/pypi/${basePath}/legacy/`;

  const renameCount = inspected.filter((i) => i.needs_rename).length;

  const pkgColumns: ColumnsType<PyPIPackage> = [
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
      title: '类型',
      dataIndex: 'packagetype',
      width: 110,
      sorter: (a, b) => a.packagetype.localeCompare(b.packagetype),
      render: (t: string) => (
        <Tag>{t === 'bdist_wheel' ? 'Wheel' : t === 'sdist' ? '源码包' : t}</Tag>
      ),
    },
    {
      title: '文件名',
      dataIndex: 'filename',
      sorter: (a, b) => a.filename.localeCompare(b.filename),
      render: (f: string) => <span style={{ fontFamily: 'monospace' }}>{f}</span>,
    },
    {
      title: 'Python 要求',
      dataIndex: 'requires_python',
      width: 140,
      render: (r?: string) => <Typography.Text type="secondary">{r || '-'}</Typography.Text>,
    },
  ];

  const inspectColumns: ColumnsType<InspectRow> = [
    {
      title: '状态',
      key: 'state',
      width: 145,
      render: (_: unknown, item) => {
        if (isUnextractedZip(item)) {
          return (
            <Tag icon={<CloseCircleOutlined />} color="error">
              请勾选自动解压 .zip
            </Tag>
          );
        }
        const target = resolveTargetFilename(item);
        const legacyOnly = !item.valid && item.can_upload_legacy && uploadMode === 'twine_legacy';
        if (!item.valid && !legacyOnly) {
          return (
            <Tag icon={<CloseCircleOutlined />} color="error">
              {item.error || '异常'}
            </Tag>
          );
        }
        if (legacyOnly) {
          return (
            <Tag icon={<WarningOutlined />} color="warning">
              兼容导入
            </Tag>
          );
        }
        if (item.already_exists) {
          return <Tag>已存在</Tag>;
        }
        if (target !== item.actual_filename) {
          return (
            <Tag icon={<WarningOutlined />} color="warning">
              已规范化
            </Tag>
          );
        }
        return (
          <Tag icon={<CheckCircleOutlined />} color="success">
            有效
          </Tag>
        );
      },
    },
    {
      title: '原始文件名',
      dataIndex: 'actual_filename',
      render: (f: string) => (
        <Typography.Text type="secondary" style={{ fontFamily: 'monospace', fontSize: 12 }}>
          {f}
        </Typography.Text>
      ),
    },
    {
      title: '入库文件名',
      key: 'target_filename',
      width: 280,
      render: (_: unknown, item, idx) => {
        const val = resolveTargetFilename(item);
        return (
          <Input
            size="small"
            status={!val.trim() ? 'error' : undefined}
            aria-label={`目标文件名 ${item.actual_filename}`}
            value={val}
            style={{ fontFamily: 'monospace' }}
            onChange={(e) => {
              const v = e.target.value;
              setInspected((prev) =>
                prev.map((row, rIdx) => (rIdx === idx ? { ...row, custom_filename: v } : row))
              );
            }}
          />
        );
      },
    },
    {
      title: '包名 / 版本',
      key: 'pkg',
      render: (_: unknown, item) =>
        item.name ? (
          <span>
            <strong>{item.name}</strong> {item.version}
          </span>
        ) : (
          '-'
        ),
    },
    {
      title: '大小',
      dataIndex: 'size',
      width: 100,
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
          title={`加载 PyPI 仓库列表失败: ${(reposQuery.error as Error).message}`}
        />
      )}

      <RepoWorkspaceHeader
        title="PyPI 仓库"
        repos={repos.map((r) => ({
          value: r.name,
          label: r.name,
          description: `/pypi/${r.base_path || r.name}/simple/`,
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
          if (selectedRepo) void packagesQuery.refetch();
        }}
        refreshLoading={reposQuery.isFetching || packagesQuery.isFetching}
        onOpenImport={() => setImportOpen(true)}
        importLabel="导入 Python 包"
        metrics={[
          {
            label: 'PyPI 索引地址 (pip / uv)',
            value: <code>{simpleUrl}</code>,
            copyText: simpleUrl,
          },
          {
            label: '访问路径',
            value: <code>/{basePath}/</code>,
          },
          {
            label: '软件包数量',
            value: <span className="tabular-nums">{packagesQuery.data?.count ?? 0} 个</span>,
          },
          {
            label: '推送权限',
            value: currentRepo?.allow_uploads ? (
              <Tag color="success" style={{ marginInlineEnd: 0 }}>
                允许 CLI 推送
              </Tag>
            ) : (
              <Tag color="default" style={{ marginInlineEnd: 0 }}>
                仅控制台导入
              </Tag>
            ),
          },
        ]}
      />

      {!reposQuery.isLoading && repos.length === 0 ? (
        <Card size="small">
          <Empty description="暂无 PyPI 仓库，请先初始化一个仓库">
            <Button type="primary" onClick={() => setInitOpen(true)}>
              新建 PyPI 仓库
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
                    <PythonOutlined />
                    <span>包索引列表 ({packagesQuery.data?.count ?? 0})</span>
                  </Space>
                ),
                children: (
                  <Flex vertical gap={12}>
                    {packagesQuery.isError && (
                      <Alert
                        type="error"
                        showIcon
                        title={`加载 Python 包失败: ${(packagesQuery.error as Error).message}`}
                      />
                    )}
                    <Flex justify="space-between" align="center" wrap="wrap" gap={8}>
                      <Space wrap>
                        <Select<'name' | 'filename'>
                          aria-label="搜索字段"
                          value={searchField}
                          onChange={(f) => {
                            setSearchField(f);
                            setOffset(0);
                          }}
                          style={{ width: 110 }}
                          options={[
                            { value: 'name', label: '按包名' },
                            { value: 'filename', label: '按文件名' },
                          ]}
                        />
                        <Input.Search
                          allowClear
                          placeholder={
                            searchField === 'name'
                              ? '按包名过滤 (如 requests)...'
                              : '按文件名过滤 (如 .whl)...'
                          }
                          value={searchText}
                          onChange={(e) => {
                            setSearchText(e.target.value);
                            setOffset(0);
                          }}
                          style={{ width: 240 }}
                        />
                      </Space>

                      {selectedHrefs.length > 0 && (
                        <Popconfirm
                          title={`确认下架选中的 ${selectedHrefs.length} 个 Python 包？`}
                          okText="确认下架"
                          okButtonProps={{ danger: true, loading: isBusy('remove-pkgs') }}
                          cancelText="取消"
                          onConfirm={() => void handleRemoveSelected()}
                        >
                          <Button danger icon={<DeleteOutlined />} loading={isBusy('remove-pkgs')}>
                            下架选中 ({selectedHrefs.length})
                          </Button>
                        </Popconfirm>
                      )}
                    </Flex>

                    <Table<PyPIPackage>
                      size="small"
                      rowKey="pulp_href"
                      loading={packagesQuery.isLoading || packagesQuery.isFetching}
                      columns={pkgColumns}
                      dataSource={packagesQuery.data?.results || []}
                      scroll={{ x: 'max-content' }}
                      expandable={{
                        expandedRowRender: (pkg) => (
                          <Descriptions size="small" column={1} bordered>
                            <Descriptions.Item label="包简介">
                              {pkg.summary || '-'}
                            </Descriptions.Item>
                            <Descriptions.Item label="SHA256">
                              <code style={{ wordBreak: 'break-all' }}>{pkg.sha256 || '-'}</code>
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
                      locale={{ emptyText: '暂无 Python 包，请点击右上角「导入 Python 包」' }}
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
                        title: 'pip 配置 (~/.config/pip/pip.conf 或 /etc/pip.conf)',
                        code: `[global]\nindex-url = ${simpleUrl}\ntrusted-host = ${publicHost}\ntimeout = 60`,
                        probeUrl: `/pypi/${basePath}/simple/`,
                      },
                      {
                        title: 'uv 装包环境变量 (~/.bashrc)',
                        code: `export UV_DEFAULT_INDEX="${simpleUrl}"\nexport UV_INSECURE_HOST="${publicHost}"`,
                      },
                      {
                        title: '使用 Twine 命令行上传',
                        description: '推送时请勿附加 --skip-existing 参数；如需自动去重，建议直接通过控制台导入',
                        code: `twine upload \\\n  --repository-url ${legacyUrl} \\\n  -u admin -p <管理员密码> ./offline_packages/*`,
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
        title={`导入 Python 离线包到 ${selectedRepo}`}
        open={importOpen}
        onCancel={closeImportModal}
        footer={null}
        width={960}
        destroyOnHidden
      >
        <Flex vertical gap={16} style={{ paddingTop: 8 }}>
          <FileSourcePicker
            accept=".whl,.tar.gz,.tgz,.zip,.egg,.tar.bz2,.bin"
            ecosystem="pypi"
            packageExtensions=".whl,.tar.gz,.tgz,.zip,.egg,.tar.bz2,.bin"
            allowZipExtract
            autoImport={autoImport}
            onAutoImportChange={setAutoImport}
            disabled={isBusy('inspect') || isBusy('import')}
            actionLabel="解析包元数据与文件名"
            onSelectSources={handleInspectSources}
          />

          <Collapse
            size="small"
            ghost
            items={[
              {
                key: 'advanced',
                label: (
                  <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                    高级导入选项（默认：兼容非标准包名 · 自动规范化文件名 · 按 SHA256 去重）
                  </Typography.Text>
                ),
                children: (
                  <Row gutter={[16, 12]} align="middle">
                    <Col xs={24} md={12}>
                      <Typography.Text strong style={{ display: 'block', marginBottom: 6, fontSize: 12 }}>
                        导入模式
                      </Typography.Text>
                      <Select<'twine_legacy' | 'content_api'>
                        style={{ width: '100%' }}
                        value={uploadMode}
                        onChange={setUploadMode}
                        options={[
                          {
                            value: 'twine_legacy',
                            label: '兼容模式（兼容非标准命名包，推荐）',
                          },
                          {
                            value: 'content_api',
                            label: '严格模式（仅接收标准命名并按内容去重）',
                          },
                        ]}
                      />
                    </Col>
                    <Col xs={24} md={12}>
                      <Flex vertical gap={6}>
                        <Checkbox
                          checked={autoNormalizeNames}
                          onChange={(e) => {
                            setAutoNormalizeNames(e.target.checked);
                            setInspected((prev) =>
                              prev.map((row) => ({ ...row, custom_filename: undefined }))
                            );
                          }}
                        >
                          自动规范化文件名（推荐）
                        </Checkbox>
                        <Checkbox
                          checked={skipExisting}
                          onChange={(e) => setSkipExisting(e.target.checked)}
                        >
                          跳过仓库内已存在包（按 SHA256 去重）
                        </Checkbox>
                      </Flex>
                    </Col>
                  </Row>
                ),
              },
            ]}
          />

          {inspectNotice && <Alert type="warning" showIcon title={inspectNotice} />}

          {inspected.length > 0 && (
            <Card
              size="small"
              title={
                <Space>
                  <span>
                    共 {inspected.length} 个文件，可入库 {uploadableItems.length} 个
                  </span>
                  {renameCount > 0 && (
                    <Tag icon={<WarningOutlined />} color="warning">
                      {renameCount} 个文件名非标准
                    </Tag>
                  )}
                </Space>
              }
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
                    disabled={uploadableItems.length === 0 || hasEmptyTargetFilename}
                    onClick={() => void handleImport()}
                  >
                    确认入库 ({uploadableItems.length})
                  </Button>
                </Space>
              }
            >
              <Table<InspectRow>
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
        title="新建 PyPI 仓库"
        defaultName="local"
        nameLabel="仓库名称"
        loading={isBusy('init-repo')}
        onSubmit={handleInitRepo}
      />
    </Flex>
  );
}
