import { useEffect } from 'react';
import { Button, Flex, Form, Input, Modal } from 'antd';

interface CreateRepoValues {
  name: string;
  base_path: string;
  description?: string;
}

interface CreateRepoModalProps {
  open: boolean;
  onClose: () => void;
  title: string;
  defaultName: string;
  nameLabel?: string;
  basePathLabel?: string;
  submitLabel?: string;
  loading?: boolean;
  onSubmit: (values: CreateRepoValues) => Promise<void> | void;
}

export function CreateRepoModal({
  open,
  onClose,
  title,
  defaultName,
  nameLabel = '仓库名称',
  basePathLabel = '访问路径前缀',
  submitLabel = '创建仓库',
  loading = false,
  onSubmit,
}: CreateRepoModalProps) {
  const [form] = Form.useForm<CreateRepoValues>();

  useEffect(() => {
    if (open) {
      form.setFieldsValue({
        name: defaultName,
        base_path: defaultName,
        description: '',
      });
    }
  }, [open, defaultName, form]);

  return (
    <Modal title={title} open={open} onCancel={onClose} footer={null} destroyOnHidden>
      <Form
        form={form}
        layout="vertical"
        onFinish={(values) =>
          void onSubmit({
            name: values.name.trim(),
            base_path: (values.base_path || values.name).trim().replace(/^\/+|\/+$/g, ''),
            description: values.description?.trim() || '',
          })
        }
      >
        <Form.Item
          name="name"
          label={nameLabel}
          rules={[
            { required: true, message: '请输入仓库名称' },
            {
              pattern: /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/,
              message: '仅支持字母、数字、点、下划线和短横线',
            },
          ]}
        >
          <Input
            autoCorrect="off"
            autoCapitalize="none"
            spellCheck={false}
            onChange={(e) => {
              if (!form.isFieldTouched('base_path')) {
                form.setFieldValue('base_path', e.target.value);
              }
            }}
          />
        </Form.Item>

        <Form.Item
          name="base_path"
          label={basePathLabel}
          tooltip="用于拼接客户端接入 URL 的路径前缀，通常保持与仓库名称一致即可"
          rules={[
            { required: true, message: '请输入访问路径前缀' },
            {
              pattern: /^[a-zA-Z0-9._/-]+$/,
              message: '仅支持字母、数字、._/-，禁止空格',
            },
          ]}
        >
          <Input autoCorrect="off" autoCapitalize="none" spellCheck={false} />
        </Form.Item>

        <Form.Item name="description" label="描述 (可选)">
          <Input placeholder="例如：生产环境 arm64 + x86_64 专用源" />
        </Form.Item>

        <Flex justify="end" gap={8}>
          <Button onClick={onClose}>取消</Button>
          <Button type="primary" htmlType="submit" loading={loading}>
            {submitLabel}
          </Button>
        </Flex>
      </Form>
    </Modal>
  );
}
