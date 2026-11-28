import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  ArrowRightOutlined,
  BookOutlined,
  CodeOutlined,
  ContainerOutlined,
  DeleteOutlined,
  ExperimentOutlined,
  FolderAddOutlined,
  HistoryOutlined,
  PythonOutlined,
  QuestionCircleOutlined,
  SafetyCertificateOutlined,
} from '@ant-design/icons';
import { Alert, Button, Card, Col, Divider, Flex, Menu, Row, Space, Table, Tag, theme, Typography } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { apiFetch } from '../api/client';
import { CopyButton } from '../components/CopyButton';
import { usePublicEndpoints } from '../hooks/useWorkspace';
import type { SystemOverview } from '../types/api';

export type DocSectionId = 'overview' | 'deb' | 'pypi' | 'uv' | 'conda' | 'docker' | 'faq';

export const DOC_SECTION_IDS: DocSectionId[] = ['overview', 'deb', 'pypi', 'uv', 'conda', 'docker', 'faq'];

interface DocsPageProps {
  initialSection?: DocSectionId;
  onSectionChange?: (section: DocSectionId) => void;
  onNavigate: (nav: string) => void;
}

function CodeBlock({ code, label }: { code: string; label?: string }) {
  return (
    <Card
      size="small"
      type="inner"
      title={label || '配置 / 命令示例'}
      extra={<CopyButton text={code} label="复制" />}
      styles={{ body: { padding: 0 } }}
    >
      <pre className="pulp-code-block" style={{ borderRadius: 0 }}>
        <code>{code}</code>
      </pre>
    </Card>
  );
}

