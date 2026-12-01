import { defineConfig } from 'vite';

export default defineConfig({
  server: { port: 5173, open: true },
  build: { target: 'es2022' },
  test: { include: ['tests/**/*.test.ts'], testTimeout: 30000 },
} as never);
