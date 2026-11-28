import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  App as AntdApp,
  Badge,
  Button,
  Card,
  Drawer,
  Flex,
  Grid,
  Layout,
  Menu,
  Result,
  Space,
  Spin,
  theme,
  Typography,
} from 'antd';
import type { MenuProps } from 'antd';
import {
  AppstoreOutlined,
  BookOutlined,
  CodeOutlined,
  ContainerOutlined,
  DashboardOutlined,
  ExperimentOutlined,
  HistoryOutlined,
  LoadingOutlined,
  LogoutOutlined,
  MenuFoldOutlined,
  MenuOutlined,
  MenuUnfoldOutlined,
  PythonOutlined,
  ReloadOutlined,
  SafetyCertificateOutlined,
} from '@ant-design/icons';
import {
  ApiError,
  apiFetch,
  setUnauthorizedHandler,
  subscribeTaskStream,
  type StreamStatus,
} from './api/client';
import { BreadcrumbProvider, TopBreadcrumbs } from './components/Breadcrumbs';
import { GlobalTaskDrawer } from './components/GlobalTaskDrawer';
import { ThemeToggle, useThemeMode } from './components/ThemeToggle';
import type { DocSectionId } from './pages/DocsPage';
import type { Job, SystemOverview } from './types/api';

const LoginPage = lazy(() => import('./pages/LoginPage').then((m) => ({ default: m.LoginPage })));
const DashboardPage = lazy(() =>
  import('./pages/DashboardPage').then((m) => ({ default: m.DashboardPage }))
);
const DebPage = lazy(() => import('./pages/DebPage').then((m) => ({ default: m.DebPage })));
const PyPIPage = lazy(() => import('./pages/PyPIPage').then((m) => ({ default: m.PyPIPage })));
const UvPage = lazy(() => import('./pages/UvPage').then((m) => ({ default: m.UvPage })));
const CondaPage = lazy(() => import('./pages/CondaPage').then((m) => ({ default: m.CondaPage })));
const DockerPage = lazy(() => import('./pages/DockerPage').then((m) => ({ default: m.DockerPage })));
const TasksPage = lazy(() => import('./pages/TasksPage').then((m) => ({ default: m.TasksPage })));
const DocsPage = lazy(() => import('./pages/DocsPage').then((m) => ({ default: m.DocsPage })));

type NavKey = 'dashboard' | 'deb' | 'pypi' | 'uv' | 'conda' | 'docker' | 'tasks' | 'docs';
type AuthState = 'loading' | 'unauthenticated' | 'authenticated' | 'backend_error';

const VALID_NAVS: NavKey[] = ['dashboard', 'deb', 'pypi', 'uv', 'conda', 'docker', 'tasks', 'docs'];
const DOC_SECTION_IDS: DocSectionId[] = ['overview', 'deb', 'pypi', 'uv', 'conda', 'docker', 'faq'];
const ECO_KEYS = new Set<string>(['deb', 'pypi', 'uv', 'conda', 'docker']);

const NAV_GROUPS: {
  label: string;
  items: { key: NavKey; label: string; plugin: string }[];
}[] = [
  {
    label: '平台概览',
    items: [{ key: 'dashboard', label: '工作台概览', plugin: '' }],
  },
  {
    label: '离线软件源',
    items: [
      { key: 'deb', label: 'Ubuntu APT', plugin: 'pulp_deb' },
      { key: 'pypi', label: 'PyPI 源', plugin: 'pulp_python' },
      { key: 'uv', label: 'uv Python', plugin: 'pulp_file' },
      { key: 'conda', label: 'Conda 频道', plugin: 'pulp_file' },
      { key: 'docker', label: 'Docker 镜像', plugin: 'pulp_container' },
    ],
  },
  {
    label: '运维与文档',
    items: [
      { key: 'tasks', label: '任务与审计', plugin: '' },
      { key: 'docs', label: '操作文档', plugin: '' },
    ],
  },
];

const NAV_TITLES: Record<NavKey, string> = {
  dashboard: '工作台概览',
  deb: 'Ubuntu APT 仓库',
  pypi: 'PyPI Python 包源',
  uv: 'uv Python 解释器镜像',
  conda: 'Conda 离线频道',
  docker: 'Docker 镜像仓库',
  tasks: '任务中心与审计日志',
  docs: '操作文档',
};

