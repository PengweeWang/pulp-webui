import { useState } from 'react';
import { AppstoreOutlined, LockOutlined, SafetyCertificateOutlined } from '@ant-design/icons';
import { Alert, Button, Card, Flex, Form, Input, Space, Tag, theme, Typography } from 'antd';
import { apiFetch } from '../api/client';
import { ThemeToggle } from '../components/ThemeToggle';

interface LoginPageProps {
  onLoggedIn: () => void;
}

export function LoginPage({ onLoggedIn }: LoginPageProps) {
  const { token } = theme.useToken();
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleFinish(values: { password: string }) {
    setError(null);
    setSubmitting(true);
    try {
      await apiFetch('/api/v1/auth/login', {
        method: 'POST',
        body: JSON.stringify({ password: values.password }),
      });
      onLoggedIn();
    } catch (err) {
      setError(err instanceof Error ? err.message : '登录失败');
    } finally {
      setSubmitting(false);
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

      <Card style={{ width: '100%', maxWidth: 420 }} styles={{ body: { padding: 28 } }}>
        <Flex align="center" gap={12} style={{ marginBottom: 16 }}>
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
              Pulp Offline Registry
            </Typography.Title>
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              内网离线制品库管理控制台
            </Typography.Text>
          </div>
        </Flex>

        <Space wrap size={[6, 6]} style={{ marginBottom: 22 }}>
          {['APT', 'PyPI', 'uv Python', 'Conda', 'Docker V2'].map((tag) => (
            <Tag key={tag} style={{ marginInlineEnd: 0 }}>
              {tag}
            </Tag>
          ))}
        </Space>

        <Form layout="vertical" onFinish={(v) => void handleFinish(v)}>
          <Form.Item
            name="password"
            label="管理员密码"
            rules={[{ required: true, message: '请输入管理员密码' }]}
          >
            <Input.Password
              size="large"
              prefix={<LockOutlined />}
              autoComplete="current-password"
              autoFocus
              placeholder="输入控制台管理员密码"
              onChange={() => {
                if (error) setError(null);
              }}
            />
          </Form.Item>

          {error && (
            <Alert type="error" showIcon title={error} style={{ marginBottom: 16 }} />
          )}

          <Form.Item style={{ marginBottom: 14 }}>
            <Button type="primary" htmlType="submit" size="large" block loading={submitting}>
              登录控制台
            </Button>
          </Form.Item>
        </Form>

        <Flex align="center" justify="center" gap={6}>
          <SafetyCertificateOutlined style={{ color: token.colorTextSecondary }} />
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            Pulp API 凭证仅由服务端保管，不暴露至浏览器端
          </Typography.Text>
        </Flex>
      </Card>
    </main>
  );
}
