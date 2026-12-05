import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  base: './',
  plugins: [react()],
  build: {
    chunkSizeWarningLimit: 1300,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes('node_modules')) return
          const norm = id.replace(/\\/g, '/')
          if (norm.includes('/node_modules/@tanstack/')) {
            return 'query-vendor'
          }
          if (
            norm.includes('/node_modules/react/') ||
            norm.includes('/node_modules/react-dom/') ||
            norm.includes('/node_modules/scheduler/')
          ) {
            return 'react-vendor'
          }
          if (
            norm.includes('/node_modules/antd/') ||
            norm.includes('/node_modules/@ant-design/') ||
            norm.includes('/node_modules/@rc-component/') ||
            norm.includes('/node_modules/rc-')
          ) {
            return 'antd-vendor'
          }
        },
      },
    },
  },
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:8088',
        changeOrigin: true,
      },
    },
  },
})
