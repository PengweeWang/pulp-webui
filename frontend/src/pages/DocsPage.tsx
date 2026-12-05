import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  ArrowRightOutlined,
  BookOutlined,
  ClusterOutlined,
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
import {
  Alert,
  Button,
  Card,
  Col,
  Descriptions,
  Divider,
  Flex,
  Menu,
  Row,
  Space,
  Table,
  Tag,
  theme,
  Typography,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { apiFetch } from '../api/client';
import { CopyButton } from '../components/CopyButton';
import { usePublicEndpoints } from '../hooks/useWorkspace';
import type { SystemOverview } from '../types/api';

export type DocSectionId =
  | 'overview'
  | 'deb'
  | 'pypi'
  | 'uv'
  | 'conda'
  | 'docker'
  | 'architecture'
  | 'faq';

export const DOC_SECTION_IDS: DocSectionId[] = [
  'overview',
  'deb',
  'pypi',
  'uv',
  'conda',
  'docker',
  'architecture',
  'faq',
];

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

  const overview = overviewQuery.data;
  const { publicUrl, hostname, host } = usePublicEndpoints(overview?.public_url);
  const importDir = overview?.import_dir || '/import';

  const sections: {
    id: DocSectionId;
    title: string;
    icon: React.ReactNode;
    navTarget?: string;
    navLabel?: string;
  }[] = [
    {
      id: 'overview',
      title: '1. 快速开始与批量导入',
      icon: <HistoryOutlined />,
      navTarget: 'dashboard',
      navLabel: '前往工作台概览',
    },
    {
      id: 'deb',
      title: '2. Ubuntu APT',
      icon: <SafetyCertificateOutlined />,
      navTarget: 'deb',
      navLabel: '前往 Ubuntu APT',
    },
    {
      id: 'pypi',
      title: '3. PyPI 仓库',
      icon: <PythonOutlined />,
      navTarget: 'pypi',
      navLabel: '前往 PyPI 仓库',
    },
    {
      id: 'uv',
      title: '4. uv Python 镜像',
      icon: <CodeOutlined />,
      navTarget: 'uv',
      navLabel: '前往 uv Python 镜像',
    },
    {
      id: 'conda',
      title: '5. Conda 频道',
      icon: <ExperimentOutlined />,
      navTarget: 'conda',
      navLabel: '前往 Conda 频道',
    },
    {
      id: 'docker',
      title: '6. 容器镜像',
      icon: <ContainerOutlined />,
      navTarget: 'docker',
      navLabel: '前往容器镜像',
    },
    {
      id: 'architecture',
      title: '7. 底层技术栈与架构',
      icon: <ClusterOutlined />,
      navTarget: 'dashboard',
      navLabel: '返回工作台概览',
    },
    {
      id: 'faq',
      title: '8. 常见问题排查',
      icon: <QuestionCircleOutlined />,
    },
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
        '虽然导入兼容模式允许保留原文件名入库，但 pip / uv 解析索引时仅识别符合 PEP 427 的文件名。请保持开启导入弹窗高级选项中的「自动规范化文件名」后重新入库。',
    },
    {
      key: '2',
      symptom: '命令行 twine --skip-existing 报错',
      solution:
        '新版 twine 会拦截对私有仓库 URL 传入 --skip-existing。命令行请去掉该参数，或直接在控制台勾选「跳过仓库内已存在包」导入。',
    },
    {
      key: '3',
      symptom: 'apt update 找不到刚上传的 .deb',
      solution:
        '核对上传时填写的发行版代号（如 noble）是否与客户端 offline-apt.list 一致，并可在 APT 页面点击「刷新索引」或在「客户端接入指南」做连接测试。',
    },
    {
      key: '4',
      symptom: 'uv python install 报 404',
      solution:
        '确认 UV_PYTHON_INSTALL_MIRROR 末尾带 /、客户端 uv 版本与下载清单一致，且 URL 路径包含字面 + 号而非 %2B。',
    },
    {
      key: '5',
      symptom: 'docker pull 报 HTTPS client / HTTP response',
      solution: `目标机器 /etc/docker/daemon.json 尚未把 ${host} 加入 insecure-registries，或修改后未执行 systemctl reload docker。`,
    },
    {
      key: '6',
      symptom: '内网 HTTP 站点点击复制按钮提示失败',
      solution:
        '部分浏览器在非 HTTPS 站点屏蔽剪贴板权限。控制台已内置降级复制，如仍被禁用，直接在代码块中全选 Ctrl+C 复制即可。',
    },
  ];

  const faqCols: ColumnsType<{ key: string; symptom: string; solution: string }> = [
    { title: '故障现象', dataIndex: 'symptom', width: 240, render: (t) => <strong>{t}</strong> },
    { title: '原因与处理方法', dataIndex: 'solution' },
  ];

  const techRows = [
    {
      key: 'deb',
      ecosystem: 'Ubuntu APT',
      plugin: 'pulp_deb',
      mechanism:
        '纯 Python 解析 .deb 内 control.tar.{zst,xz,gz} 元数据；每次批量入库或回滚版本后自动生成 RepositoryVersion 快照并发布 Publication（dists/<codename>/<component> + pool）。',
    },
    {
      key: 'pypi',
      ecosystem: 'PyPI 仓库',
      plugin: 'pulp_python',
      mechanism:
        '同时提供 /simple/ (PEP 503) 与 /legacy/ (allow_uploads=True, Twine Legacy) 端点；控制台默认采用 Twine Legacy 兼容上传并按 METADATA/PKG-INFO 自动修复网闸改名包，严格模式调用 Pulp Content API 按 Artifact SHA256 去重。',
    },
    {
      key: 'uv',
      ecosystem: 'uv Python 镜像',
      plugin: 'pulp_file',
      mechanism:
        '使用 pulp_labels={"ecosystem": "uv-python"} 与其他文件仓库隔离；按 python-build-standalone 规范识别 +<tag>- 并映射为 <tag>/<filename>（%2B 自动还原为 +），支持 download-metadata.json / manifest.txt 覆盖率比对。',
    },
    {
      key: 'conda',
      ecosystem: 'Conda 频道',
      plugin: 'pulp_file + py-rattler',
      mechanism:
        '使用 pulp_labels={"ecosystem": "conda"} 隔离频道；读取 .conda/.tar.bz2 内 info/index.json 的 subdir 自动归类，并调用 py-rattler 增量重建 repodata.json / repodata.json.zst / channeldata.json 后同步发布。',
    },
    {
      key: 'docker',
      ecosystem: '容器镜像',
      plugin: 'pulp_container + skopeo',
      mechanism:
        '使用 Registry V2 API 托管镜像，借助 skopeo 将 docker save 归档流式推送至本地 Push 仓库；支持多架构 Manifest List (listed_manifests) 子层关系识别及未打标签镜像清理。',
    },
    {
      key: 'auth',
      ecosystem: '部署形态与初始认证',
      plugin: 'pulp-one / s6 + Nginx',
      mechanism:
        '一体化镜像 pulp-one 通过 s6-overlay 托管 Pulp 全栈与独立 Python 3.12 虚拟环境中的 WebUI，经 Pulp Nginx (/etc/nginx/pulp/webui.conf) 统一挂载于 /webui/；未预设密码时由 /api/v1/auth/status 与 /api/v1/auth/setup 引导初始化并写入 /data/.pulp_password（随即锁死 /setup），WEBUI_PULP_PUBLIC_URL=auto 动态跟随当前访问地址。',
    },
    {
      key: 'staging',
      ecosystem: '上传与垃圾清理',
      plugin: 'FastAPI Staging + Pulp Core',
      mechanism:
        '大文件自动走 8 MiB 分片传输与服务端断点组装，.zip 压缩包在服务端安全流式解压并过滤 __MACOSX 等系统垃圾文件；「存储垃圾清理」调用 Pulp /orphans/cleanup/ (orphan_protection_time=0) 物理回收未引用 Artifact 与镜像 Blob。',
    },
  ];

  const techCols: ColumnsType<{ key: string; ecosystem: string; plugin: string; mechanism: string }> = [
    { title: '制品类型', dataIndex: 'ecosystem', width: 150, render: (t) => <strong>{t}</strong> },
    {
      title: '底层组件 / 引擎',
      dataIndex: 'plugin',
      width: 190,
      render: (p) => <Tag style={{ fontFamily: 'monospace' }}>{p}</Tag>,
    },
    { title: '同步与索引实现原理', dataIndex: 'mechanism' },
  ];

  return (
    <Flex vertical gap={16}>
      <Card size="small">
        <Flex justify="space-between" align="center" wrap="wrap" gap={12}>
          <Space size={10}>
            <BookOutlined style={{ fontSize: 18, color: token.colorPrimary }} />
            <div>
              <Typography.Title level={5} style={{ margin: 0 }}>
                使用文档与客户端接入指南
              </Typography.Title>
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                服务端点: <code>{publicUrl}</code> · 服务器导入目录: <code>{importDir}</code>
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
                <Typography.Title level={5}>标准使用流程</Typography.Title>
                <ol>
                  <li>
                    <strong>创建或切换仓库</strong>：在左侧选择目标制品类型（如 Ubuntu APT、PyPI 仓库、Conda 频道），按需求新建独立仓库或选中既有仓库。
                  </li>
                  <li>
                    <strong>批量上传或服务器目录导入</strong>：支持一次拖入多个安装包、整个本地目录或 <code>.zip</code> 离线合集；解压与校验全部通过后自动触发入库并同步更新仓库索引。
                  </li>
                  <li>
                    <strong>客户端配置与验证</strong>：在各仓库「客户端接入指南」标签页一键复制配置片段，并可直接点击「测试连接」验证服务端点可达性。
                  </li>
                  <li>
                    <strong>追踪后台任务</strong>：提交导入、索引重建或镜像导入后，可通过顶栏「后台任务」或「任务与审计」查看实时进度、执行日志与操作历史。
                  </li>
                </ol>

                <Divider />

                <Typography.Title level={5}>
                  <FolderAddOutlined /> 两种离线包导入方式
                </Typography.Title>
                <Row gutter={[12, 12]} style={{ marginBottom: 16 }}>
                  <Col xs={24} md={12}>
                    <Card size="small" type="inner" title="1. 浏览器直接上传">
                      APT / PyPI / uv Python / Conda 均支持拖拽多选、选整目录或直接上传 <code>.zip</code> 压缩包（含超大文件分片与嵌套目录），默认自动解压并入库。
                    </Card>
                  </Col>
                  <Col xs={24} md={12}>
                    <Card size="small" type="inner" title={`2. 服务器导入目录 (${importDir})`}>
                      大体积容器镜像归档或数 GB 离线包合集可直接拷贝至服务器导入目录，在导入弹窗内免上传扫描并解压入库。
                    </Card>
                  </Col>
                </Row>

                <Alert
                  type="info"
                  showIcon
                  icon={<DeleteOutlined />}
                  title="磁盘空间回收（存储垃圾清理）"
                  description="下架软件包、移除镜像 Tag 或回滚仓库版本仅解除索引绑定。如需物理回收不再被引用的磁盘文件，请前往「工作台概览」点击「存储垃圾清理」。"
                />
              </Typography>
            )}

            {activeSection === 'deb' && (
              <Flex vertical gap={16}>
                <Typography>
                  <Typography.Title level={5}>Ubuntu APT 操作步骤</Typography.Title>
                  <ol>
                    <li>
                      <strong>新建仓库</strong>：按 Ubuntu 发行版区分建库（如 <code>ubuntu-2404</code> 对应 <code>noble</code>、<code>ubuntu-2204</code> 对应 <code>jammy</code>、<code>ubuntu-2004</code> 对应 <code>focal</code>、<code>ubuntu-1804</code> 对应 <code>bionic</code>，系统会按仓库名自动预填代号）；同一仓库可混传 <code>amd64</code> 与 <code>arm64</code> 安装包。
                    </li>
                    <li>
                      <strong>导入 .deb 或 .zip 合集</strong>：在导入弹窗确认发行版代号（Codename）与组件（默认 <code>main</code>）后拖入安装包或 <code>.zip</code> 压缩包，系统将自动提取、入库并更新仓库索引。
                    </li>
                    <li>
                      <strong>检索与版本回滚</strong>：支持按包名/架构检索与批量移除；若误传了某批次包，可在「版本历史与回滚」删除对应快照并自动重建索引。
                    </li>
                  </ol>
                </Typography>

                <CodeBlock
                  label="/etc/apt/sources.list.d/offline-apt.list"
                  code={`deb [trusted=yes] ${publicUrl}/pulp/content/ubuntu-2404 noble main`}
                />
                <CodeBlock label="客户端验证命令" code="sudo apt update && apt-cache policy <包名>" />
              </Flex>
            )}

            {activeSection === 'pypi' && (
              <Flex vertical gap={16}>
                <Typography>
                  <Typography.Title level={5}>PyPI 仓库使用说明</Typography.Title>
                  <ol>
                    <li>
                      <strong>索引与 CLI 推送开箱即用</strong>：新建仓库后同时提供标准 Simple 索引与 Twine 上传地址。
                    </li>
                    <li>
                      <strong>兼容各种离线包格式</strong>：支持 <code>.whl</code>、<code>.tar.gz</code>、<code>.zip</code> 合集或单个 <code>sdist</code> 包；若包文件因中转流程被改名，系统会自动依据包内元数据还原标准文件名以确保 <code>pip</code> / <code>uv</code> 正常解析。
                    </li>
                    <li>
                      <strong>高级导入选项</strong>：导入弹窗底部折叠的「高级导入选项」可按需切换兼容/严格模式、是否自动规范化文件名以及是否按 SHA256 自动跳过已存在包。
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
                  label="使用 Twine 命令行推送（请勿附加 --skip-existing）"
                  code={`twine upload --repository-url ${publicUrl}/pypi/local/legacy/ -u admin -p <管理员密码> ./offline_packages/*`}
                />
              </Flex>
            )}

            {activeSection === 'uv' && (
              <Flex vertical gap={16}>
                <Typography>
                  <Typography.Title level={5}>uv Python 解释器镜像使用说明</Typography.Title>
                  <ol>
                    <li>
                      <strong>新建仓库</strong>：推荐名称与访问路径前缀设为 <code>uv-python</code>。
                    </li>
                    <li>
                      <strong>导入目标清单（可选）</strong>：上传 <code>download-metadata.json</code> 或 <code>manifest.txt</code> 后，可在「版本覆盖矩阵」直观核对各个 Python 版本与系统平台的就绪状态。
                    </li>
                    <li>
                      <strong>上传解释器归档</strong>：支持直接上传 <code>.tar.gz</code> / <code>.tar.zst</code> 或批量 <code>.zip</code> 压缩包，系统会自动按发布版本标签归档路径并去重。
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
                  <Typography.Title level={5}>Conda 频道使用说明</Typography.Title>
                  <ol>
                    <li>
                      <strong>直接上传包或整目录 / .zip</strong>：无需在联网机器手工分类或预先生成索引，直接传入 <code>.conda</code> / <code>.tar.bz2</code>、整套 <code>pkgs</code> 目录或 <code>.zip</code> 压缩包即可。
                    </li>
                    <li>
                      <strong>自动按平台分类并更新索引</strong>：系统自动读取包内平台元数据分类存放，并重建完整频道索引与摘要文件。
                    </li>
                    <li>
                      <strong>客户端配置提示</strong>：内网纯 HTTP 环境使用 <code>micromamba</code> 时，建议在 <code>.condarc</code> 中添加 <code>ssl_verify: false</code> 与 <code>nodefaults: true</code>。
                    </li>
                  </ol>
                </Typography>

                <CodeBlock
                  label="~/.condarc"
                  code={`channels:\n  - ${publicUrl}/pulp/content/conda\nnodefaults: true\nshow_channel_urls: true\nssl_verify: false`}
                />
                <CodeBlock
                  label="客户端使用示例"
                  code={`conda create -n py312 --override-channels -c ${publicUrl}/pulp/content/conda python=3.12`}
                />
              </Flex>
            )}

            {activeSection === 'docker' && (
              <Flex vertical gap={16}>
                <Typography>
                  <Typography.Title level={5}>容器镜像仓库使用说明</Typography.Title>
                  <ol>
                    <li>
                      <strong>导入离线镜像归档</strong>：上传联网机器通过 <code>docker save</code> 导出的 <code>.tar</code> / <code>.tar.gz</code> 归档，映射目标仓库名称与 Tag 后即可自动完成导入。
                    </li>
                    <li>
                      <strong>权限控制与清理</strong>：左侧列表支持实时切换镜像仓库 <strong>公开 / 私有</strong>（私有需 <code>docker login</code>）；右侧支持删除 Tag 及清理未打标签（Untagged）悬空 Manifest。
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

            {activeSection === 'architecture' && (
              <Flex vertical gap={16}>
                <Alert
                  type="info"
                  showIcon
                  title="面向系统维护与部署人员的底层技术架构参考"
                  description="日常操作页面已对内部引擎细节做了屏蔽收敛；如需排查后端 Pulp 插件版本、端点转发、Twine Legacy 兼容参数或清理原理，可参考下表与当前节点实时状态。"
                />

                <Card size="small" type="inner" title="当前后端存储引擎与插件实时状态">
                  <Descriptions size="small" column={{ xs: 1, sm: 2 }} bordered>
                    <Descriptions.Item label="内部 Pulp API 地址">
                      <code>{overview?.pulp_url || '-'}</code>
                    </Descriptions.Item>
                    <Descriptions.Item label="对外访问根地址 (PUBLIC_URL)">
                      <code>{publicUrl}</code>
                    </Descriptions.Item>
                    <Descriptions.Item label="在线 Pulp Workers">
                      <span className="tabular-nums">{overview?.online_workers ?? '-'} 个</span>
                    </Descriptions.Item>
                    <Descriptions.Item label="PostgreSQL 数据库状态">
                      {overview?.database_connected ? (
                        <Tag color="success" style={{ marginInlineEnd: 0 }}>
                          Connected
                        </Tag>
                      ) : (
                        <Tag color="error" style={{ marginInlineEnd: 0 }}>
                          Disconnected
                        </Tag>
                      )}
                    </Descriptions.Item>
                    <Descriptions.Item label="已启用 Pulp 插件" span={2}>
                      <Space wrap size={[6, 6]}>
                        {Object.entries(overview?.plugins || {}).map(([name, ver]) => (
                          <Tag key={name} style={{ fontFamily: 'monospace', marginInlineEnd: 0 }}>
                            pulp_{name}: v{ver}
                          </Tag>
                        ))}
                        {Object.keys(overview?.plugins || {}).length === 0 && '-'}
                      </Space>
                    </Descriptions.Item>
                  </Descriptions>
                </Card>

                <Table
                  size="small"
                  rowKey="key"
                  columns={techCols}
                  dataSource={techRows}
                  pagination={false}
                  scroll={{ x: 'max-content' }}
                />

                <Alert
                  type="warning"
                  showIcon
                  title="生产部署 Pulp CONTENT_ORIGIN 注意事项"
                  description="Pulp 生成包索引与分片重定向时依赖 CONTENT_ORIGIN 配置；正式内网环境部署 Pulp 容器时，请务必将 PULP_CONTENT_ORIGIN 设置为内网客户端实际可访问的服务器 IP:Port（而非 127.0.0.1），否则 pip/uv/docker 客户端在跟踪重定向下游包时会出现连接拒绝。"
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