export function DocsPage({ initialSection = 'overview', onSectionChange, onNavigate }: DocsPageProps) {
  const { token } = theme.useToken();
  const [activeSection, setActiveSection] = useState<DocSectionId>(initialSection);

  useEffect(() => {
    setActiveSection(initialSection);
  }, [initialSection]);

  const overviewQuery = useQuery({
    queryKey: ['system-overview'],
    queryFn: () => apiFetch<SystemOverview>('/api/v1/system/overview'),
  });

  const { publicUrl, hostname, host } = usePublicEndpoints(overviewQuery.data?.public_url);
  const importDir = overviewQuery.data?.import_dir || '/import';

  const sections: {
    id: DocSectionId;
    title: string;
    icon: React.ReactNode;
    navTarget?: string;
    navLabel?: string;
  }[] = [
    { id: 'overview', title: '1. 通用操作与大文件传输', icon: <HistoryOutlined />, navTarget: 'dashboard', navLabel: '前往工作台概览' },
    { id: 'deb', title: '2. Ubuntu APT (pulp_deb)', icon: <SafetyCertificateOutlined />, navTarget: 'deb', navLabel: '前往 APT 管理' },
    { id: 'pypi', title: '3. PyPI 源 (pulp_python)', icon: <PythonOutlined />, navTarget: 'pypi', navLabel: '前往 PyPI 管理' },
    { id: 'uv', title: '4. uv Python 解释器', icon: <CodeOutlined />, navTarget: 'uv', navLabel: '前往 uv Python' },
    { id: 'conda', title: '5. Conda 离线频道', icon: <ExperimentOutlined />, navTarget: 'conda', navLabel: '前往 Conda 频道' },
    { id: 'docker', title: '6. Docker 镜像仓库', icon: <ContainerOutlined />, navTarget: 'docker', navLabel: '前往 Docker 镜像' },
    { id: 'faq', title: '7. 常见问题排查', icon: <QuestionCircleOutlined /> },
  ];

  const currentMeta = sections.find((s) => s.id === activeSection) || sections[0];

  const selectSection = (id: DocSectionId) => {
    setActiveSection(id);
    onSectionChange?.(id);
  };

  const faqRows = [
    {
      key: '1',
      symptom: '非标准文件名 .whl 无法被 pip/uv 解析',
      solution:
        '虽然 Twine Legacy 支持直接上传非标准文件名到 Pulp，但 pip / uv 解析索引时只认符合 PEP 427 的文件名。请保持开启「自动还原 PEP 标准文件名」后重新入库。',
    },
    {
      key: '2',
      symptom: '命令行 twine --skip-existing 报错',
      solution:
        '新版 twine 会拦截对非官方 PyPI URL 传入 --skip-existing。CLI 去掉该参数，或直接在 WebUI 勾选「跳过仓库内已存在包」导入。',
    },
    {
      key: '3',
      symptom: 'apt update 找不到刚上传的 .deb',
      solution:
        '核对上传时填写的 distribution（如 noble）是否与客户端 pulp.list 一致，并可在 APT 顶部点击「刷新索引」或在「客户端接入指南」做连通性探测。',
    },
    {
      key: '4',
      symptom: 'uv python install 报 404',
      solution:
        '确认 UV_PYTHON_INSTALL_MIRROR 末尾带 /、内网 uv 版本与下载离线包时一致，且文件路径含字面 + 号而非 %2B。',
    },
    {
      key: '5',
      symptom: 'docker pull 报 HTTPS client / HTTP response',
      solution: `内网目标机器 /etc/docker/daemon.json 尚未把 ${host} 加入 insecure-registries，或修改后未执行 systemctl reload docker。`,
    },
    {
      key: '6',
      symptom: '内网 IP 下点击复制提示失败',
      solution:
        '部分浏览器在非 HTTPS 站点屏蔽剪贴板权限。WebUI 已内置降级复制，如仍被禁用，直接在代码块中全选 Ctrl+C 即可。',
    },
  ];

  const faqCols: ColumnsType<{ key: string; symptom: string; solution: string }> = [
    { title: '故障现象', dataIndex: 'symptom', width: 240, render: (t) => <strong>{t}</strong> },
    { title: '原因与处理方法', dataIndex: 'solution' },
  ];

  return (
    <Flex vertical gap={16}>
      <Card size="small">
        <Flex justify="space-between" align="center" wrap="wrap" gap={12}>
          <Space size={10}>
            <BookOutlined style={{ fontSize: 18, color: token.colorPrimary }} />
            <div>
              <Typography.Title level={5} style={{ margin: 0 }}>
                操作手册与内网接入指南
              </Typography.Title>
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                当前 Pulp 地址: <code>{publicUrl}</code> · 中转目录: <code>{importDir}</code>
              </Typography.Text>
            </div>
          </Space>

          {currentMeta.navTarget && (
            <Button
              type="primary"
              icon={<ArrowRightOutlined />}
              onClick={() => onNavigate(currentMeta.navTarget!)}
            >
              {currentMeta.navLabel}
            </Button>
          )}
        </Flex>
      </Card>

      <Row gutter={[16, 16]} align="top">
        <Col xs={24} md={6}>
          <Card size="small" styles={{ body: { padding: 6 } }}>
            <Menu
              mode="inline"
              selectedKeys={[activeSection]}
              onClick={({ key }) => selectSection(key as DocSectionId)}
              style={{ borderInlineEnd: 0, background: 'transparent' }}
              items={sections.map((s) => ({
                key: s.id,
                icon: s.icon,
                label: s.title,
              }))}
            />
          </Card>
        </Col>

        <Col xs={24} md={18}>
          <Card size="small" styles={{ body: { padding: 24 } }}>
            {activeSection === 'overview' && (
              <Typography>
                <Typography.Title level={5}>工作区布局说明</Typography.Title>
                <ul>
                  <li>
                    <strong>顶栏面包屑</strong>：展示「工作台 / 分类 / 当前源 / 当前选中仓库」，在「离线软件源」项可直接下拉切换同级源页面。
                  </li>
                  <li>
                    <strong>仓库工作区</strong>：每个生态页面顶部集中提供可搜索的仓库下拉框、<strong>新建仓库</strong>、<strong>导入向导弹窗</strong>及核心地址一键复制。
                  </li>
                  <li>
                    <strong>实时任务监控与通知</strong>：提交导入、索引重建或镜像推送后，可通过右上角「任务监控」抽屉实时追踪进度与控制台日志。
                  </li>
                </ul>

                <Divider />

                <Typography.Title level={5}>
                  <FolderAddOutlined /> 两种离线导入通道
                </Typography.Title>
                <Row gutter={[12, 12]} style={{ marginBottom: 16 }}>
                  <Col xs={24} md={12}>
                    <Card size="small" type="inner" title="1. 浏览器上传">
                      APT / PyPI / uv Python / Conda 均支持拖拽多选、选整目录或直接上传 <code>.zip</code> 离线压缩包（含超大分片压缩包与嵌套目录），默认自动解压、校验并立即入库。
                    </Card>
                  </Col>
                  <Col xs={24} md={12}>
                    <Card size="small" type="inner" title={`2. 服务端中转目录 (${importDir})`}>
                      大体积 Docker <code>.tar</code>、整套 <code>pkgs</code>/<code>debs</code> 目录或 <code>.zip</code> 合集可直接拷贝至宿主机挂载目录，在导入弹窗中免传输解压并扫描入库。
                    </Card>
                  </Col>
                </Row>

                <Alert
                  type="info"
                  showIcon
                  icon={<DeleteOutlined />}
                  title="磁盘空间回收（孤儿清理）"
                  description="下架包、删除 Docker Tag/Manifest 或回滚 APT 版本仅解除当前绑定。如需物理释放磁盘，请进入「工作台概览」点击「清理孤儿数据释放磁盘」。"
                />
              </Typography>
            )}

            {activeSection === 'deb' && (
              <Flex vertical gap={16}>
                <Typography>
                  <Typography.Title level={5}>Ubuntu APT 操作步骤</Typography.Title>
                  <ol>
                    <li>
                      <strong>新建仓库</strong>：按 Ubuntu 版本代号区分建库（例如 <code>ubuntu-2404</code> 对应 <code>noble</code>、<code>ubuntu-2204</code> 对应 <code>jammy</code>）；<code>amd64</code> 与 <code>arm64</code> 包可混传同一仓库。
                    </li>
                    <li>
                      <strong>导入 .deb 包</strong>：在弹窗中填写发行版代号 <code>distribution</code>（如 <code>noble</code>）和组件 <code>component</code>（默认 <code>main</code>），解析元数据后点击入库；任务末尾自动执行一次 <code>Publication</code> 发布。
                    </li>
                    <li>
                      <strong>检索与回滚</strong>：支持按包名/架构分页检索与移除；误传可在「版本历史与回滚」删去对应递增版本并重建索引。
                    </li>
                  </ol>
                </Typography>

                <CodeBlock
                  label="/etc/apt/sources.list.d/pulp.list"
                  code={`deb [trusted=yes] ${publicUrl}/pulp/content/ubuntu-2404 noble main`}
                />
                <CodeBlock label="验证命令" code="sudo apt update && apt-cache policy <包名>" />
              </Flex>
            )}

            {activeSection === 'pypi' && (
              <Flex vertical gap={16}>
                <Typography>
                  <Typography.Title level={5}>Twine Legacy 上传与文件名策略</Typography.Title>
                  <ol>
                    <li>
                      <strong>新建仓库</strong>：自动开启 <code>allow_uploads</code>，同步提供 <code>/simple/</code> 与 <code>/legacy/</code>。
                    </li>
                    <li>
                      <strong>上传通道</strong>：默认走 <strong>Twine Legacy (/legacy/)</strong>，支持非规范文件名 <code>.whl</code> / 源码包直传；也可切换「Pulp Content API」。
                    </li>
                    <li>
                      <strong>PEP 标准文件名自动还原（推荐开启）</strong>：网闸中转可能修改包文件名。开启后读取 <code>METADATA</code> / <code>PKG-INFO</code> 自动还原规范命名以确保 <code>pip</code> / <code>uv</code> 正常解析安装。
                    </li>
                    <li>
                      <strong>Pulp CONTENT_ORIGIN 提示</strong>：正式内网部署 Pulp 时请确保 <code>CONTENT_ORIGIN</code> 配置为客户端可达的服务端 IP（而非 <code>127.0.0.1</code>）。
                    </li>
                  </ol>
                </Typography>

                <CodeBlock
                  label="~/.config/pip/pip.conf"
                  code={`[global]\nindex-url = ${publicUrl}/pypi/local/simple/\ntrusted-host = ${hostname}\ntimeout = 60`}
                />
                <CodeBlock
                  label="uv 装包环境变量 (~/.bashrc)"
                  code={`export UV_DEFAULT_INDEX="${publicUrl}/pypi/local/simple/"\nexport UV_INSECURE_HOST="${hostname}"`}
                />
                <CodeBlock
                  label="twine 命令行直接推送（不加 --skip-existing）"
                  code={`twine upload --repository-url ${publicUrl}/pypi/local/legacy/ -u admin -p <密码> ./offline_packages/*`}
                />
              </Flex>
            )}

            {activeSection === 'uv' && (
              <Flex vertical gap={16}>
                <Typography>
                  <Typography.Title level={5}>uv Python 解释器镜像操作</Typography.Title>
                  <ol>
                    <li>
                      <strong>新建仓库</strong>：推荐名称与 <code>base_path</code> 为 <code>uv-python</code>（与 Conda 仓库完全隔离）。
                    </li>
                    <li>
                      <strong>导入目标清单（可选）</strong>：上传 <code>download-metadata.json</code> 或 <code>manifest.txt</code> 在「版本覆盖矩阵」核对各版本 × 架构就绪状态。
                    </li>
                    <li>
                      <strong>增量上传</strong>：上传 <code>.tar.gz</code> / <code>.tar.zst</code> 时自动解析 <code>&lt;tag&gt;/</code> 目录并将 <code>%2B</code> 还原为字面 <code>+</code> 号，按 SHA256 秒传去重。
                    </li>
                  </ol>
                </Typography>

                <CodeBlock
                  label="设置环境变量（注意末尾斜杠 / 不可省略）"
                  code={`export UV_PYTHON_INSTALL_MIRROR="${publicUrl}/pulp/content/uv-python/"\nuv python install 3.12`}
                />
              </Flex>
            )}

            {activeSection === 'conda' && (
              <Flex vertical gap={16}>
                <Typography>
                  <Typography.Title level={5}>Conda 离线频道操作</Typography.Title>
                  <ol>
                    <li>
                      <strong>直接上传安装包或整目录</strong>：无需在联网机手动分目录或提前 <code>conda index</code>，直接传入 <code>.conda</code> / <code>.tar.bz2</code> 或整个 <code>pkgs</code> 目录。
                    </li>
                    <li>
                      <strong>自动分拣与索引重建</strong>：后端自动读取 <code>info/index.json</code> 的 <code>subdir</code> 分拣，调用内置 <code>py-rattler</code> 生成 <code>repodata.json</code> / <code>repodata.json.zst</code> / <code>channeldata.json</code> 并同步至 Pulp。
                    </li>
                    <li>
                      <strong>维护能力</strong>：支持按 Subdir 过滤删包、「重建索引」及「清空频道」。内网纯 HTTP 无 CA 环境用 <code>micromamba</code> 时请在 <code>.condarc</code> 加上 <code>ssl_verify: false</code>。
                    </li>
                  </ol>
                </Typography>

                <CodeBlock
                  label="~/.condarc"
                  code={`channels:\n  - ${publicUrl}/pulp/content/conda\nnodefaults: true\nshow_channel_urls: true\nssl_verify: false`}
                />
                <CodeBlock
                  label="命令行测试"
                  code={`conda create -n py312 --override-channels -c ${publicUrl}/pulp/content/conda python=3.12`}
                />
              </Flex>
            )}

            {activeSection === 'docker' && (
              <Flex vertical gap={16}>
                <Typography>
                  <Typography.Title level={5}>Docker 镜像仓库操作</Typography.Title>
                  <ol>
                    <li>
                      <strong>导入镜像归档</strong>：导入联网机 <code>docker save</code> 生成的 <code>.tar</code> / <code>.tar.gz</code>，映射目标路径后由内置 <code>skopeo</code> 流式推送至 Pulp Registry V2。
                    </li>
                    <li>
                      <strong>权限、Tag 与 Manifest</strong>：左侧可实时切换 <strong>公开 / 私有</strong>（私有需 <code>docker login</code>）；右侧支持删除 Tag、识别并移除 <Tag color="warning">Untagged</Tag> 悬空 Manifest。
                    </li>
                  </ol>
                </Typography>

                <CodeBlock
                  label="/etc/docker/daemon.json（配置后执行 sudo systemctl reload docker）"
                  code={`{\n  "insecure-registries": ["${host}"]\n}`}
                />
                <CodeBlock
                  label="拉取与短镜像名兼容（私有仓库需先 docker login）"
                  code={`docker pull ${host}/library/ubuntu:22.04\ndocker tag ${host}/library/ubuntu:22.04 ubuntu:22.04`}
                />
              </Flex>
            )}

            {activeSection === 'faq' && (
              <Flex vertical gap={12}>
                <Typography.Title level={5} style={{ margin: 0 }}>
                  常见问题排查
                </Typography.Title>
                <Table
                  size="small"
                  rowKey="key"
                  columns={faqCols}
                  dataSource={faqRows}
                  pagination={false}
                  scroll={{ x: 'max-content' }}
                />
              </Flex>
            )}
          </Card>
        </Col>
      </Row>
    </Flex>
  );
}
