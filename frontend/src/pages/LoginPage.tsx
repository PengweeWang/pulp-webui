import { useState } from 'react';
import { AppstoreOutlined, LockOutlined, SafetyCertificateOutlined } from '@ant-design/icons';
import { Alert, Button, Card, Flex, Form, Input, theme, Typography } from 'antd';
import { apiFetch } from '../api/client';
import { ThemeToggle } from '../components/ThemeToggle';

export interface AuthSetupInfo {
  setupRequired: boolean;
  allinone: boolean;
  pulpAdminExists: boolean | null;
  username: string;
}

interface LoginPageProps {
  setupInfo?: AuthSetupInfo | null;
  onLoggedIn: () => void;
}

export function LoginPage({ setupInfo, onLoggedIn }: LoginPageProps) {
  const { token } = theme.useToken();
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isSetup = Boolean(setupInfo?.setupRequired);
  const isCreatingAdmin = Boolean(isSetup && setupInfo?.allinone && setupInfo?.pulpAdminExists === false);
  const targetUsername = setupInfo?.username || 'admin';

  async function handleFinish(values: { password: string; confirmPassword?: string }) {
    setError(null);
    setSubmitting(true);
    try {
      if (isSetup) {
        await apiFetch('/api/v1/auth/setup', {
          method: 'POST',
          body: JSON.stringify({ password: values.password }),
        });
      } else {
        await apiFetch('/api/v1/auth/login', {
          method: 'POST',
          body: JSON.stringify({ password: values.password }),
        });
      }
      onLoggedIn();
    } catch (err) {
      setError(err instanceof Error ? err.message : isSetup ? '初始化设置失败' : '登录失败');
    } finally {
      setSubmitting(false);
    }
  }

  let setupTitle = '';
  let setupDesc = '';
  if (isSetup) {
    if (isCreatingAdmin) {
      setupTitle = '首次启动 · 设置管理员密码';
      setupDesc = `检测到 Pulp 尚未设置管理员（${targetUsername}）密码。请先设置初始密码，完成后将同时用于控制台与仓库推送认证。`;
    } else if (setupInfo?.allinone && setupInfo?.pulpAdminExists === true) {
      setupTitle = '绑定已有 Pulp 管理员密码';
      setupDesc = `检测到已有 Pulp 数据库中的管理员账户（${targetUsername}），请输入现有密码以完成控制台绑定。`;
    } else if (setupInfo?.allinone && setupInfo?.pulpAdminExists === null) {
      setupTitle = '等待后端数据库就绪';
      setupDesc = '若后端 Pulp 仍在执行首次迁移，请稍等几秒后提交；如已初始化完成可直接设置密码。';
    } else {
      setupTitle = '绑定后端 Pulp 管理员密码';
      setupDesc = `当前未通过环境变量预设密码，请输入后端 Pulp 管理员（${targetUsername}）密码完成校验与保存。`;
    }
  }

  return (
    <main
      style={{
        position: 'relative',
        minHeight: '100vh',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 16,
        background: token.colorBgLayout,
      }}
    >
      <div style={{ position: 'absolute', top: 16, right: 16 }}>
        <ThemeToggle />
      </div>

      <Card style={{ width: '100%', maxWidth: 440 }} styles={{ body: { padding: 28 } }}>
        <Flex align="center" gap={12} style={{ marginBottom: 14 }}>
          <Flex
            align="center"
            justify="center"
            style={{
              width: 40,
              height: 40,
              borderRadius: 8,
              backgroundColor: token.colorPrimary,
              color: '#fff',
              fontSize: 20,
              flexShrink: 0,
            }}
          >
            <AppstoreOutlined />
          </Flex>
          <div>
            <Typography.Title level={4} style={{ margin: 0 }}>
              Artifact Registry
            </Typography.Title>
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              企业内网离线制品管理平台
            </Typography.Text>
          </div>
        </Flex>

        <Typography.Text
          type="secondary"
          style={{ display: 'block', marginBottom: 18, fontSize: 12 }}
        >
          支持 Ubuntu APT · PyPI · Python (uv) · Conda · OCI / Docker
        </Typography.Text>

        {isSetup && (
          <Alert
            type="info"
            showIcon
            title={setupTitle}
            description={setupDesc}
            style={{ marginBottom: 18 }}
          />
        )}

        <Form layout="vertical" onFinish={(v) => void handleFinish(v)}>
          <Form.Item
            name="password"
            label={isCreatingAdmin ? `设置 ${targetUsername} 初始密码` : '管理员密码'}
            rules={[
              { required: true, message: '请输入管理员密码' },
              ...(isSetup
                ? [
                    { min: 8, message: '密码长度至少需要 8 位' },
                    { max: 128, message: '密码长度不能超过 128 位' },
                  ]
                : []),
            ]}
          >
            <Input.Password
              size="large"
              prefix={<LockOutlined />}
              autoComplete={isCreatingAdmin ? 'new-password' : 'current-password'}
              autoFocus
              placeholder={isCreatingAdmin ? '请输入至少 8 位初始管理员密码' : '请输入管理员密码'}
              onChange={() => {
                if (error) setError(null);
              }}
            />
          </Form.Item>

          {isCreatingAdmin && (
            <Form.Item
              name="confirmPassword"
              label="确认初始密码"
              dependencies={['password']}
              rules={[
                { required: true, message: '请再次输入初始密码' },
                ({ getFieldValue }) => ({
                  validator(_, value) {
                    if (!value || getFieldValue('password') === value) {
                      return Promise.resolve();
                    }
                    return Promise.reject(new Error('两次输入的密码不一致'));
                  },
                }),
              ]}
            >
              <Input.Password
                size="large"
                prefix={<LockOutlined />}
                autoComplete="new-password"
                placeholder="请再次确认密码"
                onChange={() => {
                  if (error) setError(null);
                }}
              />
            </Form.Item>
          )}

          {error && <Alert type="error" showIcon title={error} style={{ marginBottom: 16 }} />}

          <Form.Item style={{ marginBottom: 14 }}>
            <Button type="primary" htmlType="submit" size="large" block loading={submitting}>
              {isCreatingAdmin ? '保存密码并进入平台' : isSetup ? '校验并进入平台' : '登录'}
            </Button>
          </Form.Item>
        </Form>

        <Flex align="center" justify="center" gap={6}>
          <SafetyCertificateOutlined style={{ color: token.colorTextSecondary }} />
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            内网隔离环境 · 会话加密保护
          </Typography.Text>
        </Flex>
      </Card>
    </main>
  );
}
