import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      '/api/order': {
        target: 'http://localhost:3101',
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/api\/order/, '/api'),
      },
      '/api/customer': {
        target: 'http://localhost:3102',
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/api\/customer/, '/api'),
      },
      '/api/warehouse': {
        target: 'http://localhost:3103',
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/api\/warehouse/, '/api'),
      },
      '/api/invoice': {
        target: 'http://localhost:3104',
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/api\/invoice/, '/api'),
      },
      '/api/history': {
        target: 'http://localhost:3105',
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/api\/history/, '/api'),
      },
    },
  },
  build: {
    outDir: 'dist',
    target: 'es2022',
  },
})