function parseHashNav(): { nav: NavKey; docsSection: DocSectionId } {
  if (typeof window === 'undefined') return { nav: 'dashboard', docsSection: 'overview' };
  const parts = window.location.hash.replace(/^#\/?/, '').split('/').filter(Boolean);
  const rawNav = parts[0] || '';
  const nav = VALID_NAVS.includes(rawNav as NavKey) ? (rawNav as NavKey) : 'dashboard';
  const rawSec = parts[1] || '';
  const docsSection =
    nav === 'docs' && DOC_SECTION_IDS.includes(rawSec as DocSectionId)
      ? (rawSec as DocSectionId)
      : 'overview';
  return { nav, docsSection };
}

function PageFallback() {
  return (
    <Flex align="center" justify="center" style={{ padding: 64 }}>
      <Spin size="large" />
    </Flex>
  );
}

export function App() {
  const qc = useQueryClient();
  const { message, notification } = AntdApp.useApp();
  const { token } = theme.useToken();
  const { isDark } = useThemeMode();
  const screens = Grid.useBreakpoint();
  const isMobile = screens.md === false;

  const initialRoute = parseHashNav();
  const [authState, setAuthState] = useState<AuthState>('loading');
  const [backendErrorMsg, setBackendErrorMsg] = useState<string>('');
  const [activeNav, setActiveNav] = useState<NavKey>(initialRoute.nav);
  const [docsSection, setDocsSection] = useState<DocSectionId>(initialRoute.docsSection);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [taskDrawerOpen, setTaskDrawerOpen] = useState(false);
  const [liveJobs, setLiveJobs] = useState<Job[]>([]);
  const [streamStatus, setStreamStatus] = useState<StreamStatus>('connecting');
  const seenFinishedRef = useRef<Set<string>>(new Set());
  const authStateRef = useRef<AuthState>(authState);
  authStateRef.current = authState;

  const navigateTo = useCallback((key: NavKey, section?: DocSectionId) => {
    setActiveNav(key);
    if (key === 'docs') {
      const targetSection = section || 'overview';
      setDocsSection(targetSection);
      const targetHash = targetSection === 'overview' ? '#/docs' : `#/docs/${targetSection}`;
      if (window.location.hash !== targetHash) {
        window.location.hash = targetHash;
      }
    } else if (window.location.hash !== `#/${key}`) {
      window.location.hash = `#/${key}`;
    }
    setMobileMenuOpen(false);
  }, []);

  useEffect(() => {
    const onHashChange = () => {
      const next = parseHashNav();
      setActiveNav(next.nav);
      if (next.nav === 'docs') {
        setDocsSection(next.docsSection);
      }
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  useEffect(() => {
    if (authState === 'authenticated') {
      document.title = `${NAV_TITLES[activeNav]} - Pulp Offline Registry`;
    } else if (authState === 'unauthenticated') {
      document.title = '登录 - Pulp Offline Registry';
    } else {
      document.title = 'Pulp Offline Registry';
    }
  }, [authState, activeNav]);

  const checkAuth = useCallback(async () => {
    setAuthState('loading');
    setBackendErrorMsg('');
    try {
      await apiFetch('/api/v1/auth/me');
      setAuthState('authenticated');
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        setAuthState('unauthenticated');
      } else {
        setBackendErrorMsg(err instanceof Error ? err.message : '无法连接后端服务');
        setAuthState('backend_error');
      }
    }
  }, []);

  useEffect(() => {
    setUnauthorizedHandler((reason) => {
      if (authStateRef.current === 'authenticated' && reason === 'expired') {
        message.warning('登录会话已过期，请重新登录');
      }
      qc.clear();
      setLiveJobs([]);
      seenFinishedRef.current.clear();
      setAuthState('unauthenticated');
    });
    void checkAuth();
  }, [checkAuth, message, qc]);

  const overviewQuery = useQuery({
    queryKey: ['system-overview'],
    queryFn: () => apiFetch<SystemOverview>('/api/v1/system/overview'),
    enabled: authState === 'authenticated',
    refetchInterval: 20000,
  });

  useEffect(() => {
    if (authState !== 'authenticated') return;
    const unsub = subscribeTaskStream(
      (job) => {
        setLiveJobs((prev) => {
          const filtered = prev.filter((j) => j.id !== job.id);
          return [job, ...filtered].slice(0, 60);
        });
        if (
          (job.status === 'completed' || job.status === 'failed') &&
          !seenFinishedRef.current.has(`${job.id}:${job.status}`)
        ) {
          seenFinishedRef.current.add(`${job.id}:${job.status}`);
          if (job.status === 'completed') {
            notification.success({
              title: '后台任务完成',
              description: job.title,
            });
          } else {
            notification.error({
              title: '后台任务失败',
              description: job.error || job.title,
            });
          }
        }
      },
      (snapshot) => {
        setLiveJobs(snapshot);
        for (const j of snapshot) {
          if (j.status === 'completed' || j.status === 'failed') {
            seenFinishedRef.current.add(`${j.id}:${j.status}`);
          }
        }
      },
      (status) => setStreamStatus(status)
    );
    return unsub;
  }, [authState, notification]);

  async function handleLogout() {
    try {
      await apiFetch('/api/v1/auth/logout', { method: 'POST' });
    } catch {
      // ignore network error on logout
    } finally {
      qc.clear();
      setLiveJobs([]);
      seenFinishedRef.current.clear();
      setAuthState('unauthenticated');
    }
  }

  if (authState === 'loading') {
    return (
      <Flex align="center" justify="center" style={{ minHeight: '100vh' }}>
        <Spin size="large" />
      </Flex>
    );
  }

  if (authState === 'backend_error') {
    return (
      <Flex
        align="center"
        justify="center"
        style={{ minHeight: '100vh', padding: 16, background: token.colorBgLayout }}
      >
        <Card style={{ maxWidth: 480, width: '100%' }}>
          <Result
            status="error"
            title="后端服务暂不可用"
            subTitle={backendErrorMsg || '无法连接 Pulp WebUI 后端接口，请检查容器与 Pulp 状态后重试。'}
            extra={[
              <Button
                key="retry"
                type="primary"
                icon={<ReloadOutlined />}
                onClick={() => void checkAuth()}
              >
                重试连接
              </Button>,
            ]}
          />
        </Card>
      </Flex>
    );
  }

  if (authState === 'unauthenticated') {
    return (
      <Suspense fallback={<Flex align="center" justify="center" style={{ minHeight: '100vh' }}><Spin size="large" /></Flex>}>
        <LoginPage onLoggedIn={() => setAuthState('authenticated')} />
      </Suspense>
    );
  }

  const runningCount = liveJobs.filter(
    (j) => j.status === 'running' || j.status === 'queued'
  ).length;
  const overview = overviewQuery.data;

  const badgeForKey = (key: NavKey): number | null => {
    if (key === 'tasks' && runningCount > 0) return runningCount;
    if (!overview) return null;
    if (key === 'deb') return overview.counts.deb_repos;
    if (key === 'pypi') return overview.counts.python_repos;
    if (key === 'uv') return overview.counts.uv_repos ?? null;
    if (key === 'conda') return overview.counts.conda_repos ?? null;
    if (key === 'docker') return overview.counts.docker_repos;
    return null;
  };

  const iconForNav: Record<NavKey, React.ReactNode> = {
    dashboard: <DashboardOutlined />,
    deb: <SafetyCertificateOutlined />,
    pypi: <PythonOutlined />,
    uv: <CodeOutlined />,
    conda: <ExperimentOutlined />,
    docker: <ContainerOutlined />,
    tasks: <HistoryOutlined />,
    docs: <BookOutlined />,
  };

  const menuItems: MenuProps['items'] = NAV_GROUPS.map((group) => ({
    type: 'group',
    key: group.label,
    label: !sidebarCollapsed || isMobile ? group.label : undefined,
    children: group.items.map((item) => {
      const count = badgeForKey(item.key);
      return {
        key: item.key,
        icon: iconForNav[item.key],
        label: (
          <Flex justify="space-between" align="center" gap={8}>
            <span>{item.label}</span>
            {count !== null && (
              <Badge
                count={count}
                showZero
                color={
                  item.key === 'tasks' && runningCount > 0
                    ? token.colorPrimary
                    : isDark
                      ? '#303030'
                      : '#e2e8f0'
                }
                style={{
                  color:
                    item.key === 'tasks' && runningCount > 0
                      ? '#ffffff'
                      : token.colorTextSecondary,
                  boxShadow: 'none',
                }}
              />
            )}
          </Flex>
        ),
      };
    }),
  }));

  const sidebarContent = (collapsed: boolean) => (
    <Flex vertical style={{ height: '100%' }}>
      <Flex
        align="center"
        justify={collapsed ? 'center' : 'flex-start'}
        gap={10}
        style={{
          height: 52,
          padding: collapsed ? '0 8px' : '0 16px',
          borderBottom: `1px solid ${token.colorBorderSecondary}`,
          flexShrink: 0,
        }}
      >
        <Flex
          align="center"
          justify="center"
          style={{
            width: 32,
            height: 32,
            borderRadius: 6,
            backgroundColor: token.colorPrimary,
            color: '#fff',
            flexShrink: 0,
          }}
        >
          <AppstoreOutlined />
        </Flex>
        {!collapsed && (
          <div style={{ minWidth: 0, lineHeight: 1.25 }}>
            <Typography.Text strong style={{ display: 'block', fontSize: 13 }} ellipsis>
              Pulp Registry
            </Typography.Text>
            <Typography.Text type="secondary" style={{ fontSize: 11 }} ellipsis>
              离线制品管理平台
            </Typography.Text>
          </div>
        )}
      </Flex>

      <Menu
        mode="inline"
        selectedKeys={[activeNav]}
        onClick={({ key }) => navigateTo(key as NavKey)}
        items={menuItems}
        style={{
          borderInlineEnd: 0,
          flex: 1,
          overflowY: 'auto',
          paddingTop: 6,
          background: 'transparent',
        }}
      />

      {!collapsed && (
        <div
          style={{
            padding: '10px 14px',
            borderTop: `1px solid ${token.colorBorderSecondary}`,
            fontSize: 11,
          }}
        >
          <Flex justify="space-between" align="center" style={{ marginBottom: 4 }}>
            <Badge
              status={overview?.database_connected ? 'success' : 'warning'}
              text={overview?.database_connected ? 'Pulp 在线' : '检查连接...'}
            />
            <Typography.Text type="secondary" className="tabular-nums" style={{ fontSize: 11 }}>
              {overview ? `${overview.online_workers} workers` : '-'}
            </Typography.Text>
          </Flex>
          <Typography.Text
            type="secondary"
            ellipsis={{ tooltip: overview?.public_url }}
            style={{ fontFamily: 'monospace', fontSize: 11, display: 'block' }}
          >
            {overview?.public_url || '-'}
          </Typography.Text>
        </div>
      )}
    </Flex>
  );

  const activeGroup = NAV_GROUPS.find((g) => g.items.some((i) => i.key === activeNav)) || null;

  const openContextDocs = () => {
    if (activeNav === 'docs') return;
    if (ECO_KEYS.has(activeNav)) {
      navigateTo('docs', activeNav as DocSectionId);
    } else {
      navigateTo('docs', 'overview');
    }
  };

  return (
    <BreadcrumbProvider>
      <Layout style={{ minHeight: '100vh', background: token.colorBgLayout }}>
        {!isMobile ? (
          <Layout.Sider
            collapsible
            collapsed={sidebarCollapsed}
            trigger={null}
            width={224}
            collapsedWidth={64}
            theme="light"
            style={{
              position: 'sticky',
              top: 0,
              height: '100vh',
              background: token.colorBgContainer,
              borderRight: `1px solid ${token.colorBorderSecondary}`,
            }}
          >
            {sidebarContent(sidebarCollapsed)}
          </Layout.Sider>
        ) : (
          <Drawer
            placement="left"
            size={240}
            open={mobileMenuOpen}
            onClose={() => setMobileMenuOpen(false)}
            closable={false}
            styles={{ body: { padding: 0, background: token.colorBgContainer } }}
          >
            {sidebarContent(false)}
          </Drawer>
        )}

        <Layout style={{ background: token.colorBgLayout, minWidth: 0 }}>
          <Layout.Header
            style={{
              position: 'sticky',
              top: 0,
              zIndex: 30,
              height: 52,
              lineHeight: '52px',
              padding: '0 16px',
              background: token.colorBgContainer,
              borderBottom: `1px solid ${token.colorBorderSecondary}`,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 12,
            }}
          >
            <Space size={10} style={{ minWidth: 0 }}>
              {isMobile ? (
                <Button
                  type="text"
                  icon={<MenuOutlined />}
                  aria-label="打开导航菜单"
                  onClick={() => setMobileMenuOpen(true)}
                />
              ) : (
                <Button
                  type="text"
                  icon={sidebarCollapsed ? <MenuUnfoldOutlined /> : <MenuFoldOutlined />}
                  aria-label={sidebarCollapsed ? '展开侧栏' : '折叠侧栏'}
                  title={sidebarCollapsed ? '展开侧栏' : '折叠侧栏'}
                  onClick={() => setSidebarCollapsed((v) => !v)}
                />
              )}

              <TopBreadcrumbs
                compact={isMobile}
                sectionLabel={activeGroup?.label || null}
                currentKey={activeNav}
                currentLabel={NAV_TITLES[activeNav]}
                siblings={
                  activeGroup?.label === '离线软件源'
                    ? activeGroup.items.map((item) => {
                        const b = badgeForKey(item.key);
                        return {
                          key: item.key,
                          label: item.label,
                          plugin: item.plugin,
                          badge: b ?? undefined,
                        };
                      })
                    : []
                }
                onNavigate={(k) => navigateTo(k as NavKey)}
              />
            </Space>

            <Space size={8}>
              <Button
                size="small"
                type={activeNav === 'docs' ? 'primary' : 'default'}
                ghost={activeNav === 'docs'}
                icon={<BookOutlined />}
                onClick={openContextDocs}
              >
                {!isMobile && '文档'}
              </Button>

              <Badge count={runningCount} size="small">
                <Button
                  size="small"
                  icon={runningCount > 0 ? <LoadingOutlined spin /> : <HistoryOutlined />}
                  onClick={() => setTaskDrawerOpen(true)}
                >
                  {!isMobile && (runningCount > 0 ? `进行中 (${runningCount})` : '任务监控')}
                </Button>
              </Badge>

              <ThemeToggle />

              <Button
                size="small"
                icon={<LogoutOutlined />}
                aria-label="退出"
                onClick={() => void handleLogout()}
              >
                {!isMobile && '退出'}
              </Button>
            </Space>
          </Layout.Header>

          <Layout.Content
            style={{
              padding: isMobile ? 12 : 20,
              maxWidth: 1420,
              width: '100%',
              marginInline: 'auto',
            }}
          >
            <Suspense fallback={<PageFallback />}>
              {activeNav === 'dashboard' && (
                <DashboardPage
                  onNavigate={(k) => navigateTo(k as NavKey)}
                  onOpenTaskDrawer={() => setTaskDrawerOpen(true)}
                />
              )}
              {activeNav === 'deb' && (
                <DebPage activeJobs={liveJobs} onOpenTaskDrawer={() => setTaskDrawerOpen(true)} />
              )}
              {activeNav === 'pypi' && (
                <PyPIPage activeJobs={liveJobs} onOpenTaskDrawer={() => setTaskDrawerOpen(true)} />
              )}
              {activeNav === 'uv' && (
                <UvPage activeJobs={liveJobs} onOpenTaskDrawer={() => setTaskDrawerOpen(true)} />
              )}
              {activeNav === 'conda' && (
                <CondaPage activeJobs={liveJobs} onOpenTaskDrawer={() => setTaskDrawerOpen(true)} />
              )}
              {activeNav === 'docker' && (
                <DockerPage activeJobs={liveJobs} onOpenTaskDrawer={() => setTaskDrawerOpen(true)} />
              )}
              {activeNav === 'tasks' && <TasksPage liveJobs={liveJobs} />}
              {activeNav === 'docs' && (
                <DocsPage
                  initialSection={docsSection}
                  onSectionChange={(sec) => navigateTo('docs', sec)}
                  onNavigate={(k) => navigateTo(k as NavKey)}
                />
              )}
            </Suspense>
          </Layout.Content>
        </Layout>

        <GlobalTaskDrawer
          open={taskDrawerOpen}
          onClose={() => setTaskDrawerOpen(false)}
          jobs={liveJobs}
          streamStatus={streamStatus}
          onOpenFullTasks={() => navigateTo('tasks')}
        />
      </Layout>
    </BreadcrumbProvider>
  );
}
